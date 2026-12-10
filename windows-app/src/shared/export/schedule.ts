// Port of Export/InstallationSchedule.swift. Logins are deliberately never read here.
import type { CableType, LensRange, Project, RecorderType } from '../model/types'
import { CABLE_TYPES } from '../model/types'
import { activeCameraCount, cameraByID, recorderByID, routedLengthMeters, sumLengths, totalLengthMeters } from '../model/project'
import { cameraDORI, cameraFOV, FEET_PER_METER } from '../geometry/optics'
import { formatFixed, formatNumber } from './format'
import { csvDocument, spreadsheetSafe as safe } from './csv'

export interface RecorderRow {
  name: string; type: RecorderType; model: string; ipAddress: string; serialNumber: string; storageTB: number
  channelsUsed: number; channelsTotal: number; cableMeters: number
}
export interface CameraRow {
  recorderName?: string; channel?: number; name: string; coverageArea: string; ipAddress: string; macAddress: string
  serialNumber: string; modelNumber: string; focalLengthMM: number; lensRange?: LensRange; sensor: string; resolution: string
  mountHeightMeters: number; yawDegrees: number; tiltDegrees: number; horizontalFOVDegrees: number
  maxIdentificationMeters: number; cableType?: CableType; cableMeters?: number
}
export interface CableRow { number: number; from: string; to: string; type: CableType; routedMeters: number; slackPercent: number; totalMeters: number }
export interface CableTotal { type: CableType; runCount: number; totalMeters: number; totalFeet: number; boxes: number }

export interface InstallationSchedule {
  recorders: RecorderRow[]; cameras: CameraRow[]; cables: CableRow[]; cableTotals: CableTotal[]; totalCableMeters: number
}

/** Finder-style ordering, like `localizedStandardCompare`. */
const nameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'variant', caseFirst: 'lower' })

export function installationSchedule(project: Project): InstallationSchedule {
  const recorders = project.recorders.map((r): RecorderRow => ({
    name: r.name, type: r.recorderType, model: r.modelNumber, ipAddress: r.ipAddress, serialNumber: r.serialNumber,
    storageTB: r.storageCapacityTB, channelsUsed: activeCameraCount(project, r), channelsTotal: r.totalChannels,
    cableMeters: sumLengths(project.cableRuns.filter((c) => c.recorderID === r.id)),
  }))

  const order = new Map(project.recorders.map((r, i) => [r.id, i]))
  const rank = (id?: string) => (id ? order.get(id) : undefined) ?? Number.MAX_SAFE_INTEGER
  const sorted = [...project.cameras].sort((a, b) =>
    rank(a.assignedRecorderID) - rank(b.assignedRecorderID)
    || (a.channelNumber ?? Number.MAX_SAFE_INTEGER) - (b.channelNumber ?? Number.MAX_SAFE_INTEGER)
    || nameOrder.compare(a.name, b.name))
  const cameras = sorted.map((c): CameraRow => {
    const run = project.cableRuns.find((r) => r.cameraID === c.id)
    return {
      recorderName: recorderByID(project, c.assignedRecorderID)?.name, channel: c.channelNumber, name: c.name,
      coverageArea: c.coverageAreaLabel, ipAddress: c.ipAddress, macAddress: c.macAddress, serialNumber: c.serialNumber,
      modelNumber: c.modelNumber, focalLengthMM: c.focalLengthMM, lensRange: c.lensRangeMM, sensor: c.sensorFormat.name,
      resolution: c.resolution.name, mountHeightMeters: c.mountingHeightMeters, yawDegrees: c.panDegrees,
      tiltDegrees: c.tiltDegrees, horizontalFOVDegrees: cameraFOV(c).horizontalDegrees,
      maxIdentificationMeters: cameraDORI(c).Identification, cableType: run?.cableType,
      cableMeters: run && totalLengthMeters(run),
    }
  })

  const cables = project.cableRuns.map((run, i): CableRow => ({
    number: i + 1, from: recorderByID(project, run.recorderID)?.name ?? '—', to: cameraByID(project, run.cameraID)?.name ?? '—',
    type: run.cableType, routedMeters: routedLengthMeters(run), slackPercent: run.slackPercentage, totalMeters: totalLengthMeters(run),
  }))

  const cableTotals = CABLE_TYPES.flatMap((type): CableTotal[] => {
    const runs = project.cableRuns.filter((r) => r.cableType === type)
    if (!runs.length) return []
    const totalMeters = sumLengths(runs)
    const totalFeet = totalMeters * FEET_PER_METER
    return [{ type, runCount: runs.length, totalMeters, totalFeet, boxes: Math.ceil(totalFeet / 1000) }]
  })

  return { recorders, cameras, cables, cableTotals, totalCableMeters: cableTotals.reduce((s, t) => s + t.totalMeters, 0) }
}

export const lensRangeLabel = (range: LensRange, locale?: string): string =>
  `${formatNumber(range.minMM, 0, 6, locale)}–${formatNumber(range.maxMM, 0, 6, locale)} mm`

export function lensDescription(row: { focalLengthMM: number; lensRange?: LensRange }, locale?: string): string {
  const focal = `${formatNumber(row.focalLengthMM, 0, 1, locale)} mm`
  return row.lensRange ? `${lensRangeLabel(row.lensRange, locale)} @ ${focal}` : focal
}

export const CAMERA_CSV_HEADER = [
  'Recorder', 'Channel', 'Camera Name', 'Coverage Area', 'IP Address', 'MAC Address',
  'Serial Number', 'Model Number', 'Lens', 'Sensor', 'Resolution', 'Mount Height (m)',
  'Yaw (°)', 'Tilt (°)', 'HFOV (°)', 'Max ID Distance (m)', 'Cable Type', 'Cable Length (ft)',
]

export function cameraCSV(schedule: InstallationSchedule, locale?: string): string {
  return csvDocument([CAMERA_CSV_HEADER, ...schedule.cameras.map((row) => [
    safe(row.recorderName ?? ''), row.channel === undefined ? '' : String(row.channel), safe(row.name), safe(row.coverageArea),
    safe(row.ipAddress), safe(row.macAddress), safe(row.serialNumber), safe(row.modelNumber), lensDescription(row, locale),
    safe(row.sensor), safe(row.resolution), formatFixed(row.mountHeightMeters, 2),
    formatFixed(row.yawDegrees, 0), formatFixed(row.tiltDegrees, 0),
    formatFixed(row.horizontalFOVDegrees, 1), formatFixed(row.maxIdentificationMeters, 1),
    row.cableType ?? '', row.cableMeters === undefined ? '' : formatFixed(row.cableMeters * FEET_PER_METER, 0),
  ])])
}
