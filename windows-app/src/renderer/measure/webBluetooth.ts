// The real Bluetooth side of the Huepar provider, through Web Bluetooth in the Electron window.
// `requestDevice` must start from a click, so `startScan` makes the call synchronously. Electron has
// no chooser of its own: the main process reports the meters it sees (`onBluetoothDevices`), the
// panel lists them, and `connect` answers the pending request with the chosen one.
import { COMMAND_UUID, DATA_UUID, NAME_PREFIX, SERVICE_UUID, STATUS_UUID } from '../../shared/measure/huepar'
import type { HueparTransport } from '../../shared/geometry/smart/hueparProvider'

// Web Bluetooth is not in the DOM typings; only what is used here.
interface GattCharacteristic extends EventTarget {
  value?: DataView
  startNotifications(): Promise<unknown>
  writeValueWithoutResponse(value: BufferSource): Promise<void>
}
interface GattServer { connected: boolean; connect(): Promise<GattServer>; disconnect(): void; getPrimaryService(uuid: string): Promise<{ getCharacteristic(uuid: string): Promise<GattCharacteristic> }> }
interface BluetoothDeviceLike extends EventTarget { id: string; name?: string; gatt?: GattServer }
interface BluetoothLike { requestDevice(options: { filters: { namePrefix: string }[]; optionalServices: string[] }): Promise<BluetoothDeviceLike> }

export class WebBluetoothTransport implements HueparTransport {
  onState?: HueparTransport['onState']
  onFound?: HueparTransport['onFound']
  onLink?: HueparTransport['onLink']
  onFailure?: HueparTransport['onFailure']
  onBytes?: HueparTransport['onBytes']

  private picking?: Promise<BluetoothDeviceLike>
  private device?: BluetoothDeviceLike
  private command?: GattCharacteristic
  private stopListening?: () => void
  private generation = 0

  private get bluetooth(): BluetoothLike | undefined { return (navigator as unknown as { bluetooth?: BluetoothLike }).bluetooth }

  startScan() {
    const bluetooth = this.bluetooth
    if (!bluetooth) { this.onState?.('unsupported'); return }
    // A meter already connected in this window is offered again, so a new document can reuse it.
    if (this.device?.gatt?.connected) this.onFound?.({ id: this.device.id, name: this.device.name ?? NAME_PREFIX })
    this.stopListening?.()
    this.stopListening = window.api.onBluetoothDevices((list) => { for (const d of list) this.onFound?.({ id: d.id, name: d.name }) })
    this.onState?.('ready')
    const picking = bluetooth.requestDevice({ filters: [{ namePrefix: NAME_PREFIX }], optionalServices: [SERVICE_UUID] })
    this.picking = picking
    picking.catch((e: unknown) => this.pickFailed(e, picking))
  }

  stopScan() { this.stopListening?.(); this.stopListening = undefined }

  connect(id: string) {
    void this.open(id).catch((e: unknown) => this.onFailure?.(messageFor(e)))
  }

  disconnect() {
    this.generation++
    this.stopScan()
    if (this.picking) { window.api.selectBluetooth(''); this.picking = undefined }
    if (this.device?.gatt?.connected) this.device.gatt.disconnect()
    this.command = undefined
  }

  write(bytes: number[]) {
    void this.command?.writeValueWithoutResponse(new Uint8Array(bytes)).catch((e: unknown) => this.onFailure?.(messageFor(e)))
  }

  private async open(id: string) {
    const turn = ++this.generation
    let device = this.device
    if (!device || device.id !== id) {
      if (!this.picking) throw new Error('That meter is no longer in range. Scan again.')
      window.api.selectBluetooth(id)
      device = await this.picking
      this.picking = undefined
      this.device = device
      device.addEventListener('gattserverdisconnected', () => { this.command = undefined; this.onLink?.(false) })
    }
    if (turn !== this.generation) return
    const server = device.gatt
    if (!server) throw new Error('This device has no Bluetooth connection to use.')
    const connected = await server.connect()
    const service = await connected.getPrimaryService(SERVICE_UUID)
    const data = await service.getCharacteristic(DATA_UUID)
    this.command = await service.getCharacteristic(COMMAND_UUID)
    data.addEventListener('characteristicvaluechanged', (e) => this.deliver(e))
    await data.startNotifications()
    try { // errors are reported here; the meter works without it
      const status = await service.getCharacteristic(STATUS_UUID)
      status.addEventListener('characteristicvaluechanged', (e) => this.deliver(e))
      await status.startNotifications()
    } catch { /* optional */ }
    if (turn !== this.generation) return
    this.onLink?.(true)
  }

  private deliver(e: Event) {
    const value = (e.target as GattCharacteristic | null)?.value
    if (value) this.onBytes?.(Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)))
  }

  /** The request ended without a device. A request we cancelled ourselves (`disconnect`) is not an error. */
  private pickFailed(e: unknown, picking: Promise<BluetoothDeviceLike>) {
    if (this.picking !== picking) return
    this.picking = undefined
    if (/adapter/i.test((e as { message?: string })?.message ?? '')) { this.onState?.('unsupported'); return }
    this.onFailure?.(messageFor(e))
  }
}

function messageFor(e: unknown): string {
  const name = (e as { name?: string })?.name
  if (name === 'NetworkError') return 'Could not connect to the meter. Make sure it is on and no other app is connected to it.'
  if (name === 'NotFoundError') return 'No meter was found. Turn it on, keep it close, and try again.'
  if (name === 'SecurityError' || name === 'NotAllowedError') return 'Bluetooth is not allowed for this window.'
  return e instanceof Error && e.message ? e.message : 'Bluetooth could not be used.'
}

let shared: WebBluetoothTransport | undefined
/** One connection per window, whichever document is open. */
export function sharedHueparTransport(): WebBluetoothTransport {
  shared ??= new WebBluetoothTransport()
  return shared
}
