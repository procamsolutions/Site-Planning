// The single path every reading takes, whether typed, keyboard-captured, simulated or from a native
// device: parse → validate → deduplicate → match the capture session → geometry.
// Mirrors `MeasurementPipeline.swift`.
import type { Project, UUID } from '../../model/types'
import type { MeasurementTarget, Reading } from '../../model/measure'
import { Status } from '../../model/measure'
import { newID } from '../../model/defaults'
import { parseMeasurement, type LengthUnit, type ParseFailure } from '../../measure/parse'
import { applyReading } from './applier'
import type { Anchor, GeometryOutcome } from './engine'

/** A reading as a provider reports it, before any interpretation. */
export interface MeasurementEvent { providerID: string; rawText: string; receivedAt: number; method: string; deviceName?: string }

/** What an armed capture will do with the next reading. A reading is assigned only if it arrived
 *  after the session was armed, the floor is unchanged, and the target still exists. */
export interface CaptureSession {
  id: UUID
  floorID?: UUID
  armedAt: number
  target: MeasurementTarget
  anchor: Anchor
  lock: boolean
  verified: boolean
  /** After an applied reading, move on and skip confirmation of ordinary edits. */
  autoAdvance: boolean
}

export type PipelineResult =
  | { kind: 'rejected'; reason: ParseFailure; rawText: string }
  | { kind: 'duplicate' }
  | { kind: 'inbox'; reading: Reading; reason: string }
  | { kind: 'assigned'; reading: Reading; outcome: GeometryOutcome }

export const DUPLICATE_WINDOW_SECONDS = 0.5

export function newSession(partial: Partial<CaptureSession> & Pick<CaptureSession, 'armedAt' | 'target'>): CaptureSession {
  return { id: newID(), anchor: 'auto', lock: false, verified: false, autoAdvance: false, ...partial }
}

export function processReading(event: MeasurementEvent, session: CaptureSession | undefined, currentFloorID: UUID | undefined, project: Project, recent: Reading[], displayUnit: LengthUnit, status: string = Status.captured): PipelineResult {
  const parsed = parseMeasurement(event.rawText, displayUnit)
  if (!parsed.ok) return { kind: 'rejected', reason: parsed.reason, rawText: event.rawText }
  const micrometers = parsed.micrometers
  if (recent.some((r) => r.source === event.providerID && r.valueMicrometers === micrometers && Math.abs(event.receivedAt - r.capturedAt) < DUPLICATE_WINDOW_SECONDS)) return { kind: 'duplicate' }
  const m: Reading = {
    id: newID(), floorID: currentFloorID, rawText: event.rawText, valueMicrometers: micrometers, source: event.providerID, method: event.method,
    capturedAt: event.receivedAt, reference: 'centerline', status, notes: '',
  }
  if (event.deviceName) m.deviceName = event.deviceName
  if (!session) return { kind: 'inbox', reading: m, reason: 'No target was selected' }
  if (event.receivedAt < session.armedAt) return { kind: 'inbox', reading: m, reason: 'Taken before the target was selected' }
  if (session.floorID !== currentFloorID) return { kind: 'inbox', reading: m, reason: 'The floor changed' }
  if (session.verified) m.status = Status.verified
  if (!m.target) m.target = session.target
  const outcome = applyReading(session.target, micrometers / 1_000_000, m, session.floorID, project, { anchor: session.anchor, lock: session.lock, displayUnit })
  if (!outcome.ok && outcome.diagnosis.reason === 'unknownTarget') {
    delete m.target
    return { kind: 'inbox', reading: m, reason: 'The target no longer exists' }
  }
  return { kind: 'assigned', reading: m, outcome }
}
