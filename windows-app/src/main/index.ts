import { app, BrowserWindow, clipboard, crashReporter, dialog, ipcMain, Menu, nativeTheme, screen, session, shell, type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron'
import { randomUUID } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { arch, release } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { decodeCamPlan, CamPlanError } from '../shared/format/camplan'
import { PDF_DATA_PREFIX } from '../shared/export/portmap'
import type { AutosaveResult, DocumentContent, MenuAction, PhotoPick, PickResult, SaveResult } from '../shared/ipc'
import { safeWrite } from './safeWrite'
import { changedOnDisk, listRecoveries, readAutosaveSetting, removeRecovery, stampOf, writeAutosaveSetting, writeRecovery, writeRecoverySync, type Stamp } from './autosave'
import { describe, log, logFolder, recentLog, startLog } from './log'
import { CASCADE, fitBounds, minimumFor, readWindowState, writeWindowState, type WindowState } from './windowState'
import { readSoftware3D, writeSoftware3D } from './graphics'
import { checkForUpdatesNow, startUpdates } from './updates'
import { hasImageryKey, imageryStatus, KEYED_HOSTS, loadImageryKey, PUBLIC_HOSTS, setImageryKey } from './imagery'
import { GEOCODER, searchAddress } from './search'
import { registerScheme, serve } from './protocol'
import { renderPDF } from './report'
import * as check from './validate'
import { LicenseError, LicenseManager, SERVER } from './license'

/** One window per project, as the Mac app does. */
interface Editor {
  window: BrowserWindow
  path?: string
  dirty: boolean
  ready: boolean
  pending?: DocumentContent
  closeAfterSave?: boolean
  lastExport?: string
  /** The file as we last read or wrote it, to notice changes made by others. */
  stamp?: Stamp
  /** Names this window's recovery copy. */
  recoveryID: string
  /** Set after the first autosave, so the .bak keeps the version from before it. */
  backedUp?: boolean
  /** A save failed, so closing must ask instead of saving silently. */
  saveFailed?: boolean
  /** Writes happen one at a time. */
  writing: Promise<unknown>
  /** The newest project text the window sent (save or autosave), to rescue after a crash. */
  lastText?: string
  /** The page crashed or stopped responding: closing mustn't wait for it. */
  broken?: boolean
  /** Closed without its changes saved, so its recovery copy must stay for next time. */
  keepRecovery?: boolean
  closeTimer?: NodeJS.Timeout
}

const editors = new Map<number, Editor>()
const devServer = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const filesToOpen: string[] = []
let autosave = true
const settingsFile = () => join(app.getPath('userData'), 'settings.json')
const recoveryFolder = () => join(app.getPath('userData'), 'recovery')
const forgetRecovery = (id: string) => removeRecovery(recoveryFolder(), id).catch(() => {})
const windowStateFile = () => join(app.getPath('userData'), 'window.json')
const graphicsFile = () => join(app.getPath('userData'), 'graphics.json')
let windowState: WindowState = {}
/** Windows is logging off or shutting down: nothing may hold it up. */
let endingSession = false

// Problems go to a log file for support instead of an error box full of code.
process.on('uncaughtException', (error) => log.error('Unexpected error', error))
process.on('unhandledRejection', (reason) => log.error('Unhandled rejection', reason))
// Crash dumps stay on this computer (Help › Show Logs points at them); nothing is uploaded.
crashReporter.start({ uploadToServer: false })
// Chosen at launch: draw 3D in software on computers whose graphics driver can't.
const software3D = readSoftware3D(graphicsFile())
if (software3D) {
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('enable-unsafe-swiftshader')
}

function inTurn<T>(editor: Editor, work: () => Promise<T>): Promise<T> {
  const next = editor.writing.then(work, work)
  editor.writing = next.catch(() => {})
  return next
}

app.enableSandbox()
registerScheme()

// Run on a Mac, this is a preview of the Windows app; say so, to tell it from the Mac app.
const APP_TITLE = process.platform === 'darwin' ? 'Auvren (Windows version preview)' : 'Auvren'
const displayName = (path?: string) => (path ? basename(path, extname(path)) : 'Untitled')

function updateTitle(editor: Editor): void {
  editor.window.setTitle(`${editor.dirty ? '*' : ''}${displayName(editor.path)} - ${APP_TITLE}`)
}

/** The remembered size and place, fitted to the screen it's on and stepped from open windows. */
function placement() {
  const saved = windowState.bounds
  const area = (saved ? screen.getDisplayMatching(saved) : screen.getPrimaryDisplay()).workArea
  const bounds = fitBounds(saved, area, editors.size * CASCADE)
  return { ...bounds, ...(() => { const m = minimumFor(area); return { minWidth: m.width, minHeight: m.height } })() }
}

function rememberPlacement(window: BrowserWindow): void {
  if (window.isDestroyed() || window.isMinimized()) return
  windowState = { bounds: window.getNormalBounds(), maximized: window.isMaximized() }
  void writeWindowState(windowStateFile(), windowState).catch(() => {})
}

/** Keeps the window's newest known text as a recovery copy, at once. */
function keepForRecovery(editor: Editor): void {
  if (!editor.dirty) return
  editor.keepRecovery = true
  if (!editor.lastText) return
  try {
    writeRecoverySync(recoveryFolder(), editor.recoveryID, editor.lastText)
  } catch (error) {
    log.error('Recovery copy not written', error)
  }
}

/** Loads the page again with the newest text we have, so nothing typed before a crash is lost. */
function reloadEditor(editor: Editor): void {
  let text = editor.lastText
  if (!text && editor.path) {
    try { text = readFileSync(editor.path, 'utf8') } catch { /* starts empty */ }
  }
  editor.pending = text ? { text, name: displayName(editor.path), unsaved: editor.dirty } : undefined
  editor.ready = false
  editor.broken = false
  void editor.window.loadURL(devServer ?? 'app://bundle/index.html')
}

/** Asks what to do with a window whose page crashed or stopped responding. */
async function rescue(editor: Editor, hung: boolean): Promise<void> {
  editor.broken = true
  keepForRecovery(editor)
  if (editor.window.isDestroyed()) return
  const buttons = hung ? ['Wait', 'Reload Window', 'Close Window'] : ['Reload Window', 'Close Window']
  const { response } = await dialog.showMessageBox(editor.window, {
    type: 'warning', buttons, defaultId: hung ? 0 : 0, cancelId: hung ? 0 : 1, noLink: true,
    message: hung ? 'This window isn’t responding.' : 'This window stopped working.',
    detail: editor.dirty
      ? 'Your recent changes are kept and come back when you reload the window or open Auvren again.'
      : 'Nothing unsaved was lost.',
  })
  if (editor.window.isDestroyed()) return
  const choice = buttons[response]
  if (choice === 'Wait') { editor.broken = false; return }
  if (choice === 'Reload Window') {
    if (hung) editor.window.webContents.forcefullyCrashRenderer()
    reloadEditor(editor)
  } else editor.window.destroy()
}

function createEditor(path?: string, pending?: DocumentContent, recoveryID: string = randomUUID()): Editor {
  const window = new BrowserWindow({
    ...placement(), show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#f5f5f7', // no white flash in dark mode
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false,
    },
  })
  const editor: Editor = { window, path, pending, dirty: !!pending?.unsaved, ready: false, recoveryID, writing: Promise.resolve() }
  const id = window.webContents.id
  editors.set(id, editor)
  updateTitle(editor)
  window.on('page-title-updated', (event) => event.preventDefault())
  window.once('ready-to-show', () => {
    if (windowState.maximized && editors.size === 1) window.maximize()
    window.show()
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return
    log.error(`Window page ended: ${details.reason} (exit code ${details.exitCode})`)
    void rescue(editor, false)
  })
  window.on('unresponsive', () => {
    log.warn('Window stopped responding')
    if (!editor.broken) void rescue(editor, true)
  })
  window.on('responsive', () => { editor.broken = false })
  window.on('close', (event) => {
    rememberPlacement(window)
    if (!editor.dirty) return
    // A crashed or frozen page can't save, and Windows shutting down can't wait: keep a copy instead.
    if (editor.broken || endingSession) return keepForRecovery(editor)
    event.preventDefault()
    // As on the Mac, a project with a file is saved on closing rather than asked about.
    if (autosave && editor.path && !editor.saveFailed) {
      closeAfterSaving(editor)
    } else void confirmClose(editor)
  })
  // A window closed normally leaves nothing to recover.
  window.on('closed', () => {
    editors.delete(id)
    clearTimeout(editor.closeTimer)
    if (editor.keepRecovery) return
    // At once, because the app may be about to quit; and again after any write still under way.
    try { rmSync(join(recoveryFolder(), `${editor.recoveryID}.camplan`), { force: true }) } catch { /* tried again below */ }
    void inTurn(editor, () => forgetRecovery(editor.recoveryID))
  })
  // Windows logging off or shutting down: keep unsaved work as recovery copies and let it go.
  window.on('query-session-end', () => {
    endingSession = true
    for (const each of editors.values()) keepForRecovery(each)
  })
  void window.loadURL(devServer ?? 'app://bundle/index.html')
  return editor
}

