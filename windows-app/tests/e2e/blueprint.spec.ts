// The 3D and split views through the real window, drawn with real WebGL.
import { expect, test } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeCamPlan, encodeCamPlan, newDocument } from '../../src/shared/format/camplan'
import { emptyProject, newCamera, newRecorder, newWall } from '../../src/shared/model/defaults'
import { assignMissingFloors } from '../../src/shared/model/floors'
import { launch, menu, temporary } from './helpers'

/** A rack in the middle of a square room, so the 3D view opens looking straight at it. */
function project(path: string): void {
  const p = emptyProject()
  p.canvasMode = 'floorPlan'
  p.recorders = [newRecorder('NVR 1', [10, 10])]
  p.cameras = [newCamera('Camera 1', [3, 10])]
  p.walls = [newWall([2, 2], [18, 2]), newWall([18, 2], [18, 18])]
  assignMissingFloors(p)
  writeFileSync(path, encodeCamPlan(newDocument(p)))
}

test('3D and split views show the plan, orbit, select, and edit wall thickness', async () => {
  const file = join(temporary(), 'room.camplan')
  project(file)
  const original = readFileSync(file, 'utf8')
  const { app, page, errors } = await launch([file])
  const inspector = page.getByRole('complementary', { name: 'Inspector' })
  const view = page.getByRole('region', { name: '3D blueprint view' })
  const canvas = view.locator('.stage canvas')
  const frames = () => canvas.getAttribute('data-drawn').then(Number)
  const picture = async () => {
    const before = await frames()
    return { before, image: await canvas.screenshot() }
  }

  await page.getByRole('radio', { name: '3D Blueprint' }).click()
  await expect(canvas).toHaveAttribute('data-drawn', /\d+/)
  await expect(page.locator('.canvas')).toHaveCount(0)

  // Clicking the middle picks the rack; clicking empty ground lets it go.
  const box = (await canvas.boundingBox())!
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.click(middle.x, middle.y)
  await expect(inspector.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('NVR 1')
  await page.mouse.click(box.x + 20, box.y + box.height - 40)
  await expect(inspector.getByText('No Selection')).toBeVisible()

  // Dragging orbits without selecting; the wheel zooms; Reset View returns to the start.
  await page.waitForTimeout(300)
  const start = await picture()
  await page.mouse.move(middle.x, middle.y)
  await page.mouse.down()
  await page.mouse.move(middle.x + 150, middle.y + 40, { steps: 5 })
  await page.mouse.up()
  await expect.poll(frames).toBeGreaterThan(start.before)
  await expect(inspector.getByText('No Selection')).toBeVisible()
  const turned = await picture()
  expect(turned.image.equals(start.image)).toBe(false)
  await view.getByRole('button', { name: 'Reset View' }).click()
  await expect.poll(async () => (await canvas.screenshot()).equals(start.image)).toBe(true)

  // Each display switch changes the picture.
  for (const name of ['Labels', 'Range Rings', 'Frustums', 'Solid Floors', 'Isometric']) {
    const before = await canvas.screenshot()
    await view.getByRole(name === 'Isometric' ? 'radio' : 'button', { name }).click()
    await expect.poll(async () => (await canvas.screenshot()).equals(before), { message: name }).toBe(false)
  }

  // Looking around changes nothing in the project.
  await menu(app, 'save')
  expect(readFileSync(file, 'utf8')).toBe(original)

  // The camera's simulated feed.
  await page.getByRole('radio', { name: 'Split View' }).click()
  await expect(page.locator('.canvas')).toBeVisible()
  await expect(view).toBeVisible()
  await page.getByRole('navigation', { name: 'Project' }).locator('button.item', { hasText: 'Camera 1' }).click()
  await inspector.getByRole('button', { name: 'Preview Camera Feed' }).click()
  const feed = inspector.getByRole('img', { name: 'Simulated feed from Camera 1' })
  await expect(feed.locator('canvas')).toHaveAttribute('data-drawn', /\d+/)
  await expect(feed).toContainText('SIMULATED')

  // Wall thickness from the 3D toolbar reaches every wall on the floor and is saved.
  const thickness = view.getByRole('textbox', { name: 'Wall Thickness' })
  // Typed in inches (the default units are feet): 10 in is 0.254 m.
  await expect(view.getByText('in', { exact: true })).toBeVisible()
  await thickness.fill('10')
  await thickness.press('Enter')
  await menu(app, 'save')
  await expect.poll(() => decodeCamPlan(readFileSync(file, 'utf8')).project.walls.map((w) => Math.round(w.thicknessMeters * 1e6) / 1e6))
    .toEqual([0.254, 0.254])

  // Back and forth many times: 3D contexts are released, so none are lost.
  for (let i = 0; i < 20; i++) {
    await page.getByRole('radio', { name: '2D Plan' }).click()
    await page.getByRole('radio', { name: '3D Blueprint' }).click()
  }
  await expect(canvas).toHaveAttribute('data-drawn', /\d+/)

  expect(errors).toEqual([])
  await app.evaluate(({ app }) => app.exit(0))
})
