// Office devices (Models/OfficeDevice.swift): names, install heights and groups per kind.
import type { OfficeDevice, OfficeDeviceKind, Point } from './types'
import { isValidIPv4, newID } from './defaults'

interface KindInfo {
  title: string
  /** Default name prefix for new devices, e.g. "Printer 2". */
  shortName: string
  /** Typical install height, used for new devices and the cable's vertical rise. */
  height: number
}

export const DEVICE_KINDS: Record<OfficeDeviceKind, KindInfo> = {
  printer: { title: 'Printer', shortName: 'Printer', height: 0.75 },
  ipPhone: { title: 'IP Phone', shortName: 'IP Phone', height: 0.75 },
  workstation: { title: 'Workstation / PC', shortName: 'Workstation', height: 0.75 },
  accessPoint: { title: 'Wireless Access Point', shortName: 'Access Point', height: 2.7 },
  networkSwitch: { title: 'Network Switch', shortName: 'Network Switch', height: 1.0 },
  router: { title: 'Router / Firewall', shortName: 'Router', height: 1.0 },
  modem: { title: 'Modem', shortName: 'Modem', height: 1.0 },
  accessControl: { title: 'Access Control Reader', shortName: 'Door Reader', height: 1.2 },
  intercom: { title: 'Intercom', shortName: 'Intercom', height: 1.2 },
  display: { title: 'TV / Display', shortName: 'Display', height: 1.8 },
  speaker: { title: 'Speaker', shortName: 'Speaker', height: 2.7 },
  server: { title: 'Server', shortName: 'Server', height: 1.0 },
  ups: { title: 'UPS', shortName: 'UPS', height: 0.3 },
  kiosk: { title: 'Smart TV / Kiosk', shortName: 'Kiosk', height: 1.8 },
  posTerminal: { title: 'POS Terminal', shortName: 'POS Terminal', height: 0.75 },
  other: { title: 'Other', shortName: 'Device', height: 1.0 },
}

/** Groups for the picker, in the order they're listed. */
export const DEVICE_GROUPS: [string, OfficeDeviceKind[]][] = [
  ['Office', ['printer', 'ipPhone', 'workstation', 'accessPoint']],
  ['Network', ['networkSwitch', 'router', 'modem']],
  ['Security & AV', ['accessControl', 'intercom', 'display', 'speaker']],
  ['Other', ['server', 'ups', 'kiosk', 'posTerminal', 'other']],
]

export function newDevice(name: string, kind: OfficeDeviceKind, position: Point): OfficeDevice {
  return {
    id: newID(), name, kind, customKindName: '', locationLabel: '', position,
    mountingHeightMeters: DEVICE_KINDS[kind].height, ipAddress: '', macAddress: '', serialNumber: '',
    modelNumber: '', jackLabel: '', notes: '', logins: [],
  }
}

/** The kind's name, or the custom name for "Other". */
export const deviceKindTitle = (d: Pick<OfficeDevice, 'kind' | 'customKindName'>): string =>
  d.kind === 'other' && d.customKindName ? d.customKindName : DEVICE_KINDS[d.kind].title

export const isDeviceIPValid = (d: OfficeDevice): boolean => isValidIPv4(d.ipAddress)