async function confirmClose(editor: Editor): Promise<void> {
  const { response } = await dialog.showMessageBox(editor.window, {
    type: 'warning', buttons: ['Save', 'Don’t Save', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
    message: `Save changes to “${displayName(editor.path)}”?`,
    detail: 'Your changes will be lost if you don’t save them.',
  })
  if (response === 1) editor.window.destroy()
  else if (response === 0) closeAfterSaving(editor)
}

/** Asks the window to save, then close. If the save never arrives, closing stops waiting. */
function closeAfterSaving(editor: Editor): void {
  editor.closeAfterSave = true
  clearTimeout(editor.closeTimer)
  editor.closeTimer = setTimeout(() => {
    if (!editor.closeAfterSave) return
    editor.closeAfterSave = false
    log.warn('Save before closing never arrived')
  }, 20_000)
  send(editor, 'save')
}

function send(editor: Editor | undefined, action: MenuAction): void {
  editor?.window.webContents.send('menu', action)
}

async function openProject(path: string): Promise<void> {
  const full = resolve(path)
  const open = [...editors.values()].find((e) => e.path === full)
  if (open) return show(open.window)
  let content: DocumentContent
  let stamp: Stamp | undefined
  try {
    if ((await stat(full)).size > check.MAX_DOCUMENT_CHARS) throw new CamPlanError('This file is too large to be a project.', 'invalid')
    stamp = await stampOf(full)
    const text = await readFile(full, 'utf8')
    decodeCamPlan(text) // Refuse unreadable files before any window can save over them.
    content = { text, name: displayName(full) }
  } catch (error) {
    const reason = error instanceof CamPlanError ? error.message : 'The file couldn’t be read.'
    dialog.showErrorBox(`Couldn’t open “${basename(full)}”`, reason)
    return
  }
  // Reuse an untouched new window rather than leaving it behind.
  const blank = [...editors.values()].find((e) => !e.path && !e.dirty && !e.pending)
  if (!blank) createEditor(full, content).stamp = stamp
  else {
    blank.path = full
    blank.stamp = stamp
    if (blank.ready) blank.window.webContents.send('doc:load', content)
    else blank.pending = content
    updateTitle(blank)
    show(blank.window)
  }
}

/** Brings a window to the front, restoring it first if it was minimized. */
function show(window: BrowserWindow): void {
  if (window.isMinimized()) window.restore()
  window.focus()
}

async function chooseAndOpen(): Promise<void> {
  const parent = BrowserWindow.getFocusedWindow()
  const options: Electron.OpenDialogOptions = {
    properties: ['openFile', 'multiSelections'], filters: [{ name: 'Camera Plan', extensions: ['camplan'] }],
  }
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options)
  for (const path of result.filePaths) await openProject(path)
}

