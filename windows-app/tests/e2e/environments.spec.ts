// Computers that aren't the developer's: no usable graphics (virtual machines, Remote Desktop,
// blocklisted drivers) and a small laptop screen at 150% scaling.
import { test, expect } from '@playwright/test'
import { discardAndClose, launch } from './helpers'

test('without graphics, 3D says so and points to software 3D, and 2D keeps working', async () => {
  const { app, page } = await launch([], undefined, ['--disable-gpu', '--disable-software-rasterizer', '--disable-3d-apis'])
  await page.getByRole('radio', { name: 'Split View' }).click()
  const view = page.getByRole('region', { name: '3D blueprint view' })
  await expect(view).toContainText('couldn’t start 3D graphics')
  await expect(view).toContainText('Use Software 3D')
  await expect(page.locator('.canvas')).toBeVisible()
  await discardAndClose(app)
})

test('a 1366 × 768 laptop at 150% scaling fits the whole window', async () => {
  const { app, page } = await launch([], undefined, ['--force-device-scale-factor=1.5'])
  // 1366 × 768 physical pixels at 150%, less the taskbar: about 911 × 480 to work with.
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setMinimumSize(800, 400)
    window.setContentSize(911, 450)
  })
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(911)
  const fit = await page.evaluate(() => {
    const inside = (selector: string) => {
      const e = document.querySelector(selector)
      if (!e) return `${selector} missing`
      const r = e.getBoundingClientRect()
      return r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1 && r.width > 0 ? 'ok' : `${selector} cut off`
    }
    return {
      noSideScroll: document.documentElement.scrollWidth <= window.innerWidth + 1,
      toolbar: inside('.toolbar, [role=toolbar]'),
      status: inside('footer.status'),
      plan: inside('.canvas'),
    }
  })
  expect(fit).toEqual({ noSideScroll: true, toolbar: 'ok', status: 'ok', plan: 'ok' })
  await discardAndClose(app)
})
