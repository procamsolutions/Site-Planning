// Switches and patch panels in a recorder's rack (Inspector/RackEquipmentSection.swift).
import { useState } from 'react'
import type { ProjectStore } from '../../shared/editor/store'
import type { RackDevice, RackDeviceKind, RackPort, RecorderNode } from '../../shared/model/types'
import { newRackDevice, PORT_COUNT_RANGE } from '../../shared/model/defaults'
import { patch, patchLabel, setPortCount, switchPortPatchedTo, unpatch, usedPortCount } from '../../shared/model/rack'
import { cameraByID, deviceByID } from '../../shared/model/project'
import {
  csvFromPDFSubject, devicesFromCSV, IMPORT_ERRORS, mergeDevices, portMapCSV, portMapHTML,
} from '../../shared/export/portmap'
import { bytesFromBase64, pdfSubject } from '../floorplan'
import { Row, Section, Stepper, TextField } from './fields'

type EditRack = (recipe: (devices: RackDevice[]) => void) => void
interface Message { text: string; error?: boolean }

/** CSV text from a chosen file: a port-map CSV, or a PDF exported by either app. */
async function portMapText(data: string): Promise<string> {
  const bytes = bytesFromBase64(data)
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
    const subject = await pdfSubject(bytes).catch(() => { throw new Error(IMPORT_ERRORS.unreadable) })
    return csvFromPDFSubject(subject)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('latin1').decode(bytes)
  }
}

export function RackEquipment({ store, recorder }: { store: ProjectStore; recorder: RecorderNode }) {
  const [message, setMessage] = useState<Message | null>(null)
  const devices = recorder.rackDevices
  const name = recorder.name || 'Recorder'
  const edit: EditRack = (recipe) => store.edit('recorders', recorder.id, (r) => recipe(r.rackDevices))

  const add = (kind: RackDeviceKind, ports: number) => edit((list) => {
    const number = list.filter((d) => d.kind === kind).length + 1
    list.push(newRackDevice(kind, kind === 'Network Switch' ? `Switch ${number}` : `Patch Panel ${number}`, ports))
  })

  const report = (result: Awaited<ReturnType<typeof window.api.exportPortMapCSV>>) => {
    if (result.status === 'saved') setMessage({ text: `Saved ${result.name}` })
    else if (result.status === 'error') setMessage({ text: result.message, error: true })
  }
  const exportCSV = async () =>
    report(await window.api.exportPortMapCSV(portMapCSV(devices, store.project.cameras, true, store.project.devices), name))
  const exportPDF = async () => report(await window.api.exportPortMapPDF(
    portMapHTML(devices, name, store.project.name, store.project.cameras, store.project.devices), name,
    portMapCSV(devices, store.project.cameras, false, store.project.devices)))

  const importMap = async () => {
    const picked = await window.api.pickPortMap()
    if (!picked) return
    if ('error' in picked) return setMessage({ text: picked.error, error: true })
    try {
      const imported = devicesFromCSV(await portMapText(picked.data), store.project.cameras, store.project.devices)
      edit((list) => {
        // The draft can't be cloned, so merge against the saved copy and replace in place.
        const current = store.project.recorders.find((r) => r.id === recorder.id)!.rackDevices
        list.splice(0, list.length, ...mergeDevices(imported, current))
      })
      setMessage({ text: `Imported ${imported.length} ${imported.length === 1 ? 'device' : 'devices'} from ${picked.name}` })
    } catch (error) {
      setMessage({ text: (error as Error).message, error: true })
    }
  }

  return (
    <>
      <Section title="Network Equipment"
        footer="Document each port of the rack's switches and patch panels. Imported devices replace ones with the same name.">
        {!devices.length && <p className="hint">No switches or patch panels</p>}
        <div className="buttons">
          <button title="Add a network switch" onClick={() => add('Network Switch', 16)}>Add Switch</button>
          <button onClick={() => add('Patch Panel', 24)}>Add Patch Panel</button>
        </div>
        <div className="buttons">
          <button disabled={!devices.length} onClick={exportCSV}>Export CSV…</button>
          <button disabled={!devices.length} onClick={exportPDF}>Export PDF…</button>
          <button title="Import a port-map CSV, or a PDF exported by this app" onClick={importMap}>Import…</button>
        </div>
        {message && <p className={message.error ? 'bad' : 'hint'} role="status">{message.text}</p>}
      </Section>
      {devices.map((device) => <Device key={device.id} store={store} device={device} rack={devices} edit={edit} />)}
    </>
  )
}

