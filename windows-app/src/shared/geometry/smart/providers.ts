// Sources of readings. Providers know nothing about walls or geometry: they emit
// `MeasurementEvent`s, which all go through `processReading`. Mirrors `MeasurementProviders.swift`.
import type { MeasurementEvent } from './pipeline'

export type ProviderCapability = 'keyboardCapture' | 'nativeBLE' | 'battery' | 'history' | 'laser' | 'tape'
export type ProviderStatus = { state: 'disconnected' | 'connecting' | 'connected' } | { state: 'unavailable'; reason: string }

export interface MeasurementProvider {
  readonly id: string
  readonly displayName: string
  readonly capabilities: ReadonlySet<ProviderCapability>
  /** True for providers whose readings do not come from a physical device. */
  readonly isSimulated: boolean
  status: ProviderStatus
  onEvent?: (e: MeasurementEvent) => void
  onStatus?: (s: ProviderStatus) => void
  connect(): void
  disconnect(): void
}

/** Splits characters typed by a keyboard-emulating device into complete readings. Used only while
 *  the dedicated capture field has focus, so it never touches app shortcuts. A reading ends at a
 *  delimiter or after `idleGap` seconds of silence. The T1R's actual keyboard-mode output has not
 *  been verified; this accepts anything the parser does. */
export class KeyboardCaptureBuffer {
  pending = ''
  private lastInput = 0
  constructor(readonly delimiters: ReadonlySet<string> = new Set(['\n', '\r', '\t', ';']), readonly idleGap = 0.4) {}

  feed(text: string, at: number): string[] {
    const out: string[] = []
    const flushed = this.flushIfIdle(at)
    if (flushed) out.push(flushed)
    for (const ch of text) {
      if (this.delimiters.has(ch)) { const r = this.pending.trim(); if (r) out.push(r); this.pending = '' } else this.pending += ch
    }
    this.lastInput = at
    return out
  }

  flushIfIdle(at: number): string | undefined {
    if (!this.pending || at - this.lastInput < this.idleGap) return undefined
    const r = this.pending.trim()
    this.pending = ''
    return r || undefined
  }
}

export class KeyboardMeasurementProvider implements MeasurementProvider {
  readonly id = 'keyboard'
  readonly displayName = 'Bluetooth keyboard / typed'
  readonly capabilities = new Set<ProviderCapability>(['keyboardCapture'])
  readonly isSimulated = false
  status: ProviderStatus = { state: 'connected' }
  onEvent?: (e: MeasurementEvent) => void
  onStatus?: (s: ProviderStatus) => void
  buffer = new KeyboardCaptureBuffer()
  now: () => number = () => Date.now() / 1000
  connect() { this.status = { state: 'connected' }; this.onStatus?.(this.status) }
  disconnect() { this.status = { state: 'disconnected' }; this.onStatus?.(this.status) }
  receive(text: string) { for (const r of this.buffer.feed(text, this.now())) this.emit(r) }
  private emit(raw: string) { this.onEvent?.({ providerID: this.id, rawText: raw, receivedAt: this.now(), method: 'unknown' }) }
}

export type SimulatedStep = { reading: string; method: string } | { wait: number } | { action: 'disconnect' | 'reconnect' | 'connectError' }

/** Scripted device for development and tests. It emits real events into the production pipeline and
 *  always presents itself as simulated. */
export class SimulatedMeasurementProvider implements MeasurementProvider {
  readonly id = 'simulated'
  readonly displayName = 'Simulated device (not real hardware)'
  readonly capabilities = new Set<ProviderCapability>(['tape', 'laser', 'keyboardCapture'])
  readonly isSimulated = true
  status: ProviderStatus = { state: 'disconnected' }
  onEvent?: (e: MeasurementEvent) => void
  onStatus?: (s: ProviderStatus) => void
  now: () => number = () => Date.now() / 1000
  /** How delayed steps run; tests replace this to run them immediately. */
  schedule: (delaySeconds: number, work: () => void) => void = (d, w) => { setTimeout(w, d * 1000) }

  connect() { this.set({ state: 'connected' }) }
  disconnect() { this.set({ state: 'disconnected' }) }

  emit(raw: string, method = 'tape') {
    if (this.status.state !== 'connected') return
    this.onEvent?.({ providerID: this.id, rawText: raw, receivedAt: this.now(), method, deviceName: 'Simulated' })
  }

  play(steps: SimulatedStep[]) {
    let elapsed = 0
    for (const step of steps) {
      if ('wait' in step) { elapsed += step.wait; continue }
      const run = () => {
        if ('reading' in step) this.emit(step.reading, step.method)
        else if (step.action === 'disconnect') this.set({ state: 'disconnected' })
        else if (step.action === 'reconnect') this.set({ state: 'connected' })
        else this.set({ state: 'unavailable', reason: 'Connection failed' })
      }
      if (elapsed === 0) run(); else this.schedule(elapsed, run)
    }
  }

  static scenario(name: string): SimulatedStep[] {
    const r = (reading: string, method = 'tape'): SimulatedStep => ({ reading, method })
    switch (name) {
      case 'valid': return [r("12' 4 1/2\"")]
      case 'metric': return [r('3771.9 mm', 'laser')]
      case 'invalid': return [r('abc'), r('-5')]
      case 'duplicate': return [r("10'"), r("10'")]
      case 'burst': return Array.from({ length: 8 }, (_, i) => r(`${9 + i}'`))
      case 'delayed': return [{ wait: 2 }, r("9' 6\"", 'laser')]
      case 'disconnect': return [r("10'"), { action: 'disconnect' }, r("11'"), { action: 'reconnect' }, r("12'")]
      case 'unsupported': return [r('0xFF 0x03', 'unknown')]
      case 'connectError': return [{ action: 'connectError' }]
      default: return []
    }
  }
  private set(s: ProviderStatus) { this.status = s; this.onStatus?.(s) }
}

/** REEKON T1R native Bluetooth. Not implemented: REEKON's SDK and BLE protocol are provided on
 *  request (the manufacturer's support pages describe an access form), and no service UUIDs, payload
 *  layout or T1R keyboard-mode output format have been verified. Nothing here talks to Bluetooth,
 *  requests permission, or guesses a protocol.
 *
 *  To finish this provider you need: (1) SDK / BLE protocol access from REEKON, (2) the service and
 *  characteristic UUIDs and measurement payload layout, (3) the unit's reference-point offsets,
 *  (4) a T1R to verify against. Until then use keyboard mode (`KeyboardMeasurementProvider`).
 *  Electron also denies all permission requests today (`src/main/index.ts`); native Bluetooth would
 *  need a main-process handler, which is deliberately not added speculatively. */
export class ReekonMeasurementProvider implements MeasurementProvider {
  readonly id = 'reekon'
  readonly displayName = 'REEKON T1R'
  readonly capabilities = new Set<ProviderCapability>()
  readonly isSimulated = false
  readonly status: ProviderStatus = { state: 'unavailable', reason: "Native connection needs REEKON SDK access. Use the device's Keyboard Mode with the capture field." }
  onEvent?: (e: MeasurementEvent) => void
  onStatus?: (s: ProviderStatus) => void
  connect() { this.onStatus?.(this.status) }
  disconnect() {}
}
