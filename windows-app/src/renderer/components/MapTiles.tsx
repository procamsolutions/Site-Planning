// The satellite picture: layers of tiles under the plan. The slow layers (sharp detail and road
// names) are only asked for once the map has stopped moving.
import { useEffect, useRef, useState } from 'react'
import { layersFor, type ImagerySource } from '../../shared/geometry/imagery'
import { placeTile, tilesFor, type MapCamera } from '../../shared/geometry/mapview'
import type { Size } from '../../shared/geometry/viewport'
import { tileURL } from '../imagery'

const SETTLE_MS = 300

export function MapTiles({ camera, size, source, labels, covered, generation, onFailed, onSharpening }: {
  camera: MapCamera; size: Size; source: ImagerySource; labels: boolean; generation: number
  /** False where the free imagery has nothing, so the slow services aren't asked for it. */
  covered: boolean
  onFailed: (failed: boolean) => void; onSharpening: (busy: boolean) => void
}) {
  const [settled, setSettled] = useState(camera)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(camera), SETTLE_MS)
    return () => clearTimeout(timer)
  }, [camera])

  // Detail tiles that have arrived or failed, to say when the picture is still improving.
  const done = useRef(new Set<string>())
  const [, setArrived] = useState(0)
  const density = window.devicePixelRatio > 1 ? 2 : 1

  const wanted = layersFor(source, labels).filter((layer) => covered || source === 'esri' || layer.name === 'base')
  const layers = wanted.map((layer) => {
    const quick = layer.name === 'base'
    const from = quick ? camera : settled
    const tiles = tilesFor(from, size, quick ? density : 1, layer)
    return {
      layer,
      tiles: tiles.map((t) => ({ ...(quick ? t : placeTile(camera, size, t.z, t.x, t.y)), href: tileURL(source, layer.name, t, generation) })),
    }
  })

  const busy = layers.some(({ layer, tiles }) => layer.name === 'detail' && tiles.some((t) => !done.current.has(t.href)))
  useEffect(() => { onSharpening(busy) }, [busy, onSharpening])
  useEffect(() => () => onSharpening(false), [onSharpening])

  const finished = (href: string) => {
    done.current.add(href)
    setArrived((n) => n + 1)
  }

  return (
    <>
      {layers.map(({ layer, tiles }) => (
        <g key={layer.name} className={`map-${layer.name}`} pointerEvents="none">
          {tiles.map((t) => (
            <image key={t.href} data-testid="tile" data-layer={layer.name} href={t.href} x={t.left} y={t.top}
              width={t.size + 0.5} height={t.size + 0.5} preserveAspectRatio="none"
              onLoad={() => { finished(t.href); if (layer.name === 'base') onFailed(false) }}
              onError={() => { finished(t.href); if (layer.name === 'base') onFailed(true) }} />
          ))}
        </g>
      ))}
    </>
  )
}
