// Device logins, site photos and rack port maps.
import { describe, expect, it } from 'vitest'
import { produce } from 'immer'
import { PDFDocument } from 'pdf-lib'
import { readFileSync } from 'node:fs'
import { ProjectStore } from '../../src/shared/editor/store'
import { setLoginCount } from '../../src/shared/model/defaults'
import {
  csvFromPDFSubject, devicesFromCSV, IMPORT_ERRORS, mergeDevices, PDF_DATA_PREFIX, portMapCSV, portMapHTML,
} from '../../src/shared/export/portmap'
import type { DeviceLogin } from '../../src/shared/model/types'
import { fixturePath, loadFixture } from './helpers'

const full = () => loadFixture('apple-full.camplan').project

describe('device logins', () => {
  it('keeps existing logins and adds or drops at the end', () => {
    const logins: DeviceLogin[] = []
    setLoginCount(logins, 3)
    expect(logins.map((l) => l.role)).toEqual(['Admin', '', ''])
    logins[0].username = 'fixture-user'
    setLoginCount(logins, 1)
    expect(logins).toMatchObject([{ username: 'fixture-user' }])
    setLoginCount(logins, 500)
    expect(logins).toHaveLength(50)
    setLoginCount(logins, -1)
    expect(logins).toHaveLength(0)
  })
})

describe('site photos', () => {
  it('adds linked photos, pins them on the current floor, and reveals their device', () => {
    const store = new ProjectStore(full())
    const camera = store.project.cameras[0]
    const before = store.project.photos.length
    store.addPhotos(['/9j/AAAA', '/9j/BBBB'], { camera: { _0: camera.id } })
    const added = store.project.photos.slice(before)
    expect(added.map((p) => p.subject)).toEqual([{ camera: { _0: camera.id } }, { camera: { _0: camera.id } }])
    expect(added[0].addedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
    expect(store.selection).toEqual({ kind: 'photo', id: added[1].id })
    expect(store.photoSummary(added[1])).toBe(camera.name)

    store.beginPinning(added[1].id)
    store.pin(added[1].id, [2, 3])
    expect(store.project.photos.at(-1)).toMatchObject({ position: [2, 3], floorID: store.currentFloorID })
    store.unpin(added[1].id)
    expect(store.project.photos.at(-1)).not.toHaveProperty('position')

    store.reveal({ camera: { _0: camera.id } })
    expect(store.selection).toEqual({ kind: 'camera', id: camera.id })

    store.deleteSelection()
    expect(store.project.photos.at(-1)).not.toHaveProperty('subject')
  })
})

describe('rack port maps', () => {
  const devices = () => {
    const project = full()
    return { cameras: project.cameras, rack: project.recorders[0].rackDevices, office: project.devices }
  }

  it('guards spreadsheet formulas in the CSV file and restores the text on import', () => {
    const { cameras, rack } = devices()
    const typed = produce(rack, (list) => { list[0].ports[1].connection = '=HYPERLINK("x")' })
    const csv = portMapCSV(typed, cameras, true)
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
    expect(devicesFromCSV(csv, cameras)[0].ports[1].connection).toBe('=HYPERLINK("x")')
    expect(portMapCSV(typed, cameras)).not.toContain(`'=HYPERLINK`)
  })

  it('reads the data an Apple-exported PDF carries', async () => {
    const { cameras, rack, office } = devices()
    const pdf = await PDFDocument.load(readFileSync(fixturePath('apple-portmap.pdf')), { updateMetadata: false })
    const csv = csvFromPDFSubject(pdf.getSubject())
    expect(csv).toBe(portMapCSV(rack, cameras, false, office).slice(1)) // decoding drops the byte-order mark
    const imported = devicesFromCSV(csv, cameras, office)
    expect(imported.map((d) => d.name)).toEqual(rack.map((d) => d.name))
    // The office device link comes back by name.
    expect(imported[1].ports[4].deviceID).toBe(office.find((d) => d.name === 'Front Desk Printer')!.id)
  })

  it('refuses other PDFs', () => {
    for (const subject of [undefined, 'Quarterly report', `${PDF_DATA_PREFIX}%%%`]) {
      expect(() => csvFromPDFSubject(subject)).toThrow(IMPORT_ERRORS.foreignPDF)
    }
  })

  it('replaces same-named devices but keeps fields it does not know', () => {
    const { cameras, rack } = devices()
    const existing = produce(rack, (list) => { Object.assign(list[0], { futureField: { a: 1 } }) })
    const merged = mergeDevices(devicesFromCSV(portMapCSV(rack, cameras), cameras), existing)
    expect(merged).toHaveLength(rack.length)
    expect(merged[0]).toMatchObject({ id: rack[0].id, futureField: { a: 1 } })
    expect(merged[0].ports[0].patchPanelID).toBe(rack[1].id)
  })

  it('escapes typed text and paginates the printable page', () => {
    const { cameras, rack } = devices()
    const typed = produce(rack, (list) => {
      list[0].name = '<img src=x onerror=alert(1)>'
      while (list[0].ports.length < 40) list[0].ports.push({ connection: '', deviceAddress: '', macAddress: '', location: '' })
    })
    const html = portMapHTML(typed, 'NVR <1>', 'A & B', cameras)
    expect(html).not.toContain('<img')
    expect(html).toContain('A &#38; B')
    expect(html.match(/<section>/g)).toHaveLength(2)
    expect(html).toContain('Page 2 of 2')
  })
})
