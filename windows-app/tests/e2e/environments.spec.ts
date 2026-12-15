// Computers that aren't the developer's: no usable graphics (virtual machines, Remote Desktop,
// blocklisted drivers) and a small laptop screen at 150% scaling.
import { test, expect } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { discardAndClose, launch, temporary } from './helpers'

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
  // 911 at 150% can round to 912 device-independent pixels.
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBeLessThanOrEqual(912)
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

test('View › Use Software 3D draws 3D without the graphics card', async () => {
  // Chromium draws WebGL in software on Windows (SwiftShader), not on macOS.
  test.skip(process.platform !== 'win32', 'Software 3D is a Windows feature')
  const userData = temporary()
  writeFileSync(join(userData, 'graphics.json'), JSON.stringify({ software3D: true })) // As the menu saves it.
  const { app, page } = await launch([], userData)
  const diagnostics = await app.evaluate(({ Menu, clipboard, BrowserWindow }) => {
    const help = Menu.getApplicationMenu()!.items.find((i) => i.label === '&Help')!
    help.submenu!.items.find((i) => i.label === 'Copy Diagnostics')!.click({}, BrowserWindow.getAllWindows()[0], undefined as never)
    return clipboard.readText()
  })
  expect(diagnostics).toContain('Software 3D: on')
  await page.getByRole('radio', { name: '3D Blueprint' }).click()
  const canvas = page.locator('.blueprint canvas')
  await expect(canvas).toHaveAttribute('data-renderer', 'software')
  await expect(canvas).toHaveAttribute('data-drawn', /\d+/)
  await discardAndClose(app)
})
