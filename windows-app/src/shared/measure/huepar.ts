// Huepar S-series Bluetooth laser meter protocol: frames, checksums and decoding. Pure, with no
// Bluetooth, so it is testable. Mirrors `Site Planning/Geometry/HueparProtocol.swift`; both are
// checked against `tests/fixtures/smart-measure/huepar-frames.json`.
//
// SOURCE AND CONFIDENCE. The layout comes from public reverse-engineering notes for the red
// S120R-BT (s120.supported.systems), derived from the vendor's Android app and Bluetooth captures.
// The notes contradict themselves about the measurement frame and give no complete example, and the
// green S120G-BT is not mentioned. So:
//   - Commands and the checksum rule are consistent across the notes and match every command listed.
//   - The measurement layout is a CANDIDATE. It is accepted only when the header, length, checksum,
//     mode, unit and value range all agree. Anything else is `unrecognized`, never a reading.
//   - `VERIFIED_MODELS` is empty until frames captured from a real unit have been checked.

export const SERVICE_UUID = '0000ae30-0000-1000-8000-00805f9b34fb'
export const COMMAND_UUID = '0000ae01-0000-1000-8000-00805f9b34fb' // write without response, <= 20 bytes
export const DATA_UUID = '0000ae02-0000-1000-8000-00805f9b34fb' // notify
export const STATUS_UUID = '0000ae05-0000-1000-8000-00805f9b34fb' // indicate
/** The device advertises as "LDM-S120 xxxx" and does not advertise the service. */
export const NAME_PREFIX = 'LDM-S120'
/** Meter models (the `m` field of the version reply) confirmed against real captured frames. */
export const VERIFIED_MODELS: ReadonlySet<string> = new Set<string>()

export const HEADER = 0xf1
export const MEASUREMENT_FRAME_LENGTH = 27
const MIN_METERS = 0.05
const MAX_METERS = 125

export const checksum = (bytes: ArrayLike<number>, from = 0, to = bytes.length): number => {
  let s = 0
  for (let i = from; i < to; i++) s = (s + bytes[i]) & 0xff
  return s
}

/** `F1 TT SS PP CC`, where CC is the sum of the bytes after F1, modulo 256. */
export const command = (type: number, sub: number, param: number): number[] => [HEADER, type, sub, param, (type + sub + param) & 0xff]
export const MEASURE = command(0x04, 0x01, 0x01)
export const START_CONTINUOUS = command(0x01, 0x01, 0x02)
export const STOP_CONTINUOUS = command(0x04, 0x03, 0x00)
export const GET_VERSION = [HEADER, 0x03, 0x03, 0x06]
export const GET_MAC = [HEADER, 0x03, 0x02, 0x05]

/** True when the last byte is the checksum of the bytes between the header and itself. The live MAC
 *  reply (an info frame, type 03) has one extra byte before its checksum, so info frames tolerate
 *  it. Measurement frames never do. */
export function checksumValid(f: ArrayLike<number>): boolean {
  if (f.length < 3 || f[0] !== HEADER) return false
  const last = f[f.length - 1]
  if (checksum(f, 1, f.length - 1) === last) return true
  return f[1] === 0x03 && f.length >= 4 && checksum(f, 1, f.length - 2) === last
}

export const hex = (bytes: ArrayLike<number>): string => Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')
export const bytesFromHex = (s: string): number[] => s.split(/\s+/).filter(Boolean).map((h) => parseInt(h, 16))

export type HueparMode = 'single' | 'continuous'
export type HueparFrame =
  /** A distance, as text the measurement parser reads, plus the value in whole millimetres. */
  | { kind: 'reading'; text: string; millimeters: number; mode: HueparMode }
  | { kind: 'error'; code: number; message: string }
  | { kind: 'version'; model: string; firmware: string }
  | { kind: 'mac'; value: string }
  /** Not a frame (no header, or the checksum fails). */
  | { kind: 'invalid'; hex: string }
  /** A well-formed frame this app does not understand. Never turned into a reading. */
  | { kind: 'unrecognized'; hex: string }

const ERRORS: Record<number, string> = { 1: 'Too far', 2: 'Too close', 3: 'Too much ambient light', 4: 'Out of range' }

export function decode(f: ArrayLike<number>): HueparFrame {
  const h = hex(f)
  if (f[0] !== HEADER || !checksumValid(f)) return { kind: 'invalid', hex: h }
  if (f.length < 4) return { kind: 'unrecognized', hex: h }
  const type = f[1], sub = f[2]
  if ((type === 0x02 && (sub === 0x01 || sub === 0x04)) || (type === 0x04 && sub === 0x01)) return decodeMeasurement(f)
  if (type === 0x05 && sub === 0x01) {
    const message = ERRORS[f[3]]
    return f.length === 5 && message ? { kind: 'error', code: f[3], message } : { kind: 'unrecognized', hex: h }
  }
  if (type === 0x03 && sub === 0x00) {
    const n = f[3]
    if (n !== 12 || f.length < 4 + n) return { kind: 'unrecognized', hex: h }
    const s = String.fromCharCode(...Array.from(f).slice(4, 4 + n))
    if (!/^[0-9a-fA-F]{12}$/.test(s)) return { kind: 'unrecognized', hex: h }
    return { kind: 'mac', value: s.toLowerCase().match(/../g)!.join(':') }
  }
  if (type === 0x03 && sub === 0x02) {
    // JSON such as {"bv":"V1.2.2","fv":"1.0.07","m":"s120"}, found between its braces.
    const a = Array.from(f)
    const open = a.indexOf(0x7b), close = a.lastIndexOf(0x7d)
    if (open < 0 || close < open) return { kind: 'unrecognized', hex: h }
    try {
      const obj = JSON.parse(String.fromCharCode(...a.slice(open, close + 1)))
      if (typeof obj?.m !== 'string') return { kind: 'unrecognized', hex: h }
      return { kind: 'version', model: obj.m, firmware: typeof obj.fv === 'string' ? obj.fv : '' }
    } catch { return { kind: 'unrecognized', hex: h } }
  }
  return { kind: 'unrecognized', hex: h }
}

