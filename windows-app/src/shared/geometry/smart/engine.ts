// Applies one precision edit as a transaction: build constraints → solve → validate → diff.
// Mirrors `GeometryEngine.swift`. `propose` is a pure function of its inputs; committing is a single
// replacement of the project value, so a failed or stale proposal can never leave partial geometry.
import type { Door, Point, Project, UUID, WallSegment, WallWindow } from '../../model/types'
import type { GeometryConstraint, MeasurementTarget, Reading, VertexRef } from '../../model/measure'
import { Status } from '../../model/measure'
import { newID } from '../../model/defaults'
import { formatMicrometers, type LengthUnit } from '../../measure/parse'
import { Room, WallTopology, roomKey, wallLengthOf } from './topology'
import { rankOf, solve, type SolverRow } from './solver'

export type Anchor = 'start' | 'end' | 'center' | 'auto'
export type Resolution = 'remeasure' | 'keepPending' | 'reviewPrevious' | 'replaceExisting' | 'unlockConstraint' | 'captureDiagonal' | 'chooseAnchor' | 'resizeOpening'
export type Reason = 'invalidValue' | 'unknownTarget' | 'conflict' | 'cannotSolve' | 'degenerateWall' | 'selfIntersection' | 'roomInverted' | 'openingInvalid' | 'locked' | 'connectivityLost'

export interface Diagnosis {
  reason: Reason
  message: string
  affectedWallIDs: UUID[]
  conflictingConstraintIDs: UUID[]
  resolutions: Resolution[]
}

export interface GeometryDiff {
  moves: { refs: VertexRef[]; from: Point; to: Point }[]
  changedWallIDs: UUID[]
  changedOpeningIDs: UUID[]
  affectedRoomCount: number
  maxDisplacement: number
}

export interface SolveAnalysis { rowCount: number; rank: number; redundantRows: number; remainingShapeDOF: number; iterations: number }

export interface GeometryProposal {
  project: Project
  diff: GeometryDiff
  analysis: SolveAnalysis
  baseSignature: string
  readingID?: UUID
  constraintID?: UUID
}

export type GeometryOutcome = { ok: true; proposal: GeometryProposal } | { ok: false; diagnosis: Diagnosis }

export interface PrecisionRequest {
  floorID?: UUID
  /** The rule to impose. `value` is meters (radians for `angle`). */
  constraint: GeometryConstraint
  anchor?: Anchor
  reading?: Reading
  /** Keep the constraint so later edits honour it. */
  persist?: boolean
  /** The user agreed to replace a locked or verified value on the same target. */
  replaceExisting?: boolean
  displayUnit?: LengthUnit
}

export const RESIDUAL_TOLERANCE = 1e-6
export const MINIMUM_WALL_LENGTH = 0.01

export function newConstraint(kind: string, fields: Partial<GeometryConstraint> = {}): GeometryConstraint {
  return { id: newID(), kind, refs: [], wallIDs: [], locked: false, reference: 'centerline', ...fields }
}

const fail = (reason: Reason, message: string, extra: Partial<Diagnosis> = {}): GeometryOutcome => ({
  ok: false, diagnosis: { reason, message, affectedWallIDs: [], conflictingConstraintIDs: [], resolutions: [], ...extra },
})

/** FNV-1a over the parts of a project that precision edits read or write. */
export function signature(p: Project): string {
  const text = JSON.stringify([p.walls, p.doors, p.windows ?? [], p.constraints ?? [], p.measurements ?? []])
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return `${text.length}:${(h >>> 0).toString(16)}`
}

export const isStale = (proposal: GeometryProposal, project: Project) => proposal.baseSignature !== signature(project)

const dist = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1])
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const um = (m: number) => Math.round(m * 1e6)

// MARK: Propose

