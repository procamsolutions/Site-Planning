// Rack patching helpers from Models/RecorderNode.swift.
import type { RackDevice, RackPort, UUID } from './types'
import { clampPortCount, emptyPort } from './defaults'

export const isPatched = (port: RackPort): boolean => !!port.patchPanelID && port.patchPanelPort !== undefined
export const isPortEmpty = (p: RackPort): boolean =>
  !p.connection && !p.cameraID && !isPatched(p) && !p.deviceAddress && !p.macAddress && !p.location
export const usedPortCount = (d: RackDevice): number => d.ports.filter((p) => !isPortEmpty(p)).length

/** Keeps existing ports' documentation and adds or drops ports at the end. Mutates. */
export function setPortCount(device: RackDevice, value: number): void {
  const count = clampPortCount(value)
  if (count < device.ports.length) device.ports.length = count
  else while (device.ports.length < count) device.ports.push(emptyPort())
}

/** The switch port patched to port `number` (1-based) of a patch panel. */
export function switchPortPatchedTo(devices: RackDevice[], panelID: UUID, number: number): { device: RackDevice; port: number } | undefined {
  for (const device of devices) {
    if (device.kind !== 'Network Switch') continue
    const index = device.ports.findIndex((p) => p.patchPanelID === panelID && p.patchPanelPort === number)
    if (index >= 0) return { device, port: index + 1 }
  }
  return undefined
}

export function unpatch(devices: RackDevice[], panelID: UUID, panelPort: number): void {
  for (const device of devices) {
    if (device.kind !== 'Network Switch') continue
    for (const port of device.ports) {
      if (port.patchPanelID === panelID && port.patchPanelPort === panelPort) {
        delete port.patchPanelID
        delete port.patchPanelPort
      }
    }
  }
}

/** Patches a switch port (1-based) to a panel port, first freeing that panel port. */
export function patch(devices: RackDevice[], switchID: UUID, switchPort: number, panelID: UUID, panelPort: number): void {
  unpatch(devices, panelID, panelPort)
  const port = devices.find((d) => d.id === switchID)?.ports[switchPort - 1]
  if (!port) return
  port.patchPanelID = panelID
  port.patchPanelPort = panelPort
}

export function patchLabel(devices: RackDevice[], port: RackPort): string | undefined {
  if (!port.patchPanelID || port.patchPanelPort === undefined) return undefined
  const panel = devices.find((d) => d.id === port.patchPanelID)
  return panel ? `${panel.name} · ${port.patchPanelPort}` : undefined
}
