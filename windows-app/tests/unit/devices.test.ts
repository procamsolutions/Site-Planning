// Office devices and display units, ported from the Apple app (Models/OfficeDevice.swift,
// Workspace/Units.swift and the device parts of ProjectStore.swift).
import { afterEach, describe, expect, it } from 'vitest'
import { ProjectStore } from '../../src/shared/editor/store'
import { decodeCamPlan, encodeCamPlan } from '../../src/shared/format/camplan'
import { emptyProject } from '../../src/shared/model/defaults'
import { DEVICE_KINDS, deviceKindTitle } from '../../src/shared/model/devices'
import {
  formatLength, formatSmall, fromDisplay, setUnitSystem, toDisplay, unitSystem,
} from '../../src/shared/model/units'
import { installationSchedule, deviceCSV, DEVICE_CSV_HEADER } from '../../src/shared/export/schedule'
import { reportPages } from '../../src/renderer/report/report'
import { buildDeviceModel, deviceMount, nearestWallFace } from '../../src/renderer/blueprint/devices'
import { newWall } from '../../src/shared/model/defaults'
import { fixtureText, loadFixture } from './helpers'

const editor = () => {
  const store = new ProjectStore(emptyProject())
  store.set({ floorPlanSize: { width: 800, height: 600 } })
  return store
}

