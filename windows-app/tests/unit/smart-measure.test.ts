import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decodeCamPlan, encodeCamPlan, newDocument } from '../../src/shared/format/camplan'
import { newID, newWall } from '../../src/shared/model/defaults'
import type { Door, Project, WallSegment } from '../../src/shared/model/types'
import type { Reading } from '../../src/shared/model/measure'
import { formatMicrometers, parseMeasurement } from '../../src/shared/measure/parse'
import { WallTopology } from '../../src/shared/geometry/smart/topology'
import { isStale, newConstraint, propose, type Anchor, type GeometryOutcome } from '../../src/shared/geometry/smart/engine'
import { analyzeRoom } from '../../src/shared/geometry/smart/advisor'
import { nextPending, surveyItems, wallNames } from '../../src/shared/geometry/smart/survey'
import { setCeilingHeight, setOpening } from '../../src/shared/geometry/smart/edits'
import { newSession, processReading, type CaptureSession } from '../../src/shared/geometry/smart/pipeline'
import { KeyboardCaptureBuffer, ReekonMeasurementProvider, SimulatedMeasurementProvider } from '../../src/shared/geometry/smart/providers'
import { blankProject } from './smart-helpers'

const FT = 0.3048
const floor = newID()
const wall = (a: [number, number], b: [number, number]): WallSegment => ({ ...newWall(a, b), floorID: floor })
const polygon = (pts: [number, number][]) => pts.map((p, i) => wall(p, pts[(i + 1) % pts.length]))
const project = (walls: WallSegment[]): Project => ({ ...blankProject(), walls })
const lengthOf = (p: Project, id: string) => { const w = p.walls.find((x) => x.id === id)!; return Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]) }

function rectangle(w = 10 * FT, h = 8 * FT) {
  const walls = polygon([[0, 0], [w, 0], [w, h], [0, h]])
  const p = project(walls)
  p.constraints = [newConstraint('rectangle', { wallIDs: walls.map((x) => x.id), locked: true, floorID: floor })]
  return { p, walls }
}
const lengthRequest = (w: WallSegment, meters: number, anchor: Anchor = 'auto', lock = false, replace = false) =>
  ({ floorID: floor, constraint: newConstraint('wallLength', { wallIDs: [w.id], value: meters, locked: lock }), anchor, persist: lock, replaceExisting: replace })
const ok = (o: GeometryOutcome) => { if (!o.ok) throw new Error(`refused: ${o.diagnosis.message}`); return o.proposal }
const refused = (o: GeometryOutcome) => { if (o.ok) throw new Error('expected a refusal'); return o.diagnosis }

describe('Smart Measure: unit parsing (shared fixtures)', () => {
  const fixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/smart-measure/parse-cases.json'), 'utf8'))
  for (const c of fixture.cases) {
    it(`${JSON.stringify(c.input)} (${c.unit})`, () => {
      const r = parseMeasurement(c.input, c.unit)
      if (c.micrometers !== undefined) expect(r).toEqual({ ok: true, micrometers: c.micrometers })
      else expect(r).toEqual({ ok: false, reason: c.failure })
    })
  }
  for (const f of fixture.formats) it(`formats ${f.micrometers} as ${f.text}`, () => expect(formatMicrometers(f.micrometers, f.unit)).toBe(f.text))
  it('formatting then parsing is stable for every 1/16 inch', () => {
    for (let n = 1; n <= 5000; n++) {
      const v = Math.round(n * 1587.5)
      const text = formatMicrometers(v, 'feet')
      const back = parseMeasurement(text)
      expect(back.ok).toBe(true)
      if (back.ok) expect(formatMicrometers(back.micrometers, 'feet')).toBe(text)
    }
  })
})

