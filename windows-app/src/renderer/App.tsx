import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { AccountDialog, HistoryDialog, KeyDialog, LicenseBanner, LicenseGate, useLicense } from './components/License'
import { ProjectStore } from '../shared/editor/store'
import { decodeCamPlan, encodeCamPlan, newDocument, type CamPlanDocument } from '../shared/format/camplan'
import type { DocumentContent, MenuAction } from '../shared/ipc'
import { base64FromFile, loadFloorPlan, type FloorPlanImage } from './floorplan'
import { heicToJPEG, isHEIC } from './heic'
import { useStore } from './useStore'
import { Canvas } from './components/Canvas'
import { ExportDialog } from './components/ExportDialog'
import { Inspector } from './components/Inspector'
import { Sidebar } from './components/Sidebar'
import { StatusBar } from './components/StatusBar'
import { UnderlayContext, useUnderlay } from './blueprint/underlay'
import { Toolbar } from './components/Toolbar'
import { setProjectSnapshot } from './components/ErrorBoundary'
import { AddPhotos } from './components/Photos'
import { normalizedJPEG } from './photos'
import type { PhotoSubject } from '../shared/model/types'

/** The 3D view (three.js) loads the first time 3D or Split View is opened, not at startup. */
const BlueprintPane = lazy(() => import('./components/BlueprintPane').then((m) => ({ default: m.BlueprintPane })))

/** A project being edited: the file's envelope (kept for unknown fields) and the editor. */
interface Session { document: CamPlanDocument; store: ProjectStore; key: number }
let sessions = 0

function newSession(content: DocumentContent | null): Session {
  const document = content ? decodeCamPlan(content.text) : newDocument(new ProjectStore().project)
  const store = new ProjectStore(document.project)
  if (content?.unsaved) store.markUnsaved()
  return { document, store, key: ++sessions }
}

export function App() {
  const [session, setSession] = useState<Session | null>(null)

  useEffect(() => {
    let current = true
    const stop = window.api.onLoad((content) => setSession(newSession(content)))
    void window.api.initialDocument().then((content) => { if (current) setSession(newSession(content)) })
    return () => { current = false; stop() }
  }, [])

  return session ? <Workspace key={session.key} session={session} /> : null
}

