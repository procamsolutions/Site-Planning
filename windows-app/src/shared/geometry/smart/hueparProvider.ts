// Huepar S-series laser meter over Bluetooth. Mirrors `HueparProvider.swift`. Frames are decoded by
// `measure/huepar`; a reading becomes a `MeasurementEvent` and goes through the same pipeline as
// every other source, so the capture-session rules (armed, same floor, target still exists) apply.
//
// Only single readings are emitted. A meter left in continuous mode streams values while it is
// aimed; those only update `lastText`, never a wall. Nothing the decoder does not recognise is ever
// turned into a reading.
import {
  GET_VERSION, HueparFrameAssembler, HueparFrameLog, MEASURE, VERIFIED_MODELS, decode, type HueparFrame,
} from '../../measure/huepar'
import type { MeasurementEvent } from './pipeline'
import type { MeasurementProvider, ProviderCapability, ProviderStatus } from './providers'

export interface HueparPeripheral { id: string; name: string }
export type HueparTransportState = 'ready' | 'off' | 'unauthorized' | 'unsupported'

/** What the provider needs from Bluetooth. The Electron window supplies a Web Bluetooth one;
 *  tests use a fake, so nothing here needs a radio. */
export interface HueparTransport {
  onState?: (s: HueparTransportState) => void
  onFound?: (p: HueparPeripheral) => void
  /** True once the meter's service is found and notifications are on; false when the link drops. */
  onLink?: (up: boolean) => void
  onFailure?: (why: string) => void
  onBytes?: (bytes: number[]) => void
  startScan(): void
  stopScan(): void
  connect(id: string): void
  disconnect(): void
  write(bytes: number[]): void
}

/** Everything the panel shows about the meter, in one value. */
export interface HueparPanelState {
  status: ProviderStatus
  devices: HueparPeripheral[]
  connectedName?: string
  model?: string
  firmware?: string
  /** The last thing worth telling the user: a meter error, or data we could not read. */
  notice?: string
  /** The value of the last reading, for comparing against the meter's own screen. */
  lastText?: string
  recording: boolean
  logCount: number
  /** True once real frames from this model have been checked against the decoder. */
  verified: boolean
}

const initialState = (): HueparPanelState => ({ status: { state: 'disconnected' }, devices: [], recording: false, logCount: 0, verified: false })
const sameStatus = (a: ProviderStatus, b: ProviderStatus) => a.state === b.state && (a.state !== 'unavailable' || a.reason === (b as { reason: string }).reason)

export class HueparProvider implements MeasurementProvider {
  readonly id = 'huepar'
  readonly displayName = 'Huepar laser (S120-BT)'
  readonly capabilities = new Set<ProviderCapability>(['nativeBLE', 'laser'])
  readonly isSimulated = false
  state: HueparPanelState = initialState()
  log = new HueparFrameLog()
  onEvent?: (e: MeasurementEvent) => void
  onStatus?: (s: ProviderStatus) => void
  /** Called after any change to `state`. */
  onChange?: (s: HueparPanelState) => void
  now: () => number = () => Date.now() / 1000
  /** How delayed work runs; tests replace this to drive it by hand. */
  schedule: (delaySeconds: number, work: () => void) => void = (d, w) => { setTimeout(w, d * 1000) }
  /** Connects by itself when exactly one meter turns up within this many seconds of scanning. */
  autoConnectDelay = 1.2

  private transport?: HueparTransport
  private assembler = new HueparFrameAssembler()
  private target?: HueparPeripheral
  private scanning = false
  private linked = false
  private reconnectTimes: number[] = []
  private lastUnrecognizedNotice = -100

  get status(): ProviderStatus { return this.state.status }

  /** The window supplies the real Bluetooth; without one the meter is reported as unavailable. */
  useTransport(t: HueparTransport) {
    this.transport = t
    t.onState = (s) => this.transportState(s)
    t.onFound = (p) => this.found(p)
    t.onLink = (up) => this.link(up)
    t.onFailure = (why) => this.fail(why)
    t.onBytes = (bytes) => this.receive(bytes)
  }

  // Connecting

  connect() {
    if (this.linked) return
    if (!this.transport) { this.set({ state: 'unavailable', reason: 'Bluetooth is not available in this window.' }); return }
    this.state.devices = []; this.state.notice = undefined
    this.scanning = true
    this.set({ state: 'connecting' })
    this.transport.startScan()
    this.schedule(this.autoConnectDelay, () => {
      if (this.scanning && !this.target && this.state.devices.length === 1) this.select(this.state.devices[0])
    })
  }

  select(device: HueparPeripheral) {
    this.scanning = false
    this.target = device
    this.transport?.stopScan()
    this.set({ state: 'connecting' })
    this.transport?.connect(device.id)
  }