export function propose(request: PrecisionRequest, project: Project): GeometryOutcome {
  const floorID = request.floorID
  const unit = request.displayUnit ?? 'feet'
  const floorWalls = project.walls.filter((w) => w.floorID === floorID)
  const topo = new WallTopology(floorWalls)
  const constraint: GeometryConstraint = { ...request.constraint, floorID }

  if (constraint.value !== undefined && !Number.isFinite(constraint.value)) return fail('invalidValue', "That value isn't a valid number.", { resolutions: ['remeasure'] })
  if (constraint.kind === 'wallLength' || constraint.kind === 'distance') {
    const v = constraint.value
    if (v === undefined || !(v >= MINIMUM_WALL_LENGTH && v <= 300)) return fail('invalidValue', 'A length must be between 1 cm and 300 m.', { resolutions: ['remeasure'] })
  }

  const newRows = rowsFor(constraint, topo)
  if (!newRows) return fail('unknownTarget', 'That wall or corner no longer exists on this floor.', { resolutions: ['remeasure'] })

  const allConstraints = project.constraints ?? []
  const existing = allConstraints.filter((c) => c.floorID === floorID && sameTarget(c, constraint))
  const blocking = existing.find((c) => (c.locked || isVerified(c, project)) && Math.abs((c.value ?? 0) - (constraint.value ?? 0)) > RESIDUAL_TOLERANCE)
  if (blocking && !request.replaceExisting) {
    return fail('locked',
      `${cap(describe(constraint, topo, unit))} is ${blocking.locked ? 'locked' : 'verified'} at ${fmt(blocking.value ?? 0, blocking, unit)}. The new reading, ${fmt(constraint.value ?? 0, constraint, unit)}, conflicts with it.`,
      { affectedWallIDs: constraint.wallIDs, conflictingConstraintIDs: [blocking.id], resolutions: ['remeasure', 'keepPending', 'reviewPrevious', 'replaceExisting'] })
  }
  const kept = allConstraints.filter((c) => c.floorID !== floorID || !existing.some((e) => e.id === c.id))
  const persisted = kept.filter((c) => c.floorID === floorID)

  const pool: SolverRow[] = []
  for (const c of persisted) { const r = rowsFor(c, topo); if (r) pool.push(...r) }
  const seed = [...newRows.map((r) => ({ ...r, sourceID: undefined })), ...temporaryRows(constraint, request.anchor ?? 'auto', topo, persisted)]
  const system = connectedRows(seed, pool, topo)
  const solved = solve(topo.positions, system)
  if (!solved.converged) return diagnoseFailure(request, constraint, topo, system, persisted, unit)

  // Write the new coordinates back to every wall end of each moved vertex (spreading keeps unknown fields).
  const walls = project.walls.map((w) => w)
  const indexByID = new Map(walls.map((w, i) => [w.id, i] as const))
  const moves: GeometryDiff['moves'] = []
  const changed = new Set<UUID>()
  topo.positions.forEach((old, v) => {
    const now = solved.positions[v]
    if (!(Math.hypot(now[0] - old[0], now[1] - old[1]) > 1e-12)) return
    moves.push({ refs: topo.incident[v], from: old, to: now })
    for (const ref of topo.incident[v]) {
      const i = indexByID.get(ref.wallID)
      if (i === undefined) continue
      walls[i] = ref.end === 0 ? { ...walls[i], start: [now[0], now[1]] } : { ...walls[i], end: [now[0], now[1]] }
      changed.add(ref.wallID)
    }
  })

  // Openings keep their physical width and their offset from the reference end.
  const doors = project.doors.map((d) => d)
  const windows = (project.windows ?? []).map((w) => w)
  const changedOpenings = new Set<UUID>()
  const fromEnd = new Set(persisted.filter((c) => c.kind === 'openingOffset' && c.refs[0]?.end === 1).map((c) => c.openingID))
  for (const id of changed) {
    const before = project.walls.find((w) => w.id === id), after = walls[indexByID.get(id)!]
    if (!before) continue
    const delta = wallLengthOf(after) - wallLengthOf(before)
    doors.forEach((d, i) => { if (d.wallID === id && fromEnd.has(d.id)) { doors[i] = { ...d, centerOffsetMeters: d.centerOffsetMeters + delta }; changedOpenings.add(d.id) } })
    windows.forEach((w, i) => { if (w.wallID === id && fromEnd.has(w.id)) { windows[i] = { ...w, centerOffsetMeters: w.centerOffsetMeters + delta }; changedOpenings.add(w.id) } })
  }

  const next: Project = { ...project, walls, doors }
  if (project.windows) next.windows = windows

  let storedConstraintID: UUID | undefined
  let storedReadingID: UUID | undefined
  let nextConstraints = [...kept]
  let nextReadings = [...(project.measurements ?? [])]
  let finalConstraint = constraint
  if (request.reading) {
    let m: Reading = { ...request.reading }
    const old = existing.map((c) => c.measurementID).find((id) => id !== undefined)
    if (old && !m.supersedesID) m.supersedesID = old
    if (m.floorID === undefined) m.floorID = floorID
    if (!m.target) m.target = targetOf(constraint)
    nextReadings = nextReadings.filter((r) => r.id !== m.id)   // re-assigning an inbox reading replaces it
    nextReadings.push(m)
    storedReadingID = m.id
    finalConstraint = { ...constraint, measurementID: m.id }
  }
  if (request.persist || (request.reading && constraint.locked)) { nextConstraints.push(finalConstraint); storedConstraintID = finalConstraint.id }
  if (nextConstraints.length > 0 || project.constraints) next.constraints = nextConstraints
  if (nextReadings.length > 0 || project.measurements) next.measurements = nextReadings

  const bad = validate(project, next, floorID, changed, topo, unit)
  if (bad) return { ok: false, diagnosis: bad }

  const roomsBefore = topo.rooms()
  const diff: GeometryDiff = {
    moves, changedWallIDs: [...changed], changedOpeningIDs: [...changedOpenings],
    affectedRoomCount: roomsBefore.filter((r) => r.wallIDs.some((w) => changed.has(w))).length,
    maxDisplacement: moves.reduce((m, mv) => Math.max(m, dist(mv.from, mv.to)), 0),
  }
  const vertexCount = new Set(system.flatMap((r) => r.vertices)).size
  const analysis: SolveAnalysis = {
    rowCount: system.length, rank: solved.rank, iterations: solved.iterations,
    redundantRows: Math.max(0, system.length - solved.rank),
    remainingShapeDOF: Math.max(0, 2 * vertexCount - 3 - shapeRank(system, solved.positions)),
  }
  return { ok: true, proposal: { project: next, diff, analysis, baseSignature: signature(project), readingID: storedReadingID, constraintID: storedConstraintID } }
}