function Device({ store, device, rack, edit }: { store: ProjectStore; device: RackDevice; rack: RackDevice[]; edit: EditRack }) {
  const change = (recipe: (d: RackDevice) => void) => edit((list) => {
    const found = list.find((d) => d.id === device.id)
    if (found) recipe(found)
  })
  const isSwitch = device.kind === 'Network Switch'
  return (
    <Section title={device.name || device.kind}>
      <TextField label="Name" value={device.name} onChange={(v) => change((d) => { d.name = v })} />
      <TextField label="Model" value={device.model} placeholder={isSwitch ? 'e.g. 16-port PoE+' : 'e.g. Cat6 24-port'}
        onChange={(v) => change((d) => { d.model = v })} />
      {isSwitch && (
        <Row label="PoE">
          <input aria-label="PoE" type="checkbox" checked={device.isPoE}
            onChange={(e) => change((d) => { d.isPoE = e.target.checked })} />
        </Row>
      )}
      <Row label="Ports">
        <Stepper label="Ports" value={device.ports.length} min={PORT_COUNT_RANGE[0]} max={PORT_COUNT_RANGE[1]}
          onChange={(v) => change((d) => setPortCount(d, v))} />
      </Row>
      <details open>
        <summary>Port Map · {usedPortCount(device)} of {device.ports.length} used</summary>
        {device.ports.map((port, index) => {
          const props = {
            number: index + 1, port, device, rack, edit,
            change: (recipe: (p: RackPort) => void) => change((d) => recipe(d.ports[index])),
          }
          return isSwitch ? <SwitchPort key={index} {...props} /> : <PanelPort key={index} store={store} {...props} />
        })}
      </details>
      <button className="destructive" onClick={() => edit((list) => {
        const at = list.findIndex((d) => d.id === device.id)
        if (at >= 0) list.splice(at, 1)
      })}>Remove {device.kind}</button>
    </Section>
  )
}

interface PortProps {
  number: number
  port: RackPort
  device: RackDevice
  rack: RackDevice[]
  edit: EditRack
  change: (recipe: (p: RackPort) => void) => void
}

const link = (id: string, number: number) => `${id}|${number}`
const parseLink = (value: string): [string, number] => {
  const [id, number] = value.split('|')
  return [id, Number(number)]
}

/** A switch port: the patch panel port it's patched to, and a note for anything else plugged in. */
function SwitchPort({ number, port, device, rack, edit, change }: PortProps) {
  const panels = rack.filter((d) => d.kind === 'Patch Panel')
  const current = port.patchPanelID && port.patchPanelPort !== undefined && patchLabel(rack, port)
    ? link(port.patchPanelID, port.patchPanelPort) : ''
  const title = (panel: RackDevice, panelPort: number) => {
    let text = `Port ${panelPort}`
    const connection = panel.ports[panelPort - 1]?.connection
    if (connection) text += ` · ${connection}`
    const feed = switchPortPatchedTo(rack, panel.id, panelPort)
    if (feed && !(feed.device.id === device.id && feed.port === number)) text += ` (in use: ${feed.device.name} ${feed.port})`
    return text
  }
  return (
    <div className="port">
      <b>{number}</b>
      <select aria-label={`Patch panel port for switch port ${number}`} value={current}
        onChange={(e) => {
          if (!e.target.value) return change((p) => { delete p.patchPanelID; delete p.patchPanelPort })
          const [panelID, panelPort] = parseLink(e.target.value)
          edit((list) => patch(list, device.id, number, panelID, panelPort))
        }}>
        <option value="">{panels.length ? 'Not patched' : 'Not patched (add a patch panel first)'}</option>
        {panels.map((panel) => (
          <optgroup key={panel.id} label={panel.name || panel.kind}>
            {panel.ports.map((_, i) => <option key={i} value={link(panel.id, i + 1)}>{title(panel, i + 1)}</option>)}
          </optgroup>
        ))}
      </select>
      <input aria-label={`Note for switch port ${number}`} type="text" value={port.connection} placeholder="Other device, e.g. Uplink"
        onChange={(e) => change((p) => { p.connection = e.target.value })} />
    </div>
  )
}

