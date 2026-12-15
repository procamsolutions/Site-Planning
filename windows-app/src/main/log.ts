// A small log file for support: what went wrong and when, never project content or logins.
// Written synchronously so the last lines survive a crash. One previous file is kept.
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

const MAX_BYTES = 1_000_000
let folder: string | null = null

export function startLog(directory: string): void {
  try {
    mkdirSync(directory, { recursive: true })
    folder = directory
  } catch {
    folder = null // Logging must never stop the app.
  }
}

export const logFolder = (): string | null => folder
export const logFile = (): string | null => (folder ? join(folder, 'auvren.log') : null)

/** One line: the error's message and the top of its stack, without line breaks. */
export function describe(error: unknown): string {
  if (error instanceof Error) {
    const stack = (error.stack ?? '').split('\n').slice(1, 6).map((l) => l.trim()).join(' | ')
    return `${error.name}: ${error.message}${stack ? ` | ${stack}` : ''}`.slice(0, 2000)
  }
  return String(error).slice(0, 2000)
}

function write(level: 'INFO' | 'WARN' | 'ERROR', message: string): void {
  const file = logFile()
  if (!file || !folder) return
  try {
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, join(folder, 'auvren.1.log'))
    } catch { /* no file yet */ }
    appendFileSync(file, `${new Date().toISOString()} ${level} ${message.replace(/[\r\n]+/g, ' ')}\n`)
  } catch { /* disk full or locked: carry on */ }
}

export const log = {
  info: (message: string) => write('INFO', message),
  warn: (message: string, error?: unknown) => write('WARN', error === undefined ? message : `${message}: ${describe(error)}`),
  error: (message: string, error?: unknown) => write('ERROR', error === undefined ? message : `${message}: ${describe(error)}`),
}

/** The last lines of the log, for Copy Diagnostics. */
export function recentLog(lines = 60): string {
  const file = logFile()
  if (!file) return ''
  try {
    return readFileSync(file, 'utf8').trimEnd().split('\n').slice(-lines).join('\n')
  } catch {
    return ''
  }
}
