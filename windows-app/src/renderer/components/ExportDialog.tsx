// File › Export Installation Package: PDF site report and CSV camera and device schedules
// (Export/ExportPackageSheet.swift).
import { useEffect, useRef, useState } from 'react'
import type { ProjectStore } from '../../shared/editor/store'
import type { SaveResult } from '../../shared/ipc'
import { cameraCSV, deviceCSV, installationSchedule } from '../../shared/export/schedule'
import { measurementReportCSV, openingScheduleCSV, roomScheduleCSV } from '../../shared/export/architecture'
import { unitSystem } from '../../shared/model/units'
import { formatLength } from '../../shared/model/units'
import { mapDrawingArea, reportHTML, type Imagery } from '../report/report'
import { attribution, imagerySource } from '../../shared/geometry/imagery'
import { composeImagery } from '../imagery'
import type { FloorPlanImage } from '../floorplan'

export function ExportDialog({ store, image, onClose }: { store: ProjectStore; image: FloorPlanImage | null; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [options, setOptions] = useState({ title: store.project.name, siteAddress: '', preparedBy: '', notes: '', includeCoverage: true })
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<SaveResult | null>(null)
  const schedule = installationSchedule(store.project)
  const origin = store.project.canvasMode === 'map' ? store.project.mapOrigin : undefined
  const [hasKey, setHasKey] = useState(false)
  const [includeImagery, setIncludeImagery] = useState(true)
  const withImagery = !!origin && includeImagery
  useEffect(() => { void window.api.mapStatus().then((s) => setHasKey(s.hasKey)) }, [])

  const exportPDF = async () => {
    let imagery: Imagery | undefined
    if (withImagery) {
      const { rect, size } = mapDrawingArea(store.project)
      try {
        const source = imagerySource(hasKey)
        imagery = { rect, url: await composeImagery(origin, rect, size, source, store.mapLabels), attribution: attribution(source, store.mapLabels) }
      } catch {
        return { status: 'error' as const, message: 'Satellite imagery couldn’t be loaded. Check your internet connection and any imagery key, or leave imagery out.' }
      }
    }
    const html = reportHTML(store.project, { ...options, generatedAt: new Date() }, image, undefined, imagery)
    return window.api.exportPDF(html, options.title)
  }

  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal()
  }, [])

  const run = async (make: () => Promise<SaveResult>) => {
    setBusy(true)
    try {
      const outcome = await make()
      if (outcome.status !== 'cancelled') setResult(outcome)
    } catch {
      setResult({ status: 'error', message: 'The export failed.' })
    } finally {
      setBusy(false)
    }
  }

  const field = (label: string, key: 'title' | 'siteAddress' | 'preparedBy') => (
    <label>{label}<input type="text" value={options[key]} onChange={(e) => setOptions({ ...options, [key]: e.target.value })} /></label>
  )

  return (
    <dialog ref={dialog} className="export" onClose={onClose} onCancel={(e) => { if (busy) e.preventDefault() }}>
      <h2>Export Installation Package</h2>
      <fieldset disabled={busy}>
        <legend>Site Report</legend>
        {field('Project Title', 'title')}
        {field('Site Address', 'siteAddress')}
        {field('Prepared By', 'preparedBy')}
        <label>Notes<textarea rows={3} value={options.notes} onChange={(e) => setOptions({ ...options, notes: e.target.value })} /></label>
        <label className="check">
          <input type="checkbox" checked={options.includeCoverage}
            onChange={(e) => setOptions({ ...options, includeCoverage: e.target.checked })} /> Include coverage cones on the layout
        </label>
        {origin && (
          <label className="check">
            <input type="checkbox" checked={includeImagery} onChange={(e) => setIncludeImagery(e.target.checked)} /> Include satellite imagery
          </label>
        )}
      </fieldset>
      <fieldset>
        <legend>Contents</legend>
        <p><span>Site layout</span><span>{store.project.canvasMode !== 'map' ? 'Floor plan' : withImagery ? 'Satellite' : 'Satellite (without imagery)'}</span></p>
        <p><span>Recorder schedule</span><span>{schedule.recorders.length} recorders</span></p>
        <p><span>Camera &amp; network schedule</span><span>{schedule.cameras.length} cameras</span></p>
        <p><span>Office device schedule</span><span>{schedule.devices.length} devices</span></p>
        <p><span>Cable bill of materials</span><span>{schedule.cables.length} runs · {formatLength(schedule.totalCableMeters)}</span></p>
      </fieldset>
      {result?.status === 'error' && <p className="bad" role="alert">{result.message}</p>}
      {result?.status === 'saved' && (
        <p className="ok" role="status">Saved {result.name} <button className="link" onClick={() => window.api.showLastExport()}>Show in Folder</button></p>
      )}
      <div className="actions">
        {busy && <span className="secondary">Exporting…</span>}
        <span className="spacer" />
        <button onClick={() => dialog.current!.close()} disabled={busy}>Done</button>
        <button disabled={busy} title="Camera / IP / serial schedule for Excel"
          onClick={() => run(() => window.api.exportCSV(cameraCSV(schedule), options.title, 'camera'))}>Export CSV…</button>
        <button disabled={busy || !schedule.devices.length} title="Office device / IP / serial schedule for Excel"
          onClick={() => run(() => window.api.exportCSV(deviceCSV(schedule), options.title, 'device'))}>Device CSV…</button>
        {store.project.walls.length > 0 && (
          <>
            <button disabled={busy} title="Rooms: area, perimeter, wall lengths and how well each is known"
              onClick={() => run(() => window.api.exportCSV(roomScheduleCSV(store.project, unitSystem() === 'feet' ? 'feet' : 'meters'), options.title, 'rooms'))}>Room CSV…</button>
            <button disabled={busy || !(store.project.doors.length || store.project.windows?.length)} title="Doors and windows: size, sill and position"
              onClick={() => run(() => window.api.exportCSV(openingScheduleCSV(store.project, unitSystem() === 'feet' ? 'feet' : 'meters'), options.title, 'openings'))}>Door & Window CSV…</button>
          </>
        )}
        <button disabled={busy || !store.project.measurements?.length} title="Every typed or captured measurement, with its exact value, source and status"
          onClick={() => run(() => window.api.exportCSV(measurementReportCSV(store.project, unitSystem() === 'feet' ? 'feet' : 'meters'), options.title, 'measurements'))}>Measurement Report…</button>
        <button className="primary" disabled={busy} onClick={() => run(exportPDF)}>
          Export PDF…
        </button>
      </div>
    </dialog>
  )
}
