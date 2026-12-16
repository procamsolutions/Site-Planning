// Reader/writer for the .camplan format, mirroring `CamPlanFile` and each model's
// `init(from:)` in the Apple app. The parsed JSON tree *is* the document: known
// fields are validated and defaulted in place, unknown fields are left alone, so
// they're written back unchanged.
import {
  BODY_STYLES, CABLE_TYPES, CAMERA_MOUNTS, CANVAS_MODES, DOOR_KINDS, OFFICE_DEVICE_KINDS, RACK_KINDS, RECORDER_TYPES, WALL_KINDS,
  type DoorKind, type OfficeDeviceKind, type Project, type RackDeviceKind,
} from '../model/types'
import { DEVICE_KINDS } from '../model/devices'
import {
  DEFAULT_FLOOR_HEIGHT, DEFAULT_WALL_THICKNESS, DOOR_WIDTHS, RESOLUTIONS, SENSORS, defaultFloorName, isoDate, newFloor, newID,
} from '../model/defaults'
import { assignMissingFloors } from '../model/floors'

/** Highest version this build reads. Version 2 adds `measurements`, `constraints` and `surveys`. */
export const CURRENT_FORMAT_VERSION = 2

/** Files without Smart Measure data are still written as version 1, byte for byte as before, and a
 *  version-1 app refuses a version-2 file rather than silently dropping its measurements. */
export const hasMeasurementData = (p: Project) =>
  (p.measurements?.length ?? 0) > 0 || (p.constraints?.length ?? 0) > 0 || (p.surveys?.length ?? 0) > 0
export const formatVersionFor = (p: Project) => (hasMeasurementData(p) ? 2 : 1)

export class CamPlanError extends Error {
  constructor(message: string, readonly code: 'invalid' | 'newerVersion' = 'invalid') {
    super(message)
    this.name = 'CamPlanError'
  }
}

export interface CamPlanDocument {
  /** The whole envelope as read, including any unknown keys. */
  envelope: Record<string, unknown>
  project: Project
}

type Obj = Record<string, unknown>
type Check = (value: unknown, path: string) => unknown

// Messages name the field only, never its value: values can be passwords.
const fail = (path: string, what: string): never => {
  throw new CamPlanError(`This project file can’t be read: “${path}” ${what}.`)
}

const isObject = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v) && !isRaw(v)
const isRaw = (v: unknown): boolean => (JSON as unknown as { isRawJSON(v: unknown): boolean }).isRawJSON(v)

const string: Check = (v, p) => (typeof v === 'string' ? v : fail(p, 'should be text'))
const bool: Check = (v, p) => (typeof v === 'boolean' ? v : fail(p, 'should be true or false'))
const number: Check = (v, p) => (typeof v === 'number' && Number.isFinite(v) ? v : fail(p, 'should be a number'))
const integer: Check = (v, p) => (typeof v === 'number' && Number.isInteger(v) ? v : fail(p, 'should be a whole number'))
const oneOf = (values: readonly string[]): Check => (v, p) =>
  typeof v === 'string' && values.includes(v) ? v : fail(p, 'has a value this app doesn’t recognise')

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const uuid: Check = (v, p) => (typeof v === 'string' && UUID_PATTERN.test(v) ? v.toUpperCase() : fail(p, 'should be an identifier'))

// The forms Apple's `.iso8601` decoder accepts (checked in tests/compat).
const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d+)?(Z|[+-]\d\d(:?\d\d)?)$/
const date: Check = (v, p) =>
  typeof v === 'string' && DATE_PATTERN.test(v) ? v : fail(p, 'should be a date')

const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/
const base64: Check = (v, p) =>
  typeof v === 'string' && v.length % 4 === 0 && BASE64_PATTERN.test(v) ? v : fail(p, 'contains damaged image data')

const point: Check = (v, p) => {
  if (!Array.isArray(v) || v.length < 2) return fail(p, 'should be a point')
  number(v[0], p)
  number(v[1], p)
  return v
}

