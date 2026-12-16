// The Smart Measure controller through the real ProjectStore: one undo step per accepted value,
// refused values change nothing, and ordinary drawing is untouched.
import { describe, expect, it } from 'vitest'
import { ProjectStore } from '../../src/shared/editor/store'
import { newID, newWall } from '../../src/shared/model/defaults'
import type { MeasurementTarget } from '../../src/shared/model/measure'
import type { Project, WallSegment } from '../../src/shared/model/types'
import { blankProject } from './smart-helpers'

const FT = 0.3048
function roomStore() {
  const pts: [number, number][] = [[0, 0], [10 * FT, 0], [10 * FT, 8 * FT], [0, 8 * FT]]
  const base = blankProject()
  const floorID = base.floors[0].id
  const walls: WallSegment[] = pts.map((p, i) => ({ ...newWall(p, pts[(i + 1) % 4]), floorID }))
  const project: Project = { ...base, walls }
  let now = 0
  const store = new ProjectStore(project, () => { now += 1000; return now })
  store.smart.setActive(true)
  return { store, walls }
}
const len = (p: Project, id: string) => { const w = p.walls.find((x) => x.id === id)!; return Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]) }
const target = (id: string): MeasurementTarget => ({ kind: 'wallLength', ids: [id], points: [] })

describe('Smart Measure through the store', () => {
  it('a typed length is one undo step and undo restores the exact original', () => {
    const { store, walls } = roomStore()
    const before = JSON.stringify(store.project.walls)
    store.smart.submit("14'", target(walls[0].id))
    expect(len(store.project, walls[0].id)).toBeCloseTo(14 * FT, 6)
    expect(store.project.measurements).toHaveLength(1)
    store.undo()
    expect(JSON.stringify(store.project.walls)).toBe(before)
    expect(store.project.measurements ?? []).toHaveLength(0)
    store.redo()
    expect(len(store.project, walls[0].id)).toBeCloseTo(14 * FT, 6)
  })

  it('undo keeps the wall selected and takes back only the typed value', () => {
    const { store, walls } = roomStore()
    store.select({ kind: 'wall', id: walls[0].id })
    store.smart.submit("14'", target(walls[0].id))
    store.undo()
    expect(store.selection).toEqual({ kind: 'wall', id: walls[0].id })
    expect(len(store.project, walls[0].id)).toBeCloseTo(10 * FT, 6)
  })

  it('an unreadable value changes nothing and creates no undo step', () => {
    const { store, walls } = roomStore()
    const before = JSON.stringify(store.project)
    const undoable = store.canUndo
    store.smart.submit('abc', target(walls[0].id))
    expect(JSON.stringify(store.project)).toBe(before)
    expect(store.canUndo).toBe(undoable)
  })

  it('a reading with no target goes to the inbox and can be assigned later', () => {
    const { store, walls } = roomStore()
    store.smart.receive({ providerID: 'keyboard', rawText: "12'", receivedAt: 100, method: 'unknown' })
    expect(store.smart.inbox).toHaveLength(1)
    expect(len(store.project, walls[0].id)).toBeCloseTo(10 * FT, 6)
    store.smart.assign(store.smart.inbox[0], target(walls[0].id))
    expect(store.smart.inbox).toHaveLength(0)
    expect(len(store.project, walls[0].id)).toBeCloseTo(12 * FT, 6)
  })

  it('keeping a room rectangular makes the opposite wall follow', () => {
    const { store, walls } = roomStore()
    expect(store.smart.keepRectangular(walls[0].id)).toBe(true)
    store.smart.submit("14'", target(walls[0].id))
    expect(len(store.project, walls[2].id)).toBeCloseTo(14 * FT, 6)
    expect(len(store.project, walls[1].id)).toBeCloseTo(8 * FT, 6)
  })

  it('a project with no measurement data stays at format-neutral shape', () => {
    const { store } = roomStore()
    expect(store.project.measurements).toBeUndefined()
    expect(store.project.constraints).toBeUndefined()
    expect(store.project.surveys).toBeUndefined()
  })

  it('a survey can be started and resumes where it left off', () => {
    const { store, walls } = roomStore()
    store.smart.startSurvey(walls[0].id)
    const items = store.smart.surveyItems
    expect(items.length).toBeGreaterThan(0)
    store.smart.armNextSurveyItem()
    const first = store.smart.session!.target
    store.smart.submit("11'", first)
    expect(store.smart.surveyItems.filter((i) => i.state === 'done')).toHaveLength(1)
    store.smart.armNextSurveyItem()
    expect(JSON.stringify(store.smart.session!.target)).not.toBe(JSON.stringify(first))
  })

  it('an armed capture for a deleted target goes to the inbox instead', () => {
    const { store, walls } = roomStore()
    store.smart.arm(target(walls[0].id))
    store.update((p) => { p.walls = p.walls.filter((w) => w.id !== walls[0].id) })
    store.smart.receive({ providerID: 'keyboard', rawText: "9'", receivedAt: 200, method: 'unknown' })
    expect(store.smart.inbox).toHaveLength(1)
    expect(newID()).toBeTruthy()
  })
})