// MARK: - IPC

/** The editor that sent a message, only if it came from our own page's top frame. */
function senderOf(event: IpcMainInvokeEvent | IpcMainEvent): Editor {
  const editor = editors.get(event.sender.id)
  const frame = event.senderFrame
  if (!editor || !frame || frame !== event.sender.mainFrame || !check.isAppURL(frame.url, devServer)) {
    throw new Error('Untrusted sender')
  }
  return editor
}

async function writeFile(path: string, data: string | Uint8Array, backup: boolean): Promise<SaveResult> {
  try {
    await safeWrite(path, data, { backup })
    return { status: 'saved', name: basename(path) }
  } catch (error) {
    return { status: 'error', message: (error as Error).message }
  }
}

export const license = new LicenseManager()

/** Runs a license action for the window and reports a refusal as a message, never a stack. */
async function licenseCall(work: () => Promise<void>): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    await work()
    return { ok: true }
  } catch (error) {
    return { ok: false, message: error instanceof LicenseError ? error.message : 'Something went wrong. Try again.' }
  }
}

/** Text from the window: a string of sane length, or the call is refused. */
const field = (value: unknown, max: number): string => {
  if (typeof value !== 'string' || value.length > max) throw new Error('Invalid argument')
  return value
}

/** A request from the window; a refusal is logged and returned as a rejection, never a crash. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await listener(event, ...args)
    } catch (error) {
      log.warn(`Refused ${channel}`, error)
      throw error
    }
  })
}

/** A message from the window that needs no answer; a bad one is logged and ignored. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function on(channel: string, listener: (event: IpcMainEvent, ...args: any[]) => void): void {
  ipcMain.on(channel, (event, ...args) => {
    try {
      listener(event, ...args)
    } catch (error) {
      log.warn(`Ignored ${channel}`, error)
    }
  })
}

function registerLicenseIPC(): void {
  handle('license:state', (event) => { senderOf(event); return license.state() })
  handle('license:signUp', (event, name, email, password) => {
    senderOf(event)
    return licenseCall(() => license.signUp(field(name, 80), field(email, 254), field(password, 200)))
  })
  handle('license:signIn', (event, email, password) => {
    senderOf(event)
    return licenseCall(() => license.signIn(field(email, 254), field(password, 200)))
  })
  handle('license:verify', (event, code) => { senderOf(event); return licenseCall(() => license.verify(field(code, 12))) })
  handle('license:resend', (event) => { senderOf(event); return licenseCall(() => license.resend()) })
  handle('license:signOut', (event) => { senderOf(event); return licenseCall(() => license.signOut()) })
  handle('license:trial', (event) => { senderOf(event); return licenseCall(() => license.startTrial()) })
  handle('license:activate', (event, key) => { senderOf(event); return licenseCall(() => license.activate(field(key, 80))) })
  handle('license:deactivate', (event) => { senderOf(event); return licenseCall(() => license.deactivate()) })
  handle('license:retry', (event) => { senderOf(event); return licenseCall(() => license.retry()) })
  handle('license:editor', (event) => { senderOf(event); return license.editor })
  // Only these two pages of our own website, in the default browser.
  on('license:open', (event, page) => {
    senderOf(event)
    if (page === 'account' || page === 'purchase') void shell.openExternal(`${SERVER}/${page}.html`)
  })
  license.onChange((state) => {
    for (const editor of editors.values()) if (editor.ready) editor.window.webContents.send('license:changed', state)
  })
}

function registerIPC(): void {
  registerLicenseIPC()
  handle('doc:initial', (event): DocumentContent | null => {
    const editor = senderOf(event)
    const content = editor.pending ?? null
    editor.pending = undefined
    editor.ready = true
    return content
  })

  on('doc:dirty', (event, dirty) => {
    const editor = senderOf(event)
    editor.dirty = check.flag(dirty)
    if (!editor.dirty) void inTurn(editor, () => forgetRecovery(editor.recoveryID))
    updateTitle(editor)
  })

  handle('doc:save', async (event, text, saveAs, suggestedName): Promise<SaveResult> => {
    const editor = senderOf(event)
    const closing = editor.closeAfterSave
    editor.closeAfterSave = false
    const content = check.text(text, check.MAX_DOCUMENT_CHARS)
    try {
      decodeCamPlan(content) // Never write something that couldn't be opened again.
    } catch (error) {
      log.warn('Save refused: the project didn’t check out', error)
      return { status: 'error', message: `The project couldn’t be saved: ${(error as Error).message}` }
    }
    editor.lastText = content
    let path = check.flag(saveAs) ? undefined : editor.path
    if (path && await changedOnDisk(path, editor.stamp)) {
      const { response } = await dialog.showMessageBox(editor.window, {
        type: 'warning', buttons: ['Save As…', 'Replace', 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
        message: `“${displayName(path)}” was changed by another program.`,
        detail: 'Replacing it keeps that version in a .bak file beside it.',
      })
      if (response === 2) return { status: 'cancelled' }
      if (response === 0) path = undefined
      else editor.backedUp = false
    }
    if (!path) {
      const result = await dialog.showSaveDialog(editor.window, {
        defaultPath: editor.path ?? check.fileName(check.text(suggestedName, 10_000), '.camplan'),
        filters: [{ name: 'Camera Plan', extensions: ['camplan'] }],
      })
      if (result.canceled || !result.filePath) return { status: 'cancelled' }
      path = resolve(check.withExtension(result.filePath, '.camplan'))
      if ([...editors.values()].some((e) => e !== editor && e.path === path)) {
        return { status: 'error', message: 'That project is open in another window.' }
      }
    }
    const target = path
    const result = await inTurn(editor, () => writeFile(target, content, true))
    editor.saveFailed = result.status !== 'saved'
    if (result.status === 'error') log.warn(`Save failed: ${result.message}`)
    if (result.status === 'saved') {
      editor.path = path
      editor.stamp = await stampOf(path)
      editor.backedUp = false
      editor.dirty = false
      void inTurn(editor, () => forgetRecovery(editor.recoveryID))
      app.addRecentDocument(path)
      updateTitle(editor)
      if (closing) setImmediate(() => editor.window.destroy())
      return { status: 'saved', name: displayName(path) }
    }
    return result
  })

  handle('doc:autosave', async (event, text): Promise<AutosaveResult> => {
    const editor = senderOf(event)
    const content = check.text(text, check.MAX_DOCUMENT_CHARS)
    try {
      decodeCamPlan(content)
    } catch (error) {
      log.warn('Autosave refused: the project didn’t check out', error)
      return { status: 'error', message: `The project couldn’t be saved: ${(error as Error).message}` }
    }
    editor.lastText = content
    return inTurn(editor, async () => {
      // Untitled work, or autosave switched off: keep a copy to restore after a crash.
      const recover = () => writeRecovery(recoveryFolder(), editor.recoveryID, content)
      try {
        const path = editor.path
        if (!autosave || !path) {
          await recover()
          return { status: 'recovery' }
        }
        if (await changedOnDisk(path, editor.stamp)) {
          await recover()
          editor.saveFailed = true
          return { status: 'conflict', message: `“${displayName(path)}” was changed by another program, so it wasn’t saved over. Choose Save to decide what to do.` }
        }
        const result = await writeFile(path, content, !editor.backedUp)
        if (result.status !== 'saved') {
          await recover()
          editor.saveFailed = true
          return { status: 'error', message: result.status === 'error' ? result.message : 'The project couldn’t be saved.' }
        }
        editor.backedUp = true
        editor.saveFailed = false
        editor.stamp = await stampOf(path)
        await forgetRecovery(editor.recoveryID)
        return { status: 'saved' }
      } catch (error) {
        log.error('Recovery copy not written', error)
        return { status: 'error', message: 'The recovery copy couldn’t be written. Save the project now.' }
      }
    })
  })

  handle('map:search', (event, query) => {
    senderOf(event)
    return searchAddress(check.text(query, 200).trim())
  })

  /** One file chosen in a native dialog, returned as bytes. The window never names paths. */
  async function pickFile(editor: Editor, name: string, extensions: string[]): Promise<PickResult> {
    const result = await dialog.showOpenDialog(editor.window, {
      properties: ['openFile'], filters: [{ name, extensions }],
    })
    const path = result.filePaths[0]
    if (!path) return null
    try {
      if ((await stat(path)).size > check.MAX_IMPORT_BYTES) return { error: 'The file is larger than 100 MB.' }
      return { name: basename(path), data: (await readFile(path)).toString('base64') }
    } catch {
      return { error: 'The file couldn’t be read.' }
    }
  }

  handle('floorplan:pick', (event) =>
    pickFile(senderOf(event), 'Floor plan (PNG, JPEG, HEIC, PDF)', ['png', 'jpg', 'jpeg', 'heic', 'heif', 'pdf']))
  handle('portmap:pick', (event) => pickFile(senderOf(event), 'Port map (CSV or PDF)', ['csv', 'pdf', 'txt']))

  handle('photos:pick', async (event): Promise<PhotoPick> => {
    const editor = senderOf(event)
    const result = await dialog.showOpenDialog(editor.window, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Photos', extensions: ['jpg', 'jpeg', 'png', 'heic', 'heif', 'webp', 'gif', 'bmp'] }],
    })
    const files: PhotoPick['files'] = []
    let total = 0
    for (const path of result.filePaths) {
      try {
        const { size } = await stat(path)
        if (size > check.MAX_IMPORT_BYTES || (total += size) > 4 * check.MAX_IMPORT_BYTES) continue
        files.push({ name: basename(path), data: (await readFile(path)).toString('base64') })
      } catch { /* counted as skipped */ }
    }
    return { files, skipped: result.filePaths.length - files.length }
  })

  async function exportFile(editor: Editor, name: string, kind: 'csv' | 'pdf', make: () => Promise<string | Uint8Array>): Promise<SaveResult> {
    const result = await dialog.showSaveDialog(editor.window, {
      defaultPath: name, filters: [{ name: kind.toUpperCase(), extensions: [kind] }],
    })
    if (result.canceled || !result.filePath) return { status: 'cancelled' }
    const path = check.withExtension(result.filePath, `.${kind}`)
    let data: string | Uint8Array
    try {
      data = await make()
    } catch {
      return { status: 'error', message: `The ${kind.toUpperCase()} couldn’t be created.` }
    }
    const written = await writeFile(path, data, false)
    if (written.status === 'saved') editor.lastExport = path
    return written
  }

  handle('export:csv', (event, csv, title, schedule) => {
    const editor = senderOf(event)
    const content = check.text(csv, check.MAX_REPORT_CHARS)
    // Only the two known schedules; anything else is refused rather than used in a file name.
    if (schedule !== undefined && schedule !== 'camera' && schedule !== 'device') throw new Error('Invalid schedule')
    const suffix = schedule === 'device' ? ' Office Device Schedule.csv' : ' Camera Schedule.csv'
    return exportFile(editor, check.fileName(check.text(title, 10_000), suffix), 'csv', async () => content)
  })

  handle('export:pdf', (event, html, title) => {
    const editor = senderOf(event)
    const content = check.text(html, check.MAX_REPORT_CHARS)
    return exportFile(editor, check.fileName(check.text(title, 10_000), ' Site Report.pdf'), 'pdf', () => renderPDF(content))
  })

  handle('portmap:csv', (event, csv, recorder) => {
    const editor = senderOf(event)
    const content = check.text(csv, check.MAX_REPORT_CHARS)
    return exportFile(editor, check.fileName(check.text(recorder, 10_000), ' Port Map.csv'), 'csv', async () => content)
  })

  handle('portmap:pdf', (event, html, recorder, data) => {
    const editor = senderOf(event)
    const page = check.text(html, check.MAX_REPORT_CHARS)
    const name = check.text(recorder, 10_000)
    const subject = PDF_DATA_PREFIX + Buffer.from(check.text(data, check.MAX_REPORT_CHARS), 'utf8').toString('base64')
    return exportFile(editor, check.fileName(name, ' Port Map.pdf'), 'pdf',
      () => renderPDF(page, { creator: 'Auvren', title: `${name} – Network Port Map`, subject }))
  })

  on('clipboard:write', (event, value) => {
    senderOf(event)
    clipboard.writeText(check.text(value, 10_000))
  })

  handle('map:status', (event) => {
    senderOf(event)
    return imageryStatus()
  })

  handle('map:key', (event, value) => {
    senderOf(event)
    const entered = check.text(value, 4000).trim()
    if (!/^[\x21-\x7e]*$/.test(entered)) throw new Error('Invalid request')
    return setImageryKey(entered)
  })

  // The window's own errors, for the log. Text only, and short.
  on('app:error', (event, message) => {
    senderOf(event)
    log.error(`Window: ${check.text(message, 4000)}`)
  })

  // "Reload" after the window hit an error: start its page again with its newest project text.
  on('app:reload', (event, text) => {
    const editor = senderOf(event)
    if (typeof text === 'string' && text.length <= check.MAX_DOCUMENT_CHARS) {
      try {
        decodeCamPlan(text)
        editor.lastText = text
      } catch { /* keeps the last good copy */ }
    }
    keepForRecovery(editor)
    reloadEditor(editor)
  })

  on('export:show', (event) => {
    const { lastExport } = senderOf(event)
    if (lastExport) shell.showItemInFolder(lastExport)
  })
}

