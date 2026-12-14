// Number formatting that matches the Apple app.

/** C's `%.Nf` (Swift `String(format:)`): rounds the exact binary value, ties to even. */
export function formatFixed(value: number, digits: number): string {
  if (!Number.isFinite(value)) return String(value)
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, value)
  const bits = view.getBigUint64(0)
  const negative = (bits >> 63n) === 1n
  const exponent = Number((bits >> 52n) & 0x7ffn)
  let mantissa = bits & 0xfffffffffffffn
  if (exponent) mantissa |= 1n << 52n
  const shift = (exponent || 1) - 1075
  const scaled = mantissa * 10n ** BigInt(digits)
  let q: bigint
  if (shift >= 0) q = scaled << BigInt(shift)
  else {
    const den = 1n << BigInt(-shift)
    q = scaled / den
    const twice = (scaled % den) * 2n
    if (twice > den || (twice === den && (q & 1n) === 1n)) q += 1n
  }
  let text = q.toString().padStart(digits + 1, '0')
  if (digits) text = `${text.slice(0, -digits)}.${text.slice(-digits)}`
  return negative ? `-${text}` : text
}

/** Foundation's `.formatted()` / `.number.precision(.fractionLength(min...max))`. */
export function formatNumber(value: number, min = 0, max = 6, locale?: string): string {
  return new Intl.NumberFormat(locale, {
    minimumFractionDigits: min, maximumFractionDigits: max, roundingMode: 'halfEven',
  } as Intl.NumberFormatOptions).format(value)
}

/** `LengthFormatting.metersAndFeet` */
export const metersAndFeet = (meters: number, locale?: string): string =>
  `${formatNumber(meters, 1, 1, locale)} m · ${formatNumber(meters * 3.28084, 0, 0, locale)} ft`
