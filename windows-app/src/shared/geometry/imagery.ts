// What the satellite view is made of. Without a key: US imagery from the USGS and road names
// from the Census Bureau, both public. With the user's ArcGIS key: Esri's worldwide imagery.
import type { GeoCoordinate } from '../model/types'

export type ImagerySource = 'usgs' | 'esri'
export type LayerName = 'base' | 'detail' | 'labels'
/** `maxLevel` is the sharpest level that exists; below `minLevel` the layer isn't drawn. */
export interface Layer { name: LayerName; tileSize: 256 | 512; minLevel: number; maxLevel: number }

export const imagerySource = (hasKey: boolean): ImagerySource => (hasKey ? 'esri' : 'usgs')

/** Layers from the bottom up. */
export function layersFor(source: ImagerySource, labels: boolean): Layer[] {
  if (source === 'esri') {
    return [
      { name: 'base', tileSize: 256, minLevel: 0, maxLevel: 19 },
      ...(labels ? [{ name: 'labels', tileSize: 512, minLevel: 0, maxLevel: 19 } as const] : []),
    ]
  }
  return [
    // Ready-made tiles: fast, but no finer than about 2.4 m a pixel.
    { name: 'base', tileSize: 256, minLevel: 0, maxLevel: 16 },
    // Rendered on request, down to 0.3 m. Slower, so it sharpens the picture above the base.
    { name: 'detail', tileSize: 512, minLevel: 16, maxLevel: 18 },
    // Drawn on request at any scale, so lines and lettering never have to be stretched.
    ...(labels ? [{ name: 'labels', tileSize: 512, minLevel: 13, maxLevel: 21 } as const] : []),
  ]
}

export function attribution(source: ImagerySource, labels: boolean): string {
  if (source === 'esri') {
    return 'Powered by Esri · Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community'
      + (labels ? ' · Labels: Esri, TomTom, Garmin, © OpenStreetMap contributors' : '')
  }
  return 'Imagery: USGS The National Map, USDA' + (labels ? ' · Roads: US Census Bureau' : '')
}

/** Roughly where the free US imagery has detail: the lower 48, Alaska, Hawaii and Puerto Rico. */
export function inUSCoverage({ latitude, longitude }: GeoCoordinate): boolean {
  const within = (south: number, north: number, west: number, east: number) =>
    latitude >= south && latitude <= north && longitude >= west && longitude <= east
  return within(24, 49.5, -125, -66.5) || within(51, 72, -170, -129) || within(18.5, 22.5, -161, -154) || within(17.5, 18.8, -68, -64.5)
}
