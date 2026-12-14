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
import { readFile, writeFile } from 'node:fs/promises'
import { hostname, platform } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

/** The development server's key (`npm run keys:generate` in website/). */
const DEV_PUBLIC_KEY = 'uegmLi58RTbVScZT3oZpxx4DWRQEdmAAjMtBJS1LWU4='
/** The production server's key. Set before release (see the setup guide); while it's empty a
 *  packaged app can't be activated (it fails closed). */
const PRODUCTION_PUBLIC_KEY = ''

export const SERVER = app.isPackaged ? 'https://auvren.com' : (process.env.AUVREN_SERVER ?? 'http://localhost:5180')
const REFRESH_MS = 6 * 3600 * 1000

export interface Account { name: string; email: string; employeeID: string; verified: boolean }

/** What the renderer is told: never tokens or keys. */
export type LicenseState =
  | { phase: 'signedOut' }
  | { phase: 'verifying'; account: Account }
  | { phase: 'needsLicense'; account: Account; reason?: string }
  | { phase: 'licensed'; account: Account; plan: TokenPayload['plan']; expiresAt: number; hasKey: boolean }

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

interface Stored { session?: string; account?: Account; key?: string; token?: string; latestSeen?: number }

const storeFile = () => join(app.getPath('userData'), 'license.bin')

async function load(): Promise<Stored> {
  try {
    const data = await readFile(storeFile())
    const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(data) : data.toString('utf8')
    return JSON.parse(text) as Stored
  } catch {
    return {}
  }
}

async function save(stored: Stored): Promise<void> {
  const text = JSON.stringify(stored)
  await writeFile(storeFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : text, { mode: 0o600 })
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

export class LicenseManager {
  private stored: Stored = {}
  private reason: string | undefined
  private readonly key: KeyObject | null
  private listeners = new Set<(state: LicenseState) => void>()
  private timer: NodeJS.Timeout | null = null

  constructor(publicKey = app.isPackaged ? PRODUCTION_PUBLIC_KEY : DEV_PUBLIC_KEY, private now = () => Date.now() / 1000) {
    this.key = publicKey ? publicKeyFrom(publicKey) : null
  }

  async start(): Promise<void> {
    this.stored = await load()
    this.emit()
    if (!app.isPackaged && process.env.AUVREN_E2E_UNLOCKED === '1') return
    void this.refresh()
    this.timer = setInterval(() => void this.refresh(), REFRESH_MS)
  }

  stop(): void { if (this.timer) clearInterval(this.timer) }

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
        plan: 'trial', expiresAt: this.now() + 86400, hasKey: false }
    }
    const { account, session } = this.stored
    if (!session || !account) return { phase: 'signedOut' }
    if (!account.verified) return { phase: 'verifying', account }
    const token = await this.validToken()
    if (token) return { phase: 'licensed', account, plan: token.plan, expiresAt: token.exp, hasKey: !!this.stored.key }
    const clock = this.now() + CLOCK_TOLERANCE < (this.stored.latestSeen ?? 0)
      ? 'Your computer’s date and time look wrong. Set them correctly, then try again.' : undefined
    return { phase: 'needsLicense', account, ...(this.reason ?? clock ? { reason: this.reason ?? clock } : {}) }
  }

  /** The signed-in person, for project history. */
  get editor(): { name: string; employeeID: string } | null {
    const a = this.stored.account
    return a?.verified ? { name: a.name, employeeID: a.employeeID } : null
  }

  private async emit(): Promise<void> {
    const state = await this.state()
    for (const listener of this.listeners) listener(state)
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
    await this.update({ token: issued.token, latestSeen: Math.max(this.stored.latestSeen ?? 0, payload.iat) })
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
      await this.update({ account })
      if (account.verified) await this.refreshLicense()
    } catch (e) {
      if (e instanceof LicenseError && e.status === 401) await this.update({ session: undefined, account: undefined, token: undefined })
    }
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
      }
      // Offline: the stored token stays in charge.
    }
  }
}
