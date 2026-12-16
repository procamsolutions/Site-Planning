// Floor rules from Models/ProjectModel.swift.
import type { Floor, Project, UUID } from './types'
import { newFloor } from './defaults'

export const defaultFloorID = (p: Project): UUID | undefined => (p.floors.find((f) => f.level === 0) ?? p.floors[0])?.id
export const floorByID = (p: Project, id: UUID | undefined): Floor | undefined => p.floors.find((f) => f.id === id)
export const floorsTopDown = (p: Project): Floor[] => [...p.floors].sort((a, b) => b.level - a.level)

/** Gives every item an explicit floor (files from before floors existed have none). Mutates. */
export function assignMissingFloors(p: Project): void {
  if (!p.floors.length) p.floors = [newFloor(0)]
  const fallback = defaultFloorID(p)!
  for (const item of [...p.walls, ...p.cameras, ...p.recorders, ...p.devices, ...p.cableRuns]) item.floorID ??= fallback
  for (const photo of p.photos) if (photo.position && !photo.floorID) photo.floorID = fallback
}

/** A copy holding only what's on one floor, for drawing that floor. */
export function scopedToFloor(p: Project, floorID: UUID | undefined): Project {
  const fallback = defaultFloorID(p)
  const on = (item: { floorID?: UUID }) => (item.floorID ?? fallback) === floorID
  const walls = p.walls.filter(on)
  const wallIDs = new Set(walls.map((w) => w.id))
  return {
    ...p,
    walls,
    cameras: p.cameras.filter(on),
    recorders: p.recorders.filter(on),
    devices: p.devices.filter(on),
    cableRuns: p.cableRuns.filter(on),
    photos: p.photos.filter((ph) => ph.position && on(ph)),
    doors: p.doors.filter((d) => wallIDs.has(d.wallID)),
    ...(p.windows ? { windows: p.windows.filter((w) => wallIDs.has(w.wallID)) } : {}),
  }
}

/** A floor's tallest full wall, so the floor above sits right on top; else its own height. */
export function storeyHeight(p: Project, floor: Floor): number {
  const fallback = defaultFloorID(p)
  const heights = p.walls.filter((w) => w.kind === 'Full Wall' && (w.floorID ?? fallback) === floor.id).map((w) => w.heightMeters)
  return heights.length ? Math.max(...heights) : floor.heightMeters
}

export function elevationMeters(p: Project, floorID: UUID | undefined): number {
  const floor = floorByID(p, floorID ?? defaultFloorID(p))
  if (!floor) return 0
  const sum = (list: Floor[]) => list.reduce((total, f) => total + storeyHeight(p, f), 0)
  return floor.level >= 0
    ? sum(p.floors.filter((f) => f.level >= 0 && f.level < floor.level))
    : -sum(p.floors.filter((f) => f.level < 0 && f.level >= floor.level))
}
