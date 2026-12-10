import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs/promises'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { backupPath, safeWrite, SaveError, type FileOps } from '../../src/main/safeWrite'

let dir: string
let target: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'safe-write-'))
  target = join(dir, 'site.camplan')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const read = (path: string) => fs.readFile(path, 'utf8')
const listing = async () => (await fs.readdir(dir)).sort()
const fail = (code: string) => Object.assign(new Error(code), { code })
const quick = { backup: true, delayMs: 1 }

describe('safeWrite', () => {
  it('creates a new file and leaves nothing else behind', async () => {
    await safeWrite(target, 'first', quick)
    expect(await read(target)).toBe('first')
    expect(await listing()).toEqual(['site.camplan'])
  })

  it('keeps the previous version as a backup', async () => {
    await safeWrite(target, 'first', quick)
    await safeWrite(target, 'second', quick)
    await safeWrite(target, 'third', quick)
    expect(await read(target)).toBe('third')
    expect(await read(backupPath(target))).toBe('second')
    expect(await listing()).toEqual(['site.camplan', 'site.camplan.bak'])
  })

  it.each([
    ['the disk fills while writing', {
      open: (async (path: string, flags: string) => {
        const handle = await fs.open(path, flags)
        handle.writeFile = (async () => { await handle.write('half'); throw fail('ENOSPC') }) as typeof handle.writeFile
        return handle
      }) as unknown as FileOps['open'],
    }],
    ['the final rename fails', { rename: async () => { throw fail('EIO') } }],
    ['the written copy reads back differently', { readFile: (async () => Buffer.from('garbled')) as unknown as FileOps['readFile'] }],
  ] satisfies [string, Partial<FileOps>][])('leaves the original untouched when %s', async (_name, ops) => {
    await safeWrite(target, 'original', quick)
    await expect(safeWrite(target, 'replacement', { ...quick, backup: false, ops })).rejects.toThrow(SaveError)
    expect(await read(target)).toBe('original')
    expect(await listing()).toEqual(['site.camplan'])
  })

  it('waits for a briefly locked file', async () => {
    await safeWrite(target, 'original', quick)
    let refusals = 2
    const rename = async (from: Parameters<FileOps['rename']>[0], to: Parameters<FileOps['rename']>[1]) => {
      if (refusals-- > 0) throw fail('EBUSY')
      await fs.rename(from, to)
    }
    await safeWrite(target, 'replacement', { delayMs: 1, ops: { rename } })
    expect(await read(target)).toBe('replacement')
  })

  it('reports a file that stays locked, with the original intact', async () => {
    await safeWrite(target, 'original', quick)
    const error = await safeWrite(target, 'replacement', { ...quick, ops: { rename: async () => { throw fail('EPERM') } } }).catch((e) => e)
    expect(error).toMatchObject({ code: 'locked' })
    expect(await read(target)).toBe('original')
    expect(await listing()).toEqual(['site.camplan'])
  })

  it('refuses to overwrite a read-only file', async () => {
    await safeWrite(target, 'original', quick)
    await fs.chmod(target, 0o444)
    await expect(safeWrite(target, 'replacement', quick)).rejects.toMatchObject({ code: 'readOnly' })
    expect(await read(target)).toBe('original')
  })

  it('writes through a symbolic link without replacing the link', async () => {
    const link = join(dir, 'link.camplan')
    await safeWrite(target, 'original', quick)
    try {
      await fs.symlink(target, link)
    } catch (error) {
      if (process.platform === 'win32') return // Needs developer mode or administrator rights.
      throw error
    }
    await safeWrite(link, 'replacement', { delayMs: 1 })
    expect(await read(target)).toBe('replacement')
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true)
  })

  // A real process kill, not a thrown error: no cleanup code gets to run.
  it.each(['halfway through writing', 'just before the rename'])('survives the app being killed %s', async (when) => {
    await safeWrite(target, 'original', quick)
    const script = join(dir, 'save-and-die.ts')
    await fs.writeFile(script, `
      import * as fs from 'node:fs/promises'
      import { safeWrite } from ${JSON.stringify(pathToFileURL(join(__dirname, '../../src/main/safeWrite.ts')).href)}
      const die = () => process.kill(process.pid, 'SIGKILL')
      const ops = ${JSON.stringify(when)} === 'just before the rename'
        ? { rename: async () => die() }
        : { open: async (path, flags) => {
            const handle = await fs.open(path, flags)
            handle.writeFile = async () => { await handle.write('repl'); die() }
            return handle
          } }
      await safeWrite(${JSON.stringify(target)}, 'replacement', { ops })
    `)
    const child = spawnSync(process.execPath, [script], { encoding: 'utf8' })
    // Windows reports a killed process as a failed exit code rather than a signal.
    expect(child.signal === 'SIGKILL' || (process.platform === 'win32' && child.status !== 0), child.stderr).toBe(true)
    expect(await read(target)).toBe('original')
    // The stray temporary file is harmless and the next save works.
    expect((await listing()).some((name) => name.endsWith('.tmp'))).toBe(true)
    await safeWrite(target, 'after restart', quick)
    expect(await read(target)).toBe('after restart')
  })
})