// MARK: - Menu

function buildMenu(): void {
  const toFocused = (action: MenuAction): MenuItemConstructorOptions['click'] => (_item, window) => {
    const target = (window as BrowserWindow | undefined) ?? BrowserWindow.getFocusedWindow()
    send(target ? editors.get(target.webContents.id) : undefined, action)
  }
  const item = (label: string, action: MenuAction, accelerator?: string, registerAccelerator = true): MenuItemConstructorOptions =>
    ({ id: action, label, accelerator, registerAccelerator, click: toFocused(action) })
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
    {
      label: '&File',
      submenu: [
        { label: 'New', accelerator: 'CmdOrCtrl+N', click: () => { createEditor() } },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => { void chooseAndOpen() } },
        { type: 'separator' },
        item('Save', 'save', 'CmdOrCtrl+S'),
        item('Save As…', 'saveAs', 'CmdOrCtrl+Shift+S'),
        {
          id: 'autosave', label: 'Autosave', type: 'checkbox', checked: autosave,
          click: (entry) => {
            autosave = entry.checked
            void writeAutosaveSetting(settingsFile(), autosave).catch(() => {})
          },
        },
        { type: 'separator' },
        item('Import Floor Plan…', 'importFloorPlan'),
        item('Export Installation Package…', 'export', 'CmdOrCtrl+Shift+E'),
        { type: 'separator' },
        item('Project History…', 'history'),
        item('Account & License…', 'account'),
        { type: 'separator' },
        { role: 'close' },
        { role: 'quit' },
      ],
    },
    {
      label: '&Edit',
      submenu: [
        item('Undo', 'undo', 'CmdOrCtrl+Z'),
        item('Redo', 'redo', 'CmdOrCtrl+Y'),
        { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        { type: 'separator' },
        // Handled in the window so Delete still works inside text fields.
        item('Delete', 'delete', 'Delete', false),
      ],
    },
    {
      label: '&View',
      submenu: [
        item('Zoom In', 'zoomIn', 'CmdOrCtrl+='),
        item('Zoom Out', 'zoomOut', 'CmdOrCtrl+-'),
        item('Zoom to Fit', 'zoomFit', 'CmdOrCtrl+0'),
        { type: 'separator' },
        item('Toggle Inspector', 'toggleInspector'),
        {
          id: 'software3D', label: 'Use Software 3D', type: 'checkbox', checked: software3D,
          click: (entry) => { void switchSoftware3D(entry.checked) },
        },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }]),
      ],
    },
    {
      label: '&Help',
      submenu: [
        { label: 'Check for Updates…', click: (_item, window) => { void checkForUpdatesNow(window as BrowserWindow | undefined) } },
        { label: 'Auvren Website', click: () => { void shell.openExternal(SERVER) } },
        { type: 'separator' },
        { label: 'Show Logs', click: () => { const folder = logFolder(); if (folder) void shell.openPath(folder) } },
        { label: 'Copy Diagnostics', click: () => clipboard.writeText(diagnostics()) },
        { type: 'separator' },
        { label: 'Third-Party Notices', click: () => { void shell.openPath(noticesFile()) } },
        { label: 'About Auvren', click: (_item, window) => { void about(window as BrowserWindow | undefined) } },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/** The open-source notices: beside the app when installed, generated in build/ in development. */
const noticesFile = () => app.isPackaged
  ? join(process.resourcesPath, 'licenses', 'THIRD-PARTY-NOTICES.txt')
  : join(app.getAppPath(), 'build', 'notices', 'THIRD-PARTY-NOTICES.txt')

async function about(parent?: BrowserWindow): Promise<void> {
  const options: Electron.MessageBoxOptions = {
    type: 'info', buttons: ['OK'], noLink: true, message: `Auvren ${app.getVersion()}`,
    detail: `CCTV planning for installers.\n© 2026 Pro Cam Solutions.\n\nElectron ${process.versions.electron}\n\nOpen-source software: Help › Third-Party Notices.`,
  }
  await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options))
}