const arrayOf = (item: Check): Check => (v, p) => {
  if (!Array.isArray(v)) return fail(p, 'should be a list')
  v.forEach((element, i) => (v[i] = item(element, `${p}[${i}]`)))
  return v
}

/** Wraps an object so each field can be declared once, matching Swift's three decode styles. */
function object(v: unknown, path: string) {
  const o = isObject(v) ? v : fail(path, 'should be an object')
  const at = (key: string) => (path ? `${path}.${key}` : key)
  const missing = (key: string) => o[key] === undefined || o[key] === null
  return {
    o,
    missing,
    /** `decode` of a non-optional: the file is rejected without it. */
    required(key: string, check: Check) {
      if (missing(key)) fail(at(key), 'is missing')
      o[key] = check(o[key], at(key))
    },
    /** `decode(_:default:)`. */
    defaulted(key: string, check: Check, fallback: () => unknown) {
      o[key] = missing(key) ? fallback() : check(o[key], at(key))
    },
    /** `decodeIfPresent` of an optional: nil values are omitted, as Apple writes them. */
    optional(key: string, check: Check) {
      if (missing(key)) delete o[key]
      else o[key] = check(o[key], at(key))
    },
  }
}

/** A type with Swift's synthesized `Codable`: every key is required. */
const strict = (fields: Record<string, Check>): Check => (v, p) => {
  const r = object(v, p)
  for (const [key, check] of Object.entries(fields)) r.required(key, check)
  return r.o
}

const planColor = strict({ red: number, green: number, blue: number, opacity: number })
const sensor = strict({ name: string, widthMM: number, heightMM: number })
const resolution = strict({ name: string, horizontalPixels: integer, verticalPixels: integer })
const lensRange = strict({ minMM: number, maxMM: number })
const mapRegion = strict({ centerLatitude: number, centerLongitude: number, latitudeDelta: number, longitudeDelta: number })
const geoCoordinate = strict({ latitude: number, longitude: number })

const login: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('id', uuid, newID)
  r.defaulted('role', string, () => '')
  r.defaulted('username', string, () => '')
  r.defaulted('password', string, () => '')
  return r.o
}

const floor: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('level', integer, () => 0)
  r.defaulted('id', uuid, newID)
  r.defaulted('name', string, () => defaultFloorName(r.o.level as number))
  r.defaulted('heightMeters', number, () => DEFAULT_FLOOR_HEIGHT)
  return r.o
}

const wall: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('id', uuid, newID)
  r.required('start', point)
  r.required('end', point)
  r.defaulted('kind', oneOf(WALL_KINDS), () => 'Full Wall')
  r.defaulted('heightMeters', number, () => 2.8)
  r.defaulted('thicknessMeters', number, () => DEFAULT_WALL_THICKNESS)
  r.optional('color', planColor)
  r.optional('floorID', uuid)
  return r.o
}

const door: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('kind', oneOf(DOOR_KINDS), () => 'Door')
  r.defaulted('id', uuid, newID)
  r.required('wallID', uuid)
  r.defaulted('widthMeters', number, () => DOOR_WIDTHS[r.o.kind as DoorKind])
  r.defaulted('centerOffsetMeters', number, () => 0)
  r.defaulted('hingeAtStart', bool, () => true)
  r.defaulted('opensLeft', bool, () => true)
  r.optional('heightMeters', number)
  return r.o
}

const wallWindow: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('id', uuid, newID)
  r.required('wallID', uuid)
  r.defaulted('widthMeters', number, () => 1.2)
  r.defaulted('centerOffsetMeters', number, () => 0)
  r.defaulted('sillHeightMeters', number, () => 0.9)
  r.defaulted('heightMeters', number, () => 1.2)
  return r.o
}

