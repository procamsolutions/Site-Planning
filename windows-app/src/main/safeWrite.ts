// Replaces a file without ever writing into it: the new contents go to a temporary
// file beside it, are flushed and read back, and are then renamed over the original.
// The previous version is kept as `<name>.bak`.
// Plain erasable TypeScript, so the interrupted-save test can run it directly in Node.
import * as nodeFs from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'

export type FileOps = Pick<typeof nodeFs, 'open' | 'readFile' | 'rename' | 'copyFile' | 'unlink' | 'access' | 'realpath'>

export class SaveError extends Error {
  readonly code: 'locked' | 'readOnly' | 'failed'
  constructor(message: string, code: 'locked' | 'readOnly' | 'failed') {
    super(message)
    this.name = 'SaveError'
    this.code = code
  }
}

/** Windows reports these while a virus scanner, sync client or another app holds a file. */
const LOCKED = new Set(['EPERM', 'EACCES', 'EBUSY'])
const errorCode = (e: unknown): string => (e as NodeJS.ErrnoException)?.code ?? ''

export interface WriteOptions { backup?: boolean; retries?: number; delayMs?: number; ops?: Partial<FileOps> }

export const backupPath = (target: string): string => `${target}.bak`

export async function safeWrite(target: string, data: string | Uint8Array, options: WriteOptions = {}): Promise<void> {
  const { backup = false, retries = 5, delayMs = 150 } = options
  const fs: FileOps = { ...nodeFs, ...options.ops }
  const bytes = Buffer.from(data as Uint8Array)

  // Write through a link to the real file, so the link isn't replaced by a copy.
  const destination = await fs.realpath(target).catch(() => target)
  const exists = await fs.access(destination).then(() => true, () => false)
  if (exists) {
    await fs.access(destination, nodeFs.constants.W_OK).catch(() => {
      throw new SaveError('The file is read-only. Use Save As to save a copy.', 'readOnly')
    })
  }

  const temporary = join(dirname(destination), `.${basename(destination)}.${randomBytes(6).toString('hex')}.tmp`)
  const backupTemporary = `${temporary}.bak`
  try {
    const handle = await fs.open(temporary, 'wx')
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    if (!(await fs.readFile(temporary)).equals(bytes)) throw new SaveError('The saved copy didn’t match. The original file is unchanged.', 'failed')

    if (backup && exists) {
      await fs.copyFile(destination, backupTemporary)
      await renameWithRetry(fs, backupTemporary, backupPath(destination), retries, delayMs)
    }
    await renameWithRetry(fs, temporary, destination, retries, delayMs)
  } catch (error) {
    if (error instanceof SaveError) throw error
    if (LOCKED.has(errorCode(error))) {
      throw new SaveError('The file is locked or you don’t have permission to change it. The original is unchanged.', 'locked')
    }
    throw new SaveError(`Couldn’t save (${errorCode(error) || 'unknown error'}). The original file is unchanged.`, 'failed')
  } finally {
    await fs.unlink(temporary).catch(() => {})
    await fs.unlink(backupTemporary).catch(() => {})
  }
}

async function renameWithRetry(fs: FileOps, from: string, to: string, retries: number, delayMs: number): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fs.rename(from, to)
    } catch (error) {
      if (!LOCKED.has(errorCode(error)) || attempt >= retries) throw error
      await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)))
    }
  }
}