/** A patch panel port: the switch port feeding it, and the device it's wired to. */
function PanelPort({ store, number, port, device, rack, edit, change }: PortProps & { store: ProjectStore }) {
  const switches = rack.filter((d) => d.kind === 'Network Switch')
  // The camera or office device this port is linked to; a port links to one at a time.
  const camera = cameraByID(store.project, port.cameraID)
  const office = camera ? undefined : deviceByID(store.project, port.deviceID)
  const linked = camera
    ? { name: camera.name, ip: camera.ipAddress, mac: camera.macAddress, location: camera.coverageAreaLabel }
    : office && { name: office.name, ip: office.ipAddress, mac: office.macAddress, location: office.locationLabel }
  const feed = switchPortPatchedTo(rack, device.id, number)
  const title = (item: RackDevice, switchPort: number) => {
    const target = item.ports[switchPort - 1]
    const patched = target && patchLabel(rack, target)
    return patched ? `Port ${switchPort} (patched to ${patched})` : `Port ${switchPort}`
  }
  const field = (label: string, key: 'connection' | 'deviceAddress' | 'macAddress' | 'location', placeholder: string) => (
    <input aria-label={`${label} for panel port ${number}`} type="text" value={port[key]} placeholder={placeholder}
      spellCheck={false} onChange={(e) => change((p) => { p[key] = e.target.value })} />
  )
  return (
    <div className="port">
      <b>{number}</b>
      <select aria-label={`Switch port for panel port ${number}`} value={feed ? link(feed.device.id, feed.port) : ''}
        onChange={(e) => {
          if (!e.target.value) return edit((list) => unpatch(list, device.id, number))
          const [switchID, switchPort] = parseLink(e.target.value)
          edit((list) => patch(list, switchID, switchPort, device.id, number))
        }}>
        <option value="">{switches.length ? 'Switch port: not linked' : 'Not linked (add a switch first)'}</option>
        {switches.map((item) => (
          <optgroup key={item.id} label={item.name || item.kind}>
            {item.ports.map((_, i) => <option key={i} value={link(item.id, i + 1)}>{title(item, i + 1)}</option>)}
          </optgroup>
        ))}
      </select>
      <select aria-label={`Camera for panel port ${number}`} title="Link this port to a camera or office device and fill in its details"
        value={camera ? `camera:${camera.id}` : office ? `device:${office.id}` : ''}
        onChange={(e) => {
          const [kind, id] = e.target.value.split(':')
          const chosen = kind === 'camera' ? cameraByID(store.project, id) : undefined
          const chosenDevice = kind === 'device' ? deviceByID(store.project, id) : undefined
          change((p) => {
            delete p.cameraID
            delete p.deviceID
            const details = chosen
              ? { name: chosen.name, ip: chosen.ipAddress, mac: chosen.macAddress, location: chosen.coverageAreaLabel }
              : chosenDevice && { name: chosenDevice.name, ip: chosenDevice.ipAddress, mac: chosenDevice.macAddress, location: chosenDevice.locationLabel }
            if (chosen) p.cameraID = chosen.id
            if (chosenDevice) p.deviceID = chosenDevice.id
            if (!details) return
            // Fills in what's blank from the camera or device.
            p.connection ||= details.name
            p.deviceAddress ||= details.ip
            p.macAddress ||= details.mac
            p.location ||= details.location
          })
        }}>
        <option value="">Not linked</option>
        {!!store.project.cameras.length && (
          <optgroup label="Cameras">
            {store.project.cameras.map((c) => <option key={c.id} value={`camera:${c.id}`}>{c.name}</option>)}
          </optgroup>
        )}
        {!!store.project.devices.length && (
          <optgroup label="Office Devices">
            {store.project.devices.map((d) => <option key={d.id} value={`device:${d.id}`}>{d.name}</option>)}
          </optgroup>
        )}
      </select>
      {field('Device', 'connection', linked?.name || 'e.g. Lobby Dome')}
      {field('IP Address', 'deviceAddress', linked?.ip || 'e.g. 192.168.1.20')}
      {field('MAC Address', 'macAddress', linked?.mac || 'e.g. 00:11:22:33:44:55')}
      {field('Location', 'location', linked?.location || 'e.g. Warehouse, NE corner')}
    </div>
  )
}
