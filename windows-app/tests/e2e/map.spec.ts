// The satellite map with a stand-in imagery service: no key is real and nothing leaves the machine.
import { expect, test, type ElectronApplication } from '@playwright/test'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { answerSave, launch, menu, root, temporary } from './helpers'

/** Replaces the network and the OS key store, recording what would have been requested. */
const standIn = (app: ElectronApplication) => app.evaluate(({ net, safeStorage }, tile) => {
  const requests: { url: string; authorization?: string }[] = []
  Object.assign(globalThis, { requests })
  const original = net.fetch.bind(net)
  net.fetch = (async (url: string, options?: { headers?: Record<string, string> }) => {
    if (!String(url).startsWith('https://')) return original(url as string, options as never)
    requests.push({ url: String(url), authorization: options?.headers?.Authorization })
    return new Response(Buffer.from(tile, 'base64'), { headers: { 'content-type': 'image/png' } })
  }) as never
  safeStorage.isEncryptionAvailable = () => true
  safeStorage.encryptString = (text) => Buffer.from(text).reverse()
}, readFileSync(join(root, 'tests/compat/fixtures/images/plan.png')).toString('base64'))

const requests = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { requests: { url: string; authorization?: string }[] }).requests)

test('satellite imagery with the user’s key, place, save and report', async () => {
  const folder = temporary()
  const { app, page, errors } = await launch()
  await standIn(app)
  const sidebar = page.getByRole('navigation', { name: 'Project' })

  await sidebar.getByRole('radio', { name: 'Satellite' }).click()
  await expect(page.getByText('needs your own ArcGIS API key')).toBeVisible()
  await page.getByLabel('Go to coordinates').fill('40.6892, -74.0445')
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  expect(await requests(app)).toEqual([]) // Nothing is fetched without a key.

  await page.getByRole('button', { name: 'Imagery Key…' }).click()
  await page.getByLabel('API Key').fill('fixture-key-not-real')
  await page.getByRole('button', { name: 'Save Key' }).click()
  await expect(page.getByTestId('tile').first()).toBeAttached()
  await expect.poll(async () => (await requests(app)).length).toBeGreaterThan(0)
  for (const request of await requests(app)) {
    expect(request.url).toMatch(/^https:\/\/static-map-tiles-api\.arcgis\.com\/.+\/tile\/\d+\/\d+\/\d+$/)
    expect(request.authorization).toBe('Bearer fixture-key-not-real')
  }
  await expect(page.getByText('Powered by Esri')).toBeVisible()

  // Placing works with the map unlocked: picking a tool leaves it unlocked and the click places
  // a camera at true scale.
  await page.getByRole('radio', { name: 'Add Camera' }).click()
  await expect(page.getByRole('button', { name: 'Lock Map & Calibrate' })).toBeVisible()
  const box = (await page.locator('[data-testid=plan]').boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(sidebar.locator('button.item', { hasText: 'Camera 1' })).toBeVisible()
  await page.screenshot({ path: join(root, 'test-results/screenshots/satellite.png') })

  const project = join(folder, 'map.camplan')
  await answerSave(app, project)
  await menu(app, 'save')
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())).toMatch(/^map - /)
  const text = readFileSync(project, 'utf8')
  expect(text).not.toContain('fixture-key-not-real')
  const saved = JSON.parse(text).project
  expect(saved.canvasMode).toBe('map')
  expect(saved.mapOrigin.latitude).toBeCloseTo(40.6892, 4)
  expect(saved.mapRegion).toBeUndefined() // Saved only by locking the map, as on the Mac.
  expect(Math.hypot(...(saved.cameras[0].position as [number, number]))).toBeLessThan(2)

  const pdf = join(folder, 'report.pdf')
  await menu(app, 'export')
  const dialog = page.locator('dialog.export', { hasText: 'Export Installation Package' })
  await expect(dialog.getByText('Satellite', { exact: true })).toBeVisible()
  await answerSave(app, pdf)
  await dialog.getByRole('button', { name: 'Export PDF…' }).click()
  await expect(dialog.getByRole('status')).toContainText('Saved report.pdf')
  expect(statSync(pdf).size).toBeGreaterThan(20_000)

  // Esc closes the report dialog, even after exporting has taken focus away from it. Delete,
  // pressed behind the dialog, leaves the selected camera alone.
  await page.keyboard.press('Delete')
  await expect(sidebar.locator('button.item', { hasText: 'Camera 1' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.getByRole('radio', { name: '3D Blueprint' }).click()
  const view = page.getByRole('region', { name: '3D blueprint view' })
  await expect(view.locator('.stage canvas')).toHaveAttribute('data-drawn', /\d+/)
  await expect(view.getByText('No satellite picture under the grid')).toHaveCount(0)
  await page.screenshot({ path: join(root, 'test-results/screenshots/satellite-3d.png') })

  expect(errors).toEqual([])
  await app.close()
})
