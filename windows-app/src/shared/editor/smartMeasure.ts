// Editor state for Smart Measure. Mirrors `SmartMeasureModel.swift`.
//
// Every reading, typed or captured, becomes a `MeasurementEvent` and goes through `processReading`.
// Committing replaces the whole project once (`store.commit`), so each applied reading is one undo
// step, and a refused or cancelled one leaves the plan untouched with the reading in the inbox.
import type { Point, Project, UUID } from '../model/types'
import type { GeometryConstraint, MeasurementTarget, Reading, Survey, SurveyCustomItem } from '../model/measure'
import { Source, Status } from '../model/measure'
import { newID } from '../model/defaults'
import { unitSystem } from '../model/units'
import { formatMicrometers, type LengthUnit, type ParseFailure } from '../measure/parse'
import { WallTopology, type Room } from '../geometry/smart/topology'
import { isStale, newConstraint, type Anchor, type Diagnosis, type GeometryOutcome, type GeometryProposal } from '../geometry/smart/engine'
import { applyReading } from '../geometry/smart/applier'
import { analyzeRoom, type RoomCompleteness } from '../geometry/smart/advisor'
import { nextPending, surveyItems, type SurveyItem } from '../geometry/smart/survey'
import { newSession, processReading, type CaptureSession, type MeasurementEvent } from '../geometry/smart/pipeline'
import { KeyboardMeasurementProvider, ReekonMeasurementProvider, SimulatedMeasurementProvider, type ProviderStatus } from '../geometry/smart/providers'
import { HueparProvider, type HueparPanelState, type HueparPeripheral } from '../geometry/smart/hueparProvider'

interface Host { project: Project; currentFloorID: UUID | undefined; commit(next: Project, ownStep?: boolean): void; changed(): void }

export interface PendingEdit { proposal: GeometryProposal; summary: string; target: MeasurementTarget }
export type DimensionState = 'estimated' | 'measured' | 'verified' | 'locked' | 'pending' | 'conflicting'

export class SmartMeasure {
  /** The workspace is open. Turning it off changes nothing about drawing. */
  isActive = false
  anchor: Anchor = 'auto'
  lockValue = false
  markVerified = false
  autoAdvance = false
  session?: CaptureSession
  pending?: PendingEdit
  diagnosis?: Diagnosis
  notice?: string
  activeSurveyID?: UUID
  skippedAdvisorKeys = new Set<string>()
  /** Corners to ring on the canvas (a suggested diagonal, say). */
  highlight: Point[] = []
  /** The last reading a refused edit kept, so "Replace existing" can retry it. */
  lastRefused?: Reading
  simulatedStatus: ProviderStatus = { state: 'disconnected' }
  /** The Huepar laser meter: connection, found devices, model, last reading, recording. */
  hueparState: HueparPanelState = { status: { state: 'disconnected' }, devices: [], recording: false, logCount: 0, verified: false }

  readonly keyboard = new KeyboardMeasurementProvider()
  readonly simulated = new SimulatedMeasurementProvider()
  readonly reekon = new ReekonMeasurementProvider()
  readonly huepar = new HueparProvider()

  constructor(private host: Host, private now: () => number = () => Date.now() / 1000) {
    this.keyboard.now = now
    this.simulated.now = now
    this.huepar.now = now
    this.huepar.onEvent = (e) => this.receive(e)
    this.huepar.onChange = (s) => { this.hueparState = s; this.host.changed() }
    this.keyboard.onEvent = (e) => this.receive(e)
    this.simulated.onEvent = (e) => this.receive(e)
    this.simulated.onStatus = (s) => { this.simulatedStatus = s; this.host.changed() }
  }

  /** Every Smart Measure change is a deliberate act, so each is its own undo step. */
  private commit(next: Project) { this.host.commit(next, true) }

  get unit(): LengthUnit { return unitSystem() === 'feet' ? 'feet' : 'meters' }
  private get project() { return this.host.project }
  private get floorID() { return this.host.currentFloorID }
  private notify() { this.host.changed() }
  private get options() { return { anchor: this.anchor, lock: this.lockValue, replaceExisting: false, displayUnit: this.unit } }

  setActive(on: boolean) { this.isActive = on; if (!on) this.disarm(); else this.notify() }

  // MARK: Readings

  /** Typed value for an explicit target. Equivalent to a device reading of the same value. */
  submit(text: string, target: MeasurementTarget) {
    this.arm(target)
    this.receive({ providerID: Source.manual, rawText: text, receivedAt: this.now(), method: 'manual' }, this.markVerified ? Status.verified : Status.manual)
  }

