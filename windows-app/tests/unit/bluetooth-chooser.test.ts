import { describe, expect, it } from 'vitest'
import { createBluetoothChooser } from '../../src/main/bluetooth'

const meter = { deviceId: 'A', deviceName: 'LDM-S120 faca' }
const other = { deviceId: 'B', deviceName: 'JBL Speaker' }

describe('Web Bluetooth chooser (main process)', () => {
  it('offers only devices named like a Huepar meter', () => {
    const shown: unknown[] = []
    const c = createBluetoothChooser((d) => shown.push(d))
    c.offer([meter, other, { deviceId: 'C', deviceName: '' }], () => {})
    expect(shown).toEqual([[{ id: 'A', name: 'LDM-S120 faca' }]])
  })

  it('answers the request with the window’s choice, once', () => {
    const answers: string[] = []
    const c = createBluetoothChooser(() => {})
    c.offer([meter], (id) => answers.push(id))
    expect(c.waiting).toBe(true)
    c.choose('A'); c.choose('A')
    expect(answers).toEqual(['A']); expect(c.waiting).toBe(false)
  })

  it('cancels when the window picks something that was never offered', () => {
    const answers: string[] = []
    const c = createBluetoothChooser(() => {})
    c.offer([meter, other], (id) => answers.push(id))
    c.choose('B')
    expect(answers).toEqual([''])
  })

  it('cancels on an empty or non-string choice and ignores a choice with no request', () => {
    const answers: string[] = []
    const c = createBluetoothChooser(() => {})
    c.choose('A') // nothing waiting
    c.offer([meter], (id) => answers.push(id)); c.choose('')
    c.offer([meter], (id) => answers.push(id)); c.choose({ id: 'A' })
    expect(answers).toEqual(['', ''])
  })

  it('answers the newest callback as the device list refreshes', () => {
    const first: string[] = [], second: string[] = []
    const c = createBluetoothChooser(() => {})
    c.offer([meter], (id) => first.push(id))
    c.offer([meter, { deviceId: 'D', deviceName: 'LDM-S120 beef' }], (id) => second.push(id))
    c.choose('D')
    expect(first).toEqual([]); expect(second).toEqual(['D'])
  })
})
