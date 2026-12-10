// Prints report HTML to PDF in a hidden window that cannot run scripts.
import { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { reports } from './protocol'

export async function renderPDF(html: string, info: { creator?: string; title?: string; subject?: string } = {}): Promise<Uint8Array> {
  const token = randomUUID()
  reports.set(token, html)
  const window = new BrowserWindow({
    show: false,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  try {
    await window.loadURL(`app://report/${token}`)
    const printed = await window.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true })
    const pdf = await PDFDocument.load(printed)
    pdf.setCreator(info.creator ?? 'Camera Planner')
    if (info.title) pdf.setTitle(info.title)
    if (info.subject) pdf.setSubject(info.subject)
    return await pdf.save()
  } finally {
    reports.delete(token)
    window.destroy()
  }
}
