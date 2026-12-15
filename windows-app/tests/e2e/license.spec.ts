// The license screens against the real licensing server (website/), run locally with a fresh key
// pair and an in-memory database: sign up, verify the email, start the free week, the warning
// before it ends, and read-only mode after it (projects still open, but can't be changed).
// Expiry is reached by moving the app's license clock forward (development builds only).
import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { root, temporary } from './helpers'

const website = join(root, '../website')
const DAY = 86400
const port = 5400 + Math.floor(Math.random() * 400)
const SITE = `http://localhost:${port}`
const keys = generateKeyPairSync('ed25519')
const publicKey = (keys.publicKey.export({ format: 'der', type: 'spki' }) as Buffer).subarray(-32).toString('base64')
let server: ChildProcess | null = null
let output = ''

async function startServer(): Promise<void> {
  server = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['vite', '--port', String(port), '--strictPort', '--bypass-lock'], {
    cwd: website, shell: process.platform === 'win32',
    env: {
      ...process.env, NODE_ENV: 'development', SITE_URL: SITE, IP_HASH_SALT: 'e2e-salt-0123456789',
      LICENSE_SIGNING_KEY: (keys.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer).toString('base64'),
      LICENSE_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
      RESEND_API_KEY: '', MAIL_FROM: '', DATABASE_URL: '', AUVREN_DEV_SEED: '',
    },
  })
  server.stdout!.on('data', (d) => { output += String(d) })
  server.stderr!.on('data', (d) => { output += String(d) })
  await expect.poll(async () => {
    try {
      return (await fetch(`${SITE}/api/auth/me`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status
    } catch {
      return 0
    }
  }, { timeout: 60_000 }).toBeGreaterThan(0) // Any answer (it refuses a request with no origin) means it's up.
}

function stopServer(): void {
  if (!server) return
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(server.pid), '/t', '/f'])
  else server.kill()
  server = null
}

/** The newest 6-digit code the server "emailed" (printed) to `email`. */
const codeFor = (email: string) => {
  const sent = output.split('[dev mail] to ').filter((m) => m.startsWith(email)).at(-1) ?? ''
  return /\b(\d{6})\b/.exec(sent)?.[1]
}

async function open(userData: string, daysAhead = 0, files: string[] = []): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    // A stand-in keychain on macOS, so no password prompt appears; Windows uses DPAPI as usual.
    args: [root, `--user-data-dir=${userData}`, '--use-mock-keychain', ...files],
    cwd: root,
    env: {
      ...process.env, AUVREN_E2E_UNLOCKED: '', AUVREN_SERVER: SITE, AUVREN_PUBLIC_KEY: publicKey,
      AUVREN_TEST_CLOCK_OFFSET: String(daysAhead * DAY),
    },
  })
  return { app, page: await app.firstWindow() }
}

test.describe.configure({ mode: 'serial' })
test.beforeAll(async () => { test.setTimeout(120_000); await startServer() })
test.afterAll(() => stopServer())

const userData = temporary()
const email = `tech-${Date.now()}@example.com`

test('a new person signs up, verifies their email and starts the free week', async () => {
  const { app, page } = await open(userData)
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible()
  await page.getByLabel('Your name').fill('Test Technician')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill('correct horse battery')
  await page.getByRole('button', { name: 'Create Account' }).click()
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible()
  await expect.poll(() => codeFor(email), { timeout: 15_000 }).toMatch(/^\d{6}$/)
  await page.getByLabel('Code').fill(codeFor(email)!)
  await page.getByRole('button', { name: 'Verify' }).click()
  await page.getByRole('button', { name: 'Start Free Week' }).click()
  await expect(page.getByRole('navigation', { name: 'Project' })).toBeVisible()
  await expect(page.locator('.license-banner')).toHaveCount(0)
  await app.close()
})

test('two days before the free week ends, a warning says so', async () => {
  const { app, page } = await open(userData, 5)
  await expect(page.getByRole('navigation', { name: 'Project' })).toBeVisible()
  await expect(page.locator('.license-banner')).toContainText('Your free week ends')
  await app.close()
})

test('after it ends, projects open read-only and can\'t be changed', async () => {
  stopServer() // Offline, so nothing can renew it.
  const project = join(temporary(), 'Site.camplan')
  copyFileSync(join(root, 'tests/compat/fixtures/apple-full.camplan'), project)
  const { app, page } = await open(userData, 8, [project])
  const banner = page.locator('.license-banner.read-only')
  await expect(banner).toContainText('Read-only')
  await expect(banner).toContainText('Connect to the internet')
  // The project is there to look at…
  await expect(page.locator('[data-kind=camera]').first()).toBeVisible()
  // …and to select (selecting changes nothing), but its fields can't be edited.
  await page.getByRole('navigation', { name: 'Project' }).getByText('Camera 1', { exact: true }).first().click()
  const height = page.getByRole('complementary', { name: 'Inspector' }).getByRole('textbox', { name: 'Mount Height' })
  await expect(height).not.toHaveValue('')
  await expect(height).toBeDisabled()
  // Nothing was changed, so nothing asks to be saved.
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())).not.toMatch(/^\*/)
  // Entering a key works from here, and a wrong one says why.
  await banner.getByRole('button', { name: 'Enter License Key…' }).click()
  await page.getByLabel('License key').fill('AUV-Y-AAAAA-BBBBB-CCCCC-DDDDD-EEEEE')
  await page.getByRole('button', { name: 'Activate' }).click()
  await expect(page.locator('.license-error')).toContainText(/reach|server/i)
  await app.close()
})
