// Smoothness on a large project (tests/perf/bigProject.ts), measured in the real app with real
// mouse input. The browser's own timing records say how long each pointer move took to handle
// and how long the longest blocking task was; the budgets are in the plan (M3). Build machines
// are slower and have no graphics card, so on CI the budgets are doubled.
import { test, expect, type Page } from '@playwright/test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { discardAndClose, launch, temporary } from './helpers'
import { bigProjectText } from '../perf/bigProject'

const slack = process.env.CI ? 2 : 1
// A simulated move can't finish faster than one screen frame (16.7 ms at 60 Hz), so hovering and
// dragging are held to "keeps up with the screen". Before this work, dragging took two frames.
const BUDGET = { hoverMs: 17.5 * slack, dragMs: 20 * slack, splitDragMs: 34 * slack, autosaveBlockMs: 200 * slack, startMs: 3000 * slack }

/** Starts recording slow pointer moves (Event Timing) and long tasks in the page. */
const record = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { slowMoves: number[]; longTasks: number[] }
  w.slowMoves = []
  w.longTasks = []
  new PerformanceObserver((list) => {
    for (const e of list.getEntries() as PerformanceEventTiming[]) {
      if (e.name === 'pointermove') w.slowMoves.push(e.processingEnd - e.processingStart)
    }
  }).observe({ type: 'event', durationThreshold: 16, buffered: false } as PerformanceObserverInit)
  new PerformanceObserver((list) => { for (const e of list.getEntries()) w.longTasks.push(e.duration) }).observe({ type: 'longtask' })
})
const results = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { slowMoves: number[]; longTasks: number[] }
  const out = { slowestMove: Math.max(0, ...w.slowMoves), longestTask: Math.max(0, ...w.longTasks) }
  w.slowMoves = []
  w.longTasks = []
  return out
})

test('a large project stays smooth', async () => {
  test.setTimeout(180_000)
  const path = join(temporary(), 'Big Site.camplan')
  writeFileSync(path, bigProjectText())
  const opened = Date.now()
  // PERF_SOFTWARE_3D=1 draws 3D in software, as on a computer without a usable graphics card.
  const { app, page } = await launch([path], undefined, process.env.PERF_SOFTWARE_3D ? ['--disable-gpu', '--enable-unsafe-swiftshader'] : [])
  const plan = page.locator('[data-testid=plan]')
  await expect(page.locator('[data-kind=camera]').first()).toBeVisible({ timeout: 30_000 })
  const openMs = Date.now() - opened
  await page.waitForTimeout(1500) // Let the floor plan decode settle.
  await record(page)

  // Each step waits until the app has handled it, so the time per step is the cost of one move.
  const perMove = async (x: number, y: number, steps: number) => {
    const start = performance.now()
    await page.mouse.move(x, y, { steps })
    return (performance.now() - start) / steps
  }

  // Moving the pointer over the plan redraws only what shows the cursor.
  const box = (await plan.boundingBox())!
  await page.mouse.move(box.x + 40, box.y + 40)
  const hoverMs = await perMove(box.x + box.width - 40, box.y + box.height - 40, 120)
  const hover = await results(page)

  // Dragging a camera: coverage is recomputed for that camera only.
  // A camera whose icon nothing else covers, pressed on its icon (its callout makes the group wider).
  const id = await page.evaluate(() => {
    for (const circle of document.querySelectorAll<SVGCircleElement>('[data-kind=camera] > circle')) {
      const r = circle.getBoundingClientRect()
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      const group = circle.parentElement!
      if (top && group.contains(top) && r.x > 60 && r.y > 60 && r.x < innerWidth - 500 && r.y < innerHeight - 300) return group.dataset.id!
    }
    return null
  })
  expect(id, 'a camera free to drag').not.toBeNull()
  const icon = page.locator(`[data-kind=camera][data-id="${id}"] > circle`)
  const camera = (await icon.boundingBox())!
  await page.mouse.move(camera.x + camera.width / 2, camera.y + camera.height / 2)
  await page.mouse.down()
  const dragMs = await perMove(camera.x + camera.width / 2 + 220, camera.y + camera.height / 2 + 140, 80)
  await page.mouse.up()
  const drag = await results(page)
  // The drag really moved the camera, so it measured a drag.
  expect((await icon.boundingBox())!.x).not.toBeCloseTo(camera.x, 0)
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())).toMatch(/^\*/)

  // The same drag with the 3D view open beside the plan (Split View).
  await page.getByRole('radio', { name: 'Split View' }).click()
  await expect(page.locator('.blueprint canvas')).toBeVisible({ timeout: 30_000 })
  await page.waitForTimeout(1500)
  await results(page)
  const moved = (await icon.boundingBox())!
  await page.mouse.move(moved.x + moved.width / 2, moved.y + moved.height / 2)
  await page.mouse.down()
  const splitDragMs = await perMove(moved.x + moved.width / 2 - 120, moved.y + moved.height / 2 - 80, 60)
  await page.mouse.up()

  // The drag made the project unsaved: autosave runs a few seconds later.
  await page.waitForTimeout(6000)
  const autosave = await results(page)

  const measured = {
    openMs, hoverMsPerMove: +hoverMs.toFixed(1), dragMsPerMove: +dragMs.toFixed(1), splitDragMsPerMove: +splitDragMs.toFixed(1),
    hoverSlowestMs: hover.slowestMove, dragSlowestMs: drag.slowestMove, autosaveLongestTaskMs: autosave.longestTask,
  }
  console.log('performance:', JSON.stringify(measured), 'budget:', JSON.stringify(BUDGET))
  test.info().annotations.push({ type: 'performance', description: JSON.stringify(measured) })
  expect(hoverMs, 'time per pointer move while hovering').toBeLessThanOrEqual(BUDGET.hoverMs)
  expect(hover.slowestMove, 'slowest pointer move while hovering').toBeLessThanOrEqual(BUDGET.hoverMs * 2)
  expect(dragMs, 'time per pointer move while dragging a camera').toBeLessThanOrEqual(BUDGET.dragMs)
  expect(splitDragMs, 'time per pointer move while dragging with 3D open').toBeLessThanOrEqual(BUDGET.splitDragMs)
  expect(autosave.longestTask, 'longest blocking task during autosave').toBeLessThanOrEqual(BUDGET.autosaveBlockMs)
  await discardAndClose(app)
})

test('an empty window is ready quickly', async () => {
  const started = Date.now()
  const { app } = await launch()
  const ms = Date.now() - started
  console.log('performance: start', ms, 'ms')
  expect(ms).toBeLessThanOrEqual(BUDGET.startMs)
  await app.close()
})
