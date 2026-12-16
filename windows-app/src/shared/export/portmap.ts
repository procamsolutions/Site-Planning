// Port of the CSV side of Export/PortMapDocument.swift.
import { RACK_KINDS, type CameraNode, type OfficeDevice, type RackDevice, type RackDeviceKind } from '../model/types'
import { emptyPort, newRackDevice, PORT_COUNT_RANGE } from '../model/defaults'
import { csvDocument, parseCSV, spreadsheetSafe } from './csv'
import { patchLabel, switchPortPatchedTo } from '../model/rack'

export const PORT_MAP_CSV_HEADER = ['Device Type', 'Device Name', 'Model', 'PoE', 'Port', 'Connected To', 'Camera',
  'Patch Panel', 'Patch Port', 'IP Address', 'MAC Address', 'Location', 'Office Device']
/** Prefix of the PDF Subject that carries the port data, so either app can re-import it. */
export const PDF_DATA_PREFIX = 'SitePlanningPortMap:v1:'

export const IMPORT_ERRORS = {
  unreadable: 'The file couldn’t be read.',
  missingColumns: 'The CSV needs at least Device Type, Device Name and Port columns.',
  noDevices: 'No switches or patch panels were found in the file.',
  foreignPDF: 'This PDF wasn’t exported by Site Planning, so its port map can’t be read. Import the CSV instead.',
}

/** `forSpreadsheet` guards typed text against being run as a formula; the copy embedded in
 *  a PDF is only read by the apps, so it stays exactly as typed. */
export function portMapCSV(
  devices: RackDevice[], cameras: CameraNode[], forSpreadsheet = false, officeDevices: OfficeDevice[] = [],
): string {
  const safe = forSpreadsheet ? spreadsheetSafe : (value: string) => value
  const lines = [PORT_MAP_CSV_HEADER]
  for (const device of devices) {
    device.ports.forEach((port, i) => {
      const camera = port.cameraID ? cameras.find((c) => c.id === port.cameraID) : undefined
      const officeDevice = port.deviceID ? officeDevices.find((d) => d.id === port.deviceID) : undefined
      const panel = port.patchPanelID ? devices.find((d) => d.id === port.patchPanelID) : undefined
      lines.push([
        device.kind, safe(device.name), safe(device.model),
        device.kind === 'Network Switch' ? (device.isPoE ? 'Yes' : 'No') : '',
        String(i + 1), safe(port.connection), safe(camera?.name ?? ''),
        safe(panel?.name ?? ''), panel && port.patchPanelPort !== undefined ? String(port.patchPanelPort) : '',
        safe(port.deviceAddress), safe(port.macAddress), safe(port.location), safe(officeDevice?.name ?? ''),
      ])
    })
  }
  return csvDocument(lines)
}

/** Swift's `Int(string)`: an optional sign then digits only. */
const parseInteger = (s: string): number | undefined => (/^[+-]?\d+$/.test(s) ? Number(s) : undefined)

/** Cameras and office devices are linked by name; unknown names stay as text. */
export function devicesFromCSV(text: string, cameras: CameraNode[], officeDevices: OfficeDevice[] = []): RackDevice[] {
  const rows = parseCSV(text).filter((r) => !r.every((f) => !f))
  const header = rows[0]?.map((h) => h.trim().toLowerCase())
  if (!header) throw new Error(IMPORT_ERRORS.noDevices)
  const column = (name: string) => header.indexOf(name.toLowerCase())
  const [type, name, port] = ['Device Type', 'Device Name', 'Port'].map(column)
  if (type < 0 || name < 0 || port < 0) throw new Error(IMPORT_ERRORS.missingColumns)
  const [model, poe, connection, camera, patchPanel, patchPort, address, mac, location, officeDeviceColumn] = [
    'Model', 'PoE', 'Connected To', 'Camera', 'Patch Panel', 'Patch Port', 'IP Address', 'MAC Address', 'Location',
    'Office Device'].map(column)

  const devices: RackDevice[] = []
  const patches: { device: number; port: number; panel: string; panelPort: number }[] = []
  for (const row of rows.slice(1)) {
    // Drop the guard apostrophe added for spreadsheets.
    const value = (i: number) => (i >= 0 && i < row.length ? row[i].trim().replace(/^'(?=[=+\-@])/, '') : '')
    const kind: RackDeviceKind = value(type).toLowerCase().includes('patch') ? RACK_KINDS[1] : RACK_KINDS[0]
    const deviceName = value(name) || kind
    const number = parseInteger(value(port))
    if (number === undefined || number < 1 || number > PORT_COUNT_RANGE[1]) continue
    let index = devices.findIndex((d) => d.kind === kind && d.name === deviceName)
    if (index < 0) {
      const device = newRackDevice(kind, deviceName, 1)
      device.ports = []
      device.model = value(model)
      if (kind === 'Network Switch') device.isPoE = ['yes', 'true', '1', 'y'].includes(value(poe).toLowerCase())
      index = devices.push(device) - 1
    }
    const ports = devices[index].ports
    while (ports.length < number) ports.push(emptyPort())
    const cameraName = value(camera)
    const linked = cameraName ? cameras.find((c) => c.name === cameraName)?.id : undefined
    // A port links to one device; a camera link wins.
    const officeName = value(officeDeviceColumn)
    const linkedDevice = !linked && officeName ? officeDevices.find((d) => d.name === officeName)?.id : undefined
    ports[number - 1] = {
      connection: value(connection), ...(linked ? { cameraID: linked } : {}), ...(linkedDevice ? { deviceID: linkedDevice } : {}),
      deviceAddress: value(address), macAddress: value(mac), location: value(location),
    }
    const panelPort = parseInteger(value(patchPort))
    if (kind === 'Network Switch' && value(patchPanel) && panelPort !== undefined && panelPort >= 1) {
      patches.push({ device: index, port: number - 1, panel: value(patchPanel), panelPort })
    }
  }
  for (const p of patches) {
    const panel = devices.find((d) => d.kind === 'Patch Panel' && d.name === p.panel)
    if (!panel) continue
    devices[p.device].ports[p.port].patchPanelID = panel.id
    devices[p.device].ports[p.port].patchPanelPort = p.panelPort
  }
  if (!devices.length) throw new Error(IMPORT_ERRORS.noDevices)
  return devices
}

/** Imported devices replace existing ones with the same type and name; the rest are added. */
export function mergeDevices(imported: RackDevice[], existing: RackDevice[]): RackDevice[] {
  const result = structuredClone(existing)
  const renamed = new Map<string, string>()
  for (const source of imported) {
    const device = structuredClone(source)
    const index = result.findIndex((d) => d.kind === device.kind && d.name === device.name)
    if (index >= 0) {
      renamed.set(device.id, result[index].id)
      device.id = result[index].id
      result[index] = { ...result[index], ...device } // keeps fields this version doesn't know
    } else result.push(device)
  }
  for (const device of result) for (const port of device.ports) {
    const to = port.patchPanelID && renamed.get(port.patchPanelID)
    if (to) port.patchPanelID = to
  }
  return result
}


/** The CSV carried in the Subject of a port-map PDF, from either app. */
export function csvFromPDFSubject(subject: string | undefined): string {
  if (!subject?.startsWith(PDF_DATA_PREFIX)) throw new Error(IMPORT_ERRORS.foreignPDF)
  try {
    const binary = atob(subject.slice(PDF_DATA_PREFIX.length))
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))
  } catch {
    throw new Error(IMPORT_ERRORS.foreignPDF)
  }
}

