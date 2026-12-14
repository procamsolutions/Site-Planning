// iPhone pictures, as a floor plan and as a site photo. The fixture is the test floor plan
// converted to HEIC.
import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { answerOpen, answerSave, launch, menu, root, temporary } from './helpers'

const heic = join(root, 'tests/e2e/fixtures/plan.heic')

test('HEIC floor plans and photos are read and stored as JPEG', async () => {
  const { app, page, errors } = await launch()
  await answerOpen(app, heic)
  await menu(app, 'importFloorPlan')
  await expect(page.locator('[data-testid=plan] > image')).toBeVisible({ timeout: 20_000 })
  await page.getByRole('button', { name: /Add Photos/ }).first().click()

  const saved = join(temporary(), 'heic.camplan')
  await answerSave(app, saved)
  const read = () => { try { return JSON.parse(readFileSync(saved, 'utf8')).project } catch { return null } }
  await menu(app, 'save')
  await expect.poll(() => read()?.photos.length, { timeout: 20_000 }).toBe(1)
  for (const data of [read().floorPlanImageData, read().photos[0].imageData]) {
    expect(Buffer.from(data, 'base64').subarray(0, 2).toString('hex')).toBe('ffd8')
  }
  expect(errors).toEqual([])
  await app.close()
})
