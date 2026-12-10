// The satellite view: which part of the world is on screen, and which imagery tiles cover it.
// Positions are MapKit map points (see mercator.ts), so a plan lines up as on the Mac.
import type { GeoCoordinate, MapRegion, Point } from '../model/types'
import { coordinate, mapPoint, metersPerMapPoint, WORLD_SIZE } from './mercator'
import type { Rect } from './bounds'
import type { Size } from './viewport'

/** `scale` is screen pixels per map point. */
export interface MapCamera { center: Point; scale: number }

const MAX_LEVEL = 19
const SCALE_RANGE = [512 / WORLD_SIZE, 16] as const
const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)

export const mapToView = (camera: MapCamera, size: Size, p: Point): Point =>
  [size.width / 2 + (p[0] - camera.center[0]) * camera.scale, size.height / 2 + (p[1] - camera.center[1]) * camera.scale]
export const viewToMap = (camera: MapCamera, size: Size, v: Point): Point =>
  [camera.center[0] + (v[0] - size.width / 2) / camera.scale, camera.center[1] + (v[1] - size.height / 2) / camera.scale]

/** Plan meters (+x east, +y south of `origin`) to the screen and back. */
export function planProjection(camera: MapCamera, size: Size, origin: GeoCoordinate) {
  const o = mapPoint(origin), k = metersPerMapPoint(origin.latitude)
  return {
    toView: (m: Point): Point => mapToView(camera, size, [o[0] + m[0] / k, o[1] + m[1] / k]),
    toMeters: (v: Point): Point => {
      const p = viewToMap(camera, size, v)
      return [(p[0] - o[0]) * k, (p[1] - o[1]) * k]
    },
  }
}

export const panMap = (camera: MapCamera, dx: number, dy: number): MapCamera =>
  ({ ...camera, center: [camera.center[0] - dx / camera.scale, clamp(camera.center[1] - dy / camera.scale, 0, WORLD_SIZE)] })

export function zoomMap(camera: MapCamera, size: Size, factor: number, anchor: Point): MapCamera {
  if (!(Number.isFinite(factor) && factor > 0)) return camera
  const scale = clamp(camera.scale * factor, SCALE_RANGE[0], SCALE_RANGE[1])
  const held = viewToMap(camera, size, anchor)
  return { scale, center: [held[0] - (anchor[0] - size.width / 2) / scale, held[1] - (anchor[1] - size.height / 2) / scale] }
}

/** A camera showing about `meters` across, centred on a coordinate. */
export function cameraAt(c: GeoCoordinate, meters: number, size: Size): MapCamera {
  const points = meters / metersPerMapPoint(c.latitude)
  return { center: mapPoint(c), scale: clamp(Math.min(size.width, size.height) / points, SCALE_RANGE[0], SCALE_RANGE[1]) }
}

/** Fits a saved region inside the view, as `MKMapView.setRegion` does. */
export function cameraForRegion(region: MapRegion, size: Size): MapCamera {
  const { centerLatitude: latitude, centerLongitude: longitude } = region
  const width = (region.longitudeDelta / 360) * WORLD_SIZE
  const height = Math.abs(mapPoint({ latitude: latitude - region.latitudeDelta / 2, longitude })[1]
    - mapPoint({ latitude: latitude + region.latitudeDelta / 2, longitude })[1])
  const scale = Math.min(width > 0 ? size.width / width : Infinity, height > 0 ? size.height / height : Infinity)
  return { center: mapPoint({ latitude, longitude }), scale: clamp(Number.isFinite(scale) ? scale : 1, SCALE_RANGE[0], SCALE_RANGE[1]) }
}

export function regionFor(camera: MapCamera, size: Size): MapRegion {
  const northWest = coordinate(viewToMap(camera, size, [0, 0]))
  const southEast = coordinate(viewToMap(camera, size, [size.width, size.height]))
  const center = coordinate(camera.center)
  return {
    centerLatitude: center.latitude, centerLongitude: center.longitude,
    latitudeDelta: northWest.latitude - southEast.latitude, longitudeDelta: southEast.longitude - northWest.longitude,
  }
}

export interface Tile { z: number; x: number; y: number; left: number; top: number; size: number }
export interface TileGrid { tileSize: number; minLevel: number; maxLevel: number }
const DEFAULT_GRID: TileGrid = { tileSize: 512, minLevel: 0, maxLevel: MAX_LEVEL }

/** Where a tile falls on screen. */
export function placeTile(camera: MapCamera, size: Size, z: number, x: number, y: number): Tile {
  const span = WORLD_SIZE / 2 ** z
  const [left, top] = mapToView(camera, size, [x * span, y * span])
  return { z, x, y, left, top, size: span * camera.scale }
}

/** Tiles covering the view, at the level whose pixels are closest to `density` per screen pixel. */
export function tilesFor(camera: MapCamera, size: Size, density = 1, grid: TileGrid = DEFAULT_GRID): Tile[] {
  const wanted = Math.round(Math.log2((camera.scale * density * WORLD_SIZE) / grid.tileSize))
  if (wanted < grid.minLevel) return []
  const z = clamp(wanted, 0, grid.maxLevel)
  const span = WORLD_SIZE / 2 ** z
  const from = viewToMap(camera, size, [0, 0]), to = viewToMap(camera, size, [size.width, size.height])
  const index = (v: number) => clamp(Math.floor(v / span), 0, 2 ** z - 1)
  const tiles: Tile[] = []
  for (let y = index(from[1]); y <= index(to[1]); y++) {
    for (let x = index(from[0]); x <= index(to[0]); x++) tiles.push(placeTile(camera, size, z, x, y))
  }
  return tiles
}

/** The camera that draws `rect` (plan meters) across `size`. */
export function cameraForPlanRect(origin: GeoCoordinate, rect: Rect, size: Size): MapCamera {
  const o = mapPoint(origin), k = metersPerMapPoint(origin.latitude)
  return {
    center: [o[0] + (rect.x + rect.width / 2) / k, o[1] + (rect.y + rect.height / 2) / k],
    scale: (size.width * k) / rect.width,
  }
}

/** "40.7128, -74.0060", as copied from a map site. */
export function parseCoordinate(text: string): GeoCoordinate | null {
  const match = /^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text)
  if (!match) return null
  const latitude = Number(match[1]), longitude = Number(match[2])
  return Math.abs(latitude) <= 85 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null
}
