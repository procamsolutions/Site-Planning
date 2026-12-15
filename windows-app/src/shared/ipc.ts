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
  | 'toggleInspector' | 'zoomIn' | 'zoomOut' | 'zoomFit' | 'account' | 'history'

export interface LicenseAccount { name: string; email: string; employeeID: string; verified: boolean }
/** The app's license state; tokens and keys stay in the main process. */
export type LicenseState =
  | { phase: 'signedOut' }
  | { phase: 'verifying'; account: LicenseAccount }
  | { phase: 'needsLicense'; account: LicenseAccount; reason?: string }
  /** Licensed here before, but not now: projects open, show and export, but can't be changed. */
  | { phase: 'readOnly'; account: LicenseAccount; reason: string; hasKey: boolean }
  | {
    phase: 'licensed'; account: LicenseAccount; plan: 'trial' | 'monthly' | 'yearly'; expiresAt: number; hasKey: boolean
    /** The last check couldn't reach the server. */
    offline: boolean
    /** Three days or less until it stops working (judged by the main process's clock). */
    endsSoon: boolean
  }
export type LicenseResult = { ok: true } | { ok: false; message: string }

export interface DesktopAPI {
  license: {
    state(): Promise<LicenseState>
    signUp(name: string, email: string, password: string): Promise<LicenseResult>
    signIn(email: string, password: string): Promise<LicenseResult>
    verify(code: string): Promise<LicenseResult>
    resend(): Promise<LicenseResult>
    signOut(): Promise<LicenseResult>
    startTrial(): Promise<LicenseResult>
    activate(key: string): Promise<LicenseResult>
    deactivate(): Promise<LicenseResult>
    /** Checks with the server now ("Try Again"). */
    retry(): Promise<LicenseResult>
    /** Name and employee ID of the signed-in person, for project history. */
    editor(): Promise<{ name: string; employeeID: string } | null>
    open(page: 'account' | 'purchase'): void
    onChange(listener: (state: LicenseState) => void): () => void
  }
  initialDocument(): Promise<DocumentContent | null>
  setDirty(dirty: boolean): void
  save(text: string, saveAs: boolean, suggestedName: string): Promise<SaveResult>
  autosave(text: string): Promise<AutosaveResult>
  /** US street addresses only. */
  searchAddress(query: string): Promise<PlaceResult>
  pickFloorPlan(): Promise<PickResult>
  pickPhotos(): Promise<PhotoPick>
  /** `schedule` picks the file name: "<title> Camera Schedule.csv" or "<title> Office Device Schedule.csv". */
  exportCSV(csv: string, title: string, schedule?: 'camera' | 'device'): Promise<SaveResult>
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
  /** Sends a window error to the log file (text only). */
  reportError(message: string): void
  /** Starts the page again, keeping the given project text (or the newest one saved). */
  reloadWindow(projectText?: string): void
  onLoad(listener: (document: DocumentContent) => void): () => void
}
