// The checklist for a guided room survey, derived from the room's walls and openings each time, so
// it always matches the plan; only the user's choices are stored. Mirrors `MeasurementSurvey.swift`.
import type { Project, UUID, WallSegment } from '../../model/types'
import type { MeasurementTarget, Survey } from '../../model/measure'
import { analyzeRoom } from './advisor'
import { WallTopology, roomKey } from './topology'
import { newConstraint } from './engine'

export interface SurveyItem { key: string; label: string; target: MeasurementTarget; state: 'pending' | 'done' | 'skipped' }

/** Compass names by which side of the room's center each wall lies on (plan +y points south). */
export function wallNames(walls: WallSegment[]): string[] {
  if (walls.length === 0) return []
  const mids = walls.map((w) => [(w.start[0] + w.end[0]) / 2, (w.start[1] + w.end[1]) / 2])
  const cx = mids.reduce((s, m) => s + m[0], 0) / mids.length, cy = mids.reduce((s, m) => s + m[1], 0) / mids.length
  const base = mids.map(([x, y]) => { const dx = x - cx, dy = y - cy; return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'East' : 'West') : dy > 0 ? 'South' : 'North' })
  const seen: Record<string, number> = {}
  return base.map((name) => {
    const total = base.filter((b) => b === name).length
    seen[name] = (seen[name] ?? 0) + 1
    return total > 1 ? `${name} ${seen[name]}` : name
  })
}

export function surveyItems(survey: Survey, project: Project): SurveyItem[] {
  const walls = survey.wallIDs.map((id) => project.walls.find((w) => w.id === id)).filter((w): w is WallSegment => !!w)
  const topo = new WallTopology(project.walls.filter((w) => w.floorID === survey.floorID))
  const skipped = new Set(survey.skippedKeys)
  // Pending and conflicting readings are kept but do not count as done.
  const measured = (project.measurements ?? []).filter((m) => m.target && m.status !== 'pending' && m.status !== 'conflicting')
  const items: SurveyItem[] = []
  const add = (key: string, label: string, target: MeasurementTarget) => {
    const done = measured.some((m) => {
      const t = m.target!
      return t.kind === target.kind && t.ids.join() === target.ids.join() && JSON.stringify(t.points) === JSON.stringify(target.points) && !measured.some((o) => o.supersedesID === m.id)
    })
    items.push({ key, label, target, state: done ? 'done' : skipped.has(key) ? 'skipped' : 'pending' })
  }
  const labels = wallNames(walls)
  walls.forEach((w, i) => add(`wallLength:${w.id}`, `${labels[i]} wall length`, { kind: 'wallLength', ids: [w.id], points: [] }))
  add('ceilingHeight', 'Ceiling height', { kind: 'ceilingHeight', ids: survey.wallIDs, points: [] })
  walls.forEach((w, i) => {
    for (const d of project.doors) if (d.wallID === w.id) {
      add(`doorWidth:${d.id}`, `Door width (${labels[i]})`, { kind: 'openingWidth', ids: [d.id], points: [] })
      add(`doorHeight:${d.id}`, `Door height (${labels[i]})`, { kind: 'openingHeight', ids: [d.id], points: [] })
      add(`doorOffset:${d.id}`, `Door position (${labels[i]})`, { kind: 'openingOffset', ids: [d.id], points: [] })
    }
    for (const win of project.windows ?? []) if (win.wallID === w.id) {
      add(`windowWidth:${win.id}`, `Window width (${labels[i]})`, { kind: 'openingWidth', ids: [win.id], points: [] })
      add(`windowHeight:${win.id}`, `Window height (${labels[i]})`, { kind: 'openingHeight', ids: [win.id], points: [] })
      add(`windowSill:${win.id}`, `Window sill height (${labels[i]})`, { kind: 'sillHeight', ids: [win.id], points: [] })
      add(`windowOffset:${win.id}`, `Window position (${labels[i]})`, { kind: 'openingOffset', ids: [win.id], points: [] })
    }
  })
  // Items the user added, then the order they chose.
  for (const c of survey.customItems ?? []) add(c.key, c.label, c.target)
  // Diagonals the advisor says are still needed once every wall length is known.
  const room = topo.rooms().find((r) => roomKey(r) === [...survey.wallIDs].sort().join('|'))
  if (room) {
    const assumed = (project.constraints ?? []).filter((c) => c.floorID === survey.floorID)
    for (const w of room.wallIDs) if (!assumed.some((c) => c.kind === 'wallLength' && c.wallIDs[0] === w)) assumed.push(newConstraint('wallLength', { wallIDs: [w], value: 1 }))
    for (const s of analyzeRoom(room, topo, assumed, skipped).suggestions.filter((x) => x.kind !== 'wallLength')) {
      add(s.key, 'Diagonal between highlighted corners', { kind: 'diagonal', ids: [], points: s.points })
    }
  }
  return ordered(items, survey.order)
}

/** Items in the user's order; anything they have not placed follows in the generated order. */
export function ordered(items: SurveyItem[], order: string[] | undefined): SurveyItem[] {
  if (!order || order.length === 0) return items
  const rank = new Map(order.map((key, i) => [key, i]))
  return items.map((item, i) => ({ item, i })).sort((a, b) => {
    const ra = rank.get(a.item.key) ?? Infinity, rb = rank.get(b.item.key) ?? Infinity
    return ra === rb ? a.i - b.i : ra - rb
  }).map((x) => x.item)
}

export const nextPending = (items: SurveyItem[]) => items.find((i) => i.state === 'pending')
export type { UUID }