// MARK: Rows

/** Equations for a constraint, or undefined when something it names is missing. */
export function rowsFor(c: GeometryConstraint, topo: WallTopology): SolverRow[] | undefined {
  const id = c.id
  const v = (r: VertexRef) => topo.vertex(r)
  switch (c.kind) {
    case 'wallLength': {
      const ends = c.wallIDs[0] ? topo.verticesOf(c.wallIDs[0]) : undefined
      if (!ends || c.value === undefined || ends[0] === ends[1]) return undefined
      const value = c.value
      return [{ vertices: [ends[0], ends[1]], label: 'wallLength', sourceID: id, eval: (p) => dist(p[0], p[1]) - value }]
    }
    case 'distance': {
      if (c.refs.length !== 2 || c.value === undefined) return undefined
      const a = v(c.refs[0]), b = v(c.refs[1])
      if (a === undefined || b === undefined || a === b) return undefined
      const value = c.value
      return [{ vertices: [a, b], label: 'distance', sourceID: id, eval: (p) => dist(p[0], p[1]) - value }]
    }
    case 'horizontal':
    case 'vertical': {
      if (c.refs.length !== 2) return undefined
      const a = v(c.refs[0]), b = v(c.refs[1])
      if (a === undefined || b === undefined || a === b) return undefined
      const horizontal = c.kind === 'horizontal'
      return [{ vertices: [a, b], label: c.kind, sourceID: id, eval: (p) => (horizontal ? p[0][1] - p[1][1] : p[0][0] - p[1][0]) }]
    }
    case 'fixedPoint': {
      const a = c.refs[0] ? v(c.refs[0]) : undefined
      if (a === undefined || c.value === undefined || c.value2 === undefined) return undefined
      const [x, y] = [c.value, c.value2]
      return [
        { vertices: [a], label: 'fixedX', sourceID: id, eval: (p) => p[0][0] - x },
        { vertices: [a], label: 'fixedY', sourceID: id, eval: (p) => p[0][1] - y },
      ]
    }
    case 'angle':
    case 'parallel':
    case 'perpendicular': {
      if (c.wallIDs.length !== 2) return undefined
      const s = topo.sharedVertex(c.wallIDs[0], c.wallIDs[1])
      const wa = topo.verticesOf(c.wallIDs[0]), wb = topo.verticesOf(c.wallIDs[1])
      if (s === undefined || !wa || !wb) return undefined
      const o1 = wa[0] === s ? wa[1] : wa[0], o2 = wb[0] === s ? wb[1] : wb[0]
      if (o1 === s || o2 === s || o1 === o2) return undefined
      const lc = (dist(topo.positions[s], topo.positions[o1]) + dist(topo.positions[s], topo.positions[o2])) / 2
      const kind = c.kind, target = c.value ?? 0
      return [{ vertices: [s, o1, o2], label: kind, sourceID: id, eval: (p) => {
        const u = [p[1][0] - p[0][0], p[1][1] - p[0][1]], w = [p[2][0] - p[0][0], p[2][1] - p[0][1]]
        const cross = u[0] * w[1] - u[1] * w[0], dot = u[0] * w[0] + u[1] * w[1]
        const n = Math.max(Math.hypot(u[0], u[1]) * Math.hypot(w[0], w[1]), 1e-12)
        if (kind === 'parallel') return (cross / n) * lc
        if (kind === 'perpendicular') return (dot / n) * lc
        let d = Math.atan2(cross, dot) - target
        while (d > Math.PI) d -= 2 * Math.PI
        while (d < -Math.PI) d += 2 * Math.PI
        return d * lc
      } }]
    }
    case 'rectangle': {
      if (c.wallIDs.length !== 4) return undefined
      const corners: number[] = []
      for (let i = 0; i < 4; i++) {
        const s = topo.sharedVertex(c.wallIDs[i], c.wallIDs[(i + 1) % 4])
        if (s === undefined) return undefined
        corners.push(s)
      }
      if (new Set(corners).size !== 4) return undefined
      const lc = [0, 1, 2, 3].reduce((sum, i) => sum + dist(topo.positions[corners[i]], topo.positions[corners[(i + 1) % 4]]), 0) / 4
      return [0, 1, 2].map((i) => ({
        vertices: [corners[i], corners[(i + 1) % 4], corners[(i + 2) % 4]], label: 'rectangle', sourceID: id,
        eval: (p: Point[]) => {
          const u = [p[1][0] - p[0][0], p[1][1] - p[0][1]], w = [p[2][0] - p[1][0], p[2][1] - p[1][1]]
          return ((u[0] * w[0] + u[1] * w[1]) / Math.max(Math.hypot(u[0], u[1]) * Math.hypot(w[0], w[1]), 1e-12)) * lc
        },
      }))
    }
    case 'openingOffset': return []
    default: return undefined
  }
}