describe('Smart Measure: topology', () => {
  it('a rectangle has four shared corners and one room', () => {
    const walls = polygon([[0, 0], [4, 0], [4, 3], [0, 3]])
    const topo = new WallTopology(walls)
    expect(topo.positions).toHaveLength(4)
    const rooms = topo.rooms()
    expect(rooms).toHaveLength(1)
    expect(rooms[0].area).toBeCloseTo(12, 9)
    expect(rooms[0].perimeter).toBeCloseTo(14, 9)
    expect(rooms[0].corners).toHaveLength(4)
  })
  it('walls a few millimetres apart are not merged', () => {
    const a = wall([0, 0], [4, 0])
    expect(new WallTopology([a, wall([4.01, 0], [4.01, 3])]).positions).toHaveLength(4)
    expect(new WallTopology([a, wall([4.0005, 0], [4.0005, 3])]).positions).toHaveLength(3)
  })
  it('a T-junction is an attachment and splits the room', () => {
    const walls = [...polygon([[0, 0], [6, 0], [6, 3], [0, 3]]), wall([3, 0], [3, 3])]
    const topo = new WallTopology(walls)
    expect(topo.attachments).toHaveLength(2)
    const rooms = topo.rooms()
    expect(rooms).toHaveLength(2)
    rooms.forEach((r) => expect(r.area).toBeCloseTo(9, 9))
  })
  it('an L-shape is one room with six corners; an open chain has none', () => {
    const rooms = new WallTopology(polygon([[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]])).rooms()
    expect(rooms).toHaveLength(1)
    expect(rooms[0].area).toBeCloseTo(12, 9)
    expect(rooms[0].corners).toHaveLength(6)
    expect(new WallTopology([wall([0, 0], [4, 0]), wall([4, 0], [4, 3])]).rooms()).toHaveLength(0)
  })
})

