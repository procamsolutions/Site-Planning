// Never losing work and never getting stuck: a crashed window, a drawing failure, the log.
import { test, expect, type ElectronApplication } from '@playwright/test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { discardAndClose, launch, temporary } from './helpers'

const recoveries = (userData: string) => { try { return readdirSync(join(userData, 'recovery')) } catch { return [] } }
const answer = (app: ElectronApplication, response: number) =>
  app.evaluate(({ dialog }, choice) => { dialog.showMessageBox = (async () => ({ response: choice, checkboxChecked: false })) as never }, response)
const crashPage = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer() })

test('a crashed window closes without losing unsaved work', async () => {
  const userData = temporary()
  const { app, page } = await launch([], userData)
  await page.getByRole('navigation', { name: 'Project' }).getByRole('radio', { name: 'Satellite' }).click()
  await expect.poll(() => recoveries(userData).length, { timeout: 10_000 }).toBe(1)

  await answer(app, 1) // Close Window
  const closed = app.evaluate(({ BrowserWindow }) => new Promise<void>((done) => BrowserWindow.getAllWindows()[0].once('closed', () => done())))
  await crashPage(app)
  await closed
  // The copy stays, to be offered next time.
  expect(recoveries(userData)).toHaveLength(1)
  expect(readFileSync(join(userData, 'logs', 'auvren.log'), 'utf8')).toMatch(/Window page ended/)
  await app.close().catch(() => {})
})

test('a crashed window reloads with its unsaved work', async () => {
  const userData = temporary()
  const { app, page } = await launch([], userData)
  await page.getByRole('navigation', { name: 'Project' }).getByRole('radio', { name: 'Satellite' }).click()
  await expect.poll(() => recoveries(userData).length, { timeout: 10_000 }).toBe(1)

  await answer(app, 0) // Reload Window
  await crashPage(app)
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isCrashed()), { timeout: 10_000 }).toBe(false)
  // The test's handle on the old page died with it, so ask the reloaded page directly.
  const satelliteChecked = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
    `[...document.querySelectorAll('nav[aria-label="Project"] [role=radio]')].some((r) => r.getAttribute('aria-label') === 'Satellite' && r.getAttribute('aria-checked') === 'true')`))
  await expect.poll(satelliteChecked, { timeout: 15_000 }).toBe(true)
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())).toMatch(/^\*Untitled/)
  await discardAndClose(app)
})

test('a drawing failure shows a way back, and reloading keeps the project', async () => {
  const userData = temporary()
  const { app, page } = await launch([], userData)
  await page.getByRole('navigation', { name: 'Project' }).getByRole('radio', { name: 'Satellite' }).click()
  await page.evaluate(() => window.dispatchEvent(new Event('auvren:test-render-failure')))
  const crash = page.getByRole('alertdialog', { name: 'Something went wrong' })
  await expect(crash).toBeVisible()
  await expect.poll(() => readFileSync(join(userData, 'logs', 'auvren.log'), 'utf8')).toMatch(/Render failed: Test failure/)

  await crash.getByRole('button', { name: 'Reload Window' }).click()
  await expect(page.getByRole('navigation', { name: 'Project' }).getByRole('radio', { name: 'Satellite' })).toBeChecked({ timeout: 15_000 })
  await discardAndClose(app)
})

test('Help lists the log and diagnostics without project details', async () => {
  const { app, page } = await launch()
  await page.getByRole('navigation', { name: 'Project' }).getByRole('radio', { name: 'Satellite' }).click()
  const text = await app.evaluate(({ Menu, clipboard, BrowserWindow }) => {
    const help = Menu.getApplicationMenu()!.items.find((i) => i.label === '&Help')!
    help.submenu!.items.find((i) => i.label === 'Copy Diagnostics')!.click({}, BrowserWindow.getAllWindows()[0], undefined as never)
    return clipboard.readText()
  })
  expect(text).toMatch(/^Auvren \d/)
  expect(text).toMatch(/Recent log:/)
  expect(text).not.toMatch(/password|camplan/i)
  await discardAndClose(app)
})
