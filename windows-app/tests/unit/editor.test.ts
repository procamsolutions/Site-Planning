// Editor behaviour, following ProjectStore.swift.
import { describe, expect, it } from 'vitest'
import { ProjectStore } from '../../src/shared/editor/store'
import { encodeCamPlan, decodeCamPlan, newDocument } from '../../src/shared/format/camplan'
import { cameraCSV, installationSchedule } from '../../src/shared/export/schedule'
import { parseCSV } from '../../src/shared/export/csv'
import { loadFixture } from './helpers'

let now = 0
const tick = () => { now += 1000 }
function editor() {
  const store = new ProjectStore(undefined, () => now)
  store.importFloorPlan('aGVsbG8=', { width: 800, height: 600 })
  tick()
  return store
}

describe('placing', () => {
  it('needs a floor plan first', () => {
    const store = new ProjectStore()
    store.setTool('camera')
    store.handleCanvasClick([1, 1])
    expect(store.project.cameras).toHaveLength(0)
  })

  it('numbers cameras and recorders, and mounts a camera on a nearby wall facing away', () => {
    const store = editor()
    store.setTool('wall')
    store.handleCanvasClick([0, 0])
    store.handleCanvasClick([10, 0])
    store.setTool('camera')
    store.handleCanvasClick([5, 0.2], false, 0.4)
    const camera = store.project.cameras[0]
    expect(camera).toMatchObject({ name: 'Camera 1', mount: 'Wall', panDegrees: 90, floorID: store.currentFloorID })
    expect(camera.position[0]).toBeCloseTo(5)
    expect(camera.position[1]).toBeCloseTo(0.015 + 0.18)
    expect(camera.mountingHeightMeters).toBeCloseTo(2.5)
    store.setTool('recorder')
    store.handleCanvasClick([2, 4])
    expect(store.project.recorders[0].name).toBe('NVR 1')
    expect(store.selection).toEqual({ kind: 'recorder', id: store.project.recorders[0].id })
  })

  it('joins wall ends, snaps to 45° and ends the chain when the shape closes', () => {
    const store = editor()
    store.setTool('wall')
    store.handleCanvasClick([0, 0])
    store.handleCanvasClick([4, 0.2], true)
    expect(store.project.walls[0].end[1]).toBeCloseTo(0)
    store.handleCanvasClick([4, 3])
    store.handleCanvasClick([0.1, 0.1], false, 0.5)
    expect(store.project.walls).toHaveLength(3)
    expect(store.project.walls[2].end).toEqual([0, 0])
    expect(store.pendingWallStart).toBeNull()
  })
})

describe('cable routing', () => {
  function wired(startWithCamera: boolean) {
    const store = editor()
    store.setTool('camera')
    store.handleCanvasClick([8, 2])
    store.setTool('recorder')
    store.handleCanvasClick([1, 1])
    const camera = { kind: 'camera' as const, id: store.project.cameras[0].id }
    const recorder = { kind: 'recorder' as const, id: store.project.recorders[0].id }
    store.setTool('cable')
    store.handleItemClick(startWithCamera ? camera : recorder)
    store.handleCanvasClick(startWithCamera ? [8, 1] : [1, 2])
    store.handleCanvasClick(startWithCamera ? [1, 2] : [8, 1])
    store.handleItemClick(startWithCamera ? recorder : camera)
    return store
  }

  it.each([false, true])('stores the route recorder → camera (started at camera: %s)', (fromCamera) => {
    const store = wired(fromCamera)
    const run = store.project.cableRuns[0]
    expect(run.waypoints).toEqual([[1, 1], [1, 2], [8, 1], [8, 2]])
    expect(run).toMatchObject({ cableType: 'Cat6', slackPercentage: 10, verticalRunMeters: 3 })
    expect(store.project.cameras[0]).toMatchObject({ assignedRecorderID: store.project.recorders[0].id, channelNumber: 1 })
    expect(store.isRoutingCable).toBe(false)
  })

  it('replaces a camera’s old run, and keeps ends on moved devices', () => {
    const store = wired(false)
    tick()
    store.handleItemClick({ kind: 'recorder', id: store.project.recorders[0].id })
    store.handleItemClick({ kind: 'camera', id: store.project.cameras[0].id })
    expect(store.project.cableRuns).toHaveLength(1)
    tick()
    store.move({ kind: 'camera', id: store.project.cameras[0].id }, [9, 9])
    expect(store.project.cableRuns[0].waypoints.at(-1)).toEqual([9, 9])
  })

  it('ends a freehand cable when the last point is clicked again', () => {
    const store = editor()
    store.setTool('cable')
    store.handleCanvasClick([0, 0])
    store.handleCanvasClick([3, 4])
    store.handleCanvasClick([3, 4], false, 0.2)
    expect(store.project.cableRuns[0]).toMatchObject({ waypoints: [[0, 0], [3, 4]], verticalRunMeters: 0 })
    expect(store.project.cableRuns[0]).not.toHaveProperty('recorderID')
  })

  it('deleting a recorder removes its cables and unlinks its cameras', () => {
    const store = wired(false)
    tick()
    store.select({ kind: 'recorder', id: store.project.recorders[0].id })
    store.deleteSelection()
    expect(store.project.cableRuns).toHaveLength(0)
    expect(store.project.cameras[0]).not.toHaveProperty('assignedRecorderID')
    expect(store.project.cameras[0]).not.toHaveProperty('channelNumber')
  })
})

