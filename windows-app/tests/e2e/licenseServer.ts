// The website's licensing server (website/), run locally for tests with a throwaway key pair and an
// in-memory database. Codes it would email are printed, and read back by `codeFor`.
//
// A packaged app has its public key built in, so the CI job that builds one makes the key pair
// first and passes it here: AUVREN_TEST_SIGNING_KEY (PKCS#8, base64) and AUVREN_TEST_SERVER_PORT.
import { expect } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto'
import { join } from 'node:path'
import { root } from './helpers'

const website = join(root, '../website')

function keyPair(): { privateKey: KeyObject; publicKey: KeyObject } {
  const given = process.env.AUVREN_TEST_SIGNING_KEY
  if (!given) return generateKeyPairSync('ed25519')
  const privateKey = createPrivateKey({ key: Buffer.from(given, 'base64'), format: 'der', type: 'pkcs8' })
  return { privateKey, publicKey: createPublicKey(privateKey) }
}

export class LicenseServer {
  readonly port = Number(process.env.AUVREN_TEST_SERVER_PORT) || 5400 + Math.floor(Math.random() * 400)
  readonly url = `http://localhost:${this.port}`
  private keys = keyPair()
  /** The public key the app must trust, base64 of the raw 32 bytes. */
  readonly publicKey = (this.keys.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64')
  private process: ChildProcess | null = null
  private output = ''

  async start(): Promise<void> {
    this.process = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['vite', '--port', String(this.port), '--strictPort', '--bypass-lock'], {
      cwd: website, shell: process.platform === 'win32',
      env: {
        ...process.env, NODE_ENV: 'development', SITE_URL: this.url, IP_HASH_SALT: 'e2e-salt-0123456789',
        LICENSE_SIGNING_KEY: (this.keys.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64'),
        LICENSE_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
        RESEND_API_KEY: '', MAIL_FROM: '', DATABASE_URL: '', AUVREN_DEV_SEED: '',
      },
    })
    this.process.stdout!.on('data', (d) => { this.output += String(d) })
    this.process.stderr!.on('data', (d) => { this.output += String(d) })
    await expect.poll(async () => {
      try {
        return (await fetch(`${this.url}/api/auth/me`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status
      } catch {
        return 0
      }
    }, { timeout: 60_000 }).toBeGreaterThan(0) // Any answer (it refuses a request with no origin) means it's up.
  }

  stop(): void {
    if (!this.process) return
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(this.process.pid), '/t', '/f'])
    else this.process.kill()
    this.process = null
  }

  /** The newest 6-digit code the server "emailed" (printed) to `email`. */
  codeFor(email: string): string | undefined {
    const sent = this.output.split('[dev mail] to ').filter((m) => m.startsWith(email)).at(-1) ?? ''
    return /\b(\d{6})\b/.exec(sent)?.[1]
  }
}
