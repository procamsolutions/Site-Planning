// Accounts and licensing for the Windows app, in the main process (the renderer never sees the
// session token or talks to the server). Mirrors Site Planning/Licensing/*.swift.
//
// The app unlocks only with a token the server signed for this computer, checked here with the
// server's Ed25519 public key; nobody without the server's private key can make one. Tokens
// last at most two weeks and are refreshed in the background. Secrets are stored encrypted with
// the operating system's protection (DPAPI on Windows) via Electron's safeStorage.
import { app, safeStorage } from 'electron'
import { createHash, type KeyObject } from 'node:crypto'
import { CLOCK_TOLERANCE, permits, publicKeyFrom, verifyToken, type TokenPayload } from './licenseToken'
import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { safeWrite } from './safeWrite'
import { log } from './log'
import { hostname, platform } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

/** Settings baked in when the app is built (electron-vite reads MAIN_VITE_* from the environment). */
const built = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}

/** The development server's key (`npm run keys:generate` in website/). */
const DEV_PUBLIC_KEY = 'uegmLi58RTbVScZT3oZpxx4DWRQEdmAAjMtBJS1LWU4='
/**
 * The production server's key, set at build time: MAIN_VITE_LICENSE_PUBLIC_KEY (see the launch
 * guide). While it's empty a packaged app can't be activated: it fails closed.
 */
const PRODUCTION_PUBLIC_KEY = built.MAIN_VITE_LICENSE_PUBLIC_KEY ?? ''

/** Unpackaged (development and test) builds may point at another server and key. */
export const SERVER = app.isPackaged
  ? (built.MAIN_VITE_LICENSE_SERVER || 'https://auvren.com')
  : (process.env.AUVREN_SERVER ?? 'http://localhost:5180')
const DEVELOPMENT_KEY = process.env.AUVREN_PUBLIC_KEY || DEV_PUBLIC_KEY
/** Warn this long before a license stops working. */
export const WARN_SECONDS = 3 * 86400
const REFRESH_MS = 6 * 3600 * 1000

export interface Account { name: string; email: string; employeeID: string; verified: boolean }

/** What the renderer is told: never tokens or keys. */
export type LicenseState =
  | { phase: 'signedOut' }
  | { phase: 'verifying'; account: Account }
  | { phase: 'needsLicense'; account: Account; reason?: string }
  /** Licensed here before, but not now: projects open and export, but can't be changed. */
  | { phase: 'readOnly'; account: Account; reason: string; hasKey: boolean }
  | { phase: 'licensed'; account: Account; plan: TokenPayload['plan']; expiresAt: number; hasKey: boolean; offline: boolean; endsSoon: boolean }

export class LicenseError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

// MARK: This computer

const run = promisify(execFile)

/** A hardware ID that survives reinstalling the app, hashed so the raw ID never leaves the machine. */
async function hardwareID(): Promise<string> {
  try {
    if (platform() === 'win32') {
      const { stdout } = await run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { windowsHide: true })
      const id = /MachineGuid\s+REG_SZ\s+(\S+)/.exec(stdout)?.[1]
      if (id) return id
    } else if (platform() === 'darwin') {
      const { stdout } = await run('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'])
      const id = /"IOPlatformUUID" = "([^"]+)"/.exec(stdout)?.[1]
      if (id) return id
    } else {
      const id = (await readFile('/etc/machine-id', 'utf8')).trim()
      if (id) return id
    }
  } catch { /* falls through */ }
  return `host:${hostname()}`
}

let deviceCache: Promise<string> | null = null
export const deviceID = (): Promise<string> =>
  (deviceCache ??= hardwareID().then((id) => createHash('sha256').update(`auvren-device-v1:${id}`).digest('hex')))

// MARK: Storage

interface Stored {
  session?: string; account?: Account; key?: string; token?: string; latestSeen?: number
  /** This computer has had a working trial or key, so losing it means read-only, not locked out. */
  everLicensed?: boolean
}

const storeFile = () => join(app.getPath('userData'), 'license.bin')

async function load(): Promise<Stored> {
  if (!safeStorage.isEncryptionAvailable()) return {}
  try {
    return JSON.parse(safeStorage.decryptString(await readFile(storeFile()))) as Stored
  } catch {
    return {}
  }
}

/**
 * Written whole or not at all (a cut-off file would sign the person out). Never as plain text: if
 * Windows can't encrypt it, the session is kept only until the app closes.
 */
async function save(stored: Stored): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) {
    log.warn('License not saved: Windows data protection is unavailable, so it lasts until the app closes')
    return
  }
  await safeWrite(storeFile(), safeStorage.encryptString(JSON.stringify(stored)))
}

// MARK: Server

