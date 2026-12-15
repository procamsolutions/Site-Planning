// Decodes a stored floor plan. The size matches `PlatformImage.load` on the Mac: a
// bitmap's pixels after EXIF rotation, or a PDF page's size in points.
import workerURL from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { heicToJPEG, isHEIC } from './heic'
import { bytesFromBase64 } from './base64'

export { bytesFromBase64 }

/** pdf.js is large, so it loads the first time a PDF is opened, not at startup. */
async function pdf() {
  const pdfjs = await import('pdfjs-dist')
  pdfjs.GlobalWorkerOptions.workerSrc = workerURL
  return pdfjs
}

export interface FloorPlanImage {
  /** A data: URL, so the same value works on screen and in the report. */
  url: string
  width: number
  height: number
}

const MAX_RENDER = 6000
const cache = new Map<string, Promise<FloorPlanImage>>()

export function loadFloorPlan(data: string): Promise<FloorPlanImage> {
  let loading = cache.get(data)
  if (!loading) {
    cache.clear()
    loading = decode(data)
    loading.catch(() => cache.delete(data))
    cache.set(data, loading)
  }
  return loading
}


export async function base64FromFile(file: Blob): Promise<string> {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
  return url.slice(url.indexOf(',') + 1)
}

async function decode(data: string): Promise<FloorPlanImage> {
  const bytes = bytesFromBase64(data)
  const starts = (...magic: number[]) => magic.every((value, i) => bytes[i] === value)
  if (starts(0x25, 0x50, 0x44, 0x46)) return renderPDF(bytes)
  // A HEIC plan already stored in a project is shown from a JPEG; the file keeps the original.
  if (isHEIC(data)) return decode(await heicToJPEG(data, 0.92))
  const type = starts(0x89, 0x50, 0x4e, 0x47) ? 'image/png' : starts(0xff, 0xd8) ? 'image/jpeg' : null
  if (!type) throw new Error('Unsupported floor plan format')
  const bitmap = await createImageBitmap(new Blob([bytes], { type }))
  const { width, height } = bitmap
  bitmap.close()
  return { url: `data:${type};base64,${data}`, width, height }
}

/** The Subject field of a PDF, where port-map exports carry their data. */
export async function pdfSubject(bytes: Uint8Array): Promise<string | undefined> {
  const task = (await pdf()).getDocument({ data: bytes })
  try {
    const { info } = await (await task.promise).getMetadata()
    const subject = (info as { Subject?: unknown }).Subject
    return typeof subject === 'string' ? subject : undefined
  } finally {
    await task.destroy()
  }
}

async function renderPDF(bytes: Uint8Array): Promise<FloorPlanImage> {
  const assets = new URL('pdfjs/', document.baseURI).href
  const task = (await pdf()).getDocument({
    data: bytes, cMapUrl: `${assets}cmaps/`, cMapPacked: true, standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
  })
  try {
    const page = await (await task.promise).getPage(1)
    const size = page.getViewport({ scale: 1 })
    const scale = Math.min(3, MAX_RENDER / Math.max(size.width, size.height))
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    await page.render({ canvas, viewport, background: 'white' }).promise
    // Encoded off the main thread: toDataURL on a 6000-pixel page froze the window for seconds.
    const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PDF page couldn’t be drawn'))), 'image/png'))
    canvas.width = canvas.height = 0 // Hand the page's memory back now.
    return { url: `data:image/png;base64,${await base64FromFile(png)}`, width: size.width, height: size.height }
  } finally {
    await task.destroy()
  }
}
