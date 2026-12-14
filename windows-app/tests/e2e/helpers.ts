import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const root = join(import.meta.dirname, '../..')
export const temporary = () => mkdtempSync(join(tmpdir(), 'site-planning-e2e-'))

/** A match the stand-in address search returns for anything containing "Liberty". */
export const FOUND = { label: 'LIBERTY ISLAND, NEW YORK, NY, 10004', latitude: 40.6892, longitude: -74.0445 }

/** Replaces the online services and the OS key store, recording what would have been requested. */
const standIn = (app: ElectronApplication) => app.evaluate(({ net, safeStorage }, { tile, found }) => {
  const requests: { url: string; authorization?: string }[] = []
  Object.assign(globalThis, { requests })
  const original = net.fetch.bind(net)
  net.fetch = (async (url: string, options?: { headers?: Record<string, string> }) => {
    if (!String(url).startsWith('https://')) return original(url as string, options as never)
    requests.push({ url: String(url), authorization: options?.headers?.Authorization })
    if (String(url).includes('/geocoder/')) {
      const matches = String(url).includes('Liberty')
        ? [{ matchedAddress: found.label, coordinates: { x: found.longitude, y: found.latitude } }] : []
      return new Response(JSON.stringify({ result: { addressMatches: matches } }), { headers: { 'content-type': 'application/json' } })
    }
    return new Response(Buffer.from(tile, 'base64'), { headers: { 'content-type': 'image/png' } })
  }) as never
  safeStorage.isEncryptionAvailable = () => true
  safeStorage.encryptString = (text) => Buffer.from(text).reverse()
}, { tile: readFileSync(join(root, 'tests/compat/fixtures/images/plan.png')).toString('base64'), found: FOUND })

export const requests = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { requests: { url: string; authorization?: string }[] }).requests)

export async function launch(files: string[] = [], userData = temporary(), before: string[] = []): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  // Build machines have no graphics card, so let them draw the 3D view in software.
  const software = process.env.CI ? ['--enable-unsafe-swiftshader'] : []
  // No test reaches the internet: names don't resolve, and the services are stood in for.
  const offline = '--host-resolver-rules=MAP * ~NOTFOUND'
  const app = await electron.launch({
    args: [...software, ...before, root, offline, `--user-data-dir=${userData}`], cwd: root,
    env: { ...process.env, AUVREN_E2E_UNLOCKED: "1" },
  })
  const page = await app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await expect(page.getByRole('navigation', { name: 'Project' })).toBeVisible()
  await standIn(app)
  for (const file of files) {
    await app.evaluate(({ app: electronApp }, path) => { electronApp.emit('open-file', { preventDefault() {} }, path) }, file)
  }
  return { app, page, errors }
}

/** Native dialogs can't be clicked by a test, so their answers are supplied. */
export const answerOpen = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as never }, path)
export const answerSave = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as never }, path)

/** Closes the app, unsaved work and all, where closing would otherwise stop to ask. */
export async function discardAndClose(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.removeAllListeners('close')
  })
  await app.close()
}

/** Kills the app as a crash or power cut would, and waits until it can be started again. */
export async function crash(app: ElectronApplication, userData: string): Promise<void> {
  const child = app.process()
  const exited = new Promise((resolve) => child.once('exit', resolve))
  // On Windows the helper processes outlive the main one for a moment, still holding its lock.
  if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'])
  else child.kill('SIGKILL')
  await exited
  await expect.poll(() => {
    try {
      rmSync(join(userData, 'lockfile'), { force: true })
      return true
    } catch {
      return false
    }
  }).toBe(true)
}

export const menu = (app: ElectronApplication, id: string) =>
  app.evaluate(({ Menu, BrowserWindow }, item) => {
    Menu.getApplicationMenu()!.getMenuItemById(item)!.click({}, BrowserWindow.getAllWindows()[0], undefined as never)
  }, id)

/** A point given in floor-plan image pixels, as a position on screen. */
export async function onPlan(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  const box = (await page.locator('[data-testid=plan] > image').boundingBox())!
  return { x: box.x + (x * box.width) / 800, y: box.y + (y * box.height) / 600 }
}

export async function clickPlan(page: Page, x: number, y: number): Promise<void> {
  const at = await onPlan(page, x, y)
  await page.mouse.click(at.x, at.y)
}