async function post<T>(path: string, body: Record<string, string>, session?: string): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${SERVER}/${path}`, {
      method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(20_000),
      headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session}` } : {}) },
      body: JSON.stringify(body),
    })
  } catch {
    throw new LicenseError(0, 'offline', 'Couldn’t reach the Auvren server. Check your internet connection and try again.')
  }
  const data = await res.json().catch(() => ({})) as { error?: string; message?: string }
  if (!res.ok) throw new LicenseError(res.status, data.error ?? 'error', data.message ?? 'Something went wrong. Try again.')
  return data as T
}

interface Issued { token: string; plan: string; expiresAt: number }

// MARK: The manager

/**
 * Seconds since 1970. Automated tests of a development checkout can move it forward
 * (AUVREN_TEST_CLOCK_OFFSET, in seconds) to reach expiry without waiting; an installed app ignores it.
 */
const clockOffset = !app.isPackaged ? Number(process.env.AUVREN_TEST_CLOCK_OFFSET ?? 0) || 0 : 0
const clock = () => Date.now() / 1000 + clockOffset

export class LicenseManager {
  private stored: Stored = {}
  private reason: string | undefined
  private readonly key: KeyObject | null
  private listeners = new Set<(state: LicenseState) => void>()
  private timer: NodeJS.Timeout | null = null
  private expiry: NodeJS.Timeout | null = null
  /** The last check couldn't reach the server. */
  private offline = false

  constructor(publicKey = app.isPackaged ? PRODUCTION_PUBLIC_KEY : DEVELOPMENT_KEY, private now = clock) {
    this.key = publicKey ? publicKeyFrom(publicKey) : null
  }