describe('Smart Measure: geometry engine', () => {
  it('a rectangle grows from the start anchor; the opposite wall follows and the other side holds', () => {
    const { p, walls } = rectangle()
    const r = ok(propose(lengthRequest(walls[0], 14 * FT, 'start'), p)).project
    expect(lengthOf(r, walls[0].id)).toBeCloseTo(14 * FT, 6)
    expect(lengthOf(r, walls[2].id)).toBeCloseTo(14 * FT, 6)
    expect(lengthOf(r, walls[1].id)).toBeCloseTo(8 * FT, 6)
    expect(lengthOf(r, walls[3].id)).toBeCloseTo(8 * FT, 6)
    expect(r.walls[0].start).toEqual(p.walls[0].start)
    expect(r.walls[0].end).toEqual(r.walls[1].start)
    expect(r.walls[2].end).toEqual(r.walls[3].start)
  })
  it('the centre anchor grows both ways', () => {
    const { p, walls } = rectangle()
    const r = ok(propose(lengthRequest(walls[0], 14 * FT, 'center'), p)).project
    expect((r.walls[0].start[0] + r.walls[0].end[0]) / 2).toBeCloseTo((p.walls[0].start[0] + p.walls[0].end[0]) / 2, 6)
  })
  it('without a rectangle constraint only connected walls follow; the room is not squared up', () => {
    const { p: p0, walls } = rectangle()
    const p = { ...p0, constraints: [] }
    const r = ok(propose(lengthRequest(walls[0], 14 * FT, 'start'), p)).project
    expect(lengthOf(r, walls[2].id)).toBeCloseTo(10 * FT, 9)
    expect(r.walls[1].end).toEqual(p.walls[1].end)
  })
  it('doors keep their width and their distance from the reference corner, for every anchor', () => {
    const { p, walls } = rectangle(12 * FT, 8 * FT)
    const door: Door = { id: newID(), wallID: walls[0].id, kind: 'Door', widthMeters: 3 * FT, centerOffsetMeters: 3.5 * FT, hingeAtStart: true, opensLeft: true }
    for (const anchor of ['start', 'end', 'center'] as const) {
      const r = ok(propose(lengthRequest(walls[0], 15 * FT, anchor), { ...p, doors: [door] })).project
      expect(r.doors[0].widthMeters).toBeCloseTo(3 * FT, 12)
      expect(r.doors[0].centerOffsetMeters).toBeCloseTo(3.5 * FT, 12)
    }
  })
  it('an opening measured from the end keeps that distance when the wall grows', () => {
    const { p, walls } = rectangle(12 * FT, 8 * FT)
    const door: Door = { id: newID(), wallID: walls[0].id, kind: 'Door', widthMeters: 3 * FT, centerOffsetMeters: 12 * FT - 3.5 * FT, hingeAtStart: true, opensLeft: true }
    const withRule = { ...p, doors: [door], constraints: [...p.constraints!, newConstraint('openingOffset', { refs: [{ wallID: walls[0].id, end: 1 }], openingID: door.id, floorID: floor })] }
    const r = ok(propose(lengthRequest(walls[0], 15 * FT, 'start'), withRule)).project
    expect(r.doors[0].centerOffsetMeters).toBeCloseTo(15 * FT - 3.5 * FT, 9)
  })
  it('shrinking past an opening is refused', () => {
    const { p, walls } = rectangle(12 * FT, 8 * FT)
    const door: Door = { id: newID(), wallID: walls[0].id, kind: 'Door', widthMeters: 3 * FT, centerOffsetMeters: 9 * FT, hingeAtStart: true, opensLeft: true }
    const d = refused(propose(lengthRequest(walls[0], 6 * FT, 'start'), { ...p, doors: [door] }))
    expect(d.reason).toBe('openingInvalid')
    expect(d.resolutions).toContain('resizeOpening')
  })
  it('a reading that contradicts a locked opposite wall is explained, not averaged', () => {
    const { p, walls } = rectangle(12 * FT, 8 * FT)
    const lock = newConstraint('wallLength', { wallIDs: [walls[2].id], value: 12 * FT, locked: true, floorID: floor })
    const d = refused(propose(lengthRequest(walls[0], 12 * FT + 2 * 0.0254, 'start'), { ...p, constraints: [...p.constraints!, lock] }))
    expect(d.reason).toBe('conflict')
    expect(d.conflictingConstraintIDs).toContain(lock.id)
    expect(d.message).toContain('rectangular')
    expect(d.resolutions).toEqual(expect.arrayContaining(['keepPending', 'remeasure']))
  })
  it('a locked length needs explicit replacement', () => {
    const { p: p0, walls } = rectangle(12 * FT, 8 * FT)
    const p = { ...p0, constraints: [] }
    const locked = ok(propose(lengthRequest(walls[0], 13 * FT, 'start', true), p)).project
    expect(locked.constraints).toHaveLength(1)
    expect(refused(propose(lengthRequest(walls[0], 14 * FT, 'start'), locked)).reason).toBe('locked')
    const replaced = ok(propose(lengthRequest(walls[0], 14 * FT, 'start', true, true), locked)).project
    expect(replaced.constraints).toHaveLength(1)
    expect(lengthOf(replaced, walls[0].id)).toBeCloseTo(14 * FT, 6)
  })
  it('invalid values are refused and a missing target is reported', () => {
    const { p, walls } = rectangle()
    for (const v of [0, -1, NaN, Infinity, 0.001, 500]) expect(propose(lengthRequest(walls[0], v), p).ok).toBe(false)
    expect(refused(propose(lengthRequest(wall([0, 0], [1, 0]), 3), p)).reason).toBe('unknownTarget')
  })
  it('a stale proposal is detected', () => {
    const { p, walls } = rectangle()
    const proposal = ok(propose(lengthRequest(walls[0], 4), p))
    expect(isStale(proposal, p)).toBe(false)
    expect(isStale(proposal, { ...p, walls: p.walls.map((w, i) => (i === 1 ? { ...w, heightMeters: w.heightMeters + 1 } : w)) })).toBe(true)
  })
  it('a wall cannot be pulled through another wall', () => {
    const walls = [...polygon([[0, 0], [4, 0], [4, 3], [0, 3]]), wall([5, -1], [5, 4])]
    expect(refused(propose(lengthRequest(walls[0], 7, 'start'), project(walls))).reason).toBe('selfIntersection')
  })
  it('a diagonal fixes a quadrilateral; an impossible diagonal is refused', () => {
    const walls = polygon([[0, 0], [4, 0], [4, 3], [0, 3]])
    const p = project(walls)
    p.constraints = [4, 3, 4, 3].map((v, i) => newConstraint('wallLength', { wallIDs: [walls[i].id], value: v, locked: true, floorID: floor }))
    const refs = [{ wallID: walls[0].id, end: 0 as const }, { wallID: walls[1].id, end: 1 as const }]
    const req = (v: number) => ({ floorID: floor, constraint: newConstraint('distance', { refs, value: v }), anchor: 'start' as const, persist: true })
    const r = ok(propose(req(5.4), p)).project
    expect(Math.hypot(r.walls[1].end[0] - r.walls[0].start[0], r.walls[1].end[1] - r.walls[0].start[1])).toBeCloseTo(5.4, 6)
    ;[4, 3, 4, 3].forEach((v, i) => expect(lengthOf(r, walls[i].id)).toBeCloseTo(v, 6))
    expect(new WallTopology(r.walls).rooms()[0].signedArea).toBeGreaterThan(0)
    expect(propose(req(8), p).ok).toBe(false)
  })
  it('an angle constraint sets a corner', () => {
    const walls = polygon([[0, 0], [4, 0], [4, 3], [0, 3]])
    const c = newConstraint('angle', { wallIDs: [walls[0].id, walls[1].id], value: (100 * Math.PI) / 180 })
    const r = ok(propose({ floorID: floor, constraint: c, anchor: 'start', persist: true }, project(walls))).project
    const topo = new WallTopology(r.walls)
    const s = topo.positions[topo.sharedVertex(walls[0].id, walls[1].id)!]
    const u = [r.walls[0].start[0] - s[0], r.walls[0].start[1] - s[1]], v = [r.walls[1].end[0] - s[0], r.walls[1].end[1] - s[1]]
    expect(Math.abs(Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]))).toBeCloseTo((100 * Math.PI) / 180, 6)
  })
  it('a T-junction slides along its host wall when the host is lengthened', () => {
    const walls = [...polygon([[0, 0], [6, 0], [6, 3], [0, 3]]), wall([3, 0], [3, 3])]
    const r = ok(propose(lengthRequest(walls[0], 8, 'start'), project(walls))).project
    const tip = r.walls[4].start
    expect(tip[1]).toBeCloseTo(r.walls[0].start[1], 6)
    expect(tip[0]).toBeGreaterThanOrEqual(r.walls[0].start[0])
    expect(tip[0]).toBeLessThanOrEqual(r.walls[0].end[0])
  })
  it('unknown fields on walls survive an edit', () => {
    const { p, walls } = rectangle()
    const tagged = { ...p, walls: p.walls.map((w) => ({ ...w, xFuture: 'keep' }) as WallSegment) }
    const r = ok(propose(lengthRequest(walls[0], 14 * FT, 'start'), tagged)).project
    expect(r.walls.every((w) => (w as unknown as { xFuture: string }).xFuture === 'keep')).toBe(true)
  })
  it('100 resizes of a rectangle never drift or break it', () => {
    let { p, walls } = rectangle()
    let seed = 7
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
    for (let i = 0; i < 100; i++) {
      const o = propose(lengthRequest(walls[Math.floor(rnd() * 4)], 1.5 + rnd() * 7.5, (['start', 'end', 'center', 'auto'] as const)[Math.floor(rnd() * 4)]), p)
      if (o.ok) p = o.proposal.project
    }
    expect(new WallTopology(p.walls).positions).toHaveLength(4)
    assertRectangle(p.walls)
  })
  for (const seed of [1, 2, 3, 4, 5]) {
    it(`random edit sequences keep every invariant (seed ${seed})`, () => {
      let s = seed
      const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32 }
      let { p, walls } = rectangle(2 + rnd() * 6, 2 + rnd() * 4)
      p = { ...p, doors: [{ id: newID(), wallID: walls[0].id, kind: 'Door', widthMeters: 0.8, centerOffsetMeters: 0.6, hingeAtStart: true, opensLeft: true }] }
      for (let i = 0; i < 40; i++) {
        const before = p
        const w = walls[Math.floor(rnd() * 4)], v = 0.5 + rnd() * 11.5, lock = rnd() < 0.5
        const o = propose(lengthRequest(w, v, (['start', 'end', 'center', 'auto'] as const)[Math.floor(rnd() * 4)], lock, true), p)
        if (o.ok) {
          p = o.proposal.project
          p.walls.forEach((x) => expect([...x.start, ...x.end].every(Number.isFinite)).toBe(true))
          assertRectangle(p.walls)
          expect(new WallTopology(p.walls).positions).toHaveLength(4)
          const len = lengthOf(p, p.walls[0].id)
          p.doors.forEach((d) => { expect(d.centerOffsetMeters - d.widthMeters / 2).toBeGreaterThanOrEqual(-1e-9); expect(d.centerOffsetMeters + d.widthMeters / 2).toBeLessThanOrEqual(len + 1e-9) })
          if (lock) expect(lengthOf(p, w.id)).toBeCloseTo(v, 5)
          const reopened = decodeCamPlan(encodeCamPlan(newDocument(p))).project
          expect(reopened.walls).toEqual(p.walls)
          expect(reopened.constraints).toEqual(p.constraints)
        } else expect(p).toBe(before)
      }
    })
  }
})

