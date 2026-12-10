// The only channel between the sandboxed window and the privileged process.
// No call takes a file path: paths come from native dialogs or the operating system.
export interface DocumentContent { text: string; name: string }
export type SaveResult = { status: 'saved'; name: string } | { status: 'cancelled' } | { status: 'error'; message: string }
export type PickResult = { name: string; data: string } | { error: string } | null
export type PhotoPick = { files: { name: string; data: string }[]; skipped: number }
/** Satellite imagery access. The key itself never comes back to the window. */
export interface MapStatus { hasKey: boolean; remembered: boolean }
export type MenuAction =
  | 'save' | 'saveAs' | 'undo' | 'redo' | 'delete' | 'export' | 'importFloorPlan'
  | 'toggleInspector' | 'zoomIn' | 'zoomOut' | 'zoomFit'

export interface DesktopAPI {
  initialDocument(): Promise<DocumentContent | null>
  setDirty(dirty: boolean): void
  save(text: string, saveAs: boolean, suggestedName: string): Promise<SaveResult>
  pickFloorPlan(): Promise<PickResult>
  pickPhotos(): Promise<PhotoPick>
  exportCSV(csv: string, title: string): Promise<SaveResult>
  exportPDF(html: string, title: string): Promise<SaveResult>
  exportPortMapCSV(csv: string, recorderName: string): Promise<SaveResult>
  /** `data` is the CSV embedded in the PDF so either app can import it again. */
  exportPortMapPDF(html: string, recorderName: string, data: string): Promise<SaveResult>
  pickPortMap(): Promise<PickResult>
  showLastExport(): void
  mapStatus(): Promise<MapStatus>
  /** An empty string forgets the key. */
  setMapKey(key: string): Promise<MapStatus>
  /** Used for "Copy Password"; the window itself has no clipboard permission. */
  copyText(text: string): void
  onMenu(listener: (action: MenuAction) => void): () => void
  onLoad(listener: (document: DocumentContent) => void): () => void
}
