// Over the satellite map: find a place, choose the style, lock the view, and the optional
// imagery key (Canvas/MapCanvasView.swift).
import { useRef, useState } from 'react'
import type { ProjectStore } from '../../shared/editor/store'
import { attribution, imagerySource } from '../../shared/geometry/imagery'
import { cameraAt, parseCoordinate } from '../../shared/geometry/mapview'
import type { GeoCoordinate } from '../../shared/model/types'
import { MAP_CHANGED } from '../imagery'

type Found = { label: string } & GeoCoordinate

export function MapControls({ store, hasKey, failed, sharpening, outsideCoverage, onKey }: {
  store: ProjectStore; hasKey: boolean; failed: boolean; sharpening: boolean; outsideCoverage: boolean
  onKey: (hasKey: boolean) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Found[]>([])
  const [message, setMessage] = useState('')
  const [searching, setSearching] = useState(false)
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState('')
  const latest = useRef(0)

  const show = (place: GeoCoordinate) => {
    setResults([])
    setMessage('')
    // The map may have been locked while an answer was on its way.
    if (!store.isMapLocked) store.set({ mapCamera: cameraAt(place, 250, store.mapViewSize) })
  }
  const go = async (event: React.FormEvent) => {
    event.preventDefault()
    const text = query.trim()
    const request = ++latest.current
    setResults([])
    setMessage('')
    if (!text) return
    const coordinate = parseCoordinate(text)
    if (coordinate) return show(coordinate)
    setSearching(true)
    const found = await window.api.searchAddress(text)
    if (request !== latest.current) return
    setSearching(false)
    if ('error' in found) setMessage(found.error)
    else if (!found.places.length) setMessage('No match. Enter a US street address with its city and state or ZIP code, or a latitude and longitude.')
    else if (found.places.length === 1) show(found.places[0])
    else setResults(found.places)
  }
  const style = (labels: boolean) => {
    store.set({ mapLabels: labels })
    window.dispatchEvent(new Event(MAP_CHANGED))
  }
  const save = async (key: string) => {
    const status = await window.api.setMapKey(key)
    setDraft('')
    onKey(status.hasKey)
    if (status.hasKey && !status.remembered) {
      setNote('This computer can’t store the key securely, so it’s kept only until you quit.')
    } else dialog.current!.close()
  }

  return (
    <>
      <div className="map-top">
      <div className="map-controls">
        <form className="pill-bar" onSubmit={(e) => void go(e)}>
          <input type="text" aria-label="Search address" placeholder="Street address or latitude, longitude" value={query}
            maxLength={200} disabled={store.isMapLocked} onChange={(e) => { setQuery(e.target.value); setMessage(''); setResults([]) }} />
          <button type="submit" disabled={store.isMapLocked || searching}>{searching ? 'Searching…' : 'Go'}</button>
        </form>
        <div className="pill-bar" role="radiogroup" aria-label="Map Style">
          {([['Hybrid', true], ['Satellite', false]] as const).map(([title, labels]) => (
            <button key={title} role="radio" aria-checked={store.mapLabels === labels}
              className={store.mapLabels === labels ? 'primary' : undefined} onClick={() => style(labels)}>{title}</button>
          ))}
        </div>
        <button aria-pressed={store.isMapLocked} className={store.isMapLocked ? 'primary' : undefined} disabled={!store.mapCamera}
          title="Freeze pan and zoom so items can be placed at true scale"
          onClick={() => (store.isMapLocked ? store.unlockMap() : store.lockMap())}>
          {store.isMapLocked ? 'Map Locked' : 'Lock Map & Calibrate'}
        </button>
        <button onClick={() => { setNote(''); dialog.current!.showModal() }}>Imagery Key…</button>
      </div>
      {results.length > 0 && (
        <ul className="places" aria-label="Search results">
          {results.map((place) => (
            <li key={`${place.label}${place.latitude}${place.longitude}`}><button onClick={() => show(place)}>{place.label}</button></li>
          ))}
        </ul>
      )}
      {message && <div className="map-notice" role="status">{message}</div>}
      {!message && !results.length && !hasKey && outsideCoverage && (
        <div className="map-notice">The free imagery covers the United States only. For other places, add an ArcGIS key (Imagery Key…).</div>
      )}
      {!message && !results.length && failed && (hasKey || !outsideCoverage) && (
        <div className="map-notice">{hasKey
          ? 'Imagery couldn’t be loaded. Check the key and your internet connection.'
          : 'Some imagery couldn’t be loaded. Check your internet connection.'}</div>
      )}
      </div>
      {sharpening && <div className="sharpening" role="status">Loading sharper imagery…</div>}
      <div className="attribution">{attribution(imagerySource(hasKey), store.mapLabels)}</div>

      <dialog ref={dialog} className="export" onClose={() => setDraft('')}>
        <h2>Satellite Imagery Key (optional)</h2>
        <p className="hint">Without a key, the map shows public US imagery from the USGS and road names from the Census Bureau.
          With an API key from your own Esri ArcGIS Location Platform account, it shows Esri’s worldwide imagery instead.</p>
        <p className="hint">The key needs the basemaps and static basemap tiles privileges. Esri may charge for use beyond its
          free allowance; check its current pricing and terms. Only tile numbers for the area you view are sent, never your
          project.</p>
        <p className="hint">The key is not part of project files. It is stored encrypted for your user account where the
          operating system allows.</p>
        <form onSubmit={(e) => { e.preventDefault(); if (draft.trim()) void save(draft) }}>
          <label>API Key<input type="password" aria-label="API Key" autoComplete="off" value={draft}
            onChange={(e) => setDraft(e.target.value)} /></label>
          {note && <p className="warn">{note}</p>}
          <div className="actions">
            {hasKey && <button type="button" onClick={() => void save('')}>Remove Key</button>}
            <span className="spacer" />
            <button type="button" onClick={() => dialog.current!.close()}>Done</button>
            <button type="submit" className="primary" disabled={!draft.trim()}>Save Key</button>
          </div>
        </form>
      </dialog>
    </>
  )
}
