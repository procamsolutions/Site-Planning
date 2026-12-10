// US street-address lookup from the Census Bureau's public geocoder: no key, no account.
// Only the text typed into the search box is sent, and only when the user presses Go.
import { net } from 'electron'
import type { PlaceResult } from '../shared/ipc'

export const GEOCODER = 'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress'

export async function searchAddress(query: string): Promise<PlaceResult> {
  const url = `${GEOCODER}?address=${encodeURIComponent(query)}&benchmark=Public_AR_Current&format=json`
  try {
    const response = await net.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) })
    if (!response.ok) throw new Error()
    const body = await response.json() as { result?: { addressMatches?: unknown } }
    const found = body.result?.addressMatches
    if (!Array.isArray(found)) throw new Error()
    const places = found.slice(0, 8).flatMap((match: { matchedAddress?: unknown; coordinates?: { x?: unknown; y?: unknown } }) => {
      const label = match?.matchedAddress
      const latitude = match?.coordinates?.y, longitude = match?.coordinates?.x
      return typeof label === 'string' && typeof latitude === 'number' && typeof longitude === 'number'
        && Math.abs(latitude) <= 85 && Math.abs(longitude) <= 180
        ? [{ label: label.slice(0, 200), latitude, longitude }] : []
    })
    return { places }
  } catch {
    return { error: 'Address search couldn’t be reached. Check your internet connection.' }
  }
}