/** Anchor rows plus a row that keeps the edited wall on its original line. */
function temporaryRows(c: GeometryConstraint, anchor: Anchor, topo: WallTopology, persisted: GeometryConstraint[]): SolverRow[] {
  const out: SolverRow[] = []
  const pin = (vertex: number) => {
    const p = topo.positions[vertex]
    out.push({ vertices: [vertex], label: 'anchorX', eval: (q) => q[0][0] - p[0] })
    out.push({ vertices: [vertex], label: 'anchorY', eval: (q) => q[0][1] - p[1] })
  }
  let ends: [number, number] | undefined
  if (c.kind === 'wallLength' && c.wallIDs[0]) ends = topo.verticesOf(c.wallIDs[0])
  if (c.kind === 'distance' && c.refs.length === 2) {
    const a = topo.vertex(c.refs[0]), b = topo.vertex(c.refs[1])
    if (a !== undefined && b !== undefined) ends = [a, b]
  }
  if (!ends) return out
  const [s, e] = ends
  const ps = topo.positions[s], pe = topo.positions[e]
  const len = dist(ps, pe)
  if (len > 1e-9) {
    const nx = -(pe[1] - ps[1]) / len, ny = (pe[0] - ps[0]) / len
    out.push({ vertices: [s, e], label: 'direction', eval: (q) => (q[1][0] - q[0][0]) * nx + (q[1][1] - q[0][1]) * ny })
  }
  const pinned = (vertex: number) => persisted.reduce((n, pc) => n + (rowsFor(pc, topo)?.some((r) => r.vertices.includes(vertex) && r.label !== 'wallLength') ? 1 : 0), 0)
  switch (anchor) {
    case 'start': pin(s); break
    case 'end': pin(e); break
    case 'center': break
    case 'auto': {
      // Hold the end that is more tied down; otherwise move the end with fewer walls on it.
      const a = pinned(s), b = pinned(e)
      if (a !== b) pin(a > b ? s : e)
      else if (topo.incident[s].length !== topo.incident[e].length) pin(topo.incident[s].length > topo.incident[e].length ? s : e)
      else pin(s)
    }
  }
  return out
}

