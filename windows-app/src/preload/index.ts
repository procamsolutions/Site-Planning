import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopAPI, DocumentContent, MenuAction } from '../shared/ipc'

function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: unknown, value: T) => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

const api: DesktopAPI = {
  license: {
    state: () => ipcRenderer.invoke('license:state'),
    signUp: (name, email, password) => ipcRenderer.invoke('license:signUp', name, email, password),
    signIn: (email, password) => ipcRenderer.invoke('license:signIn', email, password),
    verify: (code) => ipcRenderer.invoke('license:verify', code),
    resend: () => ipcRenderer.invoke('license:resend'),
    signOut: () => ipcRenderer.invoke('license:signOut'),
    startTrial: () => ipcRenderer.invoke('license:trial'),
    activate: (key) => ipcRenderer.invoke('license:activate', key),
    deactivate: () => ipcRenderer.invoke('license:deactivate'),
    retry: () => ipcRenderer.invoke('license:retry'),
    editor: () => ipcRenderer.invoke('license:editor'),
    open: (page) => ipcRenderer.send('license:open', page),
    onChange: (listener) => listen('license:changed', listener),
  },
  initialDocument: () => ipcRenderer.invoke('doc:initial'),
  setDirty: (dirty) => ipcRenderer.send('doc:dirty', dirty),
  save: (text, saveAs, suggestedName) => ipcRenderer.invoke('doc:save', text, saveAs, suggestedName),
  autosave: (text) => ipcRenderer.invoke('doc:autosave', text),
  searchAddress: (query) => ipcRenderer.invoke('map:search', query),
  pickFloorPlan: () => ipcRenderer.invoke('floorplan:pick'),
  pickPhotos: () => ipcRenderer.invoke('photos:pick'),
  exportCSV: (csv, title, schedule) => ipcRenderer.invoke('export:csv', csv, title, schedule),
  exportPDF: (html, title) => ipcRenderer.invoke('export:pdf', html, title),
  exportPortMapCSV: (csv, recorderName) => ipcRenderer.invoke('portmap:csv', csv, recorderName),
  exportPortMapPDF: (html, recorderName, data) => ipcRenderer.invoke('portmap:pdf', html, recorderName, data),
  pickPortMap: () => ipcRenderer.invoke('portmap:pick'),
  showLastExport: () => ipcRenderer.send('export:show'),
  mapStatus: () => ipcRenderer.invoke('map:status'),
  setMapKey: (key) => ipcRenderer.invoke('map:key', key),
  copyText: (text) => ipcRenderer.send('clipboard:write', text),
  onMenu: (listener) => listen<MenuAction>('menu', listener),
  reportError: (message) => ipcRenderer.send('app:error', message),
  reloadWindow: (projectText) => ipcRenderer.send('app:reload', projectText),
  onLoad: (listener) => listen<DocumentContent>('doc:load', listener),
}

contextBridge.exposeInMainWorld('api', api)
