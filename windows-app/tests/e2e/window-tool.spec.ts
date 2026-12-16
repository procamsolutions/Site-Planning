// The Add Door tool's Window choice on the real app: place a window, see it in the inspector, and
// delete it. Windows are saved and read like the Apple app's (tests/unit/windows.test.ts).
import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { answerOpen, clickPlan, launch, onPlan, root } from './helpers'

test('place, inspect and delete a window', async () => {
  const { app, page, errors } = await launch()
  await answerOpen(app, join(root, 'tests/compat/fixtures/images/plan.png'))
  await page.getByRole('button', { name: 'Import Floor Plan…' }).first().click()
  await expect(page.locator('[data-testid=plan] > image')).toBeVisible()

  await page.getByRole('radio', { name: 'Draw Wall' }).click()
  await clickPlan(page, 100, 100)
  await clickPlan(page, 700, 100)
  await page.keyboard.press('Enter')

  await page.getByRole('radio', { name: 'Add Door' }).click()
  await page.getByLabel('Door Type').selectOption('Window')
  await expect(page.locator('.status')).toContainText('add a window')
  const spot = await onPlan(page, 400, 100)
  await page.mouse.click(spot.x, spot.y)

  await expect(page.locator('[data-testid=plan] g[data-kind=window]')).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Delete Window' })).toBeVisible()
  await expect(page.getByLabel('Sill Height, exact value')).toBeVisible()
  await page.screenshot({ path: join(root, 'test-results/screenshots/window-tool.png') })

  await page.getByRole('button', { name: 'Delete Window' }).click()
  await expect(page.locator('[data-testid=plan] g[data-kind=window]')).toHaveCount(0)
  expect(errors).toEqual([])
  await app.evaluate(({ app: electron }) => electron.exit(0)).catch(() => {})
})
