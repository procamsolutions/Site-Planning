// Import and calibrate a floor plan, place cameras, recorder and cables, export
// PDF and CSV, save, reopen.
import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { answerOpen, answerSave, clickPlan, launch, menu, onPlan, root, temporary } from './helpers'

const oracle = join(root, 'tools/apple-oracle/.build/oracle')
const shots = join(root, 'test-results/screenshots')

async function pdfText(path: string): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)) })
  const document = await task.promise
  const pages: string[] = []
  for (let n = 1; n <= document.numPages; n++) {
    const content = await (await document.getPage(n)).getTextContent()
    pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '))
  }
  await task.destroy()
  return pages
}

test('the first workflow, start to finish', async () => {
  const out = temporary()
  const project = join(out, 'Warehouse.camplan')
  const csv = join(out, 'schedule.csv')
  const pdf = join(out, 'report.pdf')
  let { app, page, errors } = await launch()

  // Import and calibrate: a 400 px reference line that is really 20 m long.
  await answerOpen(app, join(root, 'tests/compat/fixtures/images/plan.png'))
  await page.getByRole('button', { name: 'Import Floor Plan…' }).first().click()
  await expect(page.locator('[data-testid=plan] > image')).toBeVisible()
  await page.getByRole('button', { name: 'Draw Reference Line' }).click()
  await clickPlan(page, 100, 500)
  await clickPlan(page, 500, 500)
  // Lengths show in feet by default; this one is typed in meters.
  await page.getByLabel('Unit', { exact: true }).selectOption('m')
  await page.getByLabel('Known length').fill('20')
  await page.getByLabel('Known length').press('Enter')
  await page.getByRole('button', { name: 'Apply Scale' }).click()
  await expect(page.locator('.status')).toContainText('20.0 px/m')

  // A wall, a recorder, two cameras and their cables.
  await page.getByRole('radio', { name: 'Draw Wall' }).click()
  await clickPlan(page, 100, 100)
  await clickPlan(page, 700, 100)
  await page.keyboard.press('Enter')

  await page.getByRole('radio', { name: 'Add DVR/NVR' }).click()
  await clickPlan(page, 150, 400)
  await page.getByRole('radio', { name: 'Add Camera' }).click()
  // Near the wall, not on it: a click on the wall itself selects the wall, as on the Mac.
  // Measured in screen pixels, so it holds however small the window draws the plan.
  const wall = await onPlan(page, 400, 100)
  await page.mouse.click(wall.x, wall.y + 12)
  await clickPlan(page, 600, 350)
  await expect(page.locator('.status')).toContainText('2 cameras')

  await page.getByRole('radio', { name: 'Route Cable' }).click()
  // Click the middle of a marker (its icon sits on top of its circle).
  const view = () => page.locator('[data-testid=plan] > image').getAttribute('transform')
  const viewBefore = await view()
  const press = async (kind: 'camera' | 'recorder', index = 0) => {
    const shape = page.locator(`[data-testid=plan] g[data-kind=${kind}] > ${kind === 'camera' ? 'circle' : 'rect'}`).nth(index)
    const box = (await shape.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  }
  await press('recorder')
  await clickPlan(page, 150, 250)
  await press('camera', 0)
  await press('recorder')
  await clickPlan(page, 400, 450)
  await press('camera', 1)
  expect(await view()).toBe(viewBefore)
  await expect(page.locator('[data-testid=plan] g[data-kind=cable]')).toHaveCount(2)

  // Details typed into the inspector.
  await page.getByRole('radio', { name: 'Select', exact: true }).click()
  await page.getByRole('navigation').getByRole('button', { name: /Camera 1/ }).click()
  await page.getByRole('radio', { name: 'Network & Location' }).click()
  await page.getByLabel('Camera Name').fill('Loading Dock')
  await page.getByLabel('Coverage Area').fill('North Gate <b>& "yard"</b>')
  await page.getByLabel('IP Address').fill('192.168.1.64')
  await expect(page.getByRole('combobox', { name: 'Channel' })).toHaveValue('1')

  // Drag the second camera; its cable end follows.
  const from = await onPlan(page, 600, 350)
  const to = await onPlan(page, 650, 300)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 5 })
  await page.mouse.up()

  await expect(page).toHaveTitle(/.*/)
  await page.screenshot({ path: join(shots, 'plan.png') })

  // Save.
  await answerSave(app, project)
  await menu(app, 'save')
  await expect.poll(() => existsSync(project)).toBe(true)
  const title = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle())
  await expect.poll(title).toMatch(/^Warehouse - Site Planning/) // macOS adds "(Windows version preview)"
  const saved = JSON.parse(readFileSync(project, 'utf8')).project
  expect(saved.pixelsPerMeter).toBeCloseTo(20, 1)
  expect(saved.floorPlanImageData).toBe(readFileSync(join(root, 'tests/compat/fixtures/images/plan.png')).toString('base64'))
  expect(saved.cameras.map((c: any) => [c.name, c.mount, c.channelNumber])).toEqual([['Loading Dock', 'Wall', 1], ['Camera 2', 'Pole', 2]])
  expect(saved.cableRuns).toHaveLength(2)
  expect(saved.cableRuns[1].waypoints.at(-1)).toEqual(saved.cameras[1].position)

  // Export CSV and PDF.
  await menu(app, 'export')
  await expect(page.getByRole('heading', { name: 'Export Installation Package' })).toBeVisible()
  await page.getByLabel('Prepared By').fill('Test Installer')
  await page.screenshot({ path: join(shots, 'export.png') })
  await answerSave(app, csv)
  await page.getByRole('button', { name: 'Export CSV…' }).click()
  await expect(page.getByRole('status')).toContainText('schedule.csv')
  await answerSave(app, pdf)
  await page.getByRole('button', { name: 'Export PDF…' }).click()
  await expect(page.getByRole('status')).toContainText('report.pdf', { timeout: 30_000 })
  await page.getByRole('button', { name: 'Done' }).click()

  if (existsSync(oracle)) {
    // The same bytes the Mac app would write for this project.
    expect(readFileSync(csv)).toEqual(execFileSync(oracle, ['camera-csv', project]))
  }
  const loaded = await PDFDocument.load(readFileSync(pdf))
  expect(loaded.getPageCount()).toBe(4)
  expect(loaded.getPage(0).getSize()).toEqual({ width: 792, height: 612 })
  const pages = await pdfText(pdf)
  expect(pages[0]).toContain('Site Layout')
  expect(pages[0]).toContain('Prepared by Test Installer')
  expect(pages[2]).toContain('Loading Dock')
  expect(pages[2]).toContain('North Gate <b>')
  expect(pages[3]).toContain('Totals by Cable Type')
  writeFileSync(join(shots, 'report.pdf'), readFileSync(pdf))
  await app.close()

  // Reopen from the command line, as a Windows double-click does.
  ;({ app, page } = await launch([project]))
  await expect(page.locator('.status')).toContainText('2 cameras')
  await expect(page.locator('[data-testid=plan] > image')).toBeVisible()
  await expect(page.locator('[data-testid=plan] g[data-kind=cable]')).toHaveCount(2)
  await page.screenshot({ path: join(shots, 'reopened.png') })
  const again = join(out, 'Warehouse copy.camplan')
  await answerSave(app, again)
  await menu(app, 'saveAs')
  await expect.poll(() => existsSync(again)).toBe(true)
  expect(JSON.parse(readFileSync(again, 'utf8')).project).toEqual(saved)
  await app.close()
  expect(errors).toEqual([])
})