const escapeHTML = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
const LINES_PER_PAGE = 34
const COLUMNS: Record<RackDeviceKind, [string, number][]> = {
  'Network Switch': [['Port', 36], ['Patch Panel Port', 170], ['Note', 310]],
  'Patch Panel': [['Port', 30], ['Device', 130], ['Switch Port', 80], ['IP Address', 80], ['MAC Address', 98], ['Location', 98]],
}

/** A printable US Letter port map, one table per device, laid out as the Mac draws it. */
export function portMapHTML(
  devices: RackDevice[], recorderName: string, projectName: string, cameras: CameraNode[], officeDevices: OfficeDevice[] = [],
): string {
  const row = (kind: RackDeviceKind, cells: string[], style: string) =>
    `<div class="${style}">${COLUMNS[kind].map(([, width], i) => `<span style="width:${width}pt">${escapeHTML(cells[i] ?? '')}</span>`).join('')}</div>`
  const lines: string[] = []
  for (const device of devices) {
    const detail = [device.kind, device.model, `${device.ports.length} ports`,
      device.kind === 'Network Switch' && device.isPoE ? 'PoE' : ''].filter(Boolean).join(' · ')
    lines.push(`<div class="device"><b>${escapeHTML(device.name)}</b><small>${escapeHTML(detail)}</small></div>`
      + row(device.kind, COLUMNS[device.kind].map(([title]) => title), 'row head'))
    device.ports.forEach((port, i) => {
      if (device.kind === 'Network Switch') {
        lines.push(row(device.kind, [String(i + 1), patchLabel(devices, port) ?? '—', port.connection], 'row'))
        return
      }
      const linkedName = cameras.find((c) => c.id === port.cameraID)?.name
        ?? officeDevices.find((d) => d.id === port.deviceID)?.name
      const feed = switchPortPatchedTo(devices, device.id, i + 1)
      lines.push(row(device.kind, [String(i + 1), port.connection || linkedName || '—',
        feed ? `${feed.device.name} · ${feed.port}` : '', port.deviceAddress, port.macAddress, port.location], 'row'))
    })
    lines.push('<div class="gap"></div>')
  }
  const title = `${recorderName} – Network Port Map`
  const count = Math.max(1, Math.ceil(lines.length / LINES_PER_PAGE))
  const pages = Array.from({ length: count }, (_, n) =>
    `<section><h1>${escapeHTML(title)}</h1><h2>${escapeHTML(projectName)}</h2>`
    + lines.slice(n * LINES_PER_PAGE, (n + 1) * LINES_PER_PAGE).join('')
    + `<footer>Page ${n + 1} of ${count}</footer></section>`).join('')
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHTML(title)}</title><style>
@page { size: 612pt 792pt; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: 'Segoe UI', -apple-system, Helvetica, Arial, sans-serif; color: #000; background: #fff; }
section { width: 612pt; height: 792pt; padding: 48pt; display: flex; flex-direction: column; overflow: hidden; break-after: page; }
section:last-child { break-after: auto; }
h1 { font-size: 16pt; } h2 { font-size: 10pt; font-weight: 400; color: #6b6b70; margin-bottom: 12pt; }
.device { height: 20pt; display: flex; align-items: flex-end; gap: 6pt; white-space: nowrap; flex: none; }
.device b { font-size: 12pt; } .device small { font-size: 10pt; color: #6b6b70; }
.row { display: flex; height: 16pt; flex: none; border-bottom: 0.5pt solid #d9d9d9; font-size: 10pt; line-height: 16pt; }
.row.head { background: #e6e6e6; font-weight: 600; border: 0; }
.row span { padding: 0 4pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.gap { height: 10pt; flex: none; }
footer { margin-top: auto; text-align: right; font-size: 9pt; color: #6b6b70; }
</style></head><body>${pages}</body></html>`
}
