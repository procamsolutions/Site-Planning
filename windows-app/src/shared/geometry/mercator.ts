// MapKit's map-point projection, used by the Apple app to place the meter grid on
// satellite imagery (see `CanvasProjection.map`). Checked against MapKit in tests.
import type { GeoCoordinate, Point } from '../model/types'

/** MKMapSize.world.width */
export const WORLD_SIZE = 268435456

export function mapPoint(c: GeoCoordinate): Point {
  const s = Math.sin((c.latitude * Math.PI) / 180)
  return [((c.longitude + 180) / 360) * WORLD_SIZE, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD_SIZE]
}

export function coordinate(p: Point): GeoCoordinate {
  const n = Math.PI * (1 - (2 * p[1]) / WORLD_SIZE)
  return { latitude: (Math.atan(Math.sinh(n)) * 180) / Math.PI, longitude: (p[0] / WORLD_SIZE) * 360 - 180 }
}

/** What `MKMetersPerMapPointAtLatitude` returns: the length of the degree of latitude
 *  centred here (WGS84 series) divided by the map points that degree spans. */
export function metersPerMapPoint(latitude: number): number {
  const r = (latitude * Math.PI) / 180
  const degree = 111132.92 - 559.82 * Math.cos(2 * r) + 1.175 * Math.cos(4 * r) - 0.0023 * Math.cos(6 * r)
  return degree / (mapPoint({ latitude: latitude - 0.5, longitude: 0 })[1] - mapPoint({ latitude: latitude + 0.5, longitude: 0 })[1])
}

/** Plan meters (+x east, +y south from `origin`) to a geographic coordinate. */
export function planToCoordinate(origin: GeoCoordinate, meters: Point): GeoCoordinate {
  const o = mapPoint(origin), k = metersPerMapPoint(origin.latitude)
  return coordinate([o[0] + meters[0] / k, o[1] + meters[1] / k])
}

export function coordinateToPlan(origin: GeoCoordinate, c: GeoCoordinate): Point {
  const o = mapPoint(origin), p = mapPoint(c), k = metersPerMapPoint(origin.latitude)
  return [(p[0] - o[0]) * k, (p[1] - o[1]) * k]
}
