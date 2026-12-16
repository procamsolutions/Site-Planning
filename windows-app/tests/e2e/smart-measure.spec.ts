// Smart Measure on the real app: type an exact wall length, see it applied, undo it, and see a
// refused value leave the wall alone. Ordinary drawing is covered by slice.spec.ts.
import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { answerOpen, clickPlan, launch, menu, onPlan, root } from './helpers'

const shots = join(root, 'test-results/screenshots')

test('an exact wall length, typed and undone', async () => {
  const { app, page, errors } = await launch()
  await answerOpen(app, join(root, 'tests/compat/fixtures/images/plan.png'))
  await page.getByRole('button', { name: 'Import Floor Plan…' }).first().click()
  await expect(page.locator('[data-testid=plan] > image')).toBeVisible()

  await page.getByRole('radio', { name: 'Draw Wall' }).click()
  await clickPlan(page, 100, 100)
  await clickPlan(page, 700, 100)
  await page.keyboard.press('Enter')
  await page.getByRole('radio', { name: 'Select' }).click()
  const wall = await onPlan(page, 400, 100)
  await page.mouse.click(wall.x, wall.y)

  const length = page.getByLabel('Length, exact value')
  await expect(length).toBeVisible()
  const before = await length.getAttribute('placeholder')

  await length.fill(`14'`)
  await length.press('Enter')
  await expect(length).toHaveAttribute('placeholder', /14'/)
  await page.screenshot({ path: join(shots, 'smart-measure-inspector.png') })

  // Something unreadable is refused with nothing changed.
  await length.fill('abc')
  await length.press('Enter')
  await expect(length).toHaveAttribute('placeholder', /14'/)

  // Undo from the canvas (inside a text field, Ctrl+Z undoes typing, as it does everywhere else).
  await length.blur()
  await menu(app, 'undo')
  await expect(length).toHaveAttribute('placeholder', before!)

  // The workspace panel opens and closes without disturbing drawing.
  await page.getByRole('button', { name: 'Smart Measure' }).click()
  await expect(page.getByLabel('Measurement capture field')).toBeVisible()
  await page.screenshot({ path: join(shots, 'smart-measure-panel.png') })
  await page.getByRole('button', { name: 'Close Smart Measure' }).click()
  await expect(page.getByLabel('Measurement capture field')).toHaveCount(0)

  expect(errors).toEqual([])
  // The plan has unsaved changes, which would open a save prompt on close: leave the app directly.
  await app.evaluate(({ app: electron }) => electron.exit(0)).catch(() => {})
})
