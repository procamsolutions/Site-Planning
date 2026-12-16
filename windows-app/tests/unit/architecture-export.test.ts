// The room schedule, the door and window schedule and the measurement report.
import { describe, expect, it } from 'vitest'
import { ProjectStore } from '../../src/shared/editor/store'
import { newWall } from '../../src/shared/model/defaults'
import { parseCSV } from '../../src/shared/export/csv'
import { dimensionStatus, measurementReportCSV, openingScheduleCSV, roomScheduleCSV } from '../../src/shared/export/architecture'
import { blankProject } from './smart-helpers'

const FT = 0.3048
function measuredRoom() {
  const base = blankProject()
  const floorID = base.floors[0].id
  const pts: [number, number][] = [[0, 0], [10 * FT, 0], [10 * FT, 8 * FT], [0, 8 * FT]]
  const walls = pts.map((p, i) => ({ ...newWall(p, pts[(i + 1) % 4]), floorID }))
  let now = 0
  const store = new ProjectStore({ ...base, walls }, () => (now += 1000))
  store.importFloorPlan('aGVsbG8=', { width: 800, height: 600 })
  store.addDoor([5 * FT, 0], 0.2)
  store.addWindow([10 * FT, 4 * FT], 0.2)
  store.smart.markVerified = true
  store.smart.submit("14'", { kind: 'wallLength', ids: [walls[0].id], points: [] })
  store.smart.markVerified = false
  store.smart.receive({ providerID: 'keyboard', rawText: '9\'', receivedAt: 5, method: 'unknown' })
  return { store, walls }
}
const table = (csv: string) => parseCSV(csv.replace('﻿', ''))

describe('architecture exports', () => {
  it('room schedule: area, perimeter, wall lengths with their status, and what is still missing', () => {
    const { store } = measuredRoom()
    const rows = table(roomScheduleCSV(store.project, 'feet'))
    expect(rows[0]).toEqual(['Floor', 'Room', 'Area', 'Perimeter', 'Ceiling Height', 'Walls', 'Walls Measured', 'Shape'])
    expect(rows).toHaveLength(2)
    const [, room] = rows
    expect(room[1]).toBe('Room 1')
    expect(room[2]).toMatch(/sq ft$/)
    expect(room[5]).toContain("14' 0\" (verified)")
    expect(room[6]).toBe('1 of 4')
    expect(room[7]).toMatch(/more measurement|Fully determined/)
  })

  it('door and window schedule lists each opening with its size, sill and position', () => {
    const { store } = measuredRoom()
    const rows = table(openingScheduleCSV(store.project, 'feet'))
    expect(rows[0]).toEqual(['Type', 'Floor', 'Wall', 'Width', 'Height', 'Sill Height', 'Center From Wall Start', 'Status'])
    expect(rows.map((r) => r[0]).slice(1).sort()).toEqual(['Door', 'Window'])
    const win = rows.find((r) => r[0] === 'Window')!
    expect(win[5]).not.toBe('')                       // a window has a sill, a door does not
    expect(rows.find((r) => r[0] === 'Door')![5]).toBe('')
    expect(win[2]).toMatch(/^Room 1 /)
  })

  it('measurement report keeps the raw text, the exact value, the status and the inbox', () => {
    const { store } = measuredRoom()
    const rows = table(measurementReportCSV(store.project, 'feet'))
    expect(rows[0][3]).toBe('Raw Text')
    const typed = rows.find((r) => r[3] === "14'")!
    expect(typed[4]).toBe("14' 0\"")
    expect(typed[5]).toBe('4.267200')
    expect(typed[9]).toBe('verified')
    expect(typed[2]).toMatch(/^Wall length, Room 1 /)
    expect(rows.find((r) => r[3] === "9'")![2]).toBe('Unassigned (inbox)')
    expect(measurementReportCSV(store.project, 'meters')).toContain('4.267 m')
  })

  it('a plan with nothing measured exports headers only, and statuses are derived', () => {
    const { store, walls } = measuredRoom()
    expect(table(measurementReportCSV(blankProject()))).toHaveLength(1)
    expect(dimensionStatus(store.project, 'wall', walls[0].id)).toBe('verified')
    expect(dimensionStatus(store.project, 'wall', walls[1].id)).toBe('estimated')
  })

  it('text typed by a person cannot become a spreadsheet formula', () => {
    const { store } = measuredRoom()
    store.update((p) => { p.floors[0].name = '=HYPERLINK("x")' })
    expect(roomScheduleCSV(store.project)).toContain("'=HYPERLINK")
  })
})
