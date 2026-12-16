// Turns "this value for that target" into a geometry outcome. Typed values, keyboard capture,
// simulated readings, surveys and the inbox all call this one function, so the same value and
// target always give the same result. Mirrors `MeasurementApplier.swift`.
import type { Project, UUID } from '../../model/types'
import type { MeasurementTarget, Reading } from '../../model/measure'
import { Status } from '../../model/measure'
import type { LengthUnit } from '../../measure/parse'
import { newConstraint, propose, type Anchor, type GeometryOutcome } from './engine'
import { setCeilingHeight, setOpening, setWallThickness, type OpeningProperty } from './edits'

export interface ApplyOptions { anchor?: Anchor; lock?: boolean; replaceExisting?: boolean; displayUnit?: LengthUnit }

const missing = (): GeometryOutcome => ({ ok: false, diagnosis: { reason: 'unknownTarget', message: 'That target no longer exists.', affectedWallIDs: [], conflictingConstraintIDs: [], resolutions: ['keepPending'] } })

export function applyReading(target: MeasurementTarget, meters: number, reading: Reading | undefined, floorID: UUID | undefined, project: Project, options: ApplyOptions = {}): GeometryOutcome {
  const solve = (kind: string): GeometryOutcome => propose({
    floorID,
    constraint: newConstraint(kind, { refs: target.points, wallIDs: target.ids, value: meters, locked: options.lock ?? false, reference: reading?.reference ?? 'centerline' }),
    anchor: options.anchor ?? 'auto', reading,
    persist: (options.lock ?? false) || reading?.status === Status.verified,
    replaceExisting: options.replaceExisting ?? false, displayUnit: options.displayUnit ?? 'feet',
  }, project)
  const unit = options.displayUnit ?? 'feet'
  switch (target.kind) {
    case 'wallLength': return solve('wallLength')
    case 'diagonal': return solve('distance')
    case 'ceilingHeight': return setCeilingHeight(target.ids, meters, reading, project)
    case 'wallThickness': return target.ids[0] ? setWallThickness(target.ids[0], meters, reading, project) : missing()
    case 'openingWidth': case 'openingHeight': case 'openingOffset': case 'sillHeight': {
      if (!target.ids[0]) return missing()
      const property: OpeningProperty = target.kind === 'openingWidth' ? 'width' : target.kind === 'openingHeight' ? 'height' : target.kind === 'sillHeight' ? 'sill' : 'offset'
      return setOpening(target.ids[0], property, meters, reading, project, unit)
    }
    default:
      return { ok: false, diagnosis: { reason: 'unknownTarget', message: `Auvren can't apply a reading to “${target.kind}”.`, affectedWallIDs: [], conflictingConstraintIDs: [], resolutions: ['keepPending'] } }
  }
}
