// Display units (Workspace/Units.swift). Projects always store meters; this only changes what's
// shown and how typed values are read. Feet by default; the renderer remembers the choice.
import { formatNumber } from '../export/format'

export type UnitSystem = 'feet' | 'meters'
export const UNIT_SYSTEMS: [UnitSystem, string][] = [['feet', 'Feet'], ['meters', 'Meters']]

/** Exact (an international foot is 0.3048 m), so typed feet round-trip to the same meters. */
export const FEET_PER_METER_EXACT = 1 / 0.3048
const INCHES_PER_METER = FEET_PER_METER_EXACT * 12

let current: UnitSystem = 'feet'
export const unitSystem = (): UnitSystem => current
export function setUnitSystem(system: UnitSystem): void { current = system }

const feet = () => current === 'feet'

/** "ft" or "m". */
export const lengthSymbol = (): string => (feet() ? 'ft' : 'm')
/** Unit for small sizes like wall thickness: "in" or "m". */
export const smallSymbol = (): string => (feet() ? 'in' : 'm')

export const toDisplay = (meters: number): number => (feet() ? meters * FEET_PER_METER_EXACT : meters)
export const fromDisplay = (value: number): number => (feet() ? value / FEET_PER_METER_EXACT : value)
export const toSmallDisplay = (meters: number): number => (feet() ? meters * INCHES_PER_METER : meters)
export const fromSmallDisplay = (value: number): number => (feet() ? value / INCHES_PER_METER : value)

/** A length like "32.8 ft" or "10.0 m". */
export const formatLength = (meters: number, fractionDigits = 1, locale?: string): string =>
  `${formatNumber(toDisplay(meters), fractionDigits, fractionDigits, locale)} ${lengthSymbol()}`

/** A small size like "1.2 in" or "0.03 m". */
export const formatSmall = (meters: number, locale?: string): string =>
  feet()
    ? `${formatNumber(toSmallDisplay(meters), 0, 1, locale)} in`
    : `${formatNumber(meters, 2, 2, locale)} m`

/** An X/Y position like "12.50 ft". */
export const formatCoordinate = (meters: number, locale?: string): string => formatLength(meters, 2, locale)
