import type {
  CameraNode, CameraResolution, CableRun, DoorKind, Floor, LensRange, PlanColor, Point, Project,
  RackDevice, RackDeviceKind, RackPort, RecorderNode, SensorFormat, WallSegment, DeviceLogin, UUID,
} from './types'

export const newID = (): UUID => crypto.randomUUID().toUpperCase()

/** ISO-8601 without fractional seconds; Apple's decoder rejects them. */
export const isoDate = (date: Date = new Date()): string => date.toISOString().replace(/\.\d{3}Z$/, 'Z')

export const SENSORS = {
  oneThird: { name: '1/3"', widthMM: 4.8, heightMM: 3.6 },
  oneOverTwoPointEight: { name: '1/2.8"', widthMM: 5.6, heightMM: 3.15 },
  oneOverTwoPointSeven: { name: '1/2.7"', widthMM: 5.37, heightMM: 4.04 },
  oneOverTwoPointFive: { name: '1/2.5"', widthMM: 5.76, heightMM: 4.29 },
  oneOverOnePointEight: { name: '1/1.8"', widthMM: 7.18, heightMM: 5.32 },
} satisfies Record<string, SensorFormat>
export const SENSOR_PRESETS: SensorFormat[] = Object.values(SENSORS)

export const RESOLUTIONS = {
  p1080: { name: '1080p (2MP)', horizontalPixels: 1920, verticalPixels: 1080 },
  mp4: { name: '4MP', horizontalPixels: 2560, verticalPixels: 1440 },
  mp5: { name: '5MP', horizontalPixels: 2592, verticalPixels: 1944 },
  uhd4K: { name: '4K (8MP)', horizontalPixels: 3840, verticalPixels: 2160 },
} satisfies Record<string, CameraResolution>
export const RESOLUTION_PRESETS: CameraResolution[] = Object.values(RESOLUTIONS)

export const FOCAL_LENGTH_PRESETS = [2.8, 4.0, 6.0, 8.0, 12.0]
export const DEFAULT_WALL_THICKNESS = 0.03
export const DEFAULT_FLOOR_HEIGHT = 3.5

export const COLORS: Record<string, PlanColor> = Object.fromEntries(
  Object.entries({
    Charcoal: 0x1c1c1e, White: 0xffffff, Red: 0xe5372b, Orange: 0xf5891f,
    Yellow: 0xf2c200, Green: 0x2fa84f, Blue: 0x1f6fe5, Purple: 0x8a4bd6,
  }).map(([name, hex]) => [name, planColor(hex)]),
)

export function planColor(hex: number): PlanColor {
  return { red: ((hex >> 16) & 0xff) / 255, green: ((hex >> 8) & 0xff) / 255, blue: (hex & 0xff) / 255, opacity: 1 }
}

export function defaultFloorName(level: number): string {
  if (level === 0) return 'Ground Floor'
  if (level >= 1) return `Floor ${level + 1}`
  if (level === -1) return 'Basement'
  return `Basement ${-level}`
}

export const newFloor = (level: number): Floor =>
  ({ id: newID(), name: defaultFloorName(level), level, heightMeters: DEFAULT_FLOOR_HEIGHT })

/** What the Add Door tool's Window choice starts a window with (WallWindow.default* on the Mac). */
export const DEFAULT_WINDOW = { widthMeters: 1.2, sillHeightMeters: 0.9, heightMeters: 1.2 } as const
export const DOOR_WIDTHS: Record<DoorKind, number> = { Door: 0.9, 'Double Door': 1.8, 'Garage Door': 2.7, Opening: 1.0 }
export const doorKindHeight = (kind: DoorKind): number => (kind === 'Garage Door' ? 2.4 : 2.1)

export function newCamera(name: string, position: Point): CameraNode {
  return {
    id: newID(), name, coverageAreaLabel: '', position, mountingHeightMeters: 3.0, panDegrees: 0, tiltDegrees: 15,
    focalLengthMM: 2.8, sensorFormat: { ...SENSORS.oneOverTwoPointEight }, resolution: { ...RESOLUTIONS.p1080 },
    maxIRRangeMeters: 30, bodyStyle: 'Bullet', mount: 'Pole', ipAddress: '', macAddress: '', serialNumber: '',
    modelNumber: '', logins: [],
  }
}

