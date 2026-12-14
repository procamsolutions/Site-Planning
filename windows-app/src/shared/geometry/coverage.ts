// Port of Optics/CoverageGeometry.swift. Angles: 0 rad along +x, increasing toward +y.
import type { CameraNode, Point, WallSegment } from '../model/types'
import { cameraDORI, cameraFOV, type DORILevel } from './optics'
import { swiftRound } from './swift'

export const ANGULAR_STEP = (1.0 * Math.PI) / 180
const EDGE_EPSILON = 1e-4

export interface DORIBand { level: DORILevel; innerRadius: number; outerRadius: number }
export interface CoveragePolygon { band: DORIBand; points: Point[] }

export const occludesView = (wall: WallSegment): boolean => wall.kind === 'Full Wall'

export function nearBlindRadius(mountHeightMeters: number, tiltDegrees: number, verticalFOVDegrees: number): number {
  const bottom = tiltDegrees + verticalFOVDegrees / 2
  if (!(mountHeightMeters > 0 && bottom > 0 && bottom < 90)) return 0
  return mountHeightMeters / Math.tan((bottom * Math.PI) / 180)
}

export function bands(camera: CameraNode): DORIBand[] {
  const dori = cameraDORI(camera)
  const maxRange = camera.maxIRRangeMeters > 0 ? camera.maxIRRangeMeters : Infinity
  let inner = nearBlindRadius(camera.mountingHeightMeters, camera.tiltDegrees, cameraFOV(camera).verticalDegrees)
  const result: DORIBand[] = []
  for (const level of ['Identification', 'Recognition', 'Observation', 'Detection'] as DORILevel[]) {
    const outer = Math.min(dori[level], maxRange)
    if (!(outer > inner)) continue
    result.push({ level, innerRadius: inner, outerRadius: outer })
    inner = outer
  }
  return result
}

export function intersect(origin: Point, dx: number, dy: number, a: Point, b: Point): number | null {
  const sx = b[0] - a[0], sy = b[1] - a[1]
  const denominator = dx * sy - dy * sx
  if (!(Math.abs(denominator) > 1e-12)) return null
  const ax = a[0] - origin[0], ay = a[1] - origin[1]
  const t = (ax * sy - ay * sx) / denominator
  const u = (ax * dy - ay * dx) / denominator
  return t > 1e-9 && u >= 0 && u <= 1 ? t : null
}

export function rayHitDistance(origin: Point, angle: number, walls: WallSegment[]): number | null {
  const dx = Math.cos(angle), dy = Math.sin(angle)
  let nearest: number | null = null
  for (const wall of walls) {
    if (!occludesView(wall)) continue
    const t = intersect(origin, dx, dy, wall.start, wall.end)
    if (t !== null && t < (nearest ?? Infinity)) nearest = t
  }
  return nearest
}

export function normalized(angle: number): number {
  let result = angle % (2 * Math.PI)
  if (result > Math.PI) result -= 2 * Math.PI
  if (result <= -Math.PI) result += 2 * Math.PI
  return result
}

export function sampleAngles(origin: Point, pan: number, halfFOV: number, walls: WallSegment[], maxRange: number): number[] {
  const steps = Math.max(2, Math.ceil((2 * halfFOV) / ANGULAR_STEP))
  const angles = Array.from({ length: steps + 1 }, (_, i) => pan - halfFOV + (2 * halfFOV * i) / steps)
  for (const wall of walls) {
    if (!occludesView(wall)) continue
    for (const endpoint of [wall.start, wall.end]) {
      const dx = endpoint[0] - origin[0], dy = endpoint[1] - origin[1]
      if (Math.hypot(dx, dy) > maxRange) continue
      const delta = normalized(Math.atan2(dy, dx) - pan)
      for (const candidate of [delta - EDGE_EPSILON, delta + EDGE_EPSILON]) {
        if (Math.abs(candidate) < halfFOV) angles.push(pan + candidate)
      }
    }
  }
  return angles.sort((a, b) => a - b)
}

export const pointFrom = (origin: Point, angle: number, distance: number): Point =>
  [origin[0] + Math.cos(angle) * distance, origin[1] + Math.sin(angle) * distance]

