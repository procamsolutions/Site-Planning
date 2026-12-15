// Unsaved changes, bad files, and what the window is allowed to do.
import { test, expect } from '@playwright/test'
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { answerSave, launch, menu, root, temporary } from './helpers'

const fixtures = join(root, 'tests/compat/fixtures')

test('the window is sandboxed and offline', async () => {
  const { app, page } = await launch()
  const reach = await page.evaluate(async () => ({
    node: typeof (window as any).require, process: typeof (window as any).process,
    api: Object.keys(window.api).sort(),
    license: Object.keys(window.api.license).sort(),
    fetch: await fetch('https://example.com/').then(() => 'reached', () => 'blocked'),
    popup: window.open('https://example.com/') === null,
  }))
  expect(reach).toMatchObject({ node: 'undefined', process: 'undefined', fetch: 'blocked', popup: true })
  expect(reach.api).toEqual([
    'autosave', 'copyText', 'exportCSV', 'exportPDF', 'exportPortMapCSV', 'exportPortMapPDF', 'initialDocument', 'license', 'mapStatus',
    'onLoad', 'onMenu', 'pickFloorPlan', 'pickPhotos', 'pickPortMap', 'reloadWindow', 'reportError', 'save', 'searchAddress', 'setDirty',
    'setMapKey', 'showLastExport'])
  await app.close()
})

test('with autosave off, closing with unsaved changes asks first', async () => {
  const out = temporary()
  const project = join(out, 'Site.camplan')
  copyFileSync(join(fixtures, 'apple-full.camplan'), project)
  const original = readFileSync(project, 'utf8')
  const { app, page } = await launch([project])
  await expect(page.locator('[data-testid=plan]')).toBeVisible()
  await menu(app, 'autosave') // Off.
  await page.getByLabel('Floor Name').fill('Renamed Floor')

  const answer = (response: number) => app.evaluate(({ dialog }, r) => {
    dialog.showMessageBox = (async () => ({ response: r, checkboxChecked: false })) as never
  }, response)
  const close = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  const count = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)

  await answer(2) // Cancel
  await close()
  await page.waitForTimeout(300)
  expect(await count()).toBe(1)
  expect(readFileSync(project, 'utf8')).toBe(original)

  await answer(0) // Save, then close
  const closed = page.waitForEvent('close')
  await close()
  await closed // Only this window: on a Mac the app itself stays running.
  expect(readFileSync(project, 'utf8')).toContain('Renamed Floor')
  expect(readFileSync(`${project}.bak`, 'utf8')).toBe(original)
  await app.close()
})

test('a damaged or newer file is refused and left alone', async () => {
  const out = temporary()
  const damaged = join(out, 'damaged.camplan')
  writeFileSync(damaged, '{"formatVersion":2,"savedAt":"2026-01-01T00:00:00Z","project":{}}')
  const { app, page } = await launch()
  await app.evaluate(({ dialog }) => {
    ;(globalThis as any).errorsShown = []
    dialog.showErrorBox = (title, content) => (globalThis as any).errorsShown.push(`${title} ${content}`)
  })
  await app.evaluate(({ app: electron }, path) => { electron.emit('open-file', { preventDefault() {} }, path) }, damaged)
  await expect.poll(() => app.evaluate(() => (globalThis as any).errorsShown.length)).toBe(1)
  expect(await app.evaluate(() => (globalThis as any).errorsShown[0])).toContain('newer version')
  const another = join(out, 'new.camplan')
  await answerSave(app, another)
  await menu(app, 'save')
  await expect.poll(() => existsSync(another)).toBe(true)
  expect(readFileSync(damaged, 'utf8')).toContain('"formatVersion":2')
  await expect(page.locator('.status')).toContainText('0 cameras')
  await app.close()
})

test('a project from the Mac opens with its floors, doors and satellite data, and saves unchanged', async () => {
  const out = temporary()
  for (const name of ['apple-full', 'apple-satellite', 'apple-pdf-plan']) {
    const source = join(fixtures, `${name}.camplan`)
    const copy = join(out, `${name}.camplan`)
    copyFileSync(source, copy)
    const { app, page, errors } = await launch([copy])
    await expect(page.locator('[data-testid=plan]')).toBeVisible()
    await page.screenshot({ path: join(root, 'test-results/screenshots', `${name}.png`) })
    const saved = join(out, `${name}-saved.camplan`)
    await answerSave(app, saved)
    await menu(app, 'saveAs')
    await expect.poll(() => existsSync(saved)).toBe(true)
    expect(JSON.parse(readFileSync(saved, 'utf8')).project).toEqual(JSON.parse(readFileSync(source, 'utf8')).project)
    expect(errors).toEqual([])
    await app.close()
  }
})

test('the window follows the system light or dark setting', async () => {
  const { app, page } = await launch()
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await page.emulateMedia({ colorScheme: 'dark' })
  expect(await background()).toBe('rgb(30, 30, 30)')
  await page.emulateMedia({ colorScheme: 'light' })
  expect(await background()).toBe('rgb(245, 245, 247)')
  await app.close()
})
