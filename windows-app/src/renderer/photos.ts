// Import-time handling of site photos (SitePhoto.normalizedJPEG).
import { bytesFromBase64, base64FromFile } from './floorplan'
import { decodeHEIC, isHEIC } from './heic'

export const MAX_PHOTO_PIXELS = 2560

/** An upright JPEG no larger than 2560 px on its longest side, or null if unreadable. */
export async function normalizedJPEG(base64: string): Promise<string | null> {
  try {
    const bitmap = isHEIC(base64)
      ? await createImageBitmap(await decodeHEIC(base64))
      : await createImageBitmap(new Blob([bytesFromBase64(base64)]), { imageOrientation: 'from-image' })
    const scale = Math.min(1, MAX_PHOTO_PIXELS / Math.max(bitmap.width, bitmap.height))
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)))
    const context = canvas.getContext('2d')!
    context.fillStyle = '#fff' // JPEG has no transparency.
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    return await base64FromFile(await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 }))
  } catch {
    return null
  }
}
