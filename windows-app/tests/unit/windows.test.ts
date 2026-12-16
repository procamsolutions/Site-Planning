// Windows in walls: kept from Apple files, saved the way the Apple app writes them, and removed
// with their wall or floor. (Drawing them on Windows comes with the floor-plan recognition port.)
import { describe, expect, it } from 'vitest'
import { ProjectStore } from '../../src/shared/editor/store'
import { decodeCamPlan, encodeCamPlan } from '../../src/shared/format/camplan'
import { recalibrateKeepingPixelPositions } from '../../src/shared/model/project'
import { scopedToFloor } from '../../src/shared/model/floors'
import { fixtureText, loadFixture } from './helpers'

describe('windows', () => {
  it('are read from an Apple file and written back unchanged', () => {
    const doc = loadFixture('apple-full.camplan')
    expect(doc.project.windows).toHaveLength(2)
    expect(doc.project.windows![1]).toMatchObject({ widthMeters: 1, sillHeightMeters: 1.1, heightMeters: 0.8 })
    const original = JSON.parse(fixtureText('apple-full.camplan'))
    const saved = JSON.parse(encodeCamPlan(doc))
    expect(saved.project.windows).toEqual(original.project.windows)
  })

  it('leave no key behind when there are none, as the Apple app writes it', () => {
    const doc = loadFixture('apple-basic.camplan')
    expect(doc.project.windows).toBeUndefined()
    expect('windows' in JSON.parse(encodeCamPlan(doc)).project).toBe(false)
    const emptied = { ...doc, project: { ...doc.project, windows: [] } }
    expect('windows' in JSON.parse(encodeCamPlan(emptied)).project).toBe(false)
    const reread = decodeCamPlan(encodeCamPlan(emptied))
    expect(reread.project.windows).toBeUndefined()
  })

  it('fill in missing fields with the Apple defaults', () => {
    const doc = loadFixture('apple-basic.camplan')
    const json = JSON.parse(encodeCamPlan(doc))
    json.project.windows = [{ wallID: doc.project.walls[0].id, centerOffsetMeters: 2 }]
    const window = decodeCamPlan(JSON.stringify(json)).project.windows![0]
    expect(window).toMatchObject({ widthMeters: 1.2, sillHeightMeters: 0.9, heightMeters: 1.2, centerOffsetMeters: 2 })
    expect(window.id).toMatch(/^[0-9A-F-]{36}$/)
  })

  it('go with their wall and their floor, and stay on their floor', () => {
    const doc = loadFixture('apple-full.camplan')
    const store = new ProjectStore(doc.project)
    const wallID = doc.project.windows![0].wallID
    const floorID = doc.project.walls.find((w) => w.id === wallID)!.floorID!
    expect(scopedToFloor(store.project, floorID).windows).toHaveLength(2)
    store.select({ kind: 'wall', id: wallID })
    store.deleteSelection()
    expect(store.project.windows!.map((w) => w.wallID)).not.toContain(wallID)
    store.deleteFloor(floorID)
    expect(store.project.windows).toHaveLength(0)
  })

  it('and doors stay over the same plan pixels when the scale changes', () => {
    const doc = loadFixture('apple-full.camplan')
    const p = structuredClone(doc.project)
    const before = { door: p.doors[0].centerOffsetMeters, window: p.windows![0].centerOffsetMeters, width: p.windows![0].widthMeters }
    const factor = p.pixelsPerMeter / 40
    recalibrateKeepingPixelPositions(p, 400, 10)
    expect(p.doors[0].centerOffsetMeters).toBeCloseTo(before.door * factor)
    expect(p.windows![0].centerOffsetMeters).toBeCloseTo(before.window * factor)
    expect(p.windows![0].widthMeters).toBeCloseTo(before.width * factor)
    expect(p.windows![0].sillHeightMeters).toBe(0.9)
  })
})
