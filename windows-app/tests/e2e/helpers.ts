import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const root = join(import.meta.dirname, '../..')
export const temporary = () => mkdtempSync(join(tmpdir(), 'site-planning-e2e-'))

export async function launch(files: string[] = []): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  // Build machines have no graphics card, so let them draw the 3D view in software.
  const software = process.env.CI ? ['--enable-unsafe-swiftshader'] : []
  const app = await electron.launch({ args: [...software, root, `--user-data-dir=${temporary()}`, ...files], cwd: root })
  const page = await app.firstWindow()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
  await expect(page.getByRole('navigation', { name: 'Project' })).toBeVisible()
  return { app, page, errors }
}

/** Native dialogs can't be clicked by a test, so their answers are supplied. */
export const answerOpen = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as never }, path)
export const answerSave = (app: ElectronApplication, path: string) =>
  app.evaluate(({ dialog }, file) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath: file })) as never }, path)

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