/** Facts support needs, with no project content, logins or account details. */
function diagnostics(): string {
  const gpu = Object.entries(app.getGPUFeatureStatus()).map(([k, v]) => `${k}=${v}`).join(', ')
  return [
    `Auvren ${app.getVersion()}`,
    `Windows ${release()} ${arch()} · Electron ${process.versions.electron} · Chrome ${process.versions.chrome}`,
    `Software 3D: ${software3D ? 'on' : 'off'} · Autosave: ${autosave ? 'on' : 'off'} · Windows open: ${editors.size}`,
    `Graphics: ${gpu}`,
    `Crash dumps: ${app.getPath('crashDumps')}`,
    '', 'Recent log:', recentLog(),
  ].join('\n')
}

async function switchSoftware3D(on: boolean): Promise<void> {
  await writeSoftware3D(graphicsFile(), on).catch((error) => log.error('Graphics setting not saved', error))
  const { response } = await dialog.showMessageBox({
    type: 'info', buttons: ['Restart Now', 'Later'], defaultId: 0, cancelId: 1, noLink: true,
    message: on ? 'Auvren will draw 3D in software after it restarts.' : 'Auvren will use the graphics card for 3D after it restarts.',
    detail: 'Restarting closes every window; projects with a file are saved first.',
  })
  if (response === 0) {
    app.relaunch()
    app.quit()
  }
}