/** The rows of `pool` reachable from `seed` through shared vertices, plus the attachment rows that
 *  keep T-junction vertices on their host walls. */
function connectedRows(seed: SolverRow[], pool: SolverRow[], topo: WallTopology): SolverRow[] {
  const vertices = new Set(seed.flatMap((r) => r.vertices))
  const chosen = [...seed]
  let remaining = [...pool]
  const attached = new Set<number>()
  let progress = true
  while (progress) {
    progress = false
    const rest: SolverRow[] = []
    for (const row of remaining) {
      if (row.vertices.some((x) => vertices.has(x))) { chosen.push(row); row.vertices.forEach((x) => vertices.add(x)); progress = true } else rest.push(row)
    }
    remaining = rest
    for (const at of topo.attachments) {
      if (attached.has(at.vertex)) continue
      const host = topo.verticesOf(at.host)
      if (!host || !(vertices.has(host[0]) || vertices.has(host[1]))) continue
      attached.add(at.vertex)
      chosen.push({ vertices: [at.vertex, host[0], host[1]], label: 'attachment', eval: (p) => {
        const dx = p[2][0] - p[1][0], dy = p[2][1] - p[1][1]
        const l = Math.max(Math.hypot(dx, dy), 1e-9)
        return ((p[0][0] - p[1][0]) * dy - (p[0][1] - p[1][1]) * dx) / l
      } })
      ;[at.vertex, host[0], host[1]].forEach((x) => vertices.add(x))
      progress = true
    }
  }
  return chosen
}

const ANCHOR_LABELS = ['anchorX', 'anchorY', 'fixedX', 'fixedY']
const shapeRank = (rows: SolverRow[], positions: Point[]) => rankOf(positions, rows.filter((r) => !ANCHOR_LABELS.includes(r.label)))

// MARK: Validation

