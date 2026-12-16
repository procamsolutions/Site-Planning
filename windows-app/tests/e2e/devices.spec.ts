// Office devices end to end: place one, edit it, wire it to a recorder, see it in 3D, switch
// units, save and reopen. Matches the Mac's Add Office Device tool.
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { answerOpen, answerSave, clickPlan, launch, menu, root, temporary } from './helpers'

test('office devices: place, edit, wire, 3D, units, save and reopen', async () => {
  const out = temporary()
  const project = join(out, 'Office.camplan')
  let { app, page, errors } = await launch()

  await answerOpen(app, join(root, 'tests/compat/fixtures/images/plan.png'))
  await page.getByRole('button', { name: 'Import Floor Plan…' }).first().click()
  await expect(page.locator('[data-testid=plan] > image')).toBeVisible()

  // Place a recorder and an IP phone.
  await page.getByRole('radio', { name: 'Add DVR/NVR' }).click()
  await clickPlan(page, 150, 400)
  await page.getByRole('radio', { name: 'Add Office Device' }).click()
  await page.getByLabel('Device Type').selectOption('ipPhone')
  await clickPlan(page, 500, 300)
  await expect(page.locator('.status')).toContainText('1 devices')
  await expect(page.locator('[data-testid=plan] g[data-kind=device]')).toHaveCount(1)

  // Edit it in the inspector; the sidebar lists it.
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  await expect(inspector.getByRole('button', { name: 'Delete Device' })).toBeVisible()
  await inspector.getByLabel('Name').fill('Reception Phone')
  await inspector.getByLabel('IP Address').fill('192.0.2.50')
  await expect(page.getByRole('navigation', { name: 'Project' })).toContainText('Reception Phone')
  // Mount height shows in feet by default: 0.75 m is 2.46 ft.
  await expect(inspector.getByLabel('Mount Height')).toHaveValue('2.46')

  // Wire it: from the device to the recorder.
  await page.getByRole('radio', { name: 'Route Cable' }).click()
  const press = async (kind: 'device' | 'recorder') => {
    const box = (await page.locator(`[data-testid=plan] g[data-kind=${kind}] > rect`).first().boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  await press('device')
  await clickPlan(page, 500, 400)
  await press('recorder')
  await expect(page.locator('[data-testid=plan] g[data-kind=cable]')).toHaveCount(1)
  await expect(inspector).toContainText('Reception Phone')

  // Meters instead of feet.
  await page.getByRole('button', { name: 'Display' }).click()
  await page.getByLabel('Units').selectOption('meters')
  await expect(page.locator('.status')).toContainText(' m ')
  await page.getByRole('button', { name: 'Display' }).click()

  // The 3D view draws it (a screenshot is kept for a visual check).
  await page.getByRole('radio', { name: 'Select' }).click()
  await page.getByRole('radio', { name: '3D Blueprint' }).click()
  await expect(page.locator('canvas').first()).toBeVisible()
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(root, 'test-results/screenshots/devices-3d.png') })
  await page.getByRole('radio', { name: '2D Plan' }).click()

  // Save, reopen, and the device, its cable and its fields are all there.
  await answerSave(app, project)
  await menu(app, 'save')
  await expect.poll(() => { try { return readFileSync(project, 'utf8').length } catch { return 0 } }).toBeGreaterThan(0)
  const saved = JSON.parse(readFileSync(project, 'utf8')).project
  expect(saved.devices).toHaveLength(1)
  expect(saved.devices[0]).toMatchObject({ name: 'Reception Phone', kind: 'ipPhone', ipAddress: '192.0.2.50', mountingHeightMeters: 0.75 })
  expect(saved.cableRuns[0].deviceID).toBe(saved.devices[0].id)
  await app.close()
  expect(errors).toEqual([])

  ;({ app, page, errors } = await launch([project]))
  await expect(page.locator('[data-testid=plan] g[data-kind=device]')).toHaveCount(1)
  await expect(page.locator('.status')).toContainText('1 devices')
  await app.close()
  expect(errors).toEqual([])
})
