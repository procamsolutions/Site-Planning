import type { Reading, GeometryConstraint, Survey } from './measure'
// The in-memory project is the decoded .camplan JSON itself, so any field this
// version doesn't know about stays on its object and is written back on save.
// Mirrors `Site Planning/Models/*.swift`.

export type Point = [number, number]
export type UUID = string

export type CanvasMode = 'map' | 'floorPlan'
export type WallKind = 'Full Wall' | 'Doorway' | 'Low Fence'
export type DoorKind = 'Door' | 'Double Door' | 'Garage Door' | 'Opening'
export type CableType = 'Cat6' | 'Cat5e' | 'Coax RG59' | 'Fiber'
export type CameraBodyStyle = 'Dome' | 'Turret' | 'Bullet'
export type CameraMount = 'Wall' | 'Ceiling' | 'Pole'
export type RecorderType = 'NVR' | 'DVR'
export type RackDeviceKind = 'Network Switch' | 'Patch Panel'
/** Raw values are saved in project files (Models/OfficeDevice.swift); never change them. */
export type OfficeDeviceKind =
  | 'printer' | 'ipPhone' | 'workstation' | 'accessPoint'
  | 'networkSwitch' | 'router' | 'modem'
  | 'accessControl' | 'intercom' | 'display' | 'speaker'
  | 'server' | 'ups' | 'kiosk' | 'posTerminal' | 'other'

export interface MapRegion {
  centerLatitude: number
  centerLongitude: number
  latitudeDelta: number
  longitudeDelta: number
}
export interface GeoCoordinate { latitude: number; longitude: number }
export interface PlanColor { red: number; green: number; blue: number; opacity: number }
export interface SensorFormat { name: string; widthMM: number; heightMM: number }
export interface CameraResolution { name: string; horizontalPixels: number; verticalPixels: number }
export interface LensRange { minMM: number; maxMM: number }

export interface DeviceLogin {
  id: UUID
  role: string
  username: string
  password: string
}

export interface Floor { id: UUID; name: string; level: number; heightMeters: number }

export interface WallSegment {
  id: UUID
  start: Point
  end: Point
  kind: WallKind
  heightMeters: number
  thicknessMeters: number
  color?: PlanColor
  floorID?: UUID
}

export interface Door {
  id: UUID
  wallID: UUID
  kind: DoorKind
  widthMeters: number
  centerOffsetMeters: number
  hingeAtStart: boolean
  opensLeft: boolean
  heightMeters?: number
}

/** A window in a wall, `centerOffsetMeters` along it from the wall's start. */
export interface WallWindow {
  id: UUID
  wallID: UUID
  widthMeters: number
  centerOffsetMeters: number
  /** Bottom of the glass above the floor. */
  sillHeightMeters: number
  /** From the sill to the head. */
  heightMeters: number
}

export interface CameraNode {
  id: UUID
  name: string
  coverageAreaLabel: string
  position: Point
  mountingHeightMeters: number
  panDegrees: number
  tiltDegrees: number
  focalLengthMM: number
  sensorFormat: SensorFormat
  resolution: CameraResolution
  maxIRRangeMeters: number
  bodyStyle: CameraBodyStyle
  mount: CameraMount
  color?: PlanColor
  ipAddress: string
  macAddress: string
  serialNumber: string
  modelNumber: string
  assignedRecorderID?: UUID
  channelNumber?: number
  lensRangeMM?: LensRange
  floorID?: UUID
  logins: DeviceLogin[]
}

export interface RackPort {
  connection: string
  cameraID?: UUID
  /** Patch panel ports: the office device on this port. */
  deviceID?: UUID
  patchPanelID?: UUID
  patchPanelPort?: number
  deviceAddress: string
  macAddress: string
  location: string
}

export interface RackDevice {
  id: UUID
  kind: RackDeviceKind
  name: string
  model: string
  isPoE: boolean
  ports: RackPort[]
}

export interface RecorderNode {
  id: UUID
  name: string
  recorderType: RecorderType
  position: Point
  ipAddress: string
  serialNumber: string
  modelNumber: string
  totalChannels: number
  storageCapacityTB: number
  floorID?: UUID
  rackDevices: RackDevice[]
  rotationDegrees: number
  rackWidthMeters: number
  rackHeightMeters: number
  logins: DeviceLogin[]
}

export interface CableRun {
  id: UUID
  recorderID?: UUID
  cameraID?: UUID
  /** Office device at the far end, when no camera is attached there. */
  deviceID?: UUID
  waypoints: Point[]
  cableType: CableType
  verticalRunMeters: number
  slackPercentage: number
  color?: PlanColor
  floorID?: UUID
}

export type PhotoSubject = { camera: { _0: UUID } } | { recorder: { _0: UUID } } | { device: { _0: UUID } }

/** A printer, IP phone, access point or other networked device. */
export interface OfficeDevice {
  id: UUID
  name: string
  kind: OfficeDeviceKind
  /** Names the device when `kind` is 'other'. */
  customKindName: string
  locationLabel: string
  position: Point
  mountingHeightMeters: number
  ipAddress: string
  macAddress: string
  serialNumber: string
  modelNumber: string
  /** Wall jack or drop label, e.g. "D-104". */
  jackLabel: string
  notes: string
  floorID?: UUID
  logins: DeviceLogin[]
}

export interface SitePhoto {
  id: UUID
  /** Base64 JPEG, kept exactly as stored. */
  imageData: string
  caption: string
  /** ISO-8601 with whole seconds, kept exactly as stored. */
  addedAt: string
  position?: Point
  floorID?: UUID
  subject?: PhotoSubject
}

export interface Project {
  name: string
  canvasMode: CanvasMode
  pixelsPerMeter: number
  mapRegion?: MapRegion
  mapOrigin?: GeoCoordinate
  /** Base64 PNG, JPEG, HEIC or PDF. */
  floorPlanImageData?: string
  floorPlanRotationDegrees: number
  cameras: CameraNode[]
  recorders: RecorderNode[]
  devices: OfficeDevice[]
  cableRuns: CableRun[]
  walls: WallSegment[]
  floors: Floor[]
  photos: SitePhoto[]
  doors: Door[]
  /** Left out of the file when there are none, as the Apple app writes it. */
  windows?: WallWindow[]
  /** Smart Measure data. Left out of the file when empty; a file that has any is format version 2. */
  measurements?: Reading[]
  constraints?: GeometryConstraint[]
  surveys?: Survey[]
}

export const WALL_KINDS: WallKind[] = ['Full Wall', 'Doorway', 'Low Fence']
export const DOOR_KINDS: DoorKind[] = ['Door', 'Double Door', 'Garage Door', 'Opening']
export const CABLE_TYPES: CableType[] = ['Cat6', 'Cat5e', 'Coax RG59', 'Fiber']
export const BODY_STYLES: CameraBodyStyle[] = ['Dome', 'Turret', 'Bullet']
export const CAMERA_MOUNTS: CameraMount[] = ['Wall', 'Ceiling', 'Pole']
export const RECORDER_TYPES: RecorderType[] = ['NVR', 'DVR']
export const RACK_KINDS: RackDeviceKind[] = ['Network Switch', 'Patch Panel']
export const OFFICE_DEVICE_KINDS: OfficeDeviceKind[] = [
  'printer', 'ipPhone', 'workstation', 'accessPoint', 'networkSwitch', 'router', 'modem',
  'accessControl', 'intercom', 'display', 'speaker', 'server', 'ups', 'kiosk', 'posTerminal', 'other',
]
export const CANVAS_MODES: CanvasMode[] = ['map', 'floorPlan']
