// Port of the geometry in Models/Door.swift.
import type { Door, DoorKind, Point, Project, WallSegment, WallWindow } from '../model/types'
import { doorKindHeight } from '../model/defaults'

export const doorSwings = (kind: DoorKind): boolean => kind === 'Door' || kind === 'Double Door'
/** Cameras see through doorways and openings (drawn open); a garage door is drawn closed. */
export const doorOccludes = (kind: DoorKind): boolean => kind === 'Garage Door'
export const doorHeight = (door: Door): number => door.heightMeters ?? doorKindHeight(door.kind)

export const wallLength = (wall: WallSegment): number => Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1])

export interface DoorLeaf { hinge: Point; tip: Point; closedTip: Point }

export interface DoorGeometry {
  jambStart: Point
  jambEnd: Point
  along: Point
  swingNormal: Point
  range: [number, number]
  width: number
}

export function doorGeometry(door: Door, wall: WallSegment): DoorGeometry | null {
  const length = wallLength(wall)
  if (!(length > 0.05)) return null
  const width = Math.min(Math.max(door.widthMeters, 0.1), length)
  const center = Math.min(Math.max(door.centerOffsetMeters, width / 2), length - width / 2)
  const ux = (wall.end[0] - wall.start[0]) / length, uy = (wall.end[1] - wall.start[1]) / length
  // Left of start → end in plan coordinates (+y is south, so this is the screen-left side too).
  const left: Point = [uy, -ux]
  const range: [number, number] = [center - width / 2, center + width / 2]
  const at = (d: number): Point => [wall.start[0] + ux * d, wall.start[1] + uy * d]
  return {
    jambStart: at(range[0]), jambEnd: at(range[1]), along: [ux, uy],
    swingNormal: door.opensLeft ? left : [-left[0], -left[1]], range, width: range[1] - range[0],
  }
}

export function doorLeaves(g: DoorGeometry, door: Door): DoorLeaf[] {
  const leaf = (hinge: Point, closedTip: Point, length: number): DoorLeaf => ({
    hinge, closedTip, tip: [hinge[0] + g.swingNormal[0] * length, hinge[1] + g.swingNormal[1] * length],
  })
  switch (door.kind) {
    case 'Door': {
      const [hinge, free] = door.hingeAtStart ? [g.jambStart, g.jambEnd] : [g.jambEnd, g.jambStart]
      return [leaf(hinge, free, g.width)]
    }
    case 'Double Door': {
      const middle: Point = [(g.jambStart[0] + g.jambEnd[0]) / 2, (g.jambStart[1] + g.jambEnd[1]) / 2]
      return [leaf(g.jambStart, middle, g.width / 2), leaf(g.jambEnd, middle, g.width / 2)]
    }
    default:
      return []
  }
}

export function swingArc({ hinge, tip, closedTip }: DoorLeaf, steps = 16): Point[] {
  const radius = Math.hypot(tip[0] - hinge[0], tip[1] - hinge[1])
  if (!(radius > 0)) return []
  const start = Math.atan2(tip[1] - hinge[1], tip[0] - hinge[0])
  let delta = Math.atan2(closedTip[1] - hinge[1], closedTip[0] - hinge[0]) - start
  if (delta > Math.PI) delta -= 2 * Math.PI
  else if (delta < -Math.PI) delta += 2 * Math.PI
  return Array.from({ length: steps + 1 }, (_, step) => {
    const angle = start + (delta * step) / steps
    return [hinge[0] + Math.cos(angle) * radius, hinge[1] + Math.sin(angle) * radius] as Point
  })
}

/** Plan geometry of a window on its wall (Models/WallWindow.swift `WindowGeometry`). */
export interface WindowGeometry { jambStart: Point; jambEnd: Point; along: Point; range: [number, number]; width: number }

export function windowGeometry(window: Pick<WallWindow, 'widthMeters' | 'centerOffsetMeters'>, wall: WallSegment): WindowGeometry | null {
  const g = doorGeometry({ widthMeters: window.widthMeters, centerOffsetMeters: window.centerOffsetMeters } as Door, wall)
  return g && { jambStart: g.jambStart, jambEnd: g.jambEnd, along: g.along, range: g.range, width: g.width }
}

export const windowHead = (w: WallWindow): number => w.sillHeightMeters + w.heightMeters

/** The parts of a wall left standing around the doors' and windows' openings, start → end. */
export function wallPieces(wall: WallSegment, doors: Door[], windows: WallWindow[] = []): WallSegment[] {
  const length = wallLength(wall)
  const openings = [...doors.map((d) => doorGeometry(d, wall)?.range), ...windows.map((w) => windowGeometry(w, wall)?.range)]
    .filter((r): r is [number, number] => !!r)
    .sort((a, b) => a[0] - b[0])
  if (!openings.length || !(length > 0)) return [wall]
  const at = (d: number): Point => {
    const t = d / length
    return [wall.start[0] + (wall.end[0] - wall.start[0]) * t, wall.start[1] + (wall.end[1] - wall.start[1]) * t]
  }
  const pieces: WallSegment[] = []
  let cursor = 0
  for (const [lower, upper] of openings) {
    if (lower > cursor + 0.001) pieces.push({ ...wall, start: at(cursor), end: at(lower) })
    cursor = Math.max(cursor, upper)
  }
  if (cursor < length - 0.001) pieces.push({ ...wall, start: at(cursor), end: wall.end })
  return pieces
}

/** Walls as cameras see them: cut open at doorways and openings. */
export function wallsForCoverage(project: Project): WallSegment[] {
  return project.walls.flatMap((wall) =>
    wallPieces(wall, project.doors.filter((d) => d.wallID === wall.id && !doorOccludes(d.kind))))
}