function validate(before: Project, after: Project, floorID: UUID | undefined, changed: Set<UUID>, topoBefore: WallTopology, unit: LengthUnit): Diagnosis | undefined {
  const walls = after.walls.filter((w) => w.floorID === floorID)
  for (const w of walls) {
    if (!changed.has(w.id)) continue
    if (![...w.start, ...w.end].every(Number.isFinite)) return diag('invalidValue', "The result isn't a valid shape.", { affectedWallIDs: [w.id] })
    if (wallLengthOf(w) < MINIMUM_WALL_LENGTH) return diag('degenerateWall', 'That would collapse a wall to almost nothing.', { affectedWallIDs: [w.id], resolutions: ['chooseAnchor', 'remeasure'] })
  }
  const topoAfter = new WallTopology(walls)
  // Corners that were joined must still be joined.
  for (const refs of topoBefore.incident) {
    if (refs.length < 2) continue
    if (new Set(refs.map((r) => topoAfter.vertex(r))).size > 1) return diag('connectivityLost', 'That would pull connected walls apart.', { affectedWallIDs: refs.map((r) => r.wallID), resolutions: ['chooseAnchor'] })
  }
  // No new crossings.
  const beforeWalls = new Map(before.walls.map((w) => [w.id, w] as const))
  for (const w of walls) {
    if (!changed.has(w.id)) continue
    for (const o of walls) {
      if (o.id === w.id || !properCrossing(w, o)) continue
      const bw = beforeWalls.get(w.id), bo = beforeWalls.get(o.id)
      if (!(bw && bo && properCrossing(bw, bo))) return diag('selfIntersection', 'That would make walls cross each other.', { affectedWallIDs: [w.id, o.id], resolutions: ['chooseAnchor', 'remeasure'] })
    }
  }
  // A room must not turn inside out or disappear.
  const after_ = new Set(topoAfter.rooms().map(roomKey))
  for (const room of topoBefore.rooms()) {
    if (room.wallIDs.some((w) => changed.has(w)) && !after_.has(roomKey(room))) {
      return diag('roomInverted', 'That would turn a room inside out or break it open.', { affectedWallIDs: room.wallIDs, resolutions: ['chooseAnchor', 'remeasure'] })
    }
  }
  // Openings must fit their wall and not overlap, if they did before.
  for (const id of changed) {
    const w = after.walls.find((x) => x.id === id), wb = before.walls.find((x) => x.id === id)
    if (!w || !wb) continue
    const issue = openingIssue(after, w, unit)
    if (issue && !openingIssue(before, wb, unit)) return diag('openingInvalid', issue, { affectedWallIDs: [id], resolutions: ['resizeOpening', 'chooseAnchor', 'remeasure'] })
  }
  return undefined
}

const diag = (reason: Reason, message: string, extra: Partial<Diagnosis> = {}): Diagnosis => ({ reason, message, affectedWallIDs: [], conflictingConstraintIDs: [], resolutions: [], ...extra })

export function openingIssue(p: Project, wall: WallSegment, unit: LengthUnit): string | undefined {
  const len = wallLengthOf(wall)
  const spans: [number, number][] = []
  for (const d of p.doors) if (d.wallID === wall.id) spans.push([d.centerOffsetMeters - d.widthMeters / 2, d.centerOffsetMeters + d.widthMeters / 2])
  for (const w of p.windows ?? []) if (w.wallID === wall.id) spans.push([w.centerOffsetMeters - w.widthMeters / 2, w.centerOffsetMeters + w.widthMeters / 2])
  for (const s of spans) {
    if (s[0] < -1e-6 || s[1] > len + 1e-6) return `A door or window would no longer fit on its wall, which would be ${formatMicrometers(um(len), unit)} long.`
  }
  spans.sort((a, b) => a[0] - b[0])
  for (let i = 1; i < spans.length; i++) if (spans[i][0] < spans[i - 1][1] - 1e-6) return 'Two openings on a wall would overlap.'
  return undefined
}

function properCrossing(a: WallSegment, b: WallSegment): boolean {
  const cross = (o: Point, p: Point, q: Point) => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0])
  const eps = 1e-9
  const d1 = cross(a.start, a.end, b.start), d2 = cross(a.start, a.end, b.end)
  const d3 = cross(b.start, b.end, a.start), d4 = cross(b.start, b.end, a.end)
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
}

// MARK: Diagnosis