describe('office devices', () => {
  it('are read from an Apple file and written back unchanged', () => {
    const doc = loadFixture('apple-full.camplan')
    expect(doc.project.devices.map((d) => d.name)).toEqual(['Time Clock', 'Front Desk Printer', 'Access Point 1'])
    const original = JSON.parse(fixtureText('apple-full.camplan'))
    const saved = JSON.parse(encodeCamPlan(doc))
    expect(saved.project.devices).toEqual(original.project.devices)
    expect(saved.project.photos[2].subject).toEqual({ device: { _0: doc.project.devices[1].id } })
    expect(saved.project.cableRuns.at(-1).deviceID).toBe(doc.project.devices[1].id)
  })

  it('fill in missing fields with the Apple defaults, and an unknown kind is refused', () => {
    const doc = loadFixture('apple-basic.camplan')
    expect(doc.project.devices).toEqual([])
    const json = JSON.parse(encodeCamPlan(doc))
    json.project.devices = [{ kind: 'accessPoint', position: [1, 2] }]
    const device = decodeCamPlan(JSON.stringify(json)).project.devices[0]
    expect(device).toMatchObject({ name: 'Access Point', mountingHeightMeters: 2.7, ipAddress: '', jackLabel: '', logins: [] })
    expect(device.floorID).toBe(doc.project.floors[0].id)
    json.project.devices = [{ kind: 'fax', position: [1, 2] }]
    expect(() => decodeCamPlan(JSON.stringify(json))).toThrow(/devices\[0\]\.kind/)
  })

  it('are placed with the tool, numbered per kind, at the kind’s height', () => {
    const store = editor()
    store.setTool('device')
    store.set({ newDeviceKind: 'ipPhone' })
    store.handleCanvasClick([2, 2])
    store.handleCanvasClick([3, 2])
    store.set({ newDeviceKind: 'accessPoint' })
    store.handleCanvasClick([4, 2])
    expect(store.project.devices.map((d) => d.name)).toEqual(['IP Phone 1', 'IP Phone 2', 'Access Point 1'])
    expect(store.project.devices[2].mountingHeightMeters).toBe(2.7)
    expect(store.selection).toEqual({ kind: 'device', id: store.project.devices[2].id })
    expect(store.itemAt([4.1, 2], 0.5, 0.2)).toEqual({ kind: 'device', id: store.project.devices[2].id })
  })

  it('are wired with Route Cable in either direction, and moving one keeps its cable attached', () => {
    const store = editor()
    store.setTool('recorder')
    store.handleCanvasClick([0, 0])
    store.setTool('device')
    store.handleCanvasClick([5, 0])
    const [recorder] = store.project.recorders, [device] = store.project.devices
    store.setTool('cable')
    store.handleItemClick({ kind: 'device', id: device.id })
    store.handleCanvasClick([5, 3])
    store.handleItemClick({ kind: 'recorder', id: recorder.id })
    const run = store.project.cableRuns[0]
    expect(run).toMatchObject({ recorderID: recorder.id, deviceID: device.id, verticalRunMeters: 0.75 })
    expect(run.cameraID).toBeUndefined()
    expect(run.waypoints).toEqual([[0, 0], [5, 3], [5, 0]])
    // Routing it again replaces the old route.
    store.handleItemClick({ kind: 'recorder', id: recorder.id })
    store.handleItemClick({ kind: 'device', id: device.id })
    expect(store.project.cableRuns).toHaveLength(1)
    store.setTool('select')
    store.move({ kind: 'device', id: device.id }, [6, 1])
    expect(store.project.cableRuns[0].waypoints.at(-1)).toEqual([6, 1])
  })

  it('take their cables, photo links and rack links with them when deleted', () => {
    const doc = loadFixture('apple-full.camplan')
    const store = new ProjectStore(doc.project)
    const printer = store.project.devices.find((d) => d.name === 'Front Desk Printer')!
    store.select({ kind: 'device', id: printer.id })
    store.deleteSelection()
    expect(store.project.devices.some((d) => d.id === printer.id)).toBe(false)
    expect(store.project.cableRuns.some((r) => r.deviceID === printer.id)).toBe(false)
    expect(store.project.photos.find((p) => p.caption === 'Printer label')!.subject).toBeUndefined()
    const port = store.project.recorders[0].rackDevices[1].ports[4]
    expect(port.deviceID).toBeUndefined()
    expect(port.connection).toBe('Front Desk Printer') // typed details stay
    store.undo()
    expect(store.project.devices.some((d) => d.id === printer.id)).toBe(true)
  })

  it('go with their floor', () => {
    const store = new ProjectStore(loadFixture('apple-full.camplan').project)
    const upstairs = store.project.floors.find((f) => f.level === 1)!
    expect(store.otherFloorsDevices.devices.map((d) => d.name)).toEqual(['Access Point 1'])
    store.deleteFloor(upstairs.id)
    expect(store.project.devices.map((d) => d.name)).toEqual(['Time Clock', 'Front Desk Printer'])
  })

  it('link new photos and show in photo summaries', () => {
    const store = new ProjectStore(loadFixture('apple-full.camplan').project)
    const printer = store.project.devices[1]
    store.select({ kind: 'device', id: printer.id })
    expect(store.selectedPhotoSubject).toEqual({ device: { _0: printer.id } })
    const photo = store.project.photos.find((p) => p.caption === 'Printer label')!
    expect(store.photoSummary(photo)).toBe('Front Desk Printer')
    store.select(null)
    store.reveal(photo.subject!)
    expect(store.selection).toEqual({ kind: 'device', id: printer.id })
  })

  it('are listed in the schedule by type, then name, with a CSV that guards formulas', () => {
    const schedule = installationSchedule(loadFixture('apple-full.camplan').project)
    expect(schedule.devices.map((d) => [d.type, d.name])).toEqual([
      ['Printer', 'Front Desk Printer'], ['Wireless Access Point', 'Access Point 1'], ['Time Clock', 'Time Clock'],
    ])
    expect(schedule.devices[0]).toMatchObject({ recorderName: 'NVR 1', floor: 'Ground Floor', jack: 'D-104' })
    expect(schedule.cables.at(-1)!.to).toBe('Front Desk Printer')
    const csv = deviceCSV(schedule)
    expect(csv.split('\r\n')[0]).toBe('﻿' + DEVICE_CSV_HEADER.join(','))
    expect(csv).toContain(",'=1+1,")
    expect(reportPages(schedule).map((p) => p.section)).toContain('Office Device Schedule')
    expect(reportPages(installationSchedule(loadFixture('apple-basic.camplan').project)).map((p) => p.section))
      .not.toContain('Office Device Schedule')
  })

  it('custom kinds show their own name', () => {
    expect(deviceKindTitle({ kind: 'other', customKindName: 'Time Clock' })).toBe('Time Clock')
    expect(deviceKindTitle({ kind: 'other', customKindName: '' })).toBe('Other')
    expect(Object.keys(DEVICE_KINDS)).toHaveLength(16)
  })
})

