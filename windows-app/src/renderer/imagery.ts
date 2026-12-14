// Tile addresses and the satellite picture for the site report.
import type { GeoCoordinate } from '../shared/model/types'
import type { Rect } from '../shared/geometry/bounds'
import { layersFor, type ImagerySource, type LayerName } from '../shared/geometry/imagery'
import { cameraForPlanRect, tilesFor, type Tile } from '../shared/geometry/mapview'

export const tileURL = (source: ImagerySource, layer: LayerName, t: Tile, generation = 0): string =>
  `app://tiles/${source}/${layer}/${t.z}/${t.y}/${t.x}?v=${generation}`

/** Lets the map's style choice reach the 3D view and the report. */
export const MAP_CHANGED = 'imagery-changed'

function load(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Imagery couldn’t be loaded.'))
    image.src = url
  })
}

/** One JPEG of `rect` (plan meters), three pixels per report point. */
export async function composeImagery(origin: GeoCoordinate, rect: Rect, size: { width: number; height: number },
  source: ImagerySource, labels: boolean): Promise<string> {
  const pixels = { width: Math.round(size.width * 3), height: Math.round(size.height * 3) }
  const camera = cameraForPlanRect(origin, rect, pixels)
  const canvas = document.createElement('canvas')
  canvas.width = pixels.width
  canvas.height = pixels.height
  const context = canvas.getContext('2d')!
  let drawn = 0, missed = 0
  for (const layer of layersFor(source, labels)) {
    // Lettering is drawn at half density, so it's still legible on paper.
    const tiles = tilesFor(camera, pixels, layer.name === 'labels' ? 0.5 : 1, layer)
    const images = await Promise.allSettled(tiles.map((t) => load(tileURL(source, layer.name, t))))
    images.forEach((result, i) => {
      const t = tiles[i]
      if (result.status === 'rejected') { if (layer.name !== 'labels') missed++; return }
      context.drawImage(result.value, t.left, t.top, t.size, t.size)
      if (layer.name !== 'labels') drawn++
    })
  }
  // A paid source should be complete. The free one has gaps by nature: detail over the base.
  if (!drawn || (source === 'esri' && missed)) throw new Error('Imagery couldn’t be loaded.')
  return canvas.toDataURL('image/jpeg', 0.9)
}