describe('calibration', () => {
  it('rescales while keeping points on the same pixels', () => {
    const store = editor()
    store.setTool('camera')
    store.handleCanvasClick([4, 2])
    store.setTool('reference')
    store.handleCanvasClick([0, 0])
    store.handleCanvasClick([4, 0])
    store.set({ referenceLength: 20, referenceUnit: 'm' })
    store.applyCalibration()
    expect(store.project.pixelsPerMeter).toBe(10)
    expect(store.project.cameras[0].position).toEqual([20, 10])
    expect(store.tool).toBe('select')
  })

  it('accepts a length in feet', () => {
    const store = editor()
    store.setTool('reference')
    store.handleCanvasClick([0, 0])
    store.handleCanvasClick([2, 0])
    store.set({ referenceLength: 10, referenceUnit: 'ft' })
    store.applyCalibration()
    expect(store.project.pixelsPerMeter).toBeCloseTo(100 / (10 / 3.280839895), 4)
  })
})

describe('undo and unsaved changes', () => {
  it('coalesces a drag into one step and returns to clean', () => {
    const store = editor()
    store.setTool('camera')
    store.handleCanvasClick([1, 1])
    store.markSaved()
    const id = store.project.cameras[0].id
    for (let x = 2; x <= 6; x++) { now += 20; store.move({ kind: 'camera', id }, [x, 1]) }
    expect(store.isDirty).toBe(true)
    store.undo()
    expect(store.project.cameras[0].position).toEqual([1, 1])
    expect(store.isDirty).toBe(false)
    store.redo()
    expect(store.project.cameras[0].position).toEqual([6, 1])
  })

  it('drops a selection that undo removed', () => {
    const store = editor()
    store.setTool('camera')
    store.handleCanvasClick([1, 1])
    store.undo()
    expect(store.project.cameras).toHaveLength(0)
    expect(store.selection).toBeNull()
  })
})

describe('floors', () => {
  it('copies the walls to a new floor and removes everything with a deleted one', () => {
    const store = editor()
    store.setTool('wall')
    store.handleCanvasClick([0, 0])
    store.handleCanvasClick([5, 0])
    tick()
    store.addFloor(false)
    expect(store.floorProject.walls).toHaveLength(1)
    expect(store.project.walls).toHaveLength(2)
    store.setTool('camera')
    store.handleCanvasClick([1, 1])
    tick()
    store.deleteFloor(store.currentFloorID!)
    expect(store.project.floors).toHaveLength(1)
    expect(store.project.walls).toHaveLength(1)
    expect(store.project.cameras).toHaveLength(0)
  })
})

describe('what the editor writes', () => {
  it('stays readable and keeps device passwords out of the CSV', () => {
    const doc = loadFixture('apple-full.camplan')
    const store = new ProjectStore(doc.project, () => now)
    store.importFloorPlan(doc.project.floorPlanImageData ?? 'aGVsbG8=', { width: 800, height: 600 })
    tick()
    store.setTool('camera')
    store.handleCanvasClick([3, 3])
    const saved = decodeCamPlan(encodeCamPlan({ ...doc, project: store.project }))
    expect(saved.project).toEqual(store.project)
    const csv = cameraCSV(installationSchedule(saved.project), 'en-US')
    expect(csv).not.toContain('not-a-real-password')
    expect(csv).not.toContain('fixture-user')
  })

  it('neutralises spreadsheet formulas typed into names', () => {
    const store = editor()
    store.setTool('camera')
    store.handleCanvasClick([1, 1])
    tick()
    store.edit('cameras', store.project.cameras[0].id, (c) => {
      c.name = '=HYPERLINK("http://example.invalid","x")'
      c.serialNumber = '-5'
      c.coverageAreaLabel = '@cmd'
    })
    const row = parseCSV(cameraCSV(installationSchedule(store.project), 'en-US'))[1]
    expect(row[2]).toBe('\'=HYPERLINK("http://example.invalid","x")')
    expect(row[3]).toBe("'@cmd")
    expect(row[6]).toBe('-5')
  })

  it('a new project saves in the Apple shape', () => {
    const text = encodeCamPlan(newDocument(new ProjectStore().project))
    expect(JSON.parse(text).formatVersion).toBe(1)
  })
})
