// Edits that change one property rather than solving geometry: ceiling heights, opening dimensions
// and wall thickness. Mirrors `ArchitecturalEdits.swift`; failures are reported the same way.
import type { Project, UUID } from '../../model/types'
import type { MeasurementTarget, Reading } from '../../model/measure'
import type { LengthUnit } from '../../measure/parse'
import { openingIssue, signature, type Diagnosis, type GeometryOutcome } from './engine'

export type OpeningProperty = 'width' | 'height' | 'sill' | 'offset'
export const THICKNESS_RANGE = [0.02, 1.0] as const

const failed = (reason: Diagnosis['reason'], message: string, extra: Partial<Diagnosis> = {}): GeometryOutcome => ({
  ok: false, diagnosis: { reason, message, affectedWallIDs: [], conflictingConstraintIDs: [], resolutions: ['remeasure'], ...extra },
})

function finish(before: Project, after: Project, changed: UUID[], reading: Reading | undefined, target: MeasurementTarget, changedOpenings: UUID[] = []): GeometryOutcome {
  const next = { ...after }
  let readingID: UUID | undefined
  if (reading) {
    const m: Reading = { ...reading, target: reading.target ?? target }
    const old = (before.measurements ?? []).filter((r) => r.target && r.target.kind === m.target!.kind && r.target.ids.join() === m.target!.ids.join() && !r.supersedesID && r.id !== m.id).pop()
    if (old && !m.supersedesID) m.supersedesID = old.id
    next.measurements = [...(before.measurements ?? []).filter((r) => r.id !== m.id), m]
    readingID = m.id
  }
  return { ok: true, proposal: {
    project: next, baseSignature: signature(before), readingID,
    diff: { moves: [], changedWallIDs: changed, changedOpeningIDs: changedOpenings, affectedRoomCount: 0, maxDisplacement: 0 },
    analysis: { rowCount: 0, rank: 0, redundantRows: 0, remainingShapeDOF: 0, iterations: 0 },
  } }
}

export function setCeilingHeight(wallIDs: UUID[], meters: number, reading: Reading | undefined, project: Project): GeometryOutcome {
  if (!(Number.isFinite(meters) && meters >= 1 && meters <= 20)) return failed('invalidValue', 'A ceiling height must be between 1 m and 20 m.')
  const changed: UUID[] = []
  const walls = project.walls.map((w) => {
    if (!wallIDs.includes(w.id) || w.kind !== 'Full Wall') return w
    changed.push(w.id)
    return { ...w, heightMeters: meters }
  })
  if (changed.length === 0) return failed('unknownTarget', 'Those walls no longer exist.')
  return finish(project, { ...project, walls }, changed, reading, { kind: 'ceilingHeight', ids: wallIDs, points: [] })
}

export function setWallThickness(wallID: UUID, meters: number, reading: Reading | undefined, project: Project): GeometryOutcome {
  if (!(Number.isFinite(meters) && meters >= THICKNESS_RANGE[0] && meters <= THICKNESS_RANGE[1])) return failed('invalidValue', 'Wall thickness must be between 2 cm and 1 m.')
  if (!project.walls.some((w) => w.id === wallID)) return failed('unknownTarget', 'That wall no longer exists.')
  const walls = project.walls.map((w) => (w.id === wallID ? { ...w, thicknessMeters: meters } : w))
  return finish(project, { ...project, walls }, [wallID], reading, { kind: 'wallThickness', ids: [wallID], points: [] })
}

/** Width, height, sill or offset (center from the wall's start) of a door or window. */
export function setOpening(id: UUID, property: OpeningProperty, meters: number, reading: Reading | undefined, project: Project, unit: LengthUnit = 'feet'): GeometryOutcome {
  if (!(Number.isFinite(meters) && meters >= 0 && meters <= 20)) return failed('invalidValue', "That isn't a sensible opening dimension.")
  let next: Project
  let wallID: UUID
  let kind: string
  const door = project.doors.find((d) => d.id === id)
  const window = (project.windows ?? []).find((w) => w.id === id)
  if (door) {
    if (property === 'sill') return failed('invalidValue', 'Doors have no sill height.')
    wallID = door.wallID
    const patch = property === 'width' ? { widthMeters: meters } : property === 'height' ? { heightMeters: meters } : { centerOffsetMeters: meters }
    next = { ...project, doors: project.doors.map((d) => (d.id === id ? { ...d, ...patch } : d)) }
    kind = `opening${property[0].toUpperCase()}${property.slice(1)}`
  } else if (window) {
    wallID = window.wallID
    const patch = property === 'width' ? { widthMeters: meters } : property === 'height' ? { heightMeters: meters } : property === 'sill' ? { sillHeightMeters: meters } : { centerOffsetMeters: meters }
    next = { ...project, windows: (project.windows ?? []).map((w) => (w.id === id ? { ...w, ...patch } : w)) }
    kind = property === 'sill' ? 'sillHeight' : `opening${property[0].toUpperCase()}${property.slice(1)}`
  } else return failed('unknownTarget', 'That door or window no longer exists.')
  const wall = next.walls.find((w) => w.id === wallID)
  if ((property === 'width' || property === 'offset') && wall) {
    const issue = openingIssue(next, wall, unit)
    if (issue) return failed('openingInvalid', issue, { affectedWallIDs: [wall.id], resolutions: ['resizeOpening', 'remeasure'] })
  }
  return finish(project, next, [], reading, { kind, ids: [id], points: [] }, [id])
}
