// Architecture exports for Smart Measure: a room schedule, a door and window schedule, and a
// measurement report with every reading's raw text, exact value, source and status. Pure functions
// of the project; the CSV format matches the other schedules (BOM, CRLF, spreadsheet-safe text).
import type { Door, Project, UUID, WallSegment, WallWindow } from '../model/types'
import type { MeasurementTarget, Reading } from '../model/measure'
import { Status } from '../model/measure'
import { floorByID } from '../model/floors'
import { doorKindHeight } from '../model/defaults'
import { wallLength } from '../geometry/door'
import { WallTopology, type Room } from '../geometry/smart/topology'
import { analyzeRoom } from '../geometry/smart/advisor'
import { wallNames } from '../geometry/smart/survey'
import { formatMicrometers } from '../measure/parse'
import type { LengthUnit } from '../measure/parse'
import { formatFixed } from './format'
import { csvDocument, spreadsheetSafe as safe } from './csv'

const SQFT_PER_SQM = 10.763910416709722
export type DimensionStatus = 'locked' | 'verified' | 'measured' | 'pending' | 'conflicting' | 'estimated'

const micro = (meters: number) => Math.round(meters * 1e6)
const length = (meters: number, unit: LengthUnit) => formatMicrometers(micro(meters), unit)
const area = (sqm: number, unit: LengthUnit) => unit === 'feet' ? `${formatFixed(sqm * SQFT_PER_SQM, 1)} sq ft` : `${formatFixed(sqm, 2)} m²`

/** How well known a dimension is, from the readings and rules stored for it. */
export function dimensionStatus(project: Project, kind: 'wall' | 'opening', id: UUID): DimensionStatus {
  if (kind === 'wall' && (project.constraints ?? []).some((c) => c.locked && c.kind === 'wallLength' && c.wallIDs[0] === id)) return 'locked'
  const wantKinds = kind === 'wall' ? ['wallLength'] : ['openingWidth', 'openingHeight', 'openingOffset', 'sillHeight']
  const readings = (project.measurements ?? []).filter((m) => m.target && wantKinds.includes(m.target.kind) && m.target.ids[0] === id)
  if (readings.some((m) => m.status === Status.conflicting)) return 'conflicting'
  if (readings.some((m) => m.status === Status.pending)) return 'pending'
  const latest = readings.at(-1)
  if (latest?.status === Status.verified) return 'verified'
  if (latest) return 'measured'
  return 'estimated'
}

interface RoomInfo { floorID: UUID | undefined; floorName: string; number: number; room: Room; names: Map<UUID, string> }

/** Every room of every floor, numbered per floor in the order the plan finds them. */
function roomsOf(project: Project): RoomInfo[] {
  const out: RoomInfo[] = []
  for (const floor of project.floors) {
    const walls = project.walls.filter((w) => w.floorID === floor.id)
    const topo = new WallTopology(walls)
    topo.rooms().forEach((room, i) => {
      const ordered = room.wallIDs.map((id) => walls.find((w) => w.id === id)).filter((w): w is WallSegment => !!w)
      const labels = wallNames(ordered)
      out.push({ floorID: floor.id, floorName: floor.name, number: i + 1, room, names: new Map(ordered.map((w, j) => [w.id, labels[j]])) })
    })
  }
  return out
}

export const ROOM_CSV_HEADER = ['Floor', 'Room', 'Area', 'Perimeter', 'Ceiling Height', 'Walls', 'Walls Measured', 'Shape']

export function roomScheduleCSV(project: Project, unit: LengthUnit = 'feet'): string {
  const rows = roomsOf(project).map((info) => {
    const { room } = info
    const walls = room.wallIDs.map((id) => project.walls.find((w) => w.id === id)).filter((w): w is WallSegment => !!w)
    const statuses = walls.map((w) => dimensionStatus(project, 'wall', w.id))
    const measured = statuses.filter((s) => s === 'locked' || s === 'verified' || s === 'measured').length
    const heights = walls.map((w) => w.heightMeters)
    const ceiling = heights.length === 0 ? '' : Math.min(...heights) === Math.max(...heights) ? length(heights[0], unit) : `${length(Math.min(...heights), unit)} to ${length(Math.max(...heights), unit)}`
    const topo = new WallTopology(project.walls.filter((w) => w.floorID === info.floorID))
    const shape = analyzeRoom(room, topo, (project.constraints ?? []).filter((c) => c.floorID === info.floorID), new Set())
    return [
      safe(info.floorName), `Room ${info.number}`, area(room.area, unit), length(room.perimeter, unit), ceiling,
      walls.map((w, i) => `${info.names.get(w.id)} ${length(wallLength(w), unit)} (${statuses[i]})`).join('; '),
      `${measured} of ${walls.length}`,
      shape.isFullyDetermined ? 'Fully determined' : `${shape.remainingShapeDOF} more measurement${shape.remainingShapeDOF === 1 ? '' : 's'} needed`,
    ]
  })
  return csvDocument([ROOM_CSV_HEADER, ...rows])
}

