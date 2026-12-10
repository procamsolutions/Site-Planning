// Tile addresses and the satellite picture for the site report.
import type { GeoCoordinate } from '../shared/model/types'
import type { Rect } from '../shared/geometry/bounds'
import { cameraForPlanRect, tilesFor, type Tile } from '../shared/geometry/mapview'

export const tileURL = (t: Tile, generation = 0): string => `app://tiles/${t.z}/${t.y}/${t.x}?v=${generation}`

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
export async function composeImagery(origin: GeoCoordinate, rect: Rect, size: { width: number; height: number }): Promise<string> {
  const pixels = { width: Math.round(size.width * 3), height: Math.round(size.height * 3) }
  const tiles = tilesFor(cameraForPlanRect(origin, rect, pixels), pixels)
  const images = await Promise.all(tiles.map((t) => load(tileURL(t))))
  const canvas = document.createElement('canvas')
  canvas.width = pixels.width
  canvas.height = pixels.height
  const context = canvas.getContext('2d')!
  tiles.forEach((t, i) => context.drawImage(images[i], t.left, t.top, t.size, t.size))
  return canvas.toDataURL('image/jpeg', 0.9)
}