  disconnect() {
    this.scanning = false; this.target = undefined; this.linked = false
    this.transport?.stopScan(); this.transport?.disconnect()
    this.state.connectedName = undefined
    this.set({ state: 'disconnected' })
  }

  /** Takes one reading, as if the meter's button had been pressed. */
  measure() { if (this.linked) this.send(MEASURE, 'measure') }

  // Recording

  setRecording(on: boolean) { this.state.recording = on; if (on) this.log.clear(); this.publish() }
  annotateLastFrame(note: string) { this.log.annotateLast(note); this.publish() }
  exportLog(): string { return this.log.export(this.state.model) }

  // Transport events

  private transportState(s: HueparTransportState) {
    this.scanning = s === 'ready' ? this.scanning : false
    if (s === 'off') this.set({ state: 'unavailable', reason: 'Bluetooth is turned off. Turn it on to connect the meter.' })
    else if (s === 'unauthorized') this.set({ state: 'unavailable', reason: 'Bluetooth access is not allowed for this app. Allow it in the system settings.' })
    else if (s === 'unsupported') this.set({ state: 'unavailable', reason: 'This computer has no Bluetooth that this app can use.' })
  }

  private found(p: HueparPeripheral) {
    if (!this.scanning || this.state.devices.some((d) => d.id === p.id)) return
    this.state.devices = [...this.state.devices, p]
    this.publish()
  }

  private link(up: boolean) {
    if (up) {
      this.linked = true
      this.state.connectedName = this.target?.name
      this.assembler = new HueparFrameAssembler()
      this.set({ state: 'connected' })
      this.send(GET_VERSION, 'version')
      return
    }
    const wasLinked = this.linked
    this.linked = false
    const device = this.target
    if (!wasLinked || !device) { this.set({ state: 'disconnected' }); return }
    // One automatic retry if the link drops, but never a tight loop.
    const t = this.now()
    this.reconnectTimes = this.reconnectTimes.filter((x) => t - x < 10)
    if (this.reconnectTimes.length < 2) {
      this.reconnectTimes.push(t)
      this.set({ state: 'connecting' })
      this.transport?.connect(device.id)
    } else {
      this.state.connectedName = undefined
      this.set({ state: 'unavailable', reason: 'Lost the connection to the meter.' })
    }
  }

  private fail(why: string) { this.linked = false; this.scanning = false; this.set({ state: 'unavailable', reason: why }) }

  private send(bytes: number[], note: string) {
    if (this.state.recording) { this.log.record('TX', bytes, this.now(), note); this.state.logCount = this.log.entries.length }
    this.transport?.write(bytes)
  }

  private receive(bytes: number[]) {
    const t = this.now()
    if (this.state.recording) this.log.record('RX', bytes, t)
    this.handle(this.assembler.feed(bytes, t))
    this.schedule(this.assembler.idleGap + 0.01, () => this.flushPending())
    this.publish()
  }

  /** Emits a partial frame once input has paused. Scheduled after every notification. */
  flushPending() { this.handle(this.assembler.flushIfIdle(this.now())) }

  private handle(frames: number[][]) {
    for (const frame of frames) {
      const decoded = decode(frame)
      if (this.state.recording) this.log.annotateLast(describe(decoded))
      switch (decoded.kind) {
        case 'reading':
          this.state.lastText = decoded.text
          if (decoded.mode === 'single') this.onEvent?.({ providerID: this.id, rawText: decoded.text, receivedAt: this.now(), method: 'laser', deviceName: this.state.connectedName })
          else this.state.notice = 'The meter is in continuous mode. Switch it to single measurement to capture.'
          break
        case 'error': this.state.notice = `Meter: ${decoded.message} (error ${decoded.code})`; break
        case 'version': this.state.model = decoded.model; this.state.firmware = decoded.firmware; this.state.verified = VERIFIED_MODELS.has(decoded.model); break
        case 'mac': case 'invalid': break
        case 'unrecognized':
          if (this.now() - this.lastUnrecognizedNotice > 5) {
            this.lastUnrecognizedNotice = this.now()
            this.state.notice = 'The meter sent data this app can’t read yet. Turn on “Record raw frames” to help add support.'
          }
      }
    }
    this.publish()
  }

  private set(s: ProviderStatus) {
    const changed = !sameStatus(this.state.status, s)
    this.state.status = s
    this.publish()
    if (changed) this.onStatus?.(s)
  }
  private publish() { this.state.logCount = this.log.entries.length; this.onChange?.({ ...this.state, devices: [...this.state.devices] }) }
}

function describe(f: HueparFrame): string {
  switch (f.kind) {
    case 'reading': return `reading ${f.text} (${f.mode})`
    case 'error': return `error ${f.code}: ${f.message}`
    case 'version': return `version ${f.model} ${f.firmware}`
    case 'mac': return `mac ${f.value}`
    default: return f.kind
  }
}
