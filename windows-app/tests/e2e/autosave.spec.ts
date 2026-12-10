// Saving without being asked, noticing outside changes, and getting work back after a crash.
import { test, expect, type ElectronApplication } from '@playwright/test'
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { discardAndClose, launch, root, temporary } from './helpers'

const fixture = join(root, 'tests/compat/fixtures/apple-full.camplan')

function project() {
  const path = join(temporary(), 'Site.camplan')
  copyFileSync(fixture, path)
  return { path, original: readFileSync(path, 'utf8') }
}
const windows = (app: ElectronApplication) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)

test('a project with a file is saved as you work and when it closes', async () => {
  const { path, original } = project()
  const { app, page, errors } = await launch([path])
  await page.getByLabel('Floor Name').fill('Autosaved Floor')
  await expect.poll(() => readFileSync(path, 'utf8'), { timeout: 10_000 }).toContain('Autosaved Floor')
  await page.getByLabel('Floor Name').fill('Second Name')
  await expect.poll(() => readFileSync(path, 'utf8'), { timeout: 10_000 }).toContain('Second Name')
  // The backup keeps the version from before this session, not the previous autosave.
  expect(readFileSync(`${path}.bak`, 'utf8')).toBe(original)

  await page.getByLabel('Floor Name').fill('Saved On Close')
  const closed = page.waitForEvent('close')
  await app.evaluate(({ BrowserWindow, dialog }) => {
    dialog.showMessageBox = (async () => { throw new Error('Closing shouldn’t ask') }) as never
    BrowserWindow.getAllWindows()[0].close()
  })
  await closed
  expect(readFileSync(path, 'utf8')).toContain('Saved On Close')
  expect(errors).toEqual([])
  await app.close()
})

test('a file changed by another program is not saved over', async () => {
  const { path, original } = project()
  const { app, page } = await launch([path])
  await expect(page.locator('[data-testid=plan]')).toBeVisible()
  const theirs = `${original}\n`
  writeFileSync(path, theirs)
  await page.getByLabel('Floor Name').fill('My Change')
  await expect(page.getByRole('alertdialog')).toContainText('changed by another program', { timeout: 10_000 })
  expect(readFileSync(path, 'utf8')).toBe(theirs)
  await discardAndClose(app)
})

test('unsaved work is offered back after the app is killed', async () => {
  const userData = temporary()
  const recovery = () => { try { return readdirSync(join(userData, 'recovery')) } catch { return [] } }
  const first = await launch([], userData)
  const sidebar = first.page.getByRole('navigation', { name: 'Project' })
  await sidebar.getByRole('radio', { name: 'Satellite' }).click()
  await expect.poll(() => recovery().length, { timeout: 10_000 }).toBe(1)
  const exited = new Promise((resolve) => first.app.process().once('exit', resolve))
  first.app.process().kill('SIGKILL')
  await exited

  // The question is asked during startup, so its answer has to be in place first.
  const answer = join(temporary(), 'restore.cjs')
  writeFileSync(answer, `require('electron').dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false })`)
  const second = await launch([], userData, ['-r', answer])
  const restored = second.page
  expect(await windows(second.app)).toBe(1)
  await expect(restored.getByRole('navigation', { name: 'Project' }).getByRole('radio', { name: 'Satellite' })).toBeChecked()
  expect(await second.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())).toMatch(/^\*Untitled/)

  await second.app.evaluate(({ dialog, BrowserWindow }) => {
    dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as never // Don't Save.
    BrowserWindow.getAllWindows()[0].close()
  })
  await expect.poll(() => recovery().length).toBe(0)
  await second.app.close().catch(() => {})
})
