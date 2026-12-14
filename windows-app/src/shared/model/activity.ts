// Project history (Models/ProjectActivity.swift): who changed what and when, saved in the file.
// An audit aid, not a security record: anyone who can edit the file could edit it.
import type { Project } from './types'

export interface ActivityEntry {
  id: string
  /** ISO-8601, whole seconds, as the Apple app writes dates. */
  at: string
  employeeID: string
  name: string
  summary: string
}

type Item = { id: string }
const COLLECTIONS: [keyof Project | 'devices', string, string][] = [
  ['cameras', 'camera', 'cameras'], ['recorders', 'recorder', 'recorders'], ['devices', 'office device', 'office devices'],
  ['walls', 'wall', 'walls'], ['doors', 'door', 'doors'], ['cableRuns', 'cable', 'cables'], ['photos', 'photo', 'photos'],
  ['floors', 'floor', 'floors'],
]

const list = (p: Project, key: string): Item[] => ((p as unknown as Record<string, unknown>)[key] as Item[] | undefined) ?? []

/** Plain-words summary of what changed, e.g. "Added 2 cameras; deleted 1 wall"; null if nothing did. */
export function describeChanges(before: Project, after: Project): string | null {
  const tallies = COLLECTIONS.map(([key, one, many]) => {
    const old = new Map(list(before, key).map((i) => [i.id, i])), now = new Map(list(after, key).map((i) => [i.id, i]))
    let added = 0, changed = 0, deleted = 0
    for (const [id, item] of now) {
      const previous = old.get(id)
      if (!previous) added++
      else if (previous !== item && JSON.stringify(previous) !== JSON.stringify(item)) changed++
    }
    for (const id of old.keys()) if (!now.has(id)) deleted++
    return { added, changed, deleted, one, many }
  })
  const parts: string[] = []
  for (const verb of ['added', 'changed', 'deleted'] as const) {
    const items = tallies.filter((t) => t[verb] > 0).map((t) => `${t[verb]} ${t[verb] === 1 ? t.one : t.many}`)
    if (items.length) parts.push(`${parts.length ? verb : verb[0].toUpperCase() + verb.slice(1)} ${items.join(', ')}`)
  }
  if (before.floorPlanImageData !== after.floorPlanImageData) parts.push(after.floorPlanImageData ? 'replaced the floor plan' : 'removed the floor plan')
  if (before.pixelsPerMeter !== after.pixelsPerMeter) parts.push('recalibrated the scale')
  if (before.name !== after.name) parts.push('renamed the project')
  if (before.canvasMode !== after.canvasMode || JSON.stringify(before.mapRegion) !== JSON.stringify(after.mapRegion)
    || JSON.stringify(before.mapOrigin) !== JSON.stringify(after.mapOrigin)) parts.push('changed the map')
  if (!parts.length) return null
  const text = parts.join('; ')
  return text[0].toUpperCase() + text.slice(1)
}

export const isEmptyProject = (p: Project) =>
  !p.cameras.length && !p.walls.length && !p.recorders.length && !list(p, 'devices').length && !p.floorPlanImageData