  /** Selects what the next reading is for. */
  arm(target: MeasurementTarget) {
    this.diagnosis = undefined; this.pending = undefined; this.notice = undefined; this.highlight = []
    this.session = newSession({ floorID: this.floorID, armedAt: this.now() - 0.001, target, anchor: this.anchor, lock: this.lockValue, verified: this.markVerified, autoAdvance: this.autoAdvance })
    this.notify()
  }

  disarm() { this.session = undefined; this.highlight = []; this.notify() }

  receive(event: MeasurementEvent, status: string = Status.captured) {
    const recent = (this.project.measurements ?? []).slice(-8)
    const result = processReading(event, this.session, this.floorID, this.project, recent, this.unit, status)
    switch (result.kind) {
      case 'rejected': this.diagnosis = refusal('invalidValue', message(result.reason, result.rawText)); break
      case 'duplicate': this.notice = 'Ignored a repeated reading.'; break
      case 'inbox':
        this.commit({ ...this.project, measurements: [...(this.project.measurements ?? []), result.reading] })
        this.notice = `Saved to the inbox — ${lowerFirst(result.reason)}.`
        break
      case 'assigned': this.stage(result.outcome, result.reading); break
    }
    this.notify()
  }

  private stage(outcome: GeometryOutcome, reading: Reading) {
    if (!outcome.ok) {
      const d = outcome.diagnosis
      this.diagnosis = d
      this.lastRefused = reading
      // The reading is never lost: keep it, marked for review.
      const kept: Reading = { ...reading, status: d.reason === 'conflict' || d.reason === 'locked' ? Status.conflicting : Status.pending }
      this.commit({ ...this.project, measurements: [...(this.project.measurements ?? []).filter((r) => r.id !== kept.id), kept] })
      return
    }
    const p = outcome.proposal
    this.diagnosis = undefined
    const target = reading.target ?? this.session?.target ?? { kind: 'wallLength', ids: [], points: [] }
    if ((p.diff.affectedRoomCount > 1 || p.diff.changedWallIDs.length > 6) && !this.session?.autoAdvance) {
      this.pending = { proposal: p, summary: summary(p), target }
    } else this.commitProposal(p)
  }

  applyPending() { if (this.pending) { this.commitProposal(this.pending.proposal); this.notify() } }

  cancelPending() {
    const id = this.pending?.proposal.readingID
    const reading = id ? this.pending!.proposal.project.measurements?.find((r) => r.id === id) : undefined
    this.pending = undefined
    if (reading) this.commit({ ...this.project, measurements: [...(this.project.measurements ?? []).filter((r) => r.id !== reading.id), { ...reading, status: Status.pending }] })
    this.notify()
  }

  private commitProposal(p: GeometryProposal) {
    if (isStale(p, this.project)) {
      this.pending = undefined
      this.diagnosis = refusal('cannotSolve', 'The plan changed while this was being worked out, so it was not applied. Enter the value again.')
      return
    }
    this.commit(p.project)           // one replacement = one undo step
    this.pending = undefined; this.diagnosis = undefined; this.notice = 'Applied.'
    if (this.session?.autoAdvance) this.armNextSurveyItem(); else this.session = undefined
  }

  // MARK: Inbox

  get inbox(): Reading[] { return (this.project.measurements ?? []).filter((r) => !r.target && (r.floorID === undefined || r.floorID === this.floorID)) }
  get history(): Reading[] { return (this.project.measurements ?? []).filter((r) => r.target).sort((a, b) => b.capturedAt - a.capturedAt) }

  assign(reading: Reading, target: MeasurementTarget) {
    const r: Reading = { ...reading, target, status: Status.manual }
    this.arm(target)
    this.stage(applyReading(target, r.valueMicrometers / 1e6, r, this.floorID, this.project, this.options), r)
    this.notify()
  }

  deleteReading(reading: Reading) {
    this.commit({ ...this.project, measurements: (this.project.measurements ?? []).filter((r) => r.id !== reading.id) })
    this.notify()
  }

  /** Replaces an existing locked or verified value after the user agreed to. */
  replaceExisting(reading: Reading, target: MeasurementTarget) {
    const r: Reading = { ...reading, target }
    this.stage(applyReading(target, r.valueMicrometers / 1e6, r, this.floorID, this.project, { ...this.options, replaceExisting: true }), r)
    this.notify()
  }

  retryReplacingExisting() { if (this.lastRefused?.target) this.replaceExisting(this.lastRefused, this.lastRefused.target) }

  // MARK: Rules

  describeRule(id: UUID): string {
    const c = (this.project.constraints ?? []).find((x) => x.id === id)
    if (!c) return 'rule'
    switch (c.kind) {
      case 'rectangle': return 'Keep this room rectangular'
      case 'wallLength': return `Locked ${formatMicrometers(Math.round((c.value ?? 0) * 1e6), this.unit)} wall`
      case 'distance': return 'Locked diagonal'
      case 'angle': return 'Locked corner angle'
      default: return `Rule “${c.kind}”`
    }
  }

