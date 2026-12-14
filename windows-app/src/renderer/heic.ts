import { isHEICBytes } from '../shared/format/heic'
import Decoder from './heic.worker?worker'
import type { HEICReply } from './heic.worker'

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))

export const isHEIC = (base64: string): boolean => {
  try { return isHEICBytes(bytesOf(base64.slice(0, 64))) } catch { return false }
}

/** Upright pixels: libheif applies the rotation recorded in the file. */
export function decodeHEIC(base64: string): Promise<ImageData> {
  return new Promise((resolve, reject) => {
    const worker = new Decoder()
    const done = (reply: HEICReply) => {
      clearTimeout(timer)
      worker.terminate()
      if ('image' in reply) resolve(reply.image)
      else reject(new Error('This HEIC image couldn’t be read.'))
    }
    const timer = setTimeout(() => done({ error: true }), 60_000)
    worker.onmessage = (event: MessageEvent<HEICReply>) => done(event.data)
    worker.onerror = () => done({ error: true })
    const bytes = bytesOf(base64)
    worker.postMessage(bytes, [bytes.buffer])
  })
}

export async function heicToJPEG(base64: string, quality: number): Promise<string> {
  const image = await decodeHEIC(base64)
  const canvas = new OffscreenCanvas(image.width, image.height)
  canvas.getContext('2d')!.putImageData(image, 0, 0)
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error)
    void canvas.convertToBlob({ type: 'image/jpeg', quality }).then((blob) => reader.readAsDataURL(blob), reject)
  })
  return url.slice(url.indexOf(',') + 1)
}