export function newRecorder(name: string, position: Point): RecorderNode {
  return {
    id: newID(), name, recorderType: 'NVR', position, ipAddress: '', serialNumber: '', modelNumber: '',
    totalChannels: 8, storageCapacityTB: 4, rackDevices: [], rotationDegrees: 0, rackWidthMeters: 0.6,
    rackHeightMeters: 1.2, logins: [],
  }
}

export function newWall(start: Point, end: Point, extra: Partial<WallSegment> = {}): WallSegment {
  return { id: newID(), start, end, kind: 'Full Wall', heightMeters: 2.8, thicknessMeters: DEFAULT_WALL_THICKNESS, ...extra }
}

export function newCableRun(extra: Partial<CableRun> = {}): CableRun {
  return { id: newID(), waypoints: [], cableType: 'Cat6', verticalRunMeters: 0, slackPercentage: 10, ...extra }
}

export const emptyPort = (): RackPort => ({ connection: '', deviceAddress: '', macAddress: '', location: '' })

export const PORT_COUNT_RANGE = [1, 96] as const
export const clampPortCount = (n: number): number => Math.min(Math.max(n, PORT_COUNT_RANGE[0]), PORT_COUNT_RANGE[1])

export function newRackDevice(kind: RackDeviceKind, name: string, portCount: number): RackDevice {
  return {
    id: newID(), kind, name, model: '', isPoE: kind === 'Network Switch',
    ports: Array.from({ length: clampPortCount(portCount) }, emptyPort),
  }
}

export const newLogin = (): DeviceLogin => ({ id: newID(), role: '', username: '', password: '' })
export const MAX_LOGINS = 50

/** Keeps existing logins and adds or drops ones at the end; the first slot made gets a role. Mutates. */
export function setLoginCount(logins: DeviceLogin[], value: number, firstRole = 'Admin'): void {
  const count = Math.min(Math.max(Math.trunc(value) || 0, 0), MAX_LOGINS)
  const wasEmpty = !logins.length
  if (count < logins.length) logins.length = count
  else while (logins.length < count) logins.push(newLogin())
  if (wasEmpty && logins.length && !logins[0].role) logins[0].role = firstRole
}

export function emptyProject(): Project {
  return {
    name: 'Untitled Layout', canvasMode: 'floorPlan', pixelsPerMeter: 50, floorPlanRotationDegrees: 0,
    cameras: [], recorders: [], devices: [], cableRuns: [], walls: [], floors: [newFloor(0)], photos: [], doors: [],
  }
}

export interface CameraPreset {
  id: string; name: string; bodyStyle: CameraNode['bodyStyle']; focalLengthMM: number; lensRange?: LensRange
  sensorFormat: SensorFormat; resolution: CameraResolution; maxIRRangeMeters: number
}

export const CAMERA_PRESETS: CameraPreset[] = [
  { id: 'dome-2.8-4k', name: '2.8mm Wide Dome 4K', bodyStyle: 'Dome', focalLengthMM: 2.8,
    sensorFormat: SENSORS.oneOverOnePointEight, resolution: RESOLUTIONS.uhd4K, maxIRRangeMeters: 30 },
  { id: 'turret-4-4mp', name: '4mm Turret 4MP', bodyStyle: 'Turret', focalLengthMM: 4,
    sensorFormat: SENSORS.oneOverTwoPointSeven, resolution: RESOLUTIONS.mp4, maxIRRangeMeters: 40 },
  { id: 'bullet-varifocal-4mp', name: '2.8–12mm Varifocal Bullet 4MP', bodyStyle: 'Bullet', focalLengthMM: 2.8,
    lensRange: { minMM: 2.8, maxMM: 12 }, sensorFormat: SENSORS.oneOverTwoPointSeven, resolution: RESOLUTIONS.mp4,
    maxIRRangeMeters: 50 },
  { id: 'bullet-6-longrange-4k', name: '6mm Long-Range Bullet 4K', bodyStyle: 'Bullet', focalLengthMM: 6,
    sensorFormat: SENSORS.oneOverOnePointEight, resolution: RESOLUTIONS.uhd4K, maxIRRangeMeters: 60 },
  { id: 'turret-2.8-1080p', name: '2.8mm Turret 1080p', bodyStyle: 'Turret', focalLengthMM: 2.8,
    sensorFormat: SENSORS.oneOverTwoPointEight, resolution: RESOLUTIONS.p1080, maxIRRangeMeters: 30 },
]