export class SectorVisibility {
  constructor(readonly origin: Point, readonly angles: number[], readonly reach: number[]) {}

  arcs(inner: number, outer: number): { inner: Point[]; outer: Point[] } {
    return {
      inner: this.angles.map((a, i) => pointFrom(this.origin, a, Math.min(inner, this.reach[i]))),
      outer: this.angles.map((a, i) => pointFrom(this.origin, a, Math.min(outer, this.reach[i]))),
    }
  }

  annularSector(inner: number, outer: number): Point[] {
    const arcs = this.arcs(inner, outer)
    return [...arcs.outer, ...(inner <= 0 ? [this.origin] : arcs.inner.reverse())]
  }

  ringSegments(radius: number): Point[][] {
    const segments: Point[][] = []
    let current: Point[] = []
    this.angles.forEach((angle, i) => {
      if (this.reach[i] >= radius) current.push(pointFrom(this.origin, angle, radius))
      else if (current.length) { segments.push(current); current = [] }
    })
    if (current.length > 1) segments.push(current)
    return segments.filter((s) => s.length > 1)
  }

  reachAtAngle(angle: number): number {
    let best = -1
    this.angles.forEach((a, i) => {
      if (best < 0 || Math.abs(a - angle) < Math.abs(this.angles[best] - angle)) best = i
    })
    return best < 0 ? 0 : this.reach[best]
  }
}

export function visibility(camera: CameraNode, walls: WallSegment[], maxRange: number): SectorVisibility | null {
  const pan = (camera.panDegrees * Math.PI) / 180
  const halfFOV = ((cameraFOV(camera).horizontalDegrees / 2) * Math.PI) / 180
  if (!(halfFOV > 0 && maxRange > 0)) return null
  const angles = sampleAngles(camera.position, pan, halfFOV, walls, maxRange)
  const reach = angles.map((a) => rayHitDistance(camera.position, a, walls) ?? Infinity)
  return new SectorVisibility(camera.position, angles, reach)
}

export function coverage(camera: CameraNode, walls: WallSegment[]): CoveragePolygon[] {
  const list = bands(camera)
  const outermost = list.at(-1)?.outerRadius
  if (outermost === undefined) return []
  const seen = visibility(camera, walls, outermost)
  if (!seen) return []
  return list.map((band) => ({ band, points: seen.annularSector(band.innerRadius, band.outerRadius) }))
}

export function unoccludedOutline(camera: CameraNode): Point[] {
  const outermost = bands(camera).at(-1)?.outerRadius
  if (outermost === undefined) return []
  const pan = (camera.panDegrees * Math.PI) / 180
  const halfFOV = ((cameraFOV(camera).horizontalDegrees / 2) * Math.PI) / 180
  const angles = sampleAngles(camera.position, pan, halfFOV, [], outermost)
  return [camera.position, ...angles.map((a) => pointFrom(camera.position, a, outermost))]
}

// RouteGeometry

export function snapToAngle(point: Point, anchor: Point, incrementDegrees = 45): Point {
  const dx = point[0] - anchor[0], dy = point[1] - anchor[1]
  if ((dx === 0 && dy === 0) || !(incrementDegrees > 0)) return point
  const increment = (incrementDegrees * Math.PI) / 180
  const snapped = swiftRound(Math.atan2(dy, dx) / increment) * increment
  const length = dx * Math.cos(snapped) + dy * Math.sin(snapped)
  return pointFrom(anchor, snapped, length)
}

export const distance = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1])

export const routeLength = (points: Point[]): number =>
  points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0)

export function routeMidpoint(points: Point[]): Point | null {
  if (!points.length) return null
  let remaining = routeLength(points) / 2
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    const segment = distance(a, b)
    if (remaining <= segment && segment > 0) {
      const t = remaining / segment
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    }
    remaining -= segment
  }
  return points.at(-1)!
}

/** Parameter (0…1) of the closest point on segment a–b to `p`. */
export function closestT(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const lengthSquared = dx * dx + dy * dy
  if (!(lengthSquared > 0)) return 0
  return Math.min(Math.max(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared, 0), 1)
}
export const lerp = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
export const segmentDistance = (p: Point, a: Point, b: Point): number => distance(p, lerp(a, b, closestT(p, a, b)))