const camera: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('id', uuid, newID)
  r.defaulted('name', string, () => 'Camera')
  r.defaulted('coverageAreaLabel', string, () => '')
  r.defaulted('position', point, () => [0, 0])
  r.defaulted('mountingHeightMeters', number, () => 3.0)
  r.defaulted('panDegrees', number, () => 0)
  r.defaulted('tiltDegrees', number, () => 15)
  r.defaulted('focalLengthMM', number, () => 2.8)
  r.defaulted('sensorFormat', sensor, () => ({ ...SENSORS.oneOverTwoPointEight }))
  r.defaulted('resolution', resolution, () => ({ ...RESOLUTIONS.p1080 }))
  r.defaulted('maxIRRangeMeters', number, () => 30)
  r.defaulted('bodyStyle', oneOf(BODY_STYLES), () => 'Bullet')
  r.defaulted('mount', oneOf(CAMERA_MOUNTS), () => 'Pole')
  r.optional('color', planColor)
  for (const key of ['ipAddress', 'macAddress', 'serialNumber', 'modelNumber']) r.defaulted(key, string, () => '')
  r.optional('assignedRecorderID', uuid)
  r.optional('channelNumber', integer)
  r.optional('lensRangeMM', lensRange)
  r.optional('floorID', uuid)
  r.defaulted('logins', arrayOf(login), () => [])
  return r.o
}

const rackPort: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('connection', string, () => '')
  r.optional('cameraID', uuid)
  r.optional('deviceID', uuid)
  r.optional('patchPanelID', uuid)
  r.optional('patchPanelPort', integer)
  r.defaulted('deviceAddress', string, () => '')
  r.defaulted('macAddress', string, () => '')
  r.defaulted('location', string, () => '')
  return r.o
}

const rackDevice: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('kind', oneOf(RACK_KINDS), () => 'Network Switch')
  r.defaulted('id', uuid, newID)
  r.defaulted('name', string, () => r.o.kind as RackDeviceKind)
  r.defaulted('model', string, () => '')
  r.defaulted('isPoE', bool, () => false)
  r.defaulted('ports', arrayOf(rackPort), () => [])
  return r.o
}

const recorder: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('id', uuid, newID)
  r.defaulted('name', string, () => 'Recorder')
  r.defaulted('recorderType', oneOf(RECORDER_TYPES), () => 'NVR')
  r.defaulted('position', point, () => [0, 0])
  for (const key of ['ipAddress', 'serialNumber', 'modelNumber']) r.defaulted(key, string, () => '')
  r.defaulted('totalChannels', integer, () => 8)
  r.defaulted('storageCapacityTB', number, () => 4)
  r.optional('floorID', uuid)
  r.defaulted('rackDevices', arrayOf(rackDevice), () => [])
  r.defaulted('rotationDegrees', number, () => 0)
  r.defaulted('rackWidthMeters', number, () => 0.6)
  r.defaulted('rackHeightMeters', number, () => 1.2)
  r.defaulted('logins', arrayOf(login), () => [])
  return r.o
}

const cableRun: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('id', uuid, newID)
  r.optional('recorderID', uuid)
  r.optional('cameraID', uuid)
  r.optional('deviceID', uuid)
  r.defaulted('waypoints', arrayOf(point), () => [])
  r.defaulted('cableType', oneOf(CABLE_TYPES), () => 'Cat6')
  r.defaulted('verticalRunMeters', number, () => 0)
  r.defaulted('slackPercentage', number, () => 10)
  r.optional('color', planColor)
  r.optional('floorID', uuid)
  return r.o
}

const officeDevice: Check = (v, p) => {
  const r = object(v, p)
  // An unknown kind is refused, as Swift's enum decoding does.
  r.defaulted('kind', oneOf(OFFICE_DEVICE_KINDS), () => 'other')
  const kind = r.o.kind as OfficeDeviceKind
  r.defaulted('name', string, () => DEVICE_KINDS[kind].shortName)
  r.defaulted('position', point, () => [0, 0])
  r.defaulted('id', uuid, newID)
  for (const key of ['customKindName', 'locationLabel']) r.defaulted(key, string, () => '')
  r.defaulted('mountingHeightMeters', number, () => DEVICE_KINDS[kind].height)
  for (const key of ['ipAddress', 'macAddress', 'serialNumber', 'modelNumber', 'jackLabel', 'notes']) r.defaulted(key, string, () => '')
  r.optional('floorID', uuid)
  r.defaulted('logins', arrayOf(login), () => [])
  return r.o
}

