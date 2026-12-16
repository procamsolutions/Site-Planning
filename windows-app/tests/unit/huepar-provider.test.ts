import { describe, expect, it } from 'vitest'
import { ProjectStore } from '../../src/shared/editor/store'
import { newWall } from '../../src/shared/model/defaults'
import type { Project, WallSegment } from '../../src/shared/model/types'
import { bytesFromHex, hex } from '../../src/shared/measure/huepar'
import { HueparProvider, type HueparPeripheral, type HueparTransport } from '../../src/shared/geometry/smart/hueparProvider'
import type { MeasurementEvent } from '../../src/shared/geometry/smart/pipeline'
import { blankProject } from './smart-helpers'

class FakeTransport implements HueparTransport {
  onState?: HueparTransport['onState']; onFound?: HueparTransport['onFound']; onLink?: HueparTransport['onLink']
  onFailure?: HueparTransport['onFailure']; onBytes?: HueparTransport['onBytes']
  scans = 0; stops = 0; connects: string[] = []; disconnects = 0; writes: number[][] = []
  startScan() { this.scans++ }
  stopScan() { this.stops++ }
  connect(id: string) { this.connects.push(id) }
  disconnect() { this.disconnects++ }
  write(bytes: number[]) { this.writes.push(bytes) }
  deliver(h: string) { this.onBytes?.(bytesFromHex(h)) }
}

const meter: HueparPeripheral = { id: 'A', name: 'LDM-S120 faca' }
// Synthetic frames from the shared fixture's layout (not captured from a real meter).
const single3771 = 'F1 02 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 0E BB 00 00 00 00 01 00 00 CD'
const continuous3771 = (() => {
  const b = bytesFromHex(single3771)
  b[2] = 4; b[23] = 2
  b[b.length - 1] = b.slice(1, -1).reduce((a, x) => (a + x) & 255, 0)
  return hex(b)
})()
const versionReply = (() => {
  const js = Array.from(new TextEncoder().encode('{"bv":"V1.2.2","fv":"1.0.07","m":"s120"}'))
  const b = [0xf1, 0x03, 0x02, js.length, ...js]
  b.push(b.slice(1).reduce((a, x) => (a + x) & 255, 0))
  return hex(b)
})()

function make() {
  const fake = new FakeTransport()
  const p = new HueparProvider()
  p.useTransport(fake)
  const events: MeasurementEvent[] = []
  p.onEvent = (e) => events.push(e)
  p.schedule = () => {} // delayed work is driven by hand
  return { p, fake, events }
}
function connected() {
  const m = make()
  m.p.connect(); m.fake.onFound?.(meter); m.p.select(meter); m.fake.onLink?.(true)
  return m
}