function assertRectangle(walls: WallSegment[]) {
  const s = walls.map((w) => [w.end[0] - w.start[0], w.end[1] - w.start[1]])
  for (let i = 0; i < 4; i++) {
    const a = s[i], b = s[(i + 1) % 4]
    expect(Math.abs((a[0] * b[0] + a[1] * b[1]) / Math.max(Math.hypot(...(a as [number, number])) * Math.hypot(...(b as [number, number])), 1e-12))).toBeLessThan(1e-6)
  }
  const len = (i: number) => Math.hypot(s[i][0], s[i][1])
  expect(len(0)).toBeCloseTo(len(2), 6)
  expect(len(1)).toBeCloseTo(len(3), 6)
}

describe('Smart Measure: advisor, surveys and single-property edits', () => {
  it('asks for the minimum and prefers wall lengths', () => {
    const walls = polygon([[0, 0], [4, 0], [4, 3], [0, 3]])
    const topo = new WallTopology(walls)
    const room = topo.rooms()[0]
    const none = analyzeRoom(room, topo, [])
    expect(none.remainingShapeDOF).toBe(5)
    expect(none.suggestions).toHaveLength(5)
    expect(none.suggestions.filter((s) => s.kind === 'diagonal')).toHaveLength(1)
    expect(none.suggestions.filter((s) => s.kind === 'wallLength')).toHaveLength(4)
    const r = analyzeRoom(room, topo, [newConstraint('rectangle', { wallIDs: walls.map((w) => w.id) })])
    expect(r.suggestions).toHaveLength(2)
    expect(r.suggestions.every((s) => s.kind === 'wallLength')).toBe(true)
  })
  it('skipped measurements are replaced by alternatives; a determined room needs nothing', () => {
    const walls = polygon([[0, 0], [4, 0], [4, 3], [0, 3]])
    const topo = new WallTopology(walls)
    const rect = newConstraint('rectangle', { wallIDs: walls.map((w) => w.id) })
    const skip = new Set(walls.map((w) => `wallLength:${w.id}`))
    const r = analyzeRoom(topo.rooms()[0], topo, [rect], skip)
    expect(r.suggestions.length).toBeGreaterThan(0)
    expect(r.suggestions.every((s) => s.kind !== 'wallLength')).toBe(true)
    const known = [0, 1].map((i) => newConstraint('wallLength', { wallIDs: [walls[i].id], value: i === 0 ? 4 : 3 }))
    const done = analyzeRoom(topo.rooms()[0], topo, [rect, ...known])
    expect(done.isFullyDetermined && done.suggestions.length === 0).toBe(true)
  })
  it('the survey checklist follows walls and openings, resumes after save, and remembers skips', () => {
    const { p: p0, walls } = rectangle(12 * FT, 8 * FT)
    const p: Project = { ...p0, constraints: [], doors: [{ id: newID(), wallID: walls[0].id, kind: 'Door', widthMeters: 0.9, centerOffsetMeters: 1, hingeAtStart: true, opensLeft: true }],
      windows: [{ id: newID(), wallID: walls[1].id, widthMeters: 1.2, centerOffsetMeters: 1, sillHeightMeters: 0.9, heightMeters: 1.2 }] }
    const survey = { id: newID(), floorID: floor, wallIDs: walls.map((w) => w.id), skippedKeys: [] as string[] }
    let items = surveyItems(survey, p)
    expect(items.filter((i) => i.target.kind === 'wallLength')).toHaveLength(4)
    expect(items.some((i) => i.target.kind === 'ceilingHeight')).toBe(true)
    expect(items.filter((i) => i.target.kind === 'openingWidth')).toHaveLength(2)
    expect(items.some((i) => i.target.kind === 'sillHeight')).toBe(true)
    expect(items.some((i) => i.target.kind === 'diagonal')).toBe(true)
    expect(new Set(wallNames(walls))).toEqual(new Set(['North', 'East', 'South', 'West']))
    expect(items.every((i) => i.state === 'pending')).toBe(true)
    const reading: Reading = { id: newID(), floorID: floor, rawText: "12'", valueMicrometers: 3657600, source: 'manual', method: 'manual', capturedAt: 1, reference: 'centerline', status: 'manual', notes: '', target: { kind: 'wallLength', ids: [walls[0].id], points: [] } }
    const reopened = decodeCamPlan(encodeCamPlan(newDocument({ ...p, measurements: [reading] }))).project
    items = surveyItems({ ...survey, skippedKeys: ['ceilingHeight'] }, reopened)
    expect(items.find((i) => i.target.kind === 'wallLength' && i.target.ids[0] === walls[0].id)?.state).toBe('done')
    expect(items.find((i) => i.key === 'ceilingHeight')?.state).toBe('skipped')
    expect(nextPending(items)?.target.ids[0]).not.toBe(walls[0].id)
  })
  it('ceiling height applies to the room only, and openings are validated', () => {
    const { p, walls } = rectangle()
    const other = wall([10, 0], [14, 0])
    const r = ok(setCeilingHeight(walls.map((w) => w.id), 3.2, undefined, { ...p, walls: [...p.walls, other] })).project
    expect(r.walls.slice(0, 4).every((w) => w.heightMeters === 3.2)).toBe(true)
    expect(r.walls[4].heightMeters).toBe(other.heightMeters)
    expect(setCeilingHeight(walls.map((w) => w.id), NaN, undefined, p).ok).toBe(false)
    const rr = rectangle(4, 3)
    const door: Door = { id: newID(), wallID: rr.walls[0].id, kind: 'Door', widthMeters: 0.9, centerOffsetMeters: 1, hingeAtStart: true, opensLeft: true }
    const withDoor = { ...rr.p, doors: [door] }
    expect(ok(setOpening(door.id, 'width', 1.2, undefined, withDoor)).project.doors[0].widthMeters).toBe(1.2)
    expect(refused(setOpening(door.id, 'width', 5, undefined, withDoor)).reason).toBe('openingInvalid')
    expect(refused(setOpening(door.id, 'offset', 3.9, undefined, withDoor)).reason).toBe('openingInvalid')
  })
})

