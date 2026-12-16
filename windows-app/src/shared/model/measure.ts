// Smart Measure records. Mirrors `Models/MeasurementModel.swift` in the Apple app; keep the two in
// step. Kinds, statuses and sources are open strings so a value written by a newer app survives.
import type { UUID } from './types'

export interface VertexRef { wallID: UUID; end: 0 | 1 }

export interface MeasurementTarget {
  /** wallLength, wallThickness, wallHeight, diagonal, openingWidth, openingHeight, openingOffset, sillHeight, ceilingHeight. */
  kind: string
  ids: UUID[]
  points: VertexRef[]
}

/** A raw reading. `valueMicrometers` is the normalized integer; `rawText` is never changed. */
export interface Reading {
  id: UUID
  floorID?: UUID
  rawText: string
  valueMicrometers: number
  /** manual, keyboard, simulated, reekon. */
  source: string
  /** tape, laser, manual, unknown. */
  method: string
  deviceName?: string
  /** Seconds since 1970. */
  capturedAt: number
  uncertaintyMicrometers?: number
  /** centerline, interiorFace, exteriorFace, roughOpening, finishedOpening, pointToPoint. */
  reference: string
  /** estimated, manual, captured, verified, pending, conflicting. */
  status: string
  /** Absent while the reading sits unassigned in the inbox. */
  target?: MeasurementTarget
  supersedesID?: UUID
  notes: string
}

/** wallLength, distance, angle, horizontal, vertical, parallel, perpendicular, fixedPoint, rectangle, openingOffset. */
export interface GeometryConstraint {
  id: UUID
  floorID?: UUID
  kind: string
  refs: VertexRef[]
  wallIDs: UUID[]
  openingID?: UUID
  /** Meters, or radians for `angle`. */
  value?: number
  value2?: number
  locked: boolean
  measurementID?: UUID
  reference: string
}

/** An item the user added to a survey on top of the generated checklist. */
export interface SurveyCustomItem { key: string; label: string; target: MeasurementTarget }
export interface Survey {
  id: UUID; floorID?: UUID; wallIDs: UUID[]; skippedKeys: string[]
  /** The user's order of the checklist, by item key. Items not listed follow in the generated order. Omitted when empty. */
  order?: string[]
  /** Items the user added. Omitted when empty. */
  customItems?: SurveyCustomItem[]
}

export const Status = {
  estimated: 'estimated', manual: 'manual', captured: 'captured', verified: 'verified', pending: 'pending', conflicting: 'conflicting',
} as const
export const Source = { manual: 'manual', keyboard: 'keyboard', simulated: 'simulated', reekon: 'reekon', huepar: 'huepar' } as const
