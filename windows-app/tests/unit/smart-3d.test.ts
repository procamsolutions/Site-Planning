// A typed length can never leave the 2D plan and the 3D view disagreeing: what the 3D scene stands on
// the ground along a wall, plus its doors' openings, is exactly the wall's length in the model.
import { describe, expect, it } from 'vitest'
import type { BoxGeometry, Group, Mesh, Object3D } from 'three'
import { ProjectStore } from '../../src/shared/editor/store'
import { newConstraint } from '../../src/shared/geometry/smart/engine'
import { buildScene, TextureCache } from '../../src/renderer/blueprint/scene'
import { newWall } from '../../src/shared/model/defaults'
import { wallLength } from '../../src/shared/geometry/door'
import type { Project } from '../../src/shared/model/types'
import { blankProject } from './smart-helpers'

const FT = 0.3048

function groundCoverage(project: Project, wallID: string, floorID: string): number {
  const { scene } = buildScene({
    project, currentFloorID: floorID, selection: null, underlay: null,
    options: { underlayOpacity: 0 } as never,
  }, new TextureCache())
  let covered = 0
  scene.traverse((node: Object3D) => {
    const pick = (node as Group).userData?.pick as { kind: string; id: string } | undefined
    if (pick?.kind !== 'wall' || pick.id !== wallID) return
    for (const child of node.children) {
      const mesh = child as Mesh
      const box = mesh.geometry as BoxGeometry | undefined
      if (!box || box.type !== 'BoxGeometry') continue
      const { width, height } = box.parameters
      // Blocks standing on the floor; trims (thin) and headers (off the floor) do not count.
      if (height > 0.1 && Math.abs(mesh.position.y - height / 2) < 1e-3) covered += width
    }
  })
  const wall = project.walls.find((w) => w.id === wallID)!
  for (const door of project.doors) if (door.wallID === wallID) covered += Math.min(door.widthMeters, wallLength(wall))
  return covered
}

describe('2D and 3D agree after typed lengths', () => {
  it('every wall is the same length in the model and in the 3D scene, openings included', () => {
    const base = blankProject()
    const floorID = base.floors[0].id
    const pts: [number, number][] = [[0, 0], [10 * FT, 0], [10 * FT, 8 * FT], [0, 8 * FT]]
    const walls = pts.map((p, i) => ({ ...newWall(p, pts[(i + 1) % 4]), floorID }))
    const store = new ProjectStore({
      ...base, walls, constraints: [newConstraint('rectangle', { wallIDs: walls.map((w) => w.id), locked: true, floorID })],
    })
    store.importFloorPlan('aGVsbG8=', { width: 800, height: 600 })
    store.addDoor([1.2, 0], 0.2)
    store.addWindow([10 * FT, 1], 0.2)
    store.smart.anchor = 'start'
    store.smart.submit("14'", { kind: 'wallLength', ids: [walls[0].id], points: [] })
    store.smart.submit(`11' 3 1/2"`, { kind: 'wallLength', ids: [walls[1].id], points: [] })
    expect(wallLength(store.project.walls[0])).toBeCloseTo(14 * FT, 6)
    for (const wall of store.project.walls) {
      expect(groundCoverage(store.project, wall.id, floorID)).toBeCloseTo(wallLength(wall), 3)
    }
  })
})