/** Swift encodes `enum PhotoSubject { case camera(UUID) }` as `{"camera":{"_0":"…"}}`. */
const photoSubject: Check = (v, p) => {
  const r = object(v, p)
  const cases = ['camera', 'recorder', 'device'].filter((key) => key in r.o)
  if (cases.length !== 1) return fail(p, 'should name one camera, recorder or device')
  r.required(cases[0], strict({ _0: uuid }))
  return r.o
}

const photo: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('id', uuid, newID)
  r.required('imageData', base64)
  r.defaulted('caption', string, () => '')
  r.defaulted('addedAt', date, () => isoDate())
  r.optional('position', point)
  r.optional('floorID', uuid)
  r.optional('subject', photoSubject)
  return r.o
}

const vertexRef = strict({ wallID: uuid, end: integer })

const measurementTarget: Check = (v, p) => {
  const r = object(v, p)
  r.required('kind', string)
  r.defaulted('ids', arrayOf(uuid), () => [])
  r.defaulted('points', arrayOf(vertexRef), () => [])
  return r.o
}

const reading: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('id', uuid, newID)
  r.optional('floorID', uuid)
  r.defaulted('rawText', string, () => '')
  r.defaulted('valueMicrometers', integer, () => 0)
  r.defaulted('source', string, () => 'manual')
  r.defaulted('method', string, () => 'manual')
  r.optional('deviceName', string)
  r.defaulted('capturedAt', number, () => 0)
  r.optional('uncertaintyMicrometers', integer)
  r.defaulted('reference', string, () => 'centerline')
  r.defaulted('status', string, () => 'manual')
  r.optional('target', measurementTarget)
  r.optional('supersedesID', uuid)
  r.defaulted('notes', string, () => '')
  return r.o
}

const geometryConstraint: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('id', uuid, newID)
  r.optional('floorID', uuid)
  r.required('kind', string)
  r.defaulted('refs', arrayOf(vertexRef), () => [])
  r.defaulted('wallIDs', arrayOf(uuid), () => [])
  r.optional('openingID', uuid)
  r.optional('value', number)
  r.optional('value2', number)
  r.defaulted('locked', bool, () => false)
  r.optional('measurementID', uuid)
  r.defaulted('reference', string, () => 'centerline')
  return r.o
}

const surveyCustomItem: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('key', string, () => `custom:${newID()}`)
  r.defaulted('label', string, () => 'Measurement')
  r.required('target', measurementTarget)
  return r.o
}

const survey: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('id', uuid, newID)
  r.optional('floorID', uuid)
  r.defaulted('wallIDs', arrayOf(uuid), () => [])
  r.defaulted('skippedKeys', arrayOf(string), () => [])
  r.optional('order', arrayOf(string))
  r.optional('customItems', arrayOf(surveyCustomItem))
  // Like the Apple app, no key when there is nothing in it.
  for (const key of ['order', 'customItems']) if (Array.isArray(r.o[key]) && (r.o[key] as unknown[]).length === 0) delete r.o[key]
  return r.o
}