describe('Smart Measure: capture pipeline and providers', () => {
  const sessionFor = (w: WallSegment, extra: Partial<CaptureSession> = {}) => newSession({ floorID: floor, armedAt: 100, target: { kind: 'wallLength', ids: [w.id], points: [] }, anchor: 'start', ...extra })
  const event = (text: string, at = 101, providerID = 'simulated') => ({ providerID, rawText: text, receivedAt: at, method: 'tape' })
  const run = (e: ReturnType<typeof event>, s: CaptureSession | undefined, p: Project, f: string | undefined = floor, recent: Reading[] = []) => processReading(e, s, f, p, recent, 'feet')

  it('a simulated reading and a typed reading with the same value give the same geometry', () => {
    const { p, walls } = rectangle()
    const a = run(event("14'"), sessionFor(walls[0]), p), b = run(event("14'", 101, 'manual'), sessionFor(walls[0]), p)
    if (a.kind !== 'assigned' || b.kind !== 'assigned') throw new Error('not assigned')
    expect(ok(a.outcome).project.walls).toEqual(ok(b.outcome).project.walls)
  })
  it('unreadable text is rejected, not stored', () => {
    const { p, walls } = rectangle()
    for (const t of ['abc', '-4', '', '0', '999 m', 'NaN']) expect(run(event(t), sessionFor(walls[0]), p).kind).toBe('rejected')
  })
  it('a duplicate within half a second is dropped; a later one is not', () => {
    const { p, walls } = rectangle()
    const first = run(event("14'", 101), sessionFor(walls[0]), p)
    if (first.kind !== 'assigned') throw new Error('x')
    expect(run(event("14'", 101.2), sessionFor(walls[0]), p, floor, [first.reading]).kind).toBe('duplicate')
    expect(run(event("14'", 102), sessionFor(walls[0]), p, floor, [first.reading]).kind).toBe('assigned')
  })
  it('late, mismatched or orphaned readings go to the inbox, never to geometry', () => {
    const { p, walls } = rectangle()
    const inbox = (r: ReturnType<typeof run>, why: string) => { if (r.kind !== 'inbox') throw new Error(`expected inbox: ${why}`); expect(r.reason).toContain(why); expect(r.reading.target).toBeUndefined() }
    inbox(run(event("14'"), undefined, p), 'No target')
    inbox(run(event("14'", 99), sessionFor(walls[0]), p), 'before')
    inbox(run(event("14'"), sessionFor(walls[0]), p, newID()), 'floor')
    inbox(run(event("14'"), sessionFor(walls[0]), { ...p, walls: p.walls.filter((w) => w.id !== walls[0].id) }), 'no longer exists')
  })
  it('a refused edit still hands back the reading', () => {
    const { p, walls } = rectangle(12 * FT, 8 * FT)
    const withDoor = { ...p, doors: [{ id: newID(), wallID: walls[0].id, kind: 'Door' as const, widthMeters: 3 * FT, centerOffsetMeters: 9 * FT, hingeAtStart: true, opensLeft: true }] }
    const r = run(event("6'"), sessionFor(walls[0]), withDoor)
    if (r.kind !== 'assigned') throw new Error('x')
    expect(r.outcome.ok).toBe(false)
    expect(r.reading.valueMicrometers).toBe(1828800)
    expect(r.reading.rawText).toBe("6'")
  })
  it('the keyboard buffer splits on delimiters and idle gaps', () => {
    const b = new KeyboardCaptureBuffer()
    expect(b.feed("12' 4 1/", 0)).toEqual([])
    expect(b.feed('2"\n3771.9 mm\r', 0.1)).toEqual(['12\' 4 1/2"', '3771.9 mm'])
    expect(b.feed('9\' 6"', 1)).toEqual([])
    expect(b.flushIfIdle(1.1)).toBeUndefined()
    expect(b.flushIfIdle(1.6)).toBe('9\' 6"')
  })
  it('the simulated provider runs scenarios through events and is honest about itself', () => {
    const sim = new SimulatedMeasurementProvider()
    const got: string[] = []
    sim.onEvent = (e) => got.push(e.rawText)
    sim.schedule = (_d, w) => w()
    expect(sim.isSimulated && sim.displayName.includes('not real')).toBe(true)
    sim.emit("5'")
    expect(got).toEqual([])
    sim.connect()
    sim.play(SimulatedMeasurementProvider.scenario('disconnect'))
    expect(got).toEqual(["10'", "12'"])
    got.length = 0
    sim.play(SimulatedMeasurementProvider.scenario('burst'))
    expect(got).toHaveLength(8)
  })
  it('native REEKON is honestly unavailable', () => {
    const r = new ReekonMeasurementProvider()
    expect(r.status.state).toBe('unavailable')
    expect(r.capabilities.size).toBe(0)
    expect(r.isSimulated).toBe(false)
  })
})

