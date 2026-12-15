// The installed app (from the installer, as a customer gets it), not the development build: the
// built-in license key and server address, the archive, the unpacked HEIC decoder, notices.
// Runs only on the Windows build machine, which builds the installer with a throwaway key pair
// and points AUVREN_PACKAGED_EXE at the installed Auvren.exe.
import { test, expect, _electron as electron } from '@playwright/test'
import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { root, temporary } from './helpers'
import { LicenseServer } from './licenseServer'

const exe = process.env.AUVREN_PACKAGED_EXE
test.skip(!exe, 'Only on the Windows build machine, against the installed app (AUVREN_PACKAGED_EXE)')

const server = new LicenseServer()
test.beforeAll(async () => { test.setTimeout(120_000); await server.start() })
test.afterAll(() => server.stop())

test('the installed app signs up, unlocks with its built-in key, and opens a project', async () => {
  test.setTimeout(180_000)
  const userData = temporary()
  const project = join(temporary(), 'Installed.camplan')
  copyFileSync(join(root, 'tests/compat/fixtures/apple-full.camplan'), project)
  const app = await electron.launch({ executablePath: exe!, args: [`--user-data-dir=${userData}`, project] })
  const page = await app.firstWindow()
  expect(await app.evaluate(({ app: electronApp }) => electronApp.isPackaged)).toBe(true)

  const email = `installed-${Date.now()}@example.com`
  await page.getByLabel('Your name').fill('Installed Test')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill('correct horse battery')
  await page.getByRole('button', { name: 'Create Account' }).click()
  await expect.poll(() => server.codeFor(email), { timeout: 20_000 }).toMatch(/^\d{6}$/)
  await page.getByLabel('Code').fill(server.codeFor(email)!)
  await page.getByRole('button', { name: 'Verify' }).click()
  await page.getByRole('button', { name: 'Start Free Week' }).click()

  // Unlocked by a token the built-in key verified; the project given on the command line is open.
  await expect(page.locator('[data-kind=camera]').first()).toBeVisible({ timeout: 30_000 })
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())).toMatch(/^Installed - Auvren/)

  // The license is stored encrypted (Windows data protection), never as readable text.
  const stored = readFileSync(join(userData, 'license.bin'))
  expect(stored.toString('utf8')).not.toContain(email)

  // Third-party notices and the replaceable HEIC decoder are where Help and the LGPL expect them.
  const resources = join(dirname(exe!), 'resources')
  expect(existsSync(join(resources, 'licenses', 'THIRD-PARTY-NOTICES.txt'))).toBe(true)
  expect(existsSync(join(resources, 'app.asar.unpacked', 'out', 'renderer', 'assets'))).toBe(true)
  await app.close()
})