const project: Check = (v, p) => {
  const r = object(v, p)
  r.defaulted('name', string, () => 'Untitled Layout')
  r.defaulted('canvasMode', oneOf(CANVAS_MODES), () => 'floorPlan')
  r.defaulted('pixelsPerMeter', number, () => 50)
  r.optional('mapRegion', mapRegion)
  r.optional('mapOrigin', geoCoordinate)
  r.optional('floorPlanImageData', base64)
  r.defaulted('floorPlanRotationDegrees', number, () => 0)
  r.defaulted('cameras', arrayOf(camera), () => [])
  r.defaulted('recorders', arrayOf(recorder), () => [])
  r.defaulted('devices', arrayOf(officeDevice), () => [])
  r.defaulted('cableRuns', arrayOf(cableRun), () => [])
  r.defaulted('walls', arrayOf(wall), () => [])
  r.defaulted('floors', arrayOf(floor), () => [newFloor(0)])
  r.defaulted('photos', arrayOf(photo), () => [])
  r.defaulted('doors', arrayOf(door), () => [])
  r.optional('windows', arrayOf(wallWindow))
  // The Apple app writes no key when there are no windows.
  if (Array.isArray(r.o.windows) && r.o.windows.length === 0) delete r.o.windows
  r.optional('measurements', arrayOf(reading))
  r.optional('constraints', arrayOf(geometryConstraint))
  r.optional('surveys', arrayOf(survey))
  // Like the Apple app, no key when there is nothing in it.
  for (const key of ['measurements', 'constraints', 'surveys']) {
    if (Array.isArray(r.o[key]) && (r.o[key] as unknown[]).length === 0) delete r.o[key]
  }
  return r.o
}

/** JSON.parse that keeps integers too large for a double exactly as written. */
function parseKeepingBigIntegers(text: string): unknown {
  const parse = JSON.parse as (t: string, reviver: (k: string, v: unknown, context: { source?: string }) => unknown) => unknown
  const raw = (JSON as unknown as { rawJSON(source: string): unknown }).rawJSON
  return parse(text, (_key, value, context) =>
    typeof value === 'number' && context?.source && /^-?\d+$/.test(context.source) && !Number.isSafeInteger(value)
      ? raw(context.source)
      : value)
}

export function decodeCamPlan(text: string): CamPlanDocument {
  let json: unknown
  try {
    json = parseKeepingBigIntegers(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch {
    throw new CamPlanError('This file isn’t a Site Planning project, or it’s damaged.')
  }
  if (!isObject(json)) throw new CamPlanError('This file isn’t a Site Planning project.')
  const r = object(json, '')
  r.required('formatVersion', integer)
  if ((r.o.formatVersion as number) > CURRENT_FORMAT_VERSION) {
    throw new CamPlanError('This project was saved by a newer version of the app.', 'newerVersion')
  }
  r.required('savedAt', date)
  r.required('project', project)
  const decoded = r.o.project as Project
  assignMissingFloors(decoded)
  return { envelope: r.o, project: decoded }
}

/** Compact JSON with sorted keys, like Apple's encoder. Refuses NaN and infinity. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (typeof v === 'number' && !Number.isFinite(v)) {
      throw new CamPlanError('The project contains an invalid number, so it wasn’t saved.')
    }
    if (!isObject(v)) return v
    return Object.fromEntries(Object.keys(v).sort().map((key) => [key, v[key]]))
  })
}

export function encodeCamPlan(doc: CamPlanDocument, savedAt: Date = new Date()): string {
  // Like the Apple app, no `windows` key when there are none.
  const { windows, measurements, constraints, surveys, ...rest } = doc.project
  const project: Record<string, unknown> = { ...rest }
  if (windows && windows.length > 0) project.windows = windows
  if (measurements && measurements.length > 0) project.measurements = measurements
  if (constraints && constraints.length > 0) project.constraints = constraints
  if (surveys && surveys.length > 0) {
    // No `order` or `customItems` key when there is nothing in it, as on the Apple side.
    project.surveys = surveys.map(({ order, customItems, ...s }) => ({
      ...s, ...(order && order.length > 0 ? { order } : {}), ...(customItems && customItems.length > 0 ? { customItems } : {}),
    }))
  }
  return stableStringify({ ...doc.envelope, formatVersion: formatVersionFor(doc.project), savedAt: isoDate(savedAt), project })
}

export const newDocument = (initial: Project): CamPlanDocument => ({ envelope: {}, project: initial })
