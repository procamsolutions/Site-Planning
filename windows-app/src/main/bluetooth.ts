// Picks the laser meter for the window's Web Bluetooth request. Electron has no chooser of its own:
// it fires `select-bluetooth-device` with the devices in range, and the app must answer. Without a
// handler a window could reach any Bluetooth device nearby, so the main process always answers
// itself: only devices named like a Huepar meter are ever offered, and only the window's own
// choice (or a cancel) completes the request.
export interface ChooserDevice { deviceId: string; deviceName: string }
export interface OfferedMeter { id: string; name: string }

export const METER_NAME_PREFIX = 'LDM-S120'

export function createBluetoothChooser(send: (devices: OfferedMeter[]) => void) {
  let answer: ((deviceID: string) => void) | undefined
  let offered = new Set<string>()
  return {
    /** Called each time Electron reports the devices in range; the newest callback is the one answered. */
    offer(devices: ChooserDevice[], callback: (deviceID: string) => void) {
      const meters = devices.filter((d) => typeof d.deviceName === 'string' && d.deviceName.startsWith(METER_NAME_PREFIX))
      answer = callback
      offered = new Set(meters.map((d) => d.deviceId))
      send(meters.map((d) => ({ id: d.deviceId, name: d.deviceName })))
    },
    /** The window's choice. An empty or unknown id cancels, so a window can never pick a device we did not offer. */
    choose(deviceID: unknown) {
      const callback = answer
      if (!callback) return
      answer = undefined
      callback(typeof deviceID === 'string' && offered.has(deviceID) ? deviceID : '')
      offered = new Set()
    },
    get waiting() { return answer !== undefined },
  }
}