function Workspace({ session }: { session: Session }) {
  const { store, document: file } = session
  const version = useStore(store)
  const [image, setImage] = useState<FloorPlanImage | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [inspector, setInspector] = useState(true)
  const canvasCommands = useRef<{ zoom: (factor: number) => void; fit: () => void } | null>(null)
  const imageData = store.project.floorPlanImageData
  const showsFeed = store.showCameraFeed && inspector && store.selection?.kind === 'camera'
  const underlay = useUnderlay(store, image, store.viewMode !== 'plan' || showsFeed)

  useEffect(() => {
    let current = true
    setLoadFailed(false)
    if (!imageData) {
      setImage(null)
      store.set({ floorPlanSize: null })
      return
    }
    loadFloorPlan(imageData).then(
      (loaded) => {
        if (!current) return
        setImage(loaded)
        store.set({ floorPlanSize: { width: loaded.width, height: loaded.height }, floorPlanNeedsFit: true })
      },
      () => {
        if (!current) return
        setImage(null)
        setLoadFailed(true)
        store.set({ floorPlanSize: null })
      },
    )
    return () => { current = false }
  }, [imageData, store])

  // Only when it changes: telling the main process on every edit cost a message, a title change and
  // a disk call per mouse move while dragging.
  useEffect(() => window.api.setDirty(store.isDirty), [store.isDirty, store])
  useEffect(() => { if (store.selection) setInspector(true) }, [store.selection])
  // So a failure while drawing can still hand the project back on reload. Not cleared when the
  // workspace goes away: the error screen replacing it is exactly when it's needed.
  useEffect(() => {
    setProjectSnapshot(() => encodeCamPlan({ ...file, project: store.projectForSaving() }))
  }, [store, file])

  // A few seconds after the last change: save to the project's file, or keep a recovery copy.
  const autosaveFailed = useRef(false)
  useEffect(() => {
    if (!store.isDirty) return
    const timer = setTimeout(async () => {
      const current = store.project
      const saving = store.projectForSaving()
      let text: string
      try {
        text = encodeCamPlan({ ...file, project: saving })
      } catch {
        return // Save reports why.
      }
      const result = await window.api.autosave(text)
      if (result.status === 'saved') store.markSaved(current)
      // Say so once, not after every later edit.
      if ('message' in result && !autosaveFailed.current) setError(result.message)
      autosaveFailed.current = 'message' in result
    }, 3000)
    return () => clearTimeout(timer)
  }, [store.project, store, file])

  const importData = useCallback(async (name: string, picked: string) => {
    try {
      // Stored as JPEG, so every version of the app can show it.
      const data = isHEIC(picked) ? await heicToJPEG(picked, 0.92) : picked
      const loaded = await loadFloorPlan(data)
      setImage(loaded)
      store.importFloorPlan(data, { width: loaded.width, height: loaded.height })
    } catch {
      setError(`“${name}” isn’t a readable PNG, JPEG, HEIC, or PDF.`)
    }
  }, [store])

  const chooseFloorPlan = useCallback(async () => {
    const picked = await window.api.pickFloorPlan()
    if (!picked) return
    if ('error' in picked) setError(picked.error)
    else await importData(picked.name, picked.data)
  }, [importData])

  const addPhotos = useCallback(async (subject?: PhotoSubject) => {
    const { files, skipped } = await window.api.pickPhotos()
    const images: string[] = []
    let failed = skipped
    for (const file of files) {
      const jpeg = await normalizedJPEG(file.data)
      if (jpeg) images.push(jpeg)
      else failed++
    }
    store.addPhotos(images, subject)
    if (failed) setError(`${failed === 1 ? 'One file isn’t' : `${failed} files aren’t`} a readable image under 100 MB.`)
  }, [store])

  const dropFile = useCallback(async (dropped: File) => {
    if (dropped.size > 100 * 1024 * 1024) setError('The file is larger than 100 MB.')
    else await importData(dropped.name, await base64FromFile(dropped))
  }, [importData])

  const save = useCallback(async (saveAs: boolean) => {
    const current = store.project
    const saving = store.projectForSaving()
    let text: string
    try {
      text = encodeCamPlan({ ...file, project: saving })
    } catch (failure) {
      setError(`The project couldn’t be saved: ${(failure as Error).message}`)
      return
    }
    const result = await window.api.save(text, saveAs, saving.name)
    if (result.status === 'saved') store.markSaved(current)
    else if (result.status === 'error') setError(result.message)
  }, [store, file])

  const [dialog, setDialog] = useState<'account' | 'history' | 'key' | null>(null)

  useEffect(() => window.api.onMenu((action: MenuAction) => {
    const active = window.document.activeElement as HTMLElement | null
    const typing = !!active?.closest('input, textarea')
    const modal = !!window.document.querySelector('dialog[open]')
    // Commit a half-typed field before saving or exporting.
    if (action === 'save' || action === 'saveAs' || action === 'export') active?.blur()
    if (action === 'save' || action === 'saveAs') void save(action === 'saveAs')
    else if (action === 'undo' || action === 'redo') {
      if (typing && active?.getAttribute('type') !== 'range') window.document.execCommand(action)
      else if (!modal) store[action]()
    } else if (modal) return
    else if (action === 'delete') { if (!typing) store.deleteSelection() }
    else if (action === 'export') setExporting(true)
    else if (action === 'importFloorPlan') void chooseFloorPlan()
    else if (action === 'toggleInspector') setInspector((shown) => !shown)
    else if (action === 'zoomIn') canvasCommands.current?.zoom(1.25)
    else if (action === 'zoomOut') canvasCommands.current?.zoom(1 / 1.25)
    else if (action === 'zoomFit') canvasCommands.current?.fit()
    else if (action === 'account' || action === 'history') setDialog(action)
  }), [store, save, chooseFloorPlan])

  // Return finishes a drawing, Esc cancels it, Delete removes the selection.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as Element
      // An open dialog owns the keyboard, even when focus has fallen back to the page behind it.
      if (target.closest('input, textarea, select, dialog') || window.document.querySelector('dialog[open]')) return
      // Ctrl+Shift+Z redoes too (the menu shows Ctrl+Y); inside text fields the field's own redo runs.
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'z') store.redo()
      else if (event.key === 'Escape') store.cancelInProgressDrawing()
      else if (event.key === 'Enter' && !target.closest('button')) store.finishDrawing()
      else if (event.key === 'Delete' || event.key === 'Backspace') store.deleteSelection()
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [store])

  // Sign in and a free week or license key come first; history records the signed-in person.
  const license = useLicense()
  useEffect(() => {
    store.editor = license && license.phase !== 'signedOut' && license.account.verified
      ? { name: license.account.name, employeeID: license.account.employeeID } : null
    store.setReadOnly(license?.phase === 'readOnly')
  }, [license, store])
  // A key entered from the read-only banner closes its dialog once it works.
  useEffect(() => { if (license?.phase === 'licensed' && dialog === 'key') setDialog(null) }, [license, dialog])
  if (!license) return null
  // Read-only still opens the workspace: people are never locked out of their own projects.
  if (license.phase !== 'licensed' && license.phase !== 'readOnly') return <LicenseGate state={license} />

  return (
    <AddPhotos.Provider value={addPhotos}>
    <UnderlayContext.Provider value={underlay}>
    <div className={`app${store.readOnly ? ' read-only' : ''}`}>
      <LicenseBanner state={license} onEnterKey={() => setDialog('key')} />
      <Toolbar store={store} onImport={chooseFloorPlan} onExport={() => setExporting(true)} onToggleInspector={() => setInspector(!inspector)}
        onAccount={() => setDialog('account')} onHistory={() => setDialog('history')} />
      <div className="columns">
        <Sidebar store={store} onImport={chooseFloorPlan} />
        <main>
          <div className="views">
            {store.viewMode !== 'blueprint' &&
              <Canvas store={store} image={image} loadFailed={loadFailed} onImport={chooseFloorPlan} onDropFile={dropFile} commands={canvasCommands} />}
            {store.viewMode !== 'plan' && (
              <Suspense fallback={<div className="blueprint loading" aria-busy="true" />}>
                <BlueprintPane store={store} commands={canvasCommands} />
              </Suspense>
            )}
          </div>
          <StatusBar store={store} />
        </main>
        {inspector && <Inspector store={store} />}
      </div>
      {dialog === 'account' && <AccountDialog state={license} onClose={() => setDialog(null)} />}
      {dialog === 'history' && <HistoryDialog activity={store.activity} onClose={() => setDialog(null)} />}
      {dialog === 'key' && <KeyDialog onClose={() => setDialog(null)} />}
      {exporting && <ExportDialog store={store} image={image} onClose={() => setExporting(false)} />}
      {error && (
        <div className="alert" role="alertdialog" aria-label="Error">
          <p>{error}</p>
          <button className="primary" autoFocus onClick={() => setError(null)}>OK</button>
        </div>
      )}
    </div>
    </UnderlayContext.Provider>
    </AddPhotos.Provider>
  )
}
