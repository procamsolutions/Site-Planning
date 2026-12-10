import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, session, shell, type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { decodeCamPlan, CamPlanError } from '../shared/format/camplan'
import { PDF_DATA_PREFIX } from '../shared/export/portmap'
import type { DocumentContent, MenuAction, PhotoPick, PickResult, SaveResult } from '../shared/ipc'
import { safeWrite } from './safeWrite'
import { hasImageryKey, imageryStatus, loadImageryKey, setImageryKey, TILE_HOST } from './imagery'
import { registerScheme, serve } from './protocol'
import { renderPDF } from './report'
import * as check from './validate'

/** One window per project, as the Mac app does. */
interface Editor {
  window: BrowserWindow
  path?: string
  dirty: boolean
  ready: boolean
  pending?: DocumentContent
  closeAfterSave?: boolean
  lastExport?: string
}

const editors = new Map<number, Editor>()
const devServer = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL
const filesToOpen: string[] = []

app.enableSandbox()
registerScheme()

// Run on a Mac, this is a preview of the Windows app; say so, to tell it from the Mac app.
const APP_TITLE = process.platform === 'darwin' ? 'Site Planning (Windows version preview)' : 'Site Planning'
const displayName = (path?: string) => (path ? basename(path, extname(path)) : 'Untitled')

function updateTitle(editor: Editor): void {
  editor.window.setTitle(`${editor.dirty ? '*' : ''}${displayName(editor.path)} - ${APP_TITLE}`)
}

function createEditor(path?: string, pending?: DocumentContent): Editor {
  const window = new BrowserWindow({
    width: 1400, height: 900, minWidth: 1000, minHeight: 640, show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#f5f5f7', // no white flash in dark mode
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false,
    },
  })
  const editor: Editor = { window, path, pending, dirty: false, ready: false }
  const id = window.webContents.id
  editors.set(id, editor)
  updateTitle(editor)
  window.on('page-title-updated', (event) => event.preventDefault())
  window.once('ready-to-show', () => window.show())
  window.on('close', (event) => {
    if (!editor.dirty) return
    event.preventDefault()
    void confirmClose(editor)
  })
  window.on('closed', () => editors.delete(id))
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
  else if (response === 0) {
    editor.closeAfterSave = true
    send(editor, 'save')
  }
}

function send(editor: Editor | undefined, action: MenuAction): void {
  editor?.window.webContents.send('menu', action)
}

