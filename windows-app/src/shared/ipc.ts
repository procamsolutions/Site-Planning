// The only channel between the sandboxed window and the privileged process.
// No call takes a file path: paths come from native dialogs or the operating system.
/** `unsaved` marks a project brought back from a recovery copy. */
export interface DocumentContent { text: string; name: string; unsaved?: boolean }
export type SaveResult = { status: 'saved'; name: string } | { status: 'cancelled' } | { status: 'error'; message: string }
export type PickResult = { name: string; data: string } | { error: string } | null
export type PhotoPick = { files: { name: string; data: string }[]; skipped: number }
/** Satellite imagery access. The key itself never comes back to the window. */
export interface MapStatus { hasKey: boolean; remembered: boolean }
export type PlaceResult = { places: { label: string; latitude: number; longitude: number }[] } | { error: string }
/** What happened to an automatic save: written to the project, or only to the recovery copy. */
export type AutosaveResult = { status: 'saved' | 'recovery' } | { status: 'conflict' | 'error'; message: string }
export type MenuAction =
  | 'save' | 'saveAs' | 'undo' | 'redo' | 'delete' | 'export' | 'importFloorPlan'
  | 'toggleInspector' | 'zoomIn' | 'zoomOut' | 'zoomFit'

/** A laser meter the window may offer: the main process only passes on devices named like a Huepar meter. */
export interface BluetoothMeter { id: string; name: string }

export interface DesktopAPI {
  initialDocument(): Promise<DocumentContent | null>
  setDirty(dirty: boolean): void
  save(text: string, saveAs: boolean, suggestedName: string): Promise<SaveResult>
  autosave(text: string): Promise<AutosaveResult>
  /** US street addresses only. */
  searchAddress(query: string): Promise<PlaceResult>
  pickFloorPlan(): Promise<PickResult>
  pickPhotos(): Promise<PhotoPick>
  /** `schedule` picks the file name: "<title> Camera Schedule.csv" or "<title> Office Device Schedule.csv". */
  exportCSV(csv: string, title: string, schedule?: 'camera' | 'device' | 'rooms' | 'openings' | 'measurements'): Promise<SaveResult>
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
  /** The meters in range while a `requestDevice` is waiting for a choice. */
  onBluetoothDevices(listener: (devices: BluetoothMeter[]) => void): () => void
  /** Answers the waiting `requestDevice`. An empty string cancels it. */
  selectBluetooth(deviceID: string): void
  onMenu(listener: (action: MenuAction) => void): () => void
  onLoad(listener: (document: DocumentContent) => void): () => void
}
