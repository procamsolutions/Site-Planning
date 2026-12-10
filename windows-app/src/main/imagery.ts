// The satellite view's pictures. Without a key: US aerial imagery from the USGS and road lines
// from the Census Bureau, both public and keyless. With the user's own ArcGIS key: Esri's
// worldwide imagery and labels. The key stays in this process; the window asks for tiles by
// number only. No project data is sent: only the numbers of the tiles for the area in view.
import { app, net, safeStorage } from 'electron'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { ImagerySource, LayerName } from '../shared/geometry/imagery'
import type { MapStatus } from '../shared/ipc'
import { safeWrite } from './safeWrite'

const USGS_TILES = 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/'
const USGS_DETAIL = 'https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPPlus/ImageServer/exportImage'
const CENSUS_ROADS = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/Transportation/MapServer/export'
const ESRI_IMAGERY = 'https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/'
const ESRI_LABELS = 'https://static-map-tiles-api.arcgis.com/arcgis/rest/services/static-basemap-tiles-service/v1/arcgis/imagery/labels/static/tile/'

/** What the app may reach while the satellite view is in use, and nothing else. */
export const PUBLIC_HOSTS = [USGS_TILES, USGS_DETAIL, CENSUS_ROADS]
export const KEYED_HOSTS = [ESRI_IMAGERY, ESRI_LABELS]

let key = ''
let remembered = false
const keyFile = () => join(app.getPath('userData'), 'imagery-key.bin')

export const hasImageryKey = () => !!key
export const imageryStatus = (): MapStatus => ({ hasKey: !!key, remembered })

export async function loadImageryKey(): Promise<void> {
  try {
    const stored = await readFile(keyFile())
    key = safeStorage.decryptString(stored)
    remembered = true
  } catch { /* no key saved, or it can't be decrypted for this account */ }
}

/** Kept between launches only if the operating system can encrypt it for this user. */
export async function setImageryKey(value: string): Promise<MapStatus> {
  key = value
  remembered = false
  try {
    if (!value) await rm(keyFile(), { force: true })
    else if (safeStorage.isEncryptionAvailable()) {
      await safeWrite(keyFile(), safeStorage.encryptString(value), { backup: false })
      remembered = true
    }
  } catch { /* works for this session only */ }
  return imageryStatus()
}

const WORLD = 2 * Math.PI * 6378137

/** A picture of one Web Mercator tile from a service that renders on request. */
function exportURL(service: string, z: number, y: number, x: number, extra: string): string {
  const span = WORLD / 2 ** z
  const west = -WORLD / 2 + x * span, north = WORLD / 2 - y * span
  return `${service}?bbox=${west},${north - span},${west + span},${north}&bboxSR=3857&imageSR=3857&size=512,512&f=image&${extra}`
}

function upstream(source: ImagerySource, layer: LayerName, z: number, y: number, x: number): { url: string; headers?: Record<string, string> } | null {
  if (source === 'usgs') {
    if (layer === 'base') return { url: `${USGS_TILES}${z}/${y}/${x}` }
    // PNG where there's no data, so the picture underneath stays visible.
    if (layer === 'detail') return { url: exportURL(USGS_DETAIL, z, y, x, 'format=jpgpng') }
    return { url: exportURL(CENSUS_ROADS, z, y, x, 'format=png32&transparent=true') }
  }
  if (!key || layer === 'detail') return null
  if (layer === 'labels') return { url: `${ESRI_LABELS}${z}/${y}/${x}`, headers: { Authorization: `Bearer ${key}` } }
  return { url: `${ESRI_IMAGERY}${z}/${y}/${x}?token=${encodeURIComponent(key)}` }
}

interface Picture { status: number; headers: [string, string][]; body: ArrayBuffer }

// Public pictures are kept for the session: the detail service can take several seconds each.
const cache = new Map<string, Promise<Picture>>()
const CACHE_LIMIT = 400

async function download(url: string, headers?: Record<string, string>): Promise<Picture> {
  const response = await net.fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(60_000) })
  // Only the headers needed; caching follows what the service says, as its terms require.
  const kept: [string, string][] = []
  for (const name of ['content-type', 'cache-control', 'expires']) {
    const value = response.headers.get(name)
    if (value) kept.push([name, value])
  }
  const type = response.headers.get('content-type') ?? ''
  // These services can report a failure as a successful text answer.
  const status = response.ok && !type.startsWith('image/') ? 502 : response.status
  return { status, headers: kept, body: await response.arrayBuffer() }
}

function cached(url: string): Promise<Picture> {
  let picture = cache.get(url)
  if (!picture) {
    picture = download(url).then(async (first) => (first.status >= 500 ? download(url) : first))
    cache.set(url, picture)
    picture.then((p) => { if (p.status !== 200) cache.delete(url) }, () => cache.delete(url))
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!)
  }
  return picture
}

/** `path` is "/source/layer/level/row/column". */
export async function imageryTile(path: string, allowOrigin: string): Promise<Response> {
  const match = /^\/(usgs|esri)\/(base|detail|labels)\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})$/.exec(path)
  const notFound = () => new Response('Not found', { status: 404 })
  if (!match) return notFound()
  const source = match[1] as ImagerySource
  const [level, row, column] = match.slice(3).map(Number)
  if (level > 22 || row >= 2 ** level || column >= 2 ** level) return notFound()
  const request = upstream(source, match[2] as LayerName, level, row, column)
  if (!request) return notFound()
  try {
    const picture = await (source === 'usgs' ? cached(request.url) : download(request.url, request.headers))
    const headers = new Headers(picture.headers)
    headers.set('access-control-allow-origin', allowOrigin)
    return new Response(picture.body.slice(0), { status: picture.status, headers })
  } catch {
    return new Response('Unavailable', { status: 502 })
  }
}