/** CANDIDATE layout: `F1 02 01|04 <23-byte record> CC` (or the `F1 04 01` result prefix), with
 *  uint32 big-endian fields. Record: 0-3 third dimension, 4-7 second, 8-11 first, 12-15 main value,
 *  16-19 attributes, 20 mode (bits 0-4), 21 flags, 22 modestep (0-3) / sign (4) / unit (5-7).
 *  Metric main value is millimetres; unit 5 is imperial: byte 12 1/32 in, 13 inches, 14-15 feet. */
function decodeMeasurement(f: ArrayLike<number>): HueparFrame {
  const h = hex(f)
  const unrecognized: HueparFrame = { kind: 'unrecognized', hex: h }
  if (f.length !== MEASUREMENT_FRAME_LENGTH) return unrecognized
  const r = Array.from(f).slice(3, f.length - 1)
  const modeBits = r[20] & 0x1f
  const unit = (r[22] >> 5) & 0x07
  if ((r[22] & 0x10) !== 0 || (modeBits !== 1 && modeBits !== 2)) return unrecognized
  const mode: HueparMode = modeBits === 1 ? 'single' : 'continuous'
  let mm: number, text: string
  if (unit === 0) {
    const v = ((r[12] << 24) | (r[13] << 16) | (r[14] << 8) | r[15]) >>> 0
    if (v > MAX_METERS * 1000) return unrecognized
    mm = v; text = `${mm} mm`
  } else if (unit === 5) {
    const fra = r[12], inches = r[13], feet = (r[14] << 8) | r[15]
    if (fra >= 32 || inches >= 12) return unrecognized
    mm = Math.round((feet * 12 + inches + fra / 32) * 25.4)
    let frac = ''
    if (fra > 0) { let n = fra, d = 32; while (n % 2 === 0) { n /= 2; d /= 2 } frac = ` ${n}/${d}` }
    text = `${feet}' ${inches}${frac}"`
  } else return unrecognized
  if (mm / 1000 < MIN_METERS || mm / 1000 > MAX_METERS) return unrecognized
  return { kind: 'reading', text, millimeters: mm, mode }
}

/** Joins notification chunks into frames. A measurement frame is longer than the 20-byte BLE
 *  payload, so it arrives in pieces. Bytes before a header are dropped. A frame whose length is
 *  known completes at that length; any other completes after `idleGap` seconds without more bytes. */
export class HueparFrameAssembler {
  private buffer: number[] = []
  private lastInput = 0
  constructor(readonly idleGap = 0.05, readonly maxBuffered = 64) {}

  private expectedLength(): number | undefined {
    const b = this.buffer
    if (b.length < 3 || b[0] !== HEADER) return undefined
    if ((b[1] === 0x02 && (b[2] === 0x01 || b[2] === 0x04)) || (b[1] === 0x04 && b[2] === 0x01)) return MEASUREMENT_FRAME_LENGTH
    return undefined
  }

  feed(chunk: ArrayLike<number>, at: number): number[][] {
    const out = this.flushIfIdle(at)
    for (let i = 0; i < chunk.length; i++) {
      const byte = chunk[i]
      if (this.buffer.length === 0 && byte !== HEADER) continue
      this.buffer.push(byte)
      const need = this.expectedLength()
      if (need !== undefined && this.buffer.length >= need) out.push(this.buffer.splice(0, need))
      else if (this.buffer.length > this.maxBuffered) this.buffer = []
    }
    this.lastInput = at
    return out
  }

  /** Call from a timer, or the next `feed`: emits what is buffered once input has paused. */
  flushIfIdle(at: number): number[][] {
    if (this.buffer.length === 0 || at - this.lastInput < this.idleGap) return []
    const frame = this.buffer
    this.buffer = []
    return [frame]
  }
}

export interface HueparLogEntry { time: number; direction: string; hex: string; note: string }

/** Timestamped raw traffic, for checking the decoder against a real meter. Exported as plain text. */
export class HueparFrameLog {
  entries: HueparLogEntry[] = []
  constructor(public limit = 500) {}
  record(direction: string, bytes: ArrayLike<number>, at: number, note = '') {
    this.entries.push({ time: at, direction, hex: hex(bytes), note })
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit)
  }
  annotateLast(note: string) { if (this.entries.length) this.entries[this.entries.length - 1].note = note }
  clear() { this.entries = [] }
  export(model?: string): string {
    let s = `Huepar frame log\nmodel: ${model ?? 'unknown'}\nlayout: candidate (unverified)\n\n`
    const start = this.entries[0]?.time ?? 0
    for (const e of this.entries) s += `${(e.time - start).toFixed(3).padStart(8)}  ${e.direction}  ${e.hex}${e.note ? `   // ${e.note}` : ''}\n`
    return s
  }
}