export const OPENING_CSV_HEADER = ['Type', 'Floor', 'Wall', 'Width', 'Height', 'Sill Height', 'Center From Wall Start', 'Status']

export function openingScheduleCSV(project: Project, unit: LengthUnit = 'feet'): string {
  const rooms = roomsOf(project)
  const wallLabel = (wall: WallSegment | undefined): string => {
    if (!wall) return ''
    const home = rooms.find((r) => r.names.has(wall.id))
    return home ? `Room ${home.number} ${home.names.get(wall.id)}` : `Wall ${length(wallLength(wall), unit)}`
  }
  const floorName = (wall: WallSegment | undefined) => safe(floorByID(project, wall?.floorID)?.name ?? '')
  const doorRows = project.doors.map((d: Door) => {
    const wall = project.walls.find((w) => w.id === d.wallID)
    return [d.kind, floorName(wall), wallLabel(wall), length(d.widthMeters, unit), length(d.heightMeters ?? defaultDoorHeight(d), unit), '', length(d.centerOffsetMeters, unit), dimensionStatus(project, 'opening', d.id)]
  })
  const windowRows = (project.windows ?? []).map((w: WallWindow) => {
    const wall = project.walls.find((x) => x.id === w.wallID)
    return ['Window', floorName(wall), wallLabel(wall), length(w.widthMeters, unit), length(w.heightMeters, unit), length(w.sillHeightMeters, unit), length(w.centerOffsetMeters, unit), dimensionStatus(project, 'opening', w.id)]
  })
  return csvDocument([OPENING_CSV_HEADER, ...doorRows, ...windowRows])
}

const defaultDoorHeight = (d: Door) => doorKindHeight(d.kind)

export const MEASUREMENT_CSV_HEADER = [
  'Captured', 'Floor', 'Target', 'Raw Text', 'Value', 'Value (m)', 'Source', 'Method', 'Device', 'Status', 'Reference', 'Uncertainty (mm)', 'Replaces Earlier Reading', 'Notes',
]

const TARGET_TITLES: Record<string, string> = {
  wallLength: 'Wall length', wallThickness: 'Wall thickness', wallHeight: 'Wall height', ceilingHeight: 'Ceiling height', diagonal: 'Diagonal',
  openingWidth: 'Opening width', openingHeight: 'Opening height', openingOffset: 'Opening position', sillHeight: 'Sill height',
}

function describeTarget(project: Project, target: MeasurementTarget | undefined, rooms: RoomInfo[]): string {
  if (!target) return 'Unassigned (inbox)'
  const title = TARGET_TITLES[target.kind] ?? target.kind
  const id = target.ids[0]
  const home = rooms.find((r) => target.ids.some((i) => r.names.has(i)))
  if (target.kind === 'ceilingHeight') return home ? `${title}, Room ${home.number}` : title
  if (target.kind === 'diagonal') return home ? `${title}, Room ${home.number}` : title
  if (id && home?.names.has(id)) return `${title}, Room ${home.number} ${home.names.get(id)}`
  const opening = project.doors.find((d) => d.id === id) ?? (project.windows ?? []).find((w) => w.id === id)
  if (opening) {
    const wall = project.walls.find((w) => w.id === opening.wallID)
    const wallHome = rooms.find((r) => wall && r.names.has(wall.id))
    const what = project.doors.some((d) => d.id === id) ? 'door' : 'window'
    return `${title} (${what}${wallHome && wall ? `, Room ${wallHome.number} ${wallHome.names.get(wall.id)}` : ''})`
  }
  return title
}

/** Every reading, newest last: what was typed or captured, the exact value, and where it went. */
export function measurementReportCSV(project: Project, unit: LengthUnit = 'feet'): string {
  const rooms = roomsOf(project)
  const sorted = [...(project.measurements ?? [])].sort((a: Reading, b: Reading) => a.capturedAt - b.capturedAt)
  const rows = sorted.map((m) => [
    new Date(m.capturedAt * 1000).toISOString(), safe(floorByID(project, m.floorID)?.name ?? ''), safe(describeTarget(project, m.target, rooms)),
    safe(m.rawText), formatMicrometers(m.valueMicrometers, unit), formatFixed(m.valueMicrometers / 1e6, 6), m.source, m.method, safe(m.deviceName ?? ''),
    m.status, m.reference, m.uncertaintyMicrometers === undefined ? '' : formatFixed(m.uncertaintyMicrometers / 1000, 3),
    m.supersedesID ? 'Yes' : '', safe(m.notes),
  ])
  return csvDocument([MEASUREMENT_CSV_HEADER, ...rows])
}
