// The Huepar laser meter row in the Smart Measure panel. Nothing here starts a Bluetooth scan: the
// connection itself needs a real meter (see the notes in `shared/measure/huepar.ts`), and scanning
// from a test machine would raise its own Bluetooth permission prompt.
import { test, expect } from '@playwright/test'
import { launch } from './helpers'

test('the panel offers the laser meter, and the window can reach Web Bluetooth', async () => {
  const { app, page, errors } = await launch()
  await page.getByRole('button', { name: 'Smart Measure' }).click()
  const row = page.getByLabel('Huepar laser meter')
  await expect(row).toBeVisible()
  await expect(row.getByText('Huepar laser (S120-BT)')).toBeVisible()
  await expect(row.getByRole('button', { name: 'Connect Laser Meter' })).toBeEnabled()
  // Not connected, so there is no Measure button and no stale reading.
  await expect(row.getByRole('button', { name: /Take a measurement/ })).toHaveCount(0)

  // Recording is off until asked for, and its controls appear only then.
  await row.getByText('Record raw frames (for support)').click()
  await expect(row.getByLabel('Record', { exact: false }).first()).not.toBeChecked()
  await row.getByRole('checkbox').check()
  await expect(row.getByText('0 frames recorded')).toBeVisible()
  await expect(row.getByRole('button', { name: 'Copy Log' })).toBeDisabled()

  expect(await page.evaluate(() => typeof (navigator as unknown as { bluetooth?: unknown }).bluetooth)).toBe('object')
  expect(errors).toEqual([])
  await app.evaluate(({ app: electron }) => electron.exit(0))
})
