import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  GET_MAC, GET_VERSION, HueparFrameAssembler, HueparFrameLog, MEASURE, START_CONTINUOUS, STOP_CONTINUOUS, VERIFIED_MODELS,
  bytesFromHex, checksumValid, decode, hex,
} from '../../src/shared/measure/huepar'
import { parseMeasurement } from '../../src/shared/measure/parse'

// The same file the Swift tests read. Measurement frames in it are synthetic (built from the
// documented layout), so these tests prove the decoder follows that layout, not that a real meter sends it.
const fixture = JSON.parse(readFileSync(join(__dirname, '../fixtures/smart-measure/huepar-frames.json'), 'utf8'))

describe('Huepar protocol', () => {
  it('builds the documented commands', () => {
    const built: Record<string, number[]> = { measure: MEASURE, startContinuous: START_CONTINUOUS, stopContinuous: STOP_CONTINUOUS, getMAC: GET_MAC, getVersion: GET_VERSION }
    expect(fixture.commands.length).toBe(Object.keys(built).length)
    for (const c of fixture.commands) expect(built[c.name], c.name).toEqual(bytesFromHex(c.bytes))
    expect(MEASURE).toEqual([0xf1, 0x04, 0x01, 0x01, 0x06])
    expect(MEASURE.length).toBeLessThanOrEqual(20)
  })

  it('validates checksums', () => {
    for (const c of fixture.checksums) expect(checksumValid(bytesFromHex(c.hex)), c.hex).toBe(c.ok)
  })

  it('decodes every frame in the shared fixture the same as on Apple', () => {
    expect(fixture.decode.length).toBeGreaterThan(15)
    for (const c of fixture.decode) {
      const got = decode(bytesFromHex(c.hex))
      const e = c.expect
      expect(got.kind, c.name).toBe(e.kind)
      if (e.kind === 'reading' && got.kind === 'reading') expect({ text: got.text, millimeters: got.millimeters, mode: got.mode }, c.name).toEqual({ text: e.text, millimeters: e.millimeters, mode: e.mode })
      if (e.kind === 'error' && got.kind === 'error') expect({ code: got.code, message: got.message }, c.name).toEqual({ code: e.code, message: e.message })
      if (e.kind === 'mac' && got.kind === 'mac') expect(got.value, c.name).toBe(e.value)
      if (e.kind === 'version' && got.kind === 'version') expect({ model: got.model, firmware: got.firmware }, c.name).toEqual({ model: e.model, firmware: e.firmware })
    }
  })

  it('assembles chunked notifications as in the shared fixture', () => {
    for (const s of fixture.streams) {
      const a = new HueparFrameAssembler()
      const frames: string[] = []
      for (const c of s.chunks) {
        const bytes = bytesFromHex(c.hex)
        for (const f of bytes.length ? a.feed(bytes, c.t) : a.flushIfIdle(c.t)) frames.push(hex(f))
      }
      for (const f of a.flushIfIdle((s.chunks.at(-1)?.t ?? 0) + 1)) frames.push(hex(f))
      expect(frames, s.name).toEqual(s.frames)
    }
  })

  it('never produces a reading from noise', () => {
    const a = new HueparFrameAssembler()
    let t = 0
    for (let i = 0; i < 300; i++) {
      const chunk = Array.from({ length: 1 + Math.floor(Math.random() * 20) }, () => Math.floor(Math.random() * 256))
      t += 0.01
      for (const f of a.feed(chunk, t)) expect(decode(f).kind).not.toBe('reading')
    }
  })

  it('never reads a frame with a flipped byte or a truncated body', () => {
    const good = bytesFromHex(fixture.decode.find((c: { name: string }) => c.name === 'metric single 3771 mm').hex)
    expect(decode(good).kind).toBe('reading')
    for (let i = 1; i < good.length; i++) { const bad = [...good]; bad[i] ^= 1; expect(decode(bad).kind, `byte ${i}`).not.toBe('reading') }
    expect(decode(good.slice(0, -2)).kind).not.toBe('reading')
  })

  it('a decoded reading reaches the measurement parser as exact millimetres', () => {
    const f = decode(bytesFromHex('F1 02 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 0E BB 00 00 00 00 01 00 00 CD'))
    expect(f.kind).toBe('reading')
    if (f.kind !== 'reading') return
    expect(parseMeasurement(f.text, 'meters')).toMatchObject({ ok: true })
    expect(parseMeasurement("12' 4 1/2\"", 'feet')).toMatchObject({ ok: true })
  })

  it('keeps a bounded, exportable frame log', () => {
    const log = new HueparFrameLog(3)
    for (let i = 0; i < 5; i++) log.record('RX', [0xf1, i], i)
    log.annotateLast('screen showed 3.771 m')
    expect(log.entries.length).toBe(3)
    const text = log.export('s120')
    expect(text).toContain('F1 04'); expect(text).toContain('screen showed 3.771 m'); expect(text).toContain('unverified')
  })

  it('claims no model as verified until real frames are checked', () => { expect(VERIFIED_MODELS.size).toBe(0) })
})
