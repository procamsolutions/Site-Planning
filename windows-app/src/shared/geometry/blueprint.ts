// Port of Blueprint/BlueprintGeometry.swift: pure math for the 3D blueprint.
//
// Plan → scene mapping: plan x → scene x, plan y → scene z, height → scene y (Y up).
// Seen from above this keeps the plan's orientation (x right, y down), so nothing is mirrored.
import type { CableRun, CameraNode, Point, WallSegment } from '../model/types'
import { cameraFOV } from './optics'
import type { Rect } from './bounds'
import { clamp } from './swift'

export interface BlueprintOptions {
  showLabels: boolean
  showWiring: boolean
  /** Route cables up to ceiling height and along it, instead of along the floor. */
  elevatedCableRouting: boolean
  showFrustums: boolean
  showRangeRings: boolean
  /** Opacity of the floor plan image or satellite picture under the grid (0…1). */
  underlayOpacity: number
  isometric: boolean
  /** An opaque slab under every floor, separating the levels. */
  solidFloors: boolean
}

export const DEFAULT_BLUEPRINT_OPTIONS: BlueprintOptions = {
  showLabels: true, showWiring: true, elevatedCableRouting: true, showFrustums: false, showRangeRings: true,
  underlayOpacity: 0.45, isometric: false, solidFloors: false,
}

export const RACK_HEIGHT = 1.2
export const DEFAULT_CEILING_HEIGHT = 2.6

export type Vec3 = [number, number, number]

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k]
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const normalize = (a: Vec3): Vec3 => scale(a, 1 / Math.hypot(a[0], a[1], a[2]))
export const length3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

export const scenePoint = (plan: Point, height = 0): Vec3 => [plan[0], height, plan[1]]

// MARK: Camera orientation

export interface Basis { forward: Vec3; right: Vec3; up: Vec3 }

/** Viewing basis for a camera with plan yaw `panDegrees` and downward `tiltDegrees`. */
export function cameraBasis(panDegrees: number, tiltDegrees: number): Basis {
  // Keep just shy of straight down so the basis never degenerates.
  const tilt = (clamp(tiltDegrees, -89.5, 89.5) * Math.PI) / 180
  const pan = (panDegrees * Math.PI) / 180
  const forward = normalize([Math.cos(tilt) * Math.cos(pan), -Math.sin(tilt), Math.cos(tilt) * Math.sin(pan)])
  const right = normalize(cross(forward, [0, 1, 0]))
  return { forward, right, up: cross(right, forward) }
}

export const lensPosition = (camera: CameraNode): Vec3 => scenePoint(camera.position, camera.mountingHeightMeters)

/** Far corners of a camera's view pyramid: top-left, top-right, bottom-right, bottom-left. Each
 *  corner ray ends where it meets the ground, or at `maxDistance`. */
export function frustumCorners(camera: CameraNode, maxDistance: number): Vec3[] {
  const basis = cameraBasis(camera.panDegrees, camera.tiltDegrees)
  const fov = cameraFOV(camera)
  const tanH = Math.tan((fov.horizontalDegrees / 2) * (Math.PI / 180))
  const tanV = Math.tan((fov.verticalDegrees / 2) * (Math.PI / 180))
  const origin = lensPosition(camera)
  return ([[-1, 1], [1, 1], [1, -1], [-1, -1]] as const).map(([a, b]) => {
    const unit = normalize(add(add(basis.forward, scale(basis.right, a * tanH)), scale(basis.up, b * tanV)))
    if (unit[1] < 0) {
      const ground = origin[1] / -unit[1]
      if (ground <= maxDistance) return add(origin, scale(unit, ground))
    }
    return add(origin, scale(unit, maxDistance))
  })
}

// MARK: Cables

/** A cable's 3D path. Elevated routing rises from the rack to ceiling height, follows the
 *  waypoints overhead, then drops to the camera; floor routing runs along the floor. */
export function cablePath(
  run: CableRun, cameraHeight: number, ceilingHeight: number, elevated: boolean, rackHeight = RACK_HEIGHT,
): Vec3[] {
  if (run.waypoints.length < 2) return []
  const routeHeight = elevated ? ceilingHeight : 0.05
  const path = [
    scenePoint(run.waypoints[0], rackHeight),
    ...run.waypoints.map((p) => scenePoint(p, routeHeight)),
    scenePoint(run.waypoints[run.waypoints.length - 1], cameraHeight),
  ]
  // Drop zero-length legs (e.g. when the camera sits exactly at route height).
  const result: Vec3[] = []
  for (const point of path) if (!result.length || length3(result[result.length - 1], point) > 1e-4) result.push(point)
  return result
}

