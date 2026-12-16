// Apple fixture → Windows load → Windows save → decoded by the Apple code, compared.
// Unknown-field survival is covered separately (tests/unit/unknown-fields.test.ts).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { produce } from 'immer'
import { decodeCamPlan, encodeCamPlan, newDocument } from '../../src/shared/format/camplan'
import { emptyProject, newCamera, newRecorder, newWall, newCableRun } from '../../src/shared/model/defaults'
import { fixturePath, fixtureText } from '../unit/helpers'

const oracle = join(__dirname, '../../tools/apple-oracle/.build/oracle')
const scratch = mkdtempSync(join(tmpdir(), 'camplan-compat-'))

const run = (...args: string[]) => execFileSync(oracle, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
const canon = (path: string) => JSON.parse(run('canon', path))
function write(name: string, text: string): string {
  const path = join(scratch, name)
  writeFileSync(path, text)
  return path
}

beforeAll(() => {
  if (!existsSync(oracle)) throw new Error('Run `npm run oracle:build` first (macOS only).')
})

describe('Apple compatibility', () => {
  it.each(['apple-basic', 'apple-full', 'apple-satellite', 'apple-pdf-plan'])('%s is unchanged after a Windows save', (name) => {
    const saved = write(`${name}.camplan`, encodeCamPlan(decodeCamPlan(fixtureText(`${name}.camplan`))))
    expect(canon(saved)).toEqual(canon(fixturePath(`${name}.camplan`)))
  })

  it('Apple reads what Windows creates, field for field', () => {
    const project = emptyProject()
    const floorID = project.floors[0].id
    const recorder = { ...newRecorder('NVR 1', [1, 1]), floorID }
    const camera = { ...newCamera('Camera 1', [5.25, 2]), floorID, assignedRecorderID: recorder.id, channelNumber: 1 }
    project.recorders = [recorder]
    project.cameras = [camera]
    project.walls = [newWall([0, 0], [8, 0], { floorID })]
    project.cableRuns = [newCableRun({ recorderID: recorder.id, cameraID: camera.id, waypoints: [[1, 1], [5.25, 2]], verticalRunMeters: 3, floorID })]
    const saved = write('windows-new.camplan', encodeCamPlan(newDocument(project)))
    expect(canon(saved)).toEqual(JSON.parse(JSON.stringify(project)))
  })

  it('Apple reads measurements, constraints and surveys that Windows writes (format version 2)', () => {
    const project = emptyProject()
    const floorID = project.floors[0].id
    const wall = newWall([0, 0], [4.2672, 0], { floorID })
    project.walls = [wall]
    project.measurements = [{
      id: '00000000-0000-4000-8000-0000000000A1', floorID, rawText: "14'", valueMicrometers: 4267200, source: 'keyboard', method: 'laser',
      capturedAt: 1_700_000_000, reference: 'centerline', status: 'verified',
      target: { kind: 'wallLength', ids: [wall.id], points: [] }, notes: '',
    }]
    project.constraints = [{
      id: '00000000-0000-4000-8000-0000000000B1', floorID, kind: 'wallLength', refs: [], wallIDs: [wall.id], value: 4.2672, locked: true, reference: 'centerline',
      measurementID: '00000000-0000-4000-8000-0000000000A1',
    }]
    project.surveys = [{
      id: '00000000-0000-4000-8000-0000000000C1', floorID, wallIDs: [wall.id], skippedKeys: ['diagonal:0-2'],
      order: ['ceilingHeight', `wallLength:${wall.id}`, 'custom:A'],
      customItems: [{ key: 'custom:A', label: 'Thickness of north wall', target: { kind: 'wallThickness', ids: [wall.id], points: [] } }],
    }]
    const text = encodeCamPlan(newDocument(project))
    expect(JSON.parse(text).formatVersion).toBe(2)
    expect(canon(write('measured.camplan', text))).toEqual(JSON.parse(JSON.stringify(project)))
  })

  it('Apple reads a Windows-edited file with the edits', () => {
    const doc = decodeCamPlan(fixtureText('apple-full.camplan'))
    const edited = produce(doc.project, (p) => {
      p.cameras[0].panDegrees = 12.5
      p.photos[0].caption = 'Edited on Windows'
      p.recorders[0].rackDevices[1].ports[0].connection = 'Spare'
    })
    const apple = canon(write('edited.camplan', encodeCamPlan({ ...doc, project: edited })))
    expect(apple).toEqual(JSON.parse(JSON.stringify(edited)))
  })

  it('both sides agree on legacy files', () => {
    const legacy = write('legacy.camplan', JSON.stringify({
      formatVersion: 1, savedAt: '2025-03-01T12:00:00+02:00',
      project: {
        name: 'Old', walls: [{ id: '00000000-0000-4000-8000-000000000001', start: [0, 0], end: [3, 0] }],
        cameras: [{ id: '00000000-0000-4000-8000-000000000002', name: 'A', position: [1, 1] }],
        floors: [{ id: '00000000-0000-4000-8000-000000000003', level: -2 }],
      },
    }))
    const windows = write('legacy-saved.camplan', encodeCamPlan(decodeCamPlan(readFileSync(legacy, 'utf8'))))
    expect(canon(windows)).toEqual(canon(legacy))
  })

  it.each([
    ['a newer version', '{"formatVersion":3,"savedAt":"2026-01-01T00:00:00Z","project":{}}'],
    ['a date without a time zone', '{"formatVersion":1,"savedAt":"2026-01-01T00:00:00","project":{}}'],
    ['an unknown wall kind', '{"formatVersion":1,"savedAt":"2026-01-01T00:00:00Z","project":{"walls":[{"start":[0,0],"end":[1,0],"kind":"Glass"}]}}'],
    ['a color without opacity', '{"formatVersion":1,"savedAt":"2026-01-01T00:00:00Z","project":{"walls":[{"start":[0,0],"end":[1,0],"color":{"red":1,"green":1,"blue":1}}]}}'],
  ])('both sides reject %s', (name, text) => {
    expect(() => decodeCamPlan(text)).toThrow()
    expect(() => canon(write(`${name}.camplan`, text))).toThrow()
  })

  it.each(['2026-01-01T00:00:00.123Z', '2026-01-01T00:00:00+0200', '2026-01-01T00:00:00+02'])('both sides accept the date %s', (date) => {
    const text = `{"formatVersion":1,"savedAt":"${date}","project":{}}`
    expect(() => decodeCamPlan(text)).not.toThrow()
    expect(() => canon(write('date.camplan', text))).not.toThrow()
  })

  it.each([['plan.png', '800 600'], ['plan-300dpi.png', '800 600'], ['plan.jpg', '1024 768']])('the Mac sizes %s as %s, ignoring DPI', (name, size) => {
    expect(run('image-size', fixturePath(`images/${name}`)).trim()).toBe(size)
  })
})

describe('import sizing', () => {
  // The Mac sizes rotated photos and rotated or cropped PDF pages this way; the Windows
  // importer must agree or the plan's scale differs between the two.
  it.each([
    ['exif6.jpg', '768 1024'], ['rotated.pdf', '612 792'], ['cropped.pdf', '500 300'], ['offset.pdf', '400 300'],
  ])('the Mac sizes %s as %s', (name, size) => {
    expect(run('image-size', fixturePath(`images/${name}`)).trim()).toBe(size)
  })

  it.each(['plan.pdf', 'rotated.pdf', 'cropped.pdf', 'offset.pdf'])('pdf.js sizes %s the same', async (name) => {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = pdfjs.getDocument({ data: new Uint8Array(readFileSync(fixturePath(`images/${name}`))) })
    const page = await (await task.promise).getPage(1)
    const { width, height } = page.getViewport({ scale: 1 })
    await task.destroy()
    expect(`${width} ${height}`).toBe(run('image-size', fixturePath(`images/${name}`)).trim())
  })
})