describe('Huepar provider', () => {
  it('connecting scans, lists the meter, connects, then asks for its version', () => {
    const { p, fake } = make()
    p.connect()
    expect(p.status.state).toBe('connecting'); expect(fake.scans).toBe(1)
    fake.onFound?.(meter); fake.onFound?.(meter)
    expect(p.state.devices).toEqual([meter]) // listed once
    p.select(meter)
    expect(fake.connects).toEqual(['A']); expect(fake.stops).toBe(1)
    fake.onLink?.(true)
    expect(p.status.state).toBe('connected'); expect(p.state.connectedName).toBe('LDM-S120 faca')
    expect(fake.writes).toEqual([[0xf1, 0x03, 0x03, 0x06]])
    let t = 10
    p.now = () => t
    fake.deliver(versionReply)
    t += 1
    p.flushPending() // the reply's length is not fixed, so it ends on a pause
    expect(p.state.model).toBe('s120'); expect(p.state.firmware).toBe('1.0.07')
    expect(p.state.verified).toBe(false) // nothing is verified until a real unit is checked
  })

  it('a reading from the meter becomes a laser event with exact millimetres', () => {
    const { fake, events } = connected()
    fake.deliver(single3771)
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ providerID: 'huepar', rawText: '3771 mm', method: 'laser', deviceName: 'LDM-S120 faca' })
  })

  it('a frame split across notifications still arrives once', () => {
    const { fake, events } = connected()
    const b = bytesFromHex(single3771)
    fake.onBytes?.(b.slice(0, 20)); fake.onBytes?.(b.slice(20))
    expect(events).toHaveLength(1)
  })

  it('continuous-mode values only update the display, never a wall', () => {
    const { p, fake, events } = connected()
    fake.deliver(continuous3771)
    expect(events).toHaveLength(0); expect(p.state.lastText).toBe('3771 mm'); expect(p.state.notice).toBeTruthy()
  })

  it('meter errors and unreadable data are shown, never read as distances', () => {
    const { p, fake, events } = connected()
    let t = 50
    p.now = () => t
    fake.deliver('F1 05 01 01 07')
    t += 1
    p.flushPending()
    expect(p.state.notice).toBe('Meter: Too far (error 1)')
    fake.deliver('F1 02 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 0E BB 00 00 00 00 03 00 00 CF') // area mode
    const junk = bytesFromHex(single3771); junk[10] ^= 0xff
    fake.onBytes?.(junk)
    expect(events).toHaveLength(0)
  })

  it('measure sends the documented command only while connected', () => {
    const { p, fake } = make()
    p.measure()
    expect(fake.writes).toHaveLength(0)
    p.connect(); fake.onFound?.(meter); p.select(meter); fake.onLink?.(true)
    p.measure()
    expect(fake.writes.at(-1)).toEqual([0xf1, 0x04, 0x01, 0x01, 0x06])
  })

  it('Bluetooth off, not allowed, or missing is reported plainly', () => {
    const { p, fake } = make()
    p.connect(); fake.onState?.('off')
    expect(p.status).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('turned off') })
    p.connect(); fake.onState?.('unauthorized')
    expect(p.status).toMatchObject({ state: 'unavailable', reason: expect.stringContaining('not allowed') })
    const bare = new HueparProvider()
    bare.connect()
    expect(bare.status.state).toBe('unavailable')
  })

  it('a dropped link reconnects once, then stops instead of looping', () => {
    const { p, fake } = connected()
    let t = 100
    p.now = () => t
    fake.onLink?.(false)
    expect(p.status.state).toBe('connecting'); expect(fake.connects).toEqual(['A', 'A'])
    fake.onLink?.(true); t += 1
    fake.onLink?.(false)
    expect(fake.connects).toHaveLength(3)
    fake.onLink?.(true); t += 1
    fake.onLink?.(false)
    expect(p.status.state).toBe('unavailable'); expect(fake.connects).toHaveLength(3)
  })

  it('a deliberate disconnect does not reconnect', () => {
    const { p, fake } = connected()
    p.disconnect()
    fake.onLink?.(false)
    expect(p.status.state).toBe('disconnected'); expect(fake.connects).toEqual(['A']); expect(fake.disconnects).toBe(1)
  })

  it('a single meter found while scanning is connected automatically, two are not', () => {
    const one = new FakeTransport(); const p = new HueparProvider(); p.useTransport(one)
    const work: (() => void)[] = []
    p.schedule = (_d, w) => { work.push(w) }
    p.connect(); one.onFound?.(meter); work[0]()
    expect(one.connects).toEqual(['A'])
    const two = new FakeTransport(); const q = new HueparProvider(); q.useTransport(two)
    const work2: (() => void)[] = []
    q.schedule = (_d, w) => { work2.push(w) }
    q.connect(); two.onFound?.(meter); two.onFound?.({ id: 'B', name: 'LDM-S120 beef' }); work2[0]()
    expect(two.connects).toEqual([])
  })

  it('recording keeps the raw frames and the decoder’s reading of each', () => {
    const { p, fake } = connected()
    p.setRecording(true)
    p.measure()
    fake.deliver(single3771)
    p.annotateLastFrame('screen: 3.771 m')
    const text = p.exportLog()
    expect(text).toContain('TX  F1 04 01 01 06'); expect(text).toContain('RX  F1 02 01'); expect(text).toContain('screen: 3.771 m')
    expect(p.state.logCount).toBe(2)
  })
})

describe('Huepar through the Smart Measure store', () => {
  it('a reading from the meter is applied to the armed wall through the real pipeline', () => {
    const pts: [number, number][] = [[0, 0], [3, 0], [3, 2], [0, 2]]
    const base = blankProject()
    const floorID = base.floors[0].id
    const walls: WallSegment[] = pts.map((q, i) => ({ ...newWall(q, pts[(i + 1) % 4]), floorID }))
    const project: Project = { ...base, walls }
    let now = 0
    const store = new ProjectStore(project, () => { now += 1000; return now })
    store.smart.setActive(true)
    const fake = new FakeTransport()
    store.smart.huepar.useTransport(fake)
    store.smart.huepar.schedule = () => {}
    store.smart.connectHuepar(); fake.onFound?.(meter); store.smart.selectHuepar(meter); fake.onLink?.(true)
    expect(store.smart.hueparState.status.state).toBe('connected')
    store.smart.anchor = 'start'
    store.smart.arm({ kind: 'wallLength', ids: [walls[0].id], points: [] })
    fake.deliver(single3771)
    const w = store.project.walls.find((x) => x.id === walls[0].id)!
    expect(Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1])).toBeCloseTo(3.771, 6)
    const m = store.project.measurements ?? []
    expect(m).toHaveLength(1)
    expect(m[0]).toMatchObject({ source: 'huepar', method: 'laser', rawText: '3771 mm' })
  })
})