describe('survey order and custom items', () => {
  function surveyStore() {
    const ctx = roomStore()
    ctx.store.smart.startSurvey(ctx.walls[0].id)
    return ctx
  }

  it('moves an item up and down and remembers the order', () => {
    const { store } = surveyStore()
    const before = store.smart.surveyItems.map((i) => i.key)
    store.smart.moveSurveyItem(before[2], -1)
    const after = store.smart.surveyItems.map((i) => i.key)
    expect(after[1]).toBe(before[2])
    expect(after[2]).toBe(before[1])
    store.smart.moveSurveyItem(after[0], -1)                    // the first can't move up
    expect(store.smart.surveyItems.map((i) => i.key)).toEqual(after)
    store.undo()                                                // one undo step per move
    expect(store.smart.surveyItems.map((i) => i.key)).toEqual(before)
  })

  it('adds a custom item, measures it, and removes it again', () => {
    const { store, walls } = surveyStore()
    const count = store.smart.surveyItems.length
    store.smart.addCustomSurveyItem('Thickness of north wall', { kind: 'wallThickness', ids: [walls[0].id], points: [] })
    const items = store.smart.surveyItems
    expect(items).toHaveLength(count + 1)
    const custom = items.find((i) => i.key.startsWith('custom:'))!
    expect(custom).toMatchObject({ label: 'Thickness of north wall', state: 'pending' })
    store.smart.submit('6 in', custom.target)
    expect(store.smart.surveyItems.find((i) => i.key === custom.key)!.state).toBe('done')
    store.smart.removeCustomSurveyItem(custom.key)
    expect(store.smart.surveyItems).toHaveLength(count)
    expect(store.project.surveys![0].customItems ?? []).toHaveLength(0)
  })

  it('writes no order or customItems key until they are used, and keeps them through save and load', async () => {
    const { decodeCamPlan, encodeCamPlan, newDocument } = await import('../../src/shared/format/camplan')
    const { store, walls } = surveyStore()
    expect(JSON.parse(encodeCamPlan(newDocument(store.project))).project.surveys[0]).not.toHaveProperty('order')
    store.smart.addCustomSurveyItem('Extra', { kind: 'wallThickness', ids: [walls[1].id], points: [] })
    store.smart.moveSurveyItem(store.smart.surveyItems[1].key, 1)
    const reread = decodeCamPlan(encodeCamPlan(newDocument(store.project))).project.surveys![0]
    expect(reread.customItems).toHaveLength(1)
    expect(reread.order!.length).toBe(store.smart.surveyItems.length)
    store.smart.removeCustomSurveyItem(reread.customItems![0].key)
    const cleaned = JSON.parse(encodeCamPlan(newDocument(store.project))).project.surveys[0]
    expect(cleaned).not.toHaveProperty('customItems')
  })
})

describe('calibration with verified or locked dimensions', () => {
  function calibrated() {
    const ctx = roomStore()
    ctx.store.smart.keepRectangular(ctx.walls[0].id)
    ctx.store.smart.lockValue = true
    ctx.store.smart.submit("14'", target(ctx.walls[0].id))
    ctx.store.smart.lockValue = false
    ctx.store.importFloorPlan('aGVsbG8=', { width: 800, height: 600 })
    ctx.store.set({ referenceLength: 20, referenceUnit: 'm' })
    ctx.store.referenceStart = [0, 0]; ctx.store.referenceEnd = [10, 0]      // a 10 m line, declared to be 20 m
    return ctx
  }

  it('asks first, and does nothing until the user continues', () => {
    const { store, walls } = calibrated()
    const before = JSON.stringify(store.project)
    store.requestCalibration()
    expect(store.calibrationWarningCount).toBeGreaterThan(0)
    expect(JSON.stringify(store.project)).toBe(before)
    store.cancelCalibration()
    expect(store.calibrationWarningCount).toBeNull()
    expect(JSON.stringify(store.project)).toBe(before)
    expect(walls.length).toBe(4)
  })

  it('rescales the locked length with the plan so the rule stays satisfied, and demotes verified readings', () => {
    const { store, walls } = calibrated()
    store.smart.markVerified = true
    store.smart.submit("15'", target(walls[0].id))
    store.smart.markVerified = false
    const lengthBefore = len(store.project, walls[0].id)
    const rule = () => store.project.constraints!.find((c) => c.kind === 'wallLength')
    const ruleBefore = rule()?.value
    store.requestCalibration()
    store.applyCalibration()
    const factor = len(store.project, walls[0].id) / lengthBefore
    expect(factor).not.toBeCloseTo(1)
    if (ruleBefore !== undefined) expect(rule()!.value).toBeCloseTo(ruleBefore * factor, 9)
    expect(store.project.measurements!.some((m) => m.status === 'verified')).toBe(false)
    expect(store.calibrationWarningCount).toBeNull()
  })

  it('applies at once when nothing was locked or verified', () => {
    const { store } = roomStore()
    store.importFloorPlan('aGVsbG8=', { width: 800, height: 600 })
    store.set({ referenceLength: 20, referenceUnit: 'm' })
    store.referenceStart = [0, 0]; store.referenceEnd = [10, 0]
    store.requestCalibration()
    expect(store.calibrationWarningCount).toBeNull()
    expect(store.canApplyCalibration).toBe(false)           // applied: the reference line is cleared
  })
})
