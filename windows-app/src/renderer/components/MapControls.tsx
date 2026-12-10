// Over the satellite map: go to a place, lock the view, and the imagery key
// (Canvas/MapCanvasView.swift).
import { useRef, useState } from 'react'
import type { ProjectStore } from '../../shared/editor/store'
import { cameraAt, IMAGERY_ATTRIBUTION, parseCoordinate } from '../../shared/geometry/mapview'

export function MapControls({ store, hasKey, failed, onKey }: {
  store: ProjectStore; hasKey: boolean; failed: boolean; onKey: (hasKey: boolean) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [place, setPlace] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [draft, setDraft] = useState('')
  const [note, setNote] = useState('')

  const go = (event: React.FormEvent) => {
    event.preventDefault()
    const target = parseCoordinate(place)
    setInvalid(!target)
    if (target) store.set({ mapCamera: cameraAt(target, 250, store.mapViewSize) })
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
      <div className="map-controls">
        <form className="pill-bar" onSubmit={go}>
          <input type="text" aria-label="Go to coordinates" placeholder="Latitude, longitude" value={place}
            disabled={store.isMapLocked} onChange={(e) => { setPlace(e.target.value); setInvalid(false) }} />
          <button type="submit" disabled={store.isMapLocked}>Go</button>
        </form>
        <button aria-pressed={store.isMapLocked} className={store.isMapLocked ? 'primary' : undefined} disabled={!store.mapCamera}
          title="Freeze pan and zoom so items can be placed at true scale"
          onClick={() => (store.isMapLocked ? store.unlockMap() : store.lockMap())}>
          {store.isMapLocked ? 'Map Locked' : 'Lock Map & Calibrate'}
        </button>
        <button onClick={() => { setNote(''); dialog.current!.showModal() }}>Imagery Key…</button>
      </div>
      {invalid && <div className="banner below">Enter a latitude and longitude, for example 40.6892, -74.0445. Address search isn’t available on Windows yet.</div>}
      {!invalid && !hasKey && (
        <div className="banner below">Satellite imagery needs your own ArcGIS API key (Imagery Key…). The plan is still drawn to scale without it.</div>
      )}
      {!invalid && hasKey && failed && <div className="banner below">Imagery couldn’t be loaded. Check the key and your internet connection.</div>}
      {hasKey && <div className="attribution">{IMAGERY_ATTRIBUTION}</div>}

      <dialog ref={dialog} className="export" onClose={() => setDraft('')}>
        <h2>Satellite Imagery Key</h2>
        <p className="hint">Imagery comes from Esri’s ArcGIS Location Platform using an API key from your own account, with the
          static basemap tiles privilege. Esri lists 2 million tiles a month free, then $0.15 per 1,000; check current pricing
          and terms with Esri. Only tile numbers for the area you view are sent, never your project.</p>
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
