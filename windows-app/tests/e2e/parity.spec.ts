// Logins, photos and port maps through the real window.
import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { answerOpen, answerSave, clickPlan, launch, menu, root, temporary } from './helpers'

const fixtures = join(root, 'tests/compat/fixtures')
const oracle = join(root, 'tools/apple-oracle/.build/oracle')

/** Width and height from a JPEG's start-of-frame marker. */
function jpegSize(bytes: Buffer): [number, number] {
  for (let i = 2; i < bytes.length;) {
    const marker = bytes[i + 1]
    if (marker >= 0xc0 && marker <= 0xc3) return [bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5)]
    i += 2 + bytes.readUInt16BE(i + 2)
  }
  throw new Error('Not a JPEG')
}

test('logins, photos and port maps are edited, saved and exchanged', async () => {
  const folder = temporary()
  const project = join(folder, 'site.camplan')
  copyFileSync(join(fixtures, 'apple-full.camplan'), project)
  const { app, page, errors } = await launch([project])
  const sidebar = page.getByRole('navigation', { name: 'Project' })
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const clipboardBefore = await app.evaluate(({ clipboard }) => clipboard.readText())

  // Logins on a camera: masked until revealed, copied through the main process.
  await sidebar.locator('button.item', { hasText: 'Camera 2' }).click()
  await inspector.getByRole('radio', { name: 'Network & Location' }).click()
  await inspector.getByRole('button', { name: 'More: Number of Logins' }).click()
  await inspector.getByLabel('Username 1').fill('fixture-viewer')
  await inspector.getByLabel('Password 1', { exact: true }).fill('not-a-real-password-2')
  await expect(inspector.getByLabel('Password 1', { exact: true })).toHaveAttribute('type', 'password')
  await inspector.getByRole('button', { name: 'Copy Password 1' }).click()
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('not-a-real-password-2')
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipboardBefore)

  // A rotated phone photo is stored upright, linked to the camera, then pinned.
  await answerOpen(app, join(fixtures, 'images/exif6.jpg'))
  await inspector.getByRole('button', { name: 'Add Photos…' }).click()
  await expect(inspector.getByLabel('Caption')).toBeVisible()
  await inspector.getByLabel('Caption').fill('Added on Windows')
  await inspector.getByRole('button', { name: 'Pin on Plan' }).click()
  await clickPlan(page, 400, 300)
  await expect(inspector.getByRole('button', { name: 'Remove Pin' })).toBeVisible()

  // Port map: import the Mac's PDF, then export a PDF and CSV and import our PDF again.
  await sidebar.locator('button.item', { hasText: 'NVR 1' }).first().click()
  await answerOpen(app, join(fixtures, 'apple-portmap.pdf'))
  await inspector.getByRole('button', { name: 'Import…' }).click()
  await expect(inspector.getByRole('status')).toHaveText(/Imported 2 devices from apple-portmap\.pdf/)

  const pdf = join(folder, 'ports.pdf'), csv = join(folder, 'ports.csv')
  await answerSave(app, pdf)
  await inspector.getByRole('button', { name: 'Export PDF…' }).click()
  await expect(inspector.getByRole('status')).toHaveText('Saved ports.pdf')
  await answerSave(app, csv)
  await inspector.getByRole('button', { name: 'Export CSV…' }).click()
  await expect(inspector.getByRole('status')).toHaveText('Saved ports.csv')
  expect(readFileSync(csv, 'utf8')).not.toContain('not-a-real-password')
  expect(statSync(pdf).size).toBeGreaterThan(1000)

  await inspector.getByRole('button', { name: 'Remove Patch Panel' }).click()
  await answerOpen(app, pdf)
  await inspector.getByRole('button', { name: 'Import…' }).click()
  await expect(inspector.getByRole('status')).toHaveText('Imported 2 devices from ports.pdf')
  await expect(inspector.getByLabel('Location for panel port 3')).toHaveValue('Bay, north corner')
  await page.screenshot({ path: join(root, 'test-results/screenshots/rack.png') })

  await menu(app, 'save')
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())).toMatch(/^site - /)
  const saved = JSON.parse(readFileSync(project, 'utf8')).project
  const camera = saved.cameras.find((c: { name: string }) => c.name === 'Camera 2')
  expect(camera.logins).toMatchObject([{ role: 'Admin', username: 'fixture-viewer', password: 'not-a-real-password-2' }])
  const photo = saved.photos.at(-1)
  expect(photo).toMatchObject({ caption: 'Added on Windows', subject: { camera: { _0: camera.id } } })
  expect(photo.position).toHaveLength(2)
  expect(jpegSize(Buffer.from(photo.imageData, 'base64'))).toEqual([768, 1024])

  if (existsSync(oracle)) {
    // The Mac code opens the saved project and reads the port map this app printed.
    const decoded = JSON.parse(execFileSync(oracle, ['canon', project], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))
    expect(decoded.photos).toHaveLength(saved.photos.length)
    expect(execFileSync(oracle, ['portmap-import', pdf, project], { encoding: 'utf8' })).toContain('Bay, north corner')
  } else {
    test.info().annotations.push({ type: 'skipped-check', description: 'Apple oracle not built (macOS only)' })
  }
  expect(errors).toEqual([])
  await app.close()
})