/** Elevated cables run just under the tallest wall on their floor. */
export function wiringCeiling(walls: WallSegment[]): number {
  return walls.length ? Math.max(Math.max(...walls.map((w) => w.heightMeters)) - 0.2, 2.2) : DEFAULT_CEILING_HEIGHT
}

/** The point on the nearest full wall's face that a wall camera's arm attaches to. */
export function wallAnchor(camera: CameraNode, walls: WallSegment[], height: number): Vec3 | null {
  let best: Point | null = null
  let bestDistance = Infinity
  const [px, py] = camera.position
  for (const wall of walls) {
    if (wall.kind !== 'Full Wall') continue
    const dx = wall.end[0] - wall.start[0], dy = wall.end[1] - wall.start[1]
    const lengthSquared = dx * dx + dy * dy
    if (!(lengthSquared > 0)) continue
    const t = clamp(((px - wall.start[0]) * dx + (py - wall.start[1]) * dy) / lengthSquared, 0, 1)
    const foot: Point = [wall.start[0] + dx * t, wall.start[1] + dy * t]
    const distance = Math.hypot(px - foot[0], py - foot[1])
    if (!(distance < 0.8 && distance < bestDistance)) continue
    const half = wall.thicknessMeters / 2
    best = distance > 0.0001 ? [foot[0] + ((px - foot[0]) / distance) * half, foot[1] + ((py - foot[1]) / distance) * half] : foot
    bestDistance = distance
  }
  return best ? scenePoint(best, height) : null
}

// MARK: Orbit camera

export const ORBIT_FOV = 45
const DISTANCE_RANGE = [1.5, 600] as const
const PITCH_RANGE = [5, 89] as const

/** A camera circling a target point: drag to orbit, scroll or pinch to zoom, pan the target. */
export interface OrbitCamera {
  target: Vec3
  /** 90° puts the eye on the plan's +y side, like the 2D view; 120° adds a 3/4 angle. */
  yawDegrees: number
  pitchDegrees: number
  distance: number
}

export const newOrbit = (): OrbitCamera => ({ target: [0, 0, 0], yawDegrees: 120, pitchDegrees: 38, distance: 40 })

export function orbitEye(o: OrbitCamera): Vec3 {
  const yaw = (o.yawDegrees * Math.PI) / 180, pitch = (o.pitchDegrees * Math.PI) / 180
  return add(o.target, scale([Math.cos(pitch) * Math.cos(yaw), Math.sin(pitch), Math.cos(pitch) * Math.sin(yaw)], o.distance))
}

export function orbitBy(o: OrbitCamera, deltaYawDegrees: number, deltaPitchDegrees: number): OrbitCamera {
  return {
    ...o,
    yawDegrees: (o.yawDegrees + deltaYawDegrees) % 360,
    pitchDegrees: clamp(o.pitchDegrees + deltaPitchDegrees, ...PITCH_RANGE),
  }
}

export function zoomBy(o: OrbitCamera, factor: number): OrbitCamera {
  if (!(Number.isFinite(factor) && factor > 0)) return o
  return { ...o, distance: clamp(o.distance / factor, ...DISTANCE_RANGE) }
}

/** Pans the target in the ground plane by a screen drag, so content tracks the pointer. */
export function panBy(o: OrbitCamera, dx: number, dy: number, viewHeight: number): OrbitCamera {
  if (!(viewHeight > 0)) return o
  const metersPerPoint = (2 * o.distance * Math.tan((ORBIT_FOV / 2) * (Math.PI / 180))) / viewHeight
  const yaw = (o.yawDegrees * Math.PI) / 180
  const right: Vec3 = [Math.sin(yaw), 0, -Math.cos(yaw)]
  const forward: Vec3 = [-Math.cos(yaw), 0, -Math.sin(yaw)]
  return { ...o, target: add(o.target, scale(add(scale(right, -dx), scale(forward, dy)), metersPerPoint)) }
}

/** Frames a plan rectangle. */
export function frameRect(o: OrbitCamera, rect: Rect): OrbitCamera {
  // Fit the rect's half-diagonal, slightly tight since the oblique view foreshortens depth.
  const radius = Math.hypot(rect.width, rect.height) / 2
  return {
    ...o,
    target: scenePoint([rect.x + rect.width / 2, rect.y + rect.height / 2]),
    distance: clamp((radius / Math.tan((ORBIT_FOV / 2) * (Math.PI / 180))) * 0.75, ...DISTANCE_RANGE),
  }
}
