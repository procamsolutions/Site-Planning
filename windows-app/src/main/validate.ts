// Checks on everything the window sends, kept free of Electron so they're unit tested.

export const MAX_DOCUMENT_CHARS = 400 * 1024 * 1024
export const MAX_REPORT_CHARS = 200 * 1024 * 1024
export const MAX_IMPORT_BYTES = 100 * 1024 * 1024

export function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max) throw new Error('Invalid request')
  return value
}

export function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('Invalid request')
  return value
}

/** Only the app's own page may call into the main process. */
export function isAppURL(url: string, devServer?: string): boolean {
  let parsed: URL
  try { parsed = new URL(url) } catch { return false }
  if (parsed.protocol === 'app:') return parsed.host === 'bundle'
  return !!devServer && parsed.origin === new URL(devServer).origin
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i

/** A file name Windows accepts, from text a person typed. */
export function fileName(title: string, suffix: string): string {
  const cleaned = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').trim().slice(0, 120).replace(/^[. ]+|[. ]+$/g, '')
  const base = cleaned || 'Untitled'
  return (RESERVED.test(base) ? `_${base}` : base) + suffix
}

export const withExtension = (path: string, extension: string): string =>
  path.toLowerCase().endsWith(extension) ? path : path + extension

/** `.camplan` files named on a command line (double-click on Windows). */
export const projectArguments = (argv: string[]): string[] =>
  argv.slice(1).filter((a) => !a.startsWith('-') && a.toLowerCase().endsWith('.camplan'))
