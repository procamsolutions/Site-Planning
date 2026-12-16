// Reads a typed or device-supplied length. Mirrors `MeasurementParser.swift`; both are tested
// against the same cases in tests/fixtures/smart-measure/parse-cases.json.
//
// Exact for feet and inches: one foot is 304 800 µm and one inch 25 400 µm, so 12' 4 1/2" converts
// with no floating-point drift.

export type LengthUnit = 'feet' | 'meters'
export type ParseFailure = 'empty' | 'unreadable' | 'notPositive' | 'tooLarge'
export type ParseResult = { ok: true; micrometers: number } | { ok: false; reason: ParseFailure }

export const MAXIMUM_MICROMETERS = 300_000_000

const VULGAR: [string, string][] = [['½', ' 1/2'], ['¼', ' 1/4'], ['¾', ' 3/4'], ['⅛', ' 1/8'], ['⅜', ' 3/8'], ['⅝', ' 5/8'], ['⅞', ' 7/8']]
const NUM = '(\\d+(?:\\.\\d+)?|\\.\\d+)'
const FRAC = '(\\d+/\\d+)'
const METRIC = new RegExp(`^${NUM} ?(mm|cm|m)$`)
const BARE = new RegExp(`^${NUM}$`)
const IMPERIAL = new RegExp(`^(?:${NUM} ?'(?: ?-)?)? ?(?:${NUM}(?: ${FRAC})?|${FRAC})? ?"?$`)

export function parseMeasurement(raw: string, defaultUnit: LengthUnit = 'feet'): ParseResult {
  let s = raw.toLowerCase().trim()
  if (s === '') return { ok: false, reason: 'empty' }
  for (const [glyph, text] of VULGAR) s = s.split(glyph).join(text)
  s = s.replace(/′|’/g, "'").replace(/″|”/g, '"').replace(/''/g, '"')
  // A single comma with no period is a decimal comma ("3,77 m"); anything else is rejected.
  if (s.includes(',')) {
    if (s.split(',').length !== 2 || s.includes('.')) return { ok: false, reason: 'unreadable' }
    s = s.replace(',', '.')
  }
  s = s.replace(/(?<![a-z])(?:feet|foot|ft)(?![a-z])\.?/g, "'")
  s = s.replace(/(?<![a-z])(?:inches|inch|in)(?![a-z])\.?/g, '"')
  s = s.replace(/\s+/g, ' ').trim()

  let micrometers: number
  let m: RegExpExecArray | null
  if ((m = METRIC.exec(s))) {
    micrometers = Number(m[1]) * (m[2] === 'mm' ? 1_000 : m[2] === 'cm' ? 10_000 : 1_000_000)
  } else if ((m = BARE.exec(s))) {
    micrometers = Number(m[1]) * (defaultUnit === 'feet' ? 304_800 : 1_000_000)
  } else if ((m = IMPERIAL.exec(s)) && (m[1] || m[2] || m[3] || m[4])) {
    const feet = Number(m[1] ?? 0)
    let inches = Number(m[2] ?? 0)
    for (const f of [m[3], m[4]]) {
      if (!f) continue
      const [a, b] = f.split('/').map(Number)
      if (!(b > 0)) return { ok: false, reason: 'unreadable' }
      inches += a / b
    }
    micrometers = feet * 304_800 + inches * 25_400
  } else {
    return { ok: false, reason: 'unreadable' }
  }

  if (!Number.isFinite(micrometers)) return { ok: false, reason: 'unreadable' }
  if (micrometers < 0.5) return { ok: false, reason: 'notPositive' }
  const rounded = Math.round(micrometers)
  if (rounded > MAXIMUM_MICROMETERS) return { ok: false, reason: 'tooLarge' }
  return { ok: true, micrometers: rounded }
}

/** Feet and inches to the nearest 1/16", or millimetres / metres. */
export function formatMicrometers(micrometers: number, unit: LengthUnit): string {
  if (unit === 'meters') {
    const mm = micrometers / 1_000
    return mm >= 1_000 ? `${(mm / 1_000).toFixed(3)} m` : `${mm.toFixed(0)} mm`
  }
  const sixteenths = Math.round((micrometers / 25_400) * 16)
  const feet = Math.floor(sixteenths / 192)
  let rem = sixteenths % 192
  const whole = Math.floor(rem / 16)
  rem %= 16
  let frac = ''
  if (rem !== 0) {
    let n = rem, d = 16
    while (n % 2 === 0) { n /= 2; d /= 2 }
    frac = ` ${n}/${d}`
  }
  const inches = `${whole}${frac}"`
  return feet > 0 ? `${feet}' ${inches}` : inches
}

export const metersToMicrometers = (meters: number) => Math.round(meters * 1_000_000)
export const micrometersToMeters = (micrometers: number) => micrometers / 1_000_000
