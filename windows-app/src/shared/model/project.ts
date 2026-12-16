// Derived values and maintenance from ProjectModel, CableRun and RecorderNode.
import type { CableRun, CameraNode, OfficeDevice, PhotoSubject, Point, Project, RecorderNode, SitePhoto, UUID } from './types'
import { FEET_PER_METER } from '../geometry/optics'
import { routeLength } from '../geometry/coverage'

export const cameraByID = (p: Project, id: UUID | undefined): CameraNode | undefined => (id ? p.cameras.find((c) => c.id === id) : undefined)
export const deviceByID = (p: Project, id: UUID | undefined): OfficeDevice | undefined => (id ? p.devices.find((d) => d.id === id) : undefined)
export const recorderByID = (p: Project, id: UUID | undefined): RecorderNode | undefined => (id ? p.recorders.find((r) => r.id === id) : undefined)

export const activeCameraCount = (p: Project, recorder: RecorderNode): number =>
  p.cameras.filter((c) => c.assignedRecorderID === recorder.id).length
export const isOverCapacity = (p: Project, recorder: RecorderNode): boolean => activeCameraCount(p, recorder) > recorder.totalChannels

export const routedLengthMeters = (run: CableRun): number => routeLength(run.waypoints) + Math.max(0, run.verticalRunMeters)
export const totalLengthMeters = (run: CableRun): number => routedLengthMeters(run) * (1 + Math.max(0, run.slackPercentage) / 100)
export const totalLengthFeet = (run: CableRun): number => totalLengthMeters(run) * FEET_PER_METER
export const sumLengths = (runs: CableRun[]): number => runs.reduce((total, run) => total + totalLengthMeters(run), 0)

export const sameSubject = (a: PhotoSubject | undefined, b: PhotoSubject): boolean =>
  !!a && subjectKind(a) === subjectKind(b) && subjectID(a) === subjectID(b)
export const photosOf = (p: Project, subject: PhotoSubject): SitePhoto[] => p.photos.filter((ph) => sameSubject(ph.subject, subject))
export const subjectKind = (s: PhotoSubject): 'camera' | 'recorder' | 'device' =>
  'camera' in s ? 'camera' : 'recorder' in s ? 'recorder' : 'device'
export const subjectID = (s: PhotoSubject): UUID =>
  'camera' in s ? s.camera._0 : 'recorder' in s ? s.recorder._0 : s.device._0

/** Name of what's at a cable's far end: its camera or office device, if either is attached. */
export const endDeviceName = (p: Project, run: CableRun): string | undefined =>
  cameraByID(p, run.cameraID)?.name ?? deviceByID(p, run.deviceID)?.name

/** Office devices wired to a recorder's rack. */
export function devicesWiredTo(p: Project, recorderID: UUID): OfficeDevice[] {
  const ids = new Set(p.cableRuns.filter((r) => r.recorderID === recorderID).map((r) => r.deviceID))
  return p.devices.filter((d) => ids.has(d.id))
}

const samePoint = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1]

/** Keeps each cable's ends on its recorder and camera (or office device) after nodes move. Mutates. */
export function snapCableEndpoints(p: Project): void {
  for (const run of p.cableRuns) {
    const start = recorderByID(p, run.recorderID)?.position
    const end = cameraByID(p, run.cameraID)?.position ?? deviceByID(p, run.deviceID)?.position
    if (!start && !end) continue
    if (run.waypoints.length < 2) {
      if (!start || !end) continue
      run.waypoints = [[...start], [...end]]
      continue
    }
    if (start && !samePoint(run.waypoints[0], start)) run.waypoints[0] = [...start]
    if (end && !samePoint(run.waypoints[run.waypoints.length - 1], end)) run.waypoints[run.waypoints.length - 1] = [...end]
  }
}

/** Rescales every stored position so items stay over the same floor-plan pixels. Mutates. */
export function recalibrateKeepingPixelPositions(p: Project, pixelDistance: number, realDistanceMeters: number): void {
  const oldScale = p.pixelsPerMeter
  if (pixelDistance > 0 && realDistanceMeters > 0) p.pixelsPerMeter = pixelDistance / realDistanceMeters
  const factor = oldScale / p.pixelsPerMeter
  if (factor === 1) return
  const scaled = (pt: Point): Point => [pt[0] * factor, pt[1] * factor]
  for (const c of p.cameras) c.position = scaled(c.position)
  for (const r of p.recorders) r.position = scaled(r.position)
  for (const d of p.devices) d.position = scaled(d.position)
  for (const w of p.walls) { w.start = scaled(w.start); w.end = scaled(w.end) }
  for (const run of p.cableRuns) run.waypoints = run.waypoints.map(scaled)
  for (const ph of p.photos) if (ph.position) ph.position = scaled(ph.position)
  // Doors and windows are measured along their walls, so they shrink or grow with them.
  for (const d of p.doors) { d.centerOffsetMeters *= factor; d.widthMeters *= factor }
  for (const w of p.windows ?? []) { w.centerOffsetMeters *= factor; w.widthMeters *= factor }
  rescaleMeasuredDimensions(p, factor)
}

const LINEAR_RULES = ['wallLength', 'distance', 'openingOffset', 'fixedPoint']

/** How many locked or verified dimensions a recalibration would change: each locked length rule or
 *  verified reading once, even when a reading and its rule are the same dimension. */
export function verifiedDimensionCount(p: Project): number {
  const keys = new Set<string>()
  for (const c of p.constraints ?? []) if (c.locked && LINEAR_RULES.includes(c.kind)) keys.add(c.measurementID ?? c.id)
  for (const m of p.measurements ?? []) if (m.status === 'verified') keys.add(m.id)
  return keys.size
}

/** After the plan's scale changed by `factor`: rules that fix lengths are rescaled with the geometry
 *  (they stay satisfied), and "verified" readings no longer describe the drawing, so they become
 *  ordinary measurements. Mutates. */
export function rescaleMeasuredDimensions(p: Project, factor: number): void {
  for (const c of p.constraints ?? []) {
    if (!LINEAR_RULES.includes(c.kind)) continue
    if (c.value !== undefined) c.value *= factor
    if (c.kind === 'fixedPoint' && c.value2 !== undefined) c.value2 *= factor
  }
  for (const m of p.measurements ?? []) if (m.status === 'verified') m.status = 'manual'
}