  async start(): Promise<void> {
    this.stored = await load()
    this.emit()
    if (!app.isPackaged && process.env.AUVREN_E2E_UNLOCKED === '1') return
    void this.refresh()
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.expiry) clearTimeout(this.expiry)
  }

  onChange(listener: (state: LicenseState) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private async validToken(): Promise<TokenPayload | null> {
    const payload = verifyToken(this.stored.token, this.key)
    return payload && permits(payload, await deviceID(), this.now(), this.stored.latestSeen ?? 0) ? payload : null
  }

  async state(): Promise<LicenseState> {
    // Automated UI tests of a development checkout only; an installed (packaged) app ignores it.
    if (!app.isPackaged && process.env.AUVREN_E2E_UNLOCKED === '1') {
      return { phase: 'licensed', account: { name: 'Test User', email: 'test@example.com', employeeID: 'E-TEST00', verified: true },
        plan: 'trial', expiresAt: this.now() + 86400, hasKey: false, offline: false, endsSoon: false }
    }
    const { account, session } = this.stored
    if (!session || !account) return { phase: 'signedOut' }
    if (!account.verified) return { phase: 'verifying', account }
    const token = await this.validToken()
    if (token) {
      return {
        phase: 'licensed', account, plan: token.plan, expiresAt: token.exp, hasKey: !!this.stored.key, offline: this.offline,
        endsSoon: token.exp - this.now() <= WARN_SECONDS,
      }
    }
    const clock = this.now() + CLOCK_TOLERANCE < (this.stored.latestSeen ?? 0)
      ? 'Your computer’s date and time look wrong. Set them correctly, then try again.' : undefined
    const reason = this.reason ?? clock
    if (this.stored.everLicensed) {
      return {
        phase: 'readOnly', account, hasKey: !!this.stored.key,
        reason: reason ?? (this.offline
          ? 'Auvren couldn’t check your license for two weeks. Connect to the internet and choose Try Again.'
          : 'Your license needs to be renewed.'),
      }
    }
    return { phase: 'needsLicense', account, ...(reason ? { reason } : {}) }
  }

  /** The signed-in person, for project history. */
  get editor(): { name: string; employeeID: string } | null {
    const a = this.stored.account
    return a?.verified ? { name: a.name, employeeID: a.employeeID } : null
  }

  private async emit(): Promise<void> {
    const state = await this.state()
    for (const listener of this.listeners) listener(state)
    // Tell the window when the token runs out, even with no server answer in between.
    if (this.expiry) clearTimeout(this.expiry)
    if (state.phase === 'licensed') {
      // When the warning starts, and when the token runs out.
      const next = state.endsSoon ? state.expiresAt : state.expiresAt - WARN_SECONDS
      const ms = Math.min(2 ** 31 - 1, (next - this.now()) * 1000 + 1000)
      this.expiry = setTimeout(() => void this.emit(), Math.max(1000, ms))
    }
  }

  private async update(change: Partial<Stored>): Promise<void> {
    this.stored = { ...this.stored, ...change }
    for (const k of Object.keys(change) as (keyof Stored)[]) if (change[k] === undefined) delete this.stored[k]
    await save(this.stored)
    await this.emit()
  }

  private async accept(issued: Issued): Promise<void> {
    if (!this.key) throw new LicenseError(0, 'unconfigured', 'This build of the app isn’t set up for licensing.')
    const payload = verifyToken(issued.token, this.key)
    if (!payload || !permits(payload, await deviceID(), this.now(), this.stored.latestSeen ?? 0)) {
      throw new LicenseError(0, 'bad_token', 'The server’s answer couldn’t be verified. Try again.')
    }
    this.reason = undefined
    this.offline = false
    await this.update({ token: issued.token, everLicensed: true, latestSeen: Math.max(this.stored.latestSeen ?? 0, payload.iat) })
  }

  /** A 401 means the session ended: forget it. */
  private async handle(error: unknown): Promise<never> {
    if (error instanceof LicenseError && error.status === 401) {
      await this.update({ session: undefined, account: undefined, token: undefined })
    }
    throw error
  }

  async signUp(name: string, email: string, password: string): Promise<void> {
    const r = await post<{ token: string; account: Account }>('api/auth/signup', { name, email, password, client: 'app' })
    await this.update({ session: r.token, account: r.account })
  }

  async signIn(email: string, password: string): Promise<void> {
    const r = await post<{ token: string; account: Account }>('api/auth/signin', { email, password, client: 'app' })
    // Another person signing in here doesn't inherit the last one's key.
    const switched = this.stored.account?.email !== r.account.email
    await this.update({ session: r.token, account: r.account, ...(switched ? { key: undefined, token: undefined } : {}) })
    if (r.account.verified) await this.refreshLicense()
  }

  async verify(code: string): Promise<void> {
    try {
      const r = await post<{ account: Account }>('api/auth/verify', { code: code.trim() }, this.stored.session)
      await this.update({ account: r.account })
    } catch (e) { await this.handle(e) }
  }

  async resend(): Promise<void> {
    try { await post('api/auth/resend', {}, this.stored.session) } catch (e) { await this.handle(e) }
  }

  async signOut(): Promise<void> {
    if (this.stored.session) await post('api/auth/signout', {}, this.stored.session).catch(() => {})
    await this.update({ session: undefined, account: undefined, token: undefined })
  }

  async startTrial(): Promise<void> {
    try {
      const issued = await post<Issued>('api/app/trial', { deviceId: await deviceID() }, this.stored.session)
      await this.update({ key: undefined })
      await this.accept(issued)
    } catch (e) { await this.handle(e) }
  }

  async activate(key: string): Promise<void> {
    try {
      const issued = await post<Issued>('api/app/activate', { key, deviceId: await deviceID(), deviceName: hostname() }, this.stored.session)
      await this.update({ key })
      await this.accept(issued)
    } catch (e) { await this.handle(e) }
  }

  async deactivate(): Promise<void> {
    const { key, session } = this.stored
    if (!key || !session) return
    try {
      await post('api/app/deactivate', { key, deviceId: await deviceID() }, session)
      await this.update({ key: undefined, token: undefined })
    } catch (e) { await this.handle(e) }
  }

  /** Checks the account and license with the server. Offline, the stored token keeps working until it expires. */
  async refresh(): Promise<void> {
    const { session } = this.stored
    if (!session) return
    try {
      const { account } = await post<{ account: Account }>('api/auth/me', {}, session)
      this.offline = false
      await this.update({ account })
      if (account.verified) await this.refreshLicense()
    } catch (e) {
      if (e instanceof LicenseError && e.status === 401) await this.update({ session: undefined, account: undefined, token: undefined })
      else if (e instanceof LicenseError && e.status === 0) {
        this.offline = true
        await this.emit()
      }
    }
  }

  /** "Try Again": checks now, and says so if the server still can't be reached. */
  async retry(): Promise<void> {
    await this.refresh()
    if (this.offline) throw new LicenseError(0, 'offline', 'Couldn’t reach the Auvren server. Check your internet connection and try again.')
  }

  private async refreshLicense(): Promise<void> {
    const { session, key, token } = this.stored
    if (!session) return
    try {
      if (key) await this.accept(await post<Issued>('api/app/validate', { key, deviceId: await deviceID() }, session))
      else if (verifyToken(token, this.key)?.plan === 'trial') await this.accept(await post<Issued>('api/app/trial', { deviceId: await deviceID() }, session))
      else await this.emit()
    } catch (e) {
      if (e instanceof LicenseError && (e.status === 403 || e.status === 409)) {
        // The server says no: trial over, subscription ended, key moved to another email…
        this.reason = e.message
        const dropKey = e.code === 'not_activated' || e.code === 'email_mismatch'
        await this.update({ token: undefined, ...(dropKey ? { key: undefined } : {}) })
      } else if (e instanceof LicenseError && e.status === 401) {
        await this.update({ session: undefined, account: undefined, token: undefined })
      } else if (e instanceof LicenseError && e.status === 0) {
        this.offline = true
        await this.emit()
      }
      // Offline: the stored token stays in charge.
    }
  }
}
