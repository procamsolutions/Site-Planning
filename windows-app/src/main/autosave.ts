// Autosave support: the on/off setting, noticing that a file changed underneath us, and the
// recovery copies kept for work that has nowhere else to go yet. Free of Electron, so tested.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { safeWrite } from './safeWrite'

/** Enough to tell whether another program has written the file since we last did. */
export interface Stamp { mtimeMs: number; size: number }

export async function stampOf(path: string): Promise<Stamp | undefined> {
  try {
    const { mtimeMs, size } = await stat(path)
    return { mtimeMs, size }
  } catch {
    return undefined
  }
}

/** A file that has gone missing isn't a conflict: saving simply puts it back. */
export async function changedOnDisk(path: string, known: Stamp | undefined): Promise<boolean> {
  const now = await stampOf(path)
  return !!now && !!known && (now.mtimeMs !== known.mtimeMs || now.size !== known.size)
}

export async function readAutosaveSetting(file: string): Promise<boolean> {
  try {
    return (JSON.parse(await readFile(file, 'utf8')) as { autosave?: unknown }).autosave !== false
  } catch {
    return true
  }
}

export const writeAutosaveSetting = (file: string, autosave: boolean): Promise<void> =>
  safeWrite(file, JSON.stringify({ autosave }))

const ID = /^[0-9a-f-]{36}$/
const recoveryFile = (folder: string, id: string) => join(folder, `${id}.camplan`)

export async function writeRecovery(folder: string, id: string, text: string): Promise<void> {
  await mkdir(folder, { recursive: true })
  await safeWrite(recoveryFile(folder, id), text)
}

/**
 * The same, at once: for moments that can't wait for a write (a window being closed after its
 * page crashed, or Windows shutting down). Written beside the target, then renamed into place.
 */
export function writeRecoverySync(folder: string, id: string, text: string): void {
  if (!ID.test(id)) return
  mkdirSync(folder, { recursive: true })
  const target = recoveryFile(folder, id)
  writeFileSync(`${target}.tmp`, text)
  renameSync(`${target}.tmp`, target)
}

export const removeRecovery = (folder: string, id: string): Promise<void> => rm(recoveryFile(folder, id), { force: true })

export interface Recovery { id: string; text: string; savedAt: Date }

/** Recovery copies left by a session that didn't end normally, newest first. */
export async function listRecoveries(folder: string): Promise<Recovery[]> {
  const names = await readdir(folder).catch(() => [])
  const found: Recovery[] = []
  for (const name of names) {
    const id = name.replace(/\.camplan$/, '')
    if (id === name || !ID.test(id)) continue
    try {
      const path = join(folder, name)
      found.push({ id, text: await readFile(path, 'utf8'), savedAt: (await stat(path)).mtime })
    } catch { /* unreadable: leave it where it is */ }
  }
  return found.sort((a, b) => b.savedAt.getTime() - a.savedAt.getTime())
}