describe('Smart Measure: persistence', () => {
  it('projects without measurement data are written as version 1 with no new keys', () => {
    const { p } = rectangle()
    const text = encodeCamPlan(newDocument({ ...p, constraints: [] }))
    expect(text).toContain('"formatVersion":1')
    for (const key of ['measurements', 'constraints', 'surveys']) expect(text).not.toContain(`"${key}"`)
  })
  it('measurement data forces version 2 and round-trips', () => {
    const { p, walls } = rectangle()
    const reading: Reading = { id: newID(), floorID: floor, rawText: '14\' 0"', valueMicrometers: 4267200, source: 'manual', method: 'manual', capturedAt: 123.5, reference: 'centerline', status: 'verified', notes: '', target: { kind: 'wallLength', ids: [walls[0].id], points: [] } }
    const full = { ...p, measurements: [reading], surveys: [{ id: newID(), floorID: floor, wallIDs: walls.map((w) => w.id), skippedKeys: ['ceilingHeight'] }] }
    const text = encodeCamPlan(newDocument(full))
    expect(text).toContain('"formatVersion":2')
    const back = decodeCamPlan(text).project
    expect(back.measurements).toEqual(full.measurements)
    expect(back.constraints).toEqual(full.constraints)
    expect(back.surveys).toEqual(full.surveys)
  })
  it('an unknown constraint kind, status and extra key survive a read-write cycle', () => {
    const json = `{"formatVersion":2,"savedAt":"2026-01-01T00:00:00Z","project":{"constraints":[{"id":"6F0E2B3A-0000-4000-8000-000000000001","kind":"futureKind","locked":true,"xFuture":7}],
      "measurements":[{"id":"6F0E2B3A-0000-4000-8000-000000000002","rawText":"1m","valueMicrometers":1000000,"status":"someNewStatus"}]}}`
    const doc = decodeCamPlan(json)
    const again = decodeCamPlan(encodeCamPlan(doc)).project
    expect(again.constraints![0].kind).toBe('futureKind')
    expect((again.constraints![0] as unknown as { xFuture: number }).xFuture).toBe(7)
    expect(again.measurements![0].status).toBe('someNewStatus')
  })
  it('a newer version is still refused', () => {
    expect(() => decodeCamPlan('{"formatVersion":3,"savedAt":"2026-01-01T00:00:00Z","project":{}}')).toThrow('newer version')
  })
})