async function openProject(path: string): Promise<void> {
  const full = resolve(path)
  const open = [...editors.values()].find((e) => e.path === full)
  if (open) return open.window.focus()
  let content: DocumentContent
  try {
    if ((await stat(full)).size > check.MAX_DOCUMENT_CHARS) throw new CamPlanError('This file is too large to be a project.', 'invalid')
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
  if (!blank) createEditor(full, content)
  else {
    blank.path = full
    if (blank.ready) blank.window.webContents.send('doc:load', content)
    else blank.pending = content
    updateTitle(blank)
    blank.window.focus()
  }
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

function registerIPC(): void {
  ipcMain.handle('doc:initial', (event): DocumentContent | null => {
    const editor = senderOf(event)
    const content = editor.pending ?? null
    editor.pending = undefined
    editor.ready = true
    return content
  })

  ipcMain.on('doc:dirty', (event, dirty) => {
    const editor = senderOf(event)
    editor.dirty = check.flag(dirty)
    updateTitle(editor)
  })

  ipcMain.handle('doc:save', async (event, text, saveAs, suggestedName): Promise<SaveResult> => {
    const editor = senderOf(event)
    const closing = editor.closeAfterSave
    editor.closeAfterSave = false
    const content = check.text(text, check.MAX_DOCUMENT_CHARS)
    try {
      decodeCamPlan(content) // Never write something that couldn't be opened again.
    } catch (error) {
      return { status: 'error', message: `The project couldn’t be saved: ${(error as Error).message}` }
    }
    let path = check.flag(saveAs) ? undefined : editor.path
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
    const result = await writeFile(path, content, true)
    if (result.status === 'saved') {
      editor.path = path
      editor.dirty = false
      app.addRecentDocument(path)
      updateTitle(editor)
      if (closing) setImmediate(() => editor.window.destroy())
      return { status: 'saved', name: displayName(path) }
    }
    return result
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

  ipcMain.handle('floorplan:pick', (event) =>
    pickFile(senderOf(event), 'Floor plan (PNG, JPEG, PDF)', ['png', 'jpg', 'jpeg', 'pdf']))
  ipcMain.handle('portmap:pick', (event) => pickFile(senderOf(event), 'Port map (CSV or PDF)', ['csv', 'pdf', 'txt']))

  ipcMain.handle('photos:pick', async (event): Promise<PhotoPick> => {
    const editor = senderOf(event)
    const result = await dialog.showOpenDialog(editor.window, {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Photos', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'] }],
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

  ipcMain.handle('export:csv', (event, csv, title) => {
    const editor = senderOf(event)
    const content = check.text(csv, check.MAX_REPORT_CHARS)
    return exportFile(editor, check.fileName(check.text(title, 10_000), ' Camera Schedule.csv'), 'csv', async () => content)
  })

  ipcMain.handle('export:pdf', (event, html, title) => {
    const editor = senderOf(event)
    const content = check.text(html, check.MAX_REPORT_CHARS)
    return exportFile(editor, check.fileName(check.text(title, 10_000), ' Site Report.pdf'), 'pdf', () => renderPDF(content))
  })

  ipcMain.handle('portmap:csv', (event, csv, recorder) => {
    const editor = senderOf(event)
    const content = check.text(csv, check.MAX_REPORT_CHARS)
    return exportFile(editor, check.fileName(check.text(recorder, 10_000), ' Port Map.csv'), 'csv', async () => content)
  })

  ipcMain.handle('portmap:pdf', (event, html, recorder, data) => {
    const editor = senderOf(event)
    const page = check.text(html, check.MAX_REPORT_CHARS)
    const name = check.text(recorder, 10_000)
    const subject = PDF_DATA_PREFIX + Buffer.from(check.text(data, check.MAX_REPORT_CHARS), 'utf8').toString('base64')
    return exportFile(editor, check.fileName(name, ' Port Map.pdf'), 'pdf',
      () => renderPDF(page, { creator: 'Site Planning', title: `${name} – Network Port Map`, subject }))
  })

  ipcMain.on('clipboard:write', (event, value) => {
    senderOf(event)
    clipboard.writeText(check.text(value, 10_000))
  })

  ipcMain.handle('map:status', (event) => {
    senderOf(event)
    return imageryStatus()
  })

  ipcMain.handle('map:key', (event, value) => {
    senderOf(event)
    const entered = check.text(value, 4000).trim()
    if (!/^[\x21-\x7e]*$/.test(entered)) throw new Error('Invalid request')
    return setImageryKey(entered)
  })

  ipcMain.on('export:show', (event) => {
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
        { type: 'separator' },
        item('Import Floor Plan…', 'importFloorPlan'),
        item('Export Installation Package…', 'export', 'CmdOrCtrl+Shift+E'),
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
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }]),
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// MARK: - Lifecycle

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
    serve(join(import.meta.dirname, '../renderer'), devServer ? new URL(devServer).origin : 'app://bundle')
    await loadImageryKey()
    // Project data stays on this computer. The only network use is imagery tiles, and only
    // once the user has entered a key. No permissions are ever granted.
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    session.defaultSession.setPermissionCheckHandler(() => false)
    session.defaultSession.webRequest.onBeforeRequest(({ url }, callback) => {
      const local = /^(app|blob|data|devtools|file):/.test(url)
      const dev = !!devServer && new URL(url).host === new URL(devServer).host
      const imagery = hasImageryKey() && url.startsWith(TILE_HOST)
      callback({ cancel: !local && !dev && !imagery })
    })
    registerIPC()
    buildMenu()
    const files = [...check.projectArguments(process.argv), ...filesToOpen.splice(0)]
    for (const file of files) await openProject(file)
    if (!editors.size) createEditor()
  })
}
