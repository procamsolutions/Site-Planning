// The satellite map with stand-in services: no key is real and nothing leaves the machine.
import { expect, test } from '@playwright/test'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { answerSave, discardAndClose, FOUND, launch, menu, requests, root, temporary } from './helpers'

test('free imagery without a key, address search, and the labels switch', async () => {
  const { app, page, errors } = await launch()
  const sidebar = page.getByRole('navigation', { name: 'Project' })
  await sidebar.getByRole('radio', { name: 'Satellite' }).click()

  const search = page.getByLabel('Search address')
  await search.fill('somewhere unknown')
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await expect(page.getByText('No match. Enter a US street address')).toBeVisible()
  await search.fill('1 Liberty Island')
  await search.press('Enter')

  const urls = async () => (await requests(app)).map((r) => r.url)
  await expect.poll(async () => (await urls()).some((u) => u.includes('USGSNAIPPlus'))).toBe(true)
  await expect.poll(async () => (await urls()).some((u) => u.includes('TIGERweb'))).toBe(true)
  await expect(page.locator('[data-layer=detail]').first()).toBeAttached()
  await expect(page.locator('[data-layer=labels]').first()).toBeAttached()
  await expect(page.getByText('Roads: US Census Bureau')).toBeVisible()
  // Only the services named in the README, and no key anywhere.
  for (const request of await requests(app)) {
    expect(request.url).toMatch(/^https:\/\/(basemap\.nationalmap\.gov|imagery\.nationalmap\.gov|tigerweb\.geo\.census\.gov|geocoding\.geo\.census\.gov)\//)
    expect(request.authorization).toBeUndefined()
  }

  await page.getByRole('radiogroup', { name: 'Map Style' }).getByRole('radio', { name: 'Satellite' }).click()
  await expect(page.locator('[data-layer=labels]')).toHaveCount(0)
  await expect(page.getByText('Roads: US Census Bureau')).toHaveCount(0)

  const folder = temporary()
  await page.getByRole('radio', { name: 'Add Camera' }).click()
  const box = (await page.locator('[data-testid=plan]').boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  const pdf = join(folder, 'report.pdf')
  await menu(app, 'export')
  const dialog = page.locator('dialog.export', { hasText: 'Export Installation Package' })
  await answerSave(app, pdf)
  await dialog.getByRole('button', { name: 'Export PDF…' }).click()
  await expect(dialog.getByRole('status')).toContainText('Saved report.pdf')
  expect(statSync(pdf).size).toBeGreaterThan(20_000)
  expect(errors).toEqual([])
  await discardAndClose(app)
})

test('satellite imagery with the user’s key, place, save and report', async () => {
  const folder = temporary()
  const { app, page, errors } = await launch()
  const sidebar = page.getByRole('navigation', { name: 'Project' })
  expect(await requests(app)).toEqual([]) // Nothing is fetched outside the satellite view.

  await sidebar.getByRole('radio', { name: 'Satellite' }).click()
  await page.getByRole('button', { name: 'Imagery Key…' }).click()
  await page.getByLabel('API Key').fill('fixture-key-not-real')
  await page.getByRole('button', { name: 'Save Key' }).click()
  await sidebar.getByRole('radio', { name: 'Satellite' }).click()
  await page.getByLabel('Search address').fill(`${FOUND.latitude}, ${FOUND.longitude}`)
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await expect(page.getByTestId('tile').first()).toBeAttached()
  // The picture comes from the imagery service, the road names from the labels service.
  await expect.poll(async () => (await requests(app)).some((r) => r.url.startsWith(
    'https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/'))).toBe(true)
  await expect.poll(async () => (await requests(app)).some((r) =>
    r.url.includes('/arcgis/imagery/labels/static/tile/') && r.authorization === 'Bearer fixture-key-not-real')).toBe(true)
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