function diagnoseFailure(request: PrecisionRequest, constraint: GeometryConstraint, topo: WallTopology, system: SolverRow[], persisted: GeometryConstraint[], unit: LengthUnit): GeometryOutcome {
  // Find which stored constraint, if removed, lets the system solve.
  const ids = [...new Set(system.map((r) => r.sourceID).filter((x): x is string => !!x))]
  const culprits = ids.filter((id) => solve(topo.positions, system.filter((r) => r.sourceID !== id)).converged)
  const message = culprits.length === 0
    ? "These dimensions can't form a valid shape. Check that each measurement was taken between the points it was assigned to."
    : `${cap(describe(constraint, topo, unit))} can't be ${fmt(constraint.value ?? 0, constraint, unit)}: it conflicts with ${listCulprits(culprits, persisted, unit)}.`
  void request
  return fail(culprits.length === 0 ? 'cannotSolve' : 'conflict', message, {
    affectedWallIDs: constraint.wallIDs, conflictingConstraintIDs: culprits,
    resolutions: ['remeasure', 'keepPending', 'reviewPrevious', 'unlockConstraint', 'captureDiagonal'],
  })
}

function listCulprits(ids: UUID[], persisted: GeometryConstraint[], unit: LengthUnit): string {
  const parts = ids.flatMap((id) => {
    const c = persisted.find((x) => x.id === id)
    if (!c) return []
    const state = c.locked ? 'locked ' : ''
    switch (c.kind) {
      case 'wallLength': return [`the ${state}${fmt(c.value ?? 0, c, unit)} wall`]
      case 'distance': return [`the ${state}${fmt(c.value ?? 0, c, unit)} diagonal`]
      case 'angle': return [`the ${state}${fmt(c.value ?? 0, c, unit)} corner`]
      case 'rectangle': return ["this room's rectangular shape"]
      case 'fixedPoint': return ['a fixed corner']
      default: return [`a ${c.kind} rule`]
    }
  })
  if (parts.length === 0) return 'the existing rules'
  if (parts.length === 1) return parts[0]
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`
}

function sameTarget(a: GeometryConstraint, b: GeometryConstraint): boolean {
  if (a.kind !== b.kind) return false
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((i) => y.includes(i))
  switch (a.kind) {
    case 'wallLength': return a.wallIDs[0] === b.wallIDs[0]
    case 'distance': return same(a.refs.map((r) => `${r.wallID}:${r.end}`), b.refs.map((r) => `${r.wallID}:${r.end}`))
    case 'angle': case 'parallel': case 'perpendicular': case 'rectangle': return same(a.wallIDs, b.wallIDs)
    case 'openingOffset': return a.openingID === b.openingID
    default: return false
  }
}

const isVerified = (c: GeometryConstraint, p: Project) => !!c.measurementID && (p.measurements ?? []).some((m) => m.id === c.measurementID && m.status === Status.verified)

export function targetOf(c: GeometryConstraint): MeasurementTarget {
  switch (c.kind) {
    case 'wallLength': return { kind: 'wallLength', ids: c.wallIDs, points: [] }
    case 'distance': return { kind: 'diagonal', ids: [], points: c.refs }
    default: return { kind: c.kind, ids: c.wallIDs, points: [] }
  }
}

const fmt = (value: number, c: GeometryConstraint, unit: LengthUnit) =>
  c.kind === 'angle' ? `${((value * 180) / Math.PI).toFixed(1)}°` : formatMicrometers(um(value), unit)

function describe(c: GeometryConstraint, topo: WallTopology, unit: LengthUnit): string {
  switch (c.kind) {
    case 'wallLength': {
      const w = c.wallIDs[0] ? topo.wall(c.wallIDs[0]) : undefined
      return w ? `the ${formatMicrometers(um(wallLengthOf(w)), unit)} wall` : 'this wall'
    }
    case 'distance': return 'the distance between these corners'
    case 'angle': return 'this corner'
    default: return 'this dimension'
  }
}

export type { Door, WallWindow, Room }