describe('3D office devices', () => {
  const wall = newWall([0, 0], [10, 0], { thicknessMeters: 0.2 })
  const base = loadFixture('apple-full.camplan').project.devices[1]

  it('hang wall devices on the nearest wall face, facing away from it', () => {
    const display = { ...base, kind: 'display' as const, position: [4, 0.5] as [number, number], mountingHeightMeters: 1.8 }
    expect(deviceMount(display)).toBe('wall')
    expect(nearestWallFace(display.position, [wall], 1.2)).toEqual({ face: [4, 0.1], normal: [0, 1] })
    const model = buildDeviceModel(display, [wall], false)
    expect(model.onWall).toBe(true)
    const rig = model.node.children[0]
    expect(rig.position.toArray()).toEqual([4, 0, 0.1])
    expect(rig.rotation.y).toBeCloseTo(0)
  })

  it('build a model for every kind, with the label above it', () => {
    for (const kind of Object.keys(DEVICE_KINDS) as (keyof typeof DEVICE_KINDS)[]) {
      const device = { ...base, kind, mountingHeightMeters: DEVICE_KINDS[kind].height }
      const model = buildDeviceModel(device, [wall], true)
      expect(model.node.children.length, kind).toBeGreaterThan(1)
      expect(model.labelAnchor[1], kind).toBeGreaterThan(device.mountingHeightMeters)
    }
    // A high speaker goes on the ceiling, a low one on the wall.
    expect(deviceMount({ ...base, kind: 'speaker', mountingHeightMeters: 2.7 })).toBe('ceiling')
    expect(deviceMount({ ...base, kind: 'speaker', mountingHeightMeters: 1.5 })).toBe('wall')
  })
})

describe('display units', () => {
  afterEach(() => setUnitSystem('feet'))

  it('default to feet; lengths show in ft and small sizes in inches, values stay in meters', () => {
    expect(unitSystem()).toBe('feet')
    expect(formatLength(3.048, 1, 'en-US')).toBe('10.0 ft')
    expect(formatSmall(0.0254, 'en-US')).toBe('1 in')
    expect(Math.abs(fromDisplay(10) - 3.048)).toBeLessThan(1e-12)
    expect(toDisplay(fromDisplay(12.5))).toBeCloseTo(12.5, 12)
    expect(new ProjectStore(emptyProject()).referenceUnit).toBe('ft')
  })

  it('meters show and read values unchanged', () => {
    setUnitSystem('meters')
    expect(formatLength(3.048, 1, 'en-US')).toBe('3.0 m')
    expect(formatSmall(0.03, 'en-US')).toBe('0.03 m')
    expect(fromDisplay(10)).toBe(10)
    expect(new ProjectStore(emptyProject()).referenceUnit).toBe('m')
  })
})

describe('3D door heights', () => {
  it('use the door’s own height up to the wall’s set height, on fences and doorways too', async () => {
    const { buildScene, TextureCache } = await import('../../src/renderer/blueprint/scene')
    const { DEFAULT_BLUEPRINT_OPTIONS } = await import('../../src/shared/geometry/blueprint')
    const { Box3 } = await import('three')
    const project = emptyProject()
    const floorID = project.floors[0].id
    const fence = newWall([0, 0], [6, 0], { kind: 'Low Fence', heightMeters: 1.8, floorID })
    const doorway = newWall([0, 4], [6, 4], { kind: 'Doorway', heightMeters: 2.8, floorID })
    project.walls = [fence, doorway]
    const door = (id: string, wallID: string) => ({
      id, wallID, kind: 'Door' as const, widthMeters: 0.9, centerOffsetMeters: 3, hingeAtStart: true, opensLeft: true,
      heightMeters: 2.4,
    })
    project.doors = [door('D1', fence.id), door('D2', doorway.id)]
    const { scene } = buildScene({
      project, currentFloorID: floorID, options: { ...DEFAULT_BLUEPRINT_OPTIONS, showLabels: false }, selection: null, underlay: null,
    }, new TextureCache())
    const heightOf = (id: string) => {
      let found: import('three').Object3D | undefined
      scene.traverse((o) => { if (o.userData.pick?.kind === 'door' && o.userData.pick.id === id) found = o })
      expect(found, id).toBeDefined()
      return new Box3().setFromObject(found!).max.y
    }
    // The fence is drawn at half its height (0.9 m), but the gate stands to the fence's set height.
    expect(heightOf('D1')).toBeCloseTo(1.78, 2)
    // A door on a doorway stands in it at its own height.
    expect(heightOf('D2')).toBeCloseTo(2.38, 2)
  })
})
