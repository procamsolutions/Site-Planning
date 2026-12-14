// The satellite view: camera, tiles, lock and origin.
import { describe, expect, it } from 'vitest'
import {
  cameraAt, cameraForPlanRect, cameraForRegion, panMap, parseCoordinate, planProjection, regionFor, tilesFor, viewToMap, zoomMap,
} from '../../src/shared/geometry/mapview'
import { coordinate, mapPoint, planToCoordinate, WORLD_SIZE } from '../../src/shared/geometry/mercator'
import { ProjectStore } from '../../src/shared/editor/store'
import { emptyProject } from '../../src/shared/model/defaults'

const place = { latitude: 40.6892, longitude: -74.0445 }
const size = { width: 1000, height: 600 }

describe('satellite view', () => {
  it('saves a region and returns to the same view', () => {
    const camera = cameraAt(place, 250, size)
    const restored = cameraForRegion(regionFor(camera, size), size)
    expect(restored.center[0]).toBeCloseTo(camera.center[0], 4)
    expect(restored.center[1]).toBeCloseTo(camera.center[1], 4)
    expect(restored.scale / camera.scale).toBeCloseTo(1, 3)
  })

  it('places plan meters where the Mac does, and reads them back', () => {
    const camera = cameraAt(place, 250, size)
    const { toView, toMeters } = planProjection(camera, size, place)
    const at = toView([30, -20])
    const expected = planToCoordinate(place, [30, -20])
    const actual = coordinate(viewToMap(camera, size, at))
    expect(actual.latitude).toBeCloseTo(expected.latitude, 9)
    expect(actual.longitude).toBeCloseTo(expected.longitude, 9)
    expect(toMeters(at)[0]).toBeCloseTo(30, 6)
    expect(toMeters(at)[1]).toBeCloseTo(-20, 6)
  })

  it('zooms about the pointer and pans by screen pixels', () => {
    const camera = cameraAt(place, 250, size)
    const anchor: [number, number] = [100, 500]
    const held = viewToMap(camera, size, anchor)
    const zoomed = zoomMap(camera, size, 2, anchor)
    expect(viewToMap(zoomed, size, anchor)[0]).toBeCloseTo(held[0], 6)
    expect(viewToMap(zoomed, size, anchor)[1]).toBeCloseTo(held[1], 6)
    expect(panMap(camera, camera.scale * 5, 0).center[0]).toBeCloseTo(camera.center[0] - 5, 6)
  })

  it('asks for a few tiles that cover the view', () => {
    const camera = cameraAt(place, 250, size)
    const tiles = tilesFor(camera, size)
    expect(tiles.length).toBeGreaterThan(0)
    expect(tiles.length).toBeLessThanOrEqual(12)
    expect(Math.min(...tiles.map((t) => t.left))).toBeLessThanOrEqual(0)
    expect(Math.min(...tiles.map((t) => t.top))).toBeLessThanOrEqual(0)
    expect(Math.max(...tiles.map((t) => t.left + t.size))).toBeGreaterThanOrEqual(size.width)
    const span = WORLD_SIZE / 2 ** tiles[0].z
    expect(tiles.some((t) => t.x === Math.floor(mapPoint(place)[0] / span))).toBe(true)
  })

  it('frames a plan area for the report', () => {
    const camera = cameraForPlanRect(place, { x: -20, y: -10, width: 40, height: 20 }, { width: 800, height: 400 })
    const { toMeters } = planProjection(camera, { width: 800, height: 400 }, place)
    expect(toMeters([0, 0])[0]).toBeCloseTo(-20, 6)
    expect(toMeters([800, 400])[1]).toBeCloseTo(10, 6)
  })

  it('reads pasted coordinates and refuses other text', () => {
    expect(parseCoordinate(' 40.6892, -74.0445 ')).toEqual(place)
    expect(parseCoordinate('10 Main Street')).toBeNull()
    expect(parseCoordinate('91, 0')).toBeNull()
  })
})

describe('locking the map', () => {
  const mapStore = () => {
    const store = new ProjectStore({ ...emptyProject(), canvasMode: 'map' })
    store.set({ mapCamera: cameraAt(place, 250, size), mapViewSize: size })
    return store
  }

  it('allows placing with the map unlocked, anchoring the plan at the view centre on first use', () => {
    const store = mapStore()
    expect(store.canPlaceItems).toBe(true)
    expect(store.project.mapOrigin).toBeUndefined()
    store.setTool('recorder')
    store.handleCanvasClick([0, 0])
    expect(store.isMapLocked).toBe(false)
    expect(store.project.recorders.length).toBe(1)
    expect(store.project.mapOrigin!.latitude).toBeCloseTo(place.latitude, 6)
    store.lockMap()
    expect(store.canPlaceItems).toBe(true)
    expect(store.project.mapRegion!.latitudeDelta).toBeGreaterThan(0)
    store.unlockMap()
    expect(store.canPlaceItems).toBe(true)
  })

  it('picking an editing tool leaves the map unlocked; locking keeps an existing origin', () => {
    const store = mapStore()
    store.update((p) => { p.mapOrigin = { latitude: 40.7, longitude: -74 } })
    store.setTool('camera')
    expect(store.isMapLocked).toBe(false)
    store.lockMap()
    expect(store.project.mapOrigin).toEqual({ latitude: 40.7, longitude: -74 })
    store.reanchorMapOrigin() // Not while locked.
    expect(store.project.mapOrigin).toEqual({ latitude: 40.7, longitude: -74 })
    store.unlockMap()
    store.reanchorMapOrigin()
    expect(store.project.mapOrigin!.latitude).toBeCloseTo(place.latitude, 6)
    store.setCanvasMode('floorPlan')
    expect(store.project.canvasMode).toBe('floorPlan')
  })
})