// MARK: - Lifecycle

/** Offers back work that a crash or power cut would otherwise have lost. */
async function offerRecovery(): Promise<void> {
  const found = await listRecoveries(recoveryFolder())
  const parent = [...editors.values()][0]
  if (!found.length || !parent) return
  const { response } = await dialog.showMessageBox(parent.window, {
    type: 'question', buttons: ['Restore', 'Not Now', 'Delete'], defaultId: 0, cancelId: 1, noLink: true,
    message: found.length === 1 ? 'Restore your unsaved project?' : `Restore your ${found.length} unsaved projects?`,
    detail: `Auvren didn’t close normally. The newest copy is from ${found[0].savedAt.toLocaleString()}. Restored projects open untitled, so nothing is overwritten until you save.`,
  })
  // The first restored project fills the empty window the question was asked over.
  let blank = !parent.path && !parent.dirty && !parent.pending ? parent : undefined
  for (const copy of response === 1 ? [] : found) {
    if (response === 2) {
      await forgetRecovery(copy.id)
      continue
    }
    try {
      decodeCamPlan(copy.text)
    } catch {
      continue // Left on disk.
    }
    const content = { text: copy.text, name: 'Recovered', unsaved: true }
    if (!blank) {
      createEditor(undefined, content, copy.id)
      continue
    }
    blank.recoveryID = copy.id
    blank.dirty = true
    if (blank.ready) blank.window.webContents.send('doc:load', content)
    else blank.pending = content
    updateTitle(blank)
    blank = undefined
  }
}

