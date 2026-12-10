// Satellite imagery from Esri's ArcGIS Static Basemap Tiles, with the user's own API key.
// The key stays in this process; the window asks for tiles by number only. Nothing is
// requested until a key has been entered, and no project data is sent: only tile numbers.
import { app, net, safeStorage } from 'electron'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { MapStatus } from '../shared/ipc'
import { safeWrite } from './safeWrite'

export const TILE_HOST = 'https://static-map-tiles-api.arcgis.com/'
const TILE_PATH = 'arcgis/rest/services/static-basemap-tiles-service/v1/arcgis/imagery/labels/static/tile'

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

/** `path` is "/level/row/column". */
export async function imageryTile(path: string, allowOrigin: string): Promise<Response> {
  const match = /^\/(\d{1,2})\/(\d{1,7})\/(\d{1,7})$/.exec(path)
  const [level, row, column] = (match?.slice(1) ?? []).map(Number)
  if (!key || !match || level > 22 || row >= 2 ** level || column >= 2 ** level) return new Response('Not found', { status: 404 })
  try {
    const response = await net.fetch(`${TILE_HOST}${TILE_PATH}/${level}/${row}/${column}`, {
      headers: { Authorization: `Bearer ${key}` }, redirect: 'error',
    })
    // Only the headers needed; caching follows what the service says, as its terms require.
    const headers = new Headers({ 'access-control-allow-origin': allowOrigin })
    for (const name of ['content-type', 'cache-control', 'expires']) {
      const value = response.headers.get(name)
      if (value) headers.set(name, value)
    }
    return new Response(response.body, { status: response.status, headers })
  } catch {
    return new Response('Unavailable', { status: 502 })
  }
}
