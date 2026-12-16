// The Add Window choice of the Add Door tool, following ProjectStore.addWindow on the Mac.
import { describe, expect, it } from 'vitest'
import { ProjectStore } from '../../src/shared/editor/store'
import { newWall } from '../../src/shared/model/defaults'
import { windowGeometry, wallPieces } from '../../src/shared/geometry/door'
import type { WallWindow } from '../../src/shared/model/types'
import { blankProject } from './smart-helpers'

function storeWithWall(length = 6, height = 2.7) {
  const base = blankProject()
  const wall = { ...newWall([0, 0], [length, 0]), floorID: base.floors[0].id, heightMeters: height }
  const store = new ProjectStore({ ...base, walls: [wall] })
  store.importFloorPlan('aGVsbG8=', { width: 800, height: 600 })   // items can only be placed over a background
  return { store, wall }
}

describe('placing a window', () => {
  it('puts a default window on the clicked wall, selected, as one undo step', () => {
    const { store, wall } = storeWithWall()
    store.setTool('door')
    store.set({ placesWindow: true })
    store.handleCanvasClick([2.5, 0.05])
    expect(store.project.windows).toHaveLength(1)
    expect(store.project.windows![0]).toMatchObject({ wallID: wall.id, widthMeters: 1.2, sillHeightMeters: 0.9, heightMeters: 1.2 })
    expect(store.project.windows![0].centerOffsetMeters).toBeCloseTo(2.5, 1)
    expect(store.selection).toEqual({ kind: 'window', id: store.project.windows![0].id })
    expect(store.project.doors).toHaveLength(0)
    store.undo()
    expect(store.project.windows ?? []).toHaveLength(0)
  })

  it('keeps a window below the top of a low wall and inside a short one', () => {
    const { store } = storeWithWall(0.8, 1.5)
    expect(store.addWindow([0.4, 0], 0.2)).toBe(true)
    const w = store.project.windows![0]
    expect(w.widthMeters).toBeCloseTo(0.8)
    expect(w.sillHeightMeters + w.heightMeters).toBeLessThanOrEqual(1.5)
    expect(w.centerOffsetMeters).toBeCloseTo(0.4)
  })

  it('does nothing away from a wall, and the tool still places doors when Window is off', () => {
    const { store } = storeWithWall()
    expect(store.addWindow([3, 4], 0.2)).toBe(false)
    expect(store.project.windows).toBeUndefined()
    store.setTool('door')
    store.handleCanvasClick([3, 0.05])
    expect(store.project.doors).toHaveLength(1)
    expect(store.project.windows).toBeUndefined()
  })
})

describe('using a window', () => {
  function withWindow() {
    const ctx = storeWithWall()
    ctx.store.addWindow([3, 0], 0.2)
    return { ...ctx, win: ctx.store.project.windows![0] }
  }

  it('is found by a click on it, and dragged along its wall without leaving it', () => {
    const { store, win } = withWindow()
    expect(store.itemAt([3, 0.02], 0.3, 0.1)).toEqual({ kind: 'window', id: win.id })
    store.move({ kind: 'window', id: win.id }, [4.5, 2])
    expect(store.project.windows![0].centerOffsetMeters).toBeCloseTo(4.5)
    store.move({ kind: 'window', id: win.id }, [99, 0])
    expect(store.project.windows![0].centerOffsetMeters).toBeCloseTo(6 - 0.6)
    store.move({ kind: 'window', id: win.id }, [-99, 0])
    expect(store.project.windows![0].centerOffsetMeters).toBeCloseTo(0.6)
  })

  it('can be edited, deleted, and goes with its wall', () => {
    const { store, win, wall } = withWindow()
    store.edit('windows', win.id, (w) => { w.sillHeightMeters = 1 })
    expect(store.project.windows![0].sillHeightMeters).toBe(1)
    store.select({ kind: 'window', id: win.id })
    store.deleteSelection()
    expect(store.project.windows).toHaveLength(0)
    store.addWindow([3, 0], 0.2)
    store.select({ kind: 'wall', id: wall.id })
    store.deleteSelection()
    expect(store.project.windows).toHaveLength(0)
  })

  it('leaves a gap in the wall and has plan geometry', () => {
    const { wall, win } = withWindow()
    const pieces = wallPieces(wall, [], [win])
    expect(pieces).toHaveLength(2)
    const g = windowGeometry(win as WallWindow, wall)!
    expect(g.width).toBeCloseTo(1.2)
    expect(pieces[0].end[0]).toBeCloseTo(g.jambStart[0])
    expect(pieces[1].start[0]).toBeCloseTo(g.jambEnd[0])
  })

  it('can be given an exact width and sill through Smart Measure', () => {
    const { store, win } = withWindow()
    store.smart.submit("4'", { kind: 'openingWidth', ids: [win.id], points: [] })
    expect(store.project.windows![0].widthMeters).toBeCloseTo(1.2192, 4)
    store.smart.submit("3'", { kind: 'sillHeight', ids: [win.id], points: [] })
    expect(store.project.windows![0].sillHeightMeters).toBeCloseTo(0.9144, 4)
  })
})