function openFromSystem(path: string): void {
  if (app.isReady()) void openProject(path)
  else filesToOpen.push(path)
}

app.on('open-file', (event, path) => {
  event.preventDefault()
  openFromSystem(path)
})

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
})

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', (_event, argv, directory) => {
    const files = check.projectArguments(argv)
    if (files.length) for (const file of files) openFromSystem(resolve(directory, file))
    else createEditor()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('activate', () => {
    if (!editors.size) createEditor()
  })

  void app.whenReady().then(async () => {
    app.setAppUserModelId('com.procamsolutions.siteplanning')
    startLog(join(app.getPath('userData'), 'logs'))
    log.info(`Started ${app.getVersion()} (Electron ${process.versions.electron}, software 3D ${software3D ? 'on' : 'off'})`)
    windowState = readWindowState(windowStateFile())
    serve(join(import.meta.dirname, '../renderer'), devServer ? new URL(devServer).origin : 'app://bundle')
    await loadImageryKey()
    autosave = await readAutosaveSetting(settingsFile())
    // Project data stays on this computer. The only network use is the satellite view's
    // imagery and its address search, and the account and license checks (made by this
    // process with Node's fetch, never by the window). No permissions are ever granted.
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    session.defaultSession.webRequest.onBeforeRequest(({ url }, callback) => {
      const local = /^(app|blob|data|devtools|file):/.test(url)
      const dev = !!devServer && new URL(url).host === new URL(devServer).host
      // The window itself can't reach these: its content policy only allows its own pages.
      const maps = [...PUBLIC_HOSTS, GEOCODER].some((host) => url.startsWith(host))
        || (hasImageryKey() && KEYED_HOSTS.some((host) => url.startsWith(host)))
      callback({ cancel: !local && !dev && !maps })
    })
    registerIPC()
    await license.start()
    buildMenu()
    startUpdates()
    const files = [...check.projectArguments(process.argv), ...filesToOpen.splice(0)]
    for (const file of files) await openProject(file)
    if (!editors.size) createEditor()
    await offerRecovery()
  })
}
