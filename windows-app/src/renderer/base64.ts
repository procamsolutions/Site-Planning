// Base64 to bytes. Chromium's built-in decoder is many times faster than going through atob and
// a per-character callback, which mattered for 100 MB floor plans; the fallback is for old engines.
type FromBase64 = { fromBase64?: (text: string) => Uint8Array<ArrayBuffer> }

export function bytesFromBase64(data: string): Uint8Array<ArrayBuffer> {
  const native = (Uint8Array as unknown as FromBase64).fromBase64
  if (native) return native(data)
  const text = atob(data)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes
}