  removeRule(id: UUID) {
    this.commit({ ...this.project, constraints: (this.project.constraints ?? []).filter((c) => c.id !== id) })
    this.diagnosis = undefined
    this.notify()
  }

  // MARK: Rooms, rectangle constraint

  private topology() { return new WallTopology(this.project.walls.filter((w) => w.floorID === this.floorID)) }

  room(wallID: UUID): Room | undefined {
    return this.topology().rooms().filter((r) => r.wallIDs.includes(wallID)).sort((a, b) => a.area - b.area)[0]
  }

  hasRectangle(wallID: UUID) { return (this.project.constraints ?? []).some((c) => c.kind === 'rectangle' && c.wallIDs.includes(wallID)) }

  /** Adds a locked "stays rectangular" rule. Only offered for a four-sided room whose corners are
   *  already square; Smart Measure never decides a room is rectangular on its own. */
  keepRectangular(wallID: UUID): boolean {
    const room = this.room(wallID)
    if (!room || room.corners.length !== 4 || room.wallIDs.length !== 4) {
      this.diagnosis = refusal('invalidValue', 'Only a four-walled room can be kept rectangular.'); this.notify(); return false
    }
    const walls = room.wallIDs.map((id) => this.project.walls.find((w) => w.id === id)!)
    for (let i = 0; i < 4; i++) {
      const a = walls[i], b = walls[(i + 1) % 4]
      const u = [a.end[0] - a.start[0], a.end[1] - a.start[1]], v = [b.end[0] - b.start[0], b.end[1] - b.start[1]]
      const cos = Math.abs(u[0] * v[0] + u[1] * v[1]) / Math.max(Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]), 1e-12)
      if (cos > 0.0087) {   // more than half a degree off square
        this.diagnosis = refusal('invalidValue', "This room's corners aren't square, so Auvren won't force them to be. Fix the corners first, or leave the room free-form.")
        this.notify(); return false
      }
    }
    const c: GeometryConstraint = newConstraint('rectangle', { wallIDs: room.wallIDs, locked: true, floorID: this.floorID })
    this.commit({ ...this.project, constraints: [...(this.project.constraints ?? []), c] })
    this.notice = 'This room will stay rectangular when you change a wall.'
    this.notify()
    return true
  }

  removeRectangle(wallID: UUID) {
    this.commit({ ...this.project, constraints: (this.project.constraints ?? []).filter((c) => !(c.kind === 'rectangle' && c.wallIDs.includes(wallID))) })
    this.notify()
  }

  isLocked(wallID: UUID) { return (this.project.constraints ?? []).some((c) => c.kind === 'wallLength' && c.wallIDs[0] === wallID && c.locked) }

  unlock(wallID: UUID) {
    this.commit({ ...this.project, constraints: (this.project.constraints ?? []).filter((c) => !(c.kind === 'wallLength' && c.wallIDs[0] === wallID)) })
    this.notify()
  }

  /** Display state for a wall's dimension label. */
  labelState(wallID: UUID): DimensionState {
    if (this.isLocked(wallID)) return 'locked'
    const latest = [...(this.project.measurements ?? [])].reverse().find((m) => m.target?.kind === 'wallLength' && m.target.ids[0] === wallID)
    switch (latest?.status) {
      case Status.verified: return 'verified'
      case Status.conflicting: return 'conflicting'
      case Status.pending: return 'pending'
      case Status.manual: case Status.captured: return 'measured'
      default: return 'estimated'
    }
  }

  // MARK: Surveys

  get activeSurvey() { return (this.project.surveys ?? []).find((s) => s.id === this.activeSurveyID) }
  get surveyItems(): SurveyItem[] { const s = this.activeSurvey; return s ? surveyItems(s, this.project) : [] }

  startSurvey(wallID: UUID) {
    const room = this.room(wallID)
    if (!room) { this.diagnosis = refusal('invalidValue', 'Draw a closed room first; a survey needs walls that enclose it.'); this.notify(); return }
    const key = [...room.wallIDs].sort().join('|')
    const existing = (this.project.surveys ?? []).find((s) => s.floorID === this.floorID && [...s.wallIDs].sort().join('|') === key)
    if (existing) this.activeSurveyID = existing.id
    else {
      const s = { id: newID(), floorID: this.floorID, wallIDs: room.wallIDs, skippedKeys: [] as string[] }
      this.commit({ ...this.project, surveys: [...(this.project.surveys ?? []), s] })
      this.activeSurveyID = s.id
    }
    this.armNextSurveyItem()
  }

  armNextSurveyItem() {
    const next = nextPending(this.surveyItems)
    if (!next) { this.session = undefined; this.notice = 'Survey complete.'; this.notify(); return }
    this.arm(next.target)
    if (this.session) this.session.autoAdvance = this.autoAdvance
  }

  endSurvey() { this.activeSurveyID = undefined; this.disarm() }

  private setSkipped(item: SurveyItem, skipped: boolean) {
    const survey = this.activeSurvey
    if (!survey) return
    const keys = skipped ? [...new Set([...survey.skippedKeys, item.key])] : survey.skippedKeys.filter((k) => k !== item.key)
    this.commit({ ...this.project, surveys: (this.project.surveys ?? []).map((s) => (s.id === survey.id ? { ...s, skippedKeys: keys } : s)) })
  }

  skip(item: SurveyItem) { this.setSkipped(item, true); if (JSON.stringify(this.session?.target) === JSON.stringify(item.target)) this.armNextSurveyItem(); else this.notify() }
  unskip(item: SurveyItem) { this.setSkipped(item, false); this.notify() }

  private updateSurvey(change: (s: Survey) => Survey) {
    const survey = this.activeSurvey
    if (!survey) return
    this.commit({ ...this.project, surveys: (this.project.surveys ?? []).map((s) => (s.id === survey.id ? change(s) : s)) })
  }

  /** Moves a checklist item up (-1) or down (+1). The whole order is stored, so it stays put as the plan changes. */
  moveSurveyItem(key: string, delta: -1 | 1) {
    const keys = this.surveyItems.map((i) => i.key)
    const from = keys.indexOf(key), to = from + delta
    if (from < 0 || to < 0 || to >= keys.length) return
    ;[keys[from], keys[to]] = [keys[to], keys[from]]
    this.updateSurvey((s) => ({ ...s, order: keys }))
    this.notify()
  }

  /** Adds an item of the user's own: any measurement of any wall, door or window. */
  addCustomSurveyItem(label: string, target: MeasurementTarget) {
    if (!this.activeSurvey) return
    const item: SurveyCustomItem = { key: `custom:${newID()}`, label: label.trim() || 'Measurement', target }
    this.updateSurvey((s) => ({ ...s, customItems: [...(s.customItems ?? []), item] }))
    this.notify()
  }

  removeCustomSurveyItem(key: string) {
    this.updateSurvey((s) => ({
      ...s, customItems: (s.customItems ?? []).filter((c) => c.key !== key),
      order: (s.order ?? []).filter((k) => k !== key), skippedKeys: s.skippedKeys.filter((k) => k !== key),
    }))
    this.notify()
  }

  completeness(wallID: UUID): RoomCompleteness | undefined {
    const room = this.room(wallID)
    if (!room) return undefined
    return analyzeRoom(room, this.topology(), (this.project.constraints ?? []).filter((c) => c.floorID === this.floorID), this.skippedAdvisorKeys)
  }

  skipSuggestion(key: string) { this.skippedAdvisorKeys = new Set([...this.skippedAdvisorKeys, key]); this.notify() }
  ring(points: Point[]) { this.highlight = points; this.notify() }

  // MARK: Providers

  connectSimulated() { this.simulated.connect() }
  disconnectSimulated() { this.simulated.disconnect() }
  connectHuepar() { this.huepar.connect() }
  disconnectHuepar() { this.huepar.disconnect() }
  selectHuepar(device: HueparPeripheral) { this.huepar.select(device) }
  /** Asks the meter for one reading, the same as pressing its button. */
  measureWithHuepar() { this.huepar.measure() }
  play(scenario: string) { this.simulated.play(SimulatedMeasurementProvider.scenario(scenario)); this.notify() }

  /** Characters from the dedicated capture field (a Bluetooth keyboard-mode device types here). */
  submitCaptureField(text: string) { if (text.trim()) this.keyboard.receive(`${text}\n`) }
}

const refusal = (reason: Diagnosis['reason'], text: string): Diagnosis => ({ reason, message: text, affectedWallIDs: [], conflictingConstraintIDs: [], resolutions: ['remeasure'] })
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)
const summary = (p: GeometryProposal) => `This changes ${p.diff.changedWallIDs.length} walls` + (p.diff.affectedRoomCount > 1 ? ` across ${p.diff.affectedRoomCount} rooms.` : '.')
function message(reason: ParseFailure, raw: string): string {
  switch (reason) {
    case 'empty': return 'Enter a length.'
    case 'notPositive': return 'A length has to be greater than zero.'
    case 'tooLarge': return "That's longer than 300 m, which can't be right."
    default: return `“${raw}” isn't a length Auvren can read. Try 12' 4 1/2", 148.5", 3.77 m or 3771 mm.`
  }
}