const sameSensor = (a: SensorFormat, b: SensorFormat) => a.name === b.name && a.widthMM === b.widthMM && a.heightMM === b.heightMM
const sameResolution = (a: CameraResolution, b: CameraResolution) =>
  a.name === b.name && a.horizontalPixels === b.horizontalPixels && a.verticalPixels === b.verticalPixels
const sameRange = (a?: LensRange, b?: LensRange) => (a && b ? a.minMM === b.minMM && a.maxMM === b.maxMM : !a && !b)

export function presetMatches(preset: CameraPreset, camera: CameraNode): boolean {
  const range = preset.lensRange
  const focalMatches = range
    ? camera.focalLengthMM >= range.minMM && camera.focalLengthMM <= range.maxMM
    : camera.focalLengthMM === preset.focalLengthMM
  return focalMatches && sameRange(camera.lensRangeMM, range) && sameSensor(camera.sensorFormat, preset.sensorFormat)
    && sameResolution(camera.resolution, preset.resolution) && camera.maxIRRangeMeters === preset.maxIRRangeMeters
}

export function applyCameraPreset(preset: CameraPreset, camera: CameraNode): void {
  camera.focalLengthMM = preset.focalLengthMM
  if (preset.lensRange) camera.lensRangeMM = { ...preset.lensRange }
  else delete camera.lensRangeMM
  camera.sensorFormat = { ...preset.sensorFormat }
  camera.resolution = { ...preset.resolution }
  camera.maxIRRangeMeters = preset.maxIRRangeMeters
  camera.bodyStyle = preset.bodyStyle
}

export interface RecorderPreset {
  id: string; name: string; recorderType: RecorderNode['recorderType']; totalChannels: number; storageCapacityTB: number
}

export const RECORDER_PRESETS: RecorderPreset[] = [
  { id: 'nvr-4-poe-2tb', name: '4-Ch PoE NVR · 2 TB', recorderType: 'NVR', totalChannels: 4, storageCapacityTB: 2 },
  { id: 'nvr-8-poe-4tb', name: '8-Ch PoE NVR · 4 TB', recorderType: 'NVR', totalChannels: 8, storageCapacityTB: 4 },
  { id: 'nvr-16-8tb', name: '16-Ch NVR · 8 TB', recorderType: 'NVR', totalChannels: 16, storageCapacityTB: 8 },
  { id: 'nvr-32-rack-16tb', name: '32-Ch Rack NVR · 16 TB', recorderType: 'NVR', totalChannels: 32, storageCapacityTB: 16 },
  { id: 'dvr-16-4tb', name: '16-Ch HD-TVI DVR · 4 TB', recorderType: 'DVR', totalChannels: 16, storageCapacityTB: 4 },
]

export const CHANNEL_PRESETS = [4, 8, 16, 32, 64, 128]

export const recorderPresetMatches = (p: RecorderPreset, r: RecorderNode): boolean =>
  r.recorderType === p.recorderType && r.totalChannels === p.totalChannels && r.storageCapacityTB === p.storageCapacityTB

export function isValidIPv4(value: string): boolean {
  const octets = value.split('.')
  return octets.length === 4 && octets.every((o) => /^[0-9]{1,3}$/.test(o) && !(o.length > 1 && o[0] === '0') && Number(o) <= 255)
}
