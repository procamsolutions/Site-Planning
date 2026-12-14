import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { changedOnDisk, listRecoveries, readAutosaveSetting, removeRecovery, stampOf, writeAutosaveSetting, writeRecovery } from '../../src/main/autosave'
import { isHEICBytes } from '../../src/shared/format/heic'
import { attribution, inUSCoverage, layersFor } from '../../src/shared/geometry/imagery'
import { cameraAt, tilesFor } from '../../src/shared/geometry/mapview'

const size = { width: 900, height: 700 }
const place = { latitude: 40.6892, longitude: -74.0445 }

describe('satellite layers', () => {
  it('uses ready-made tiles from far off and adds sharp detail close in', () => {
    const [base, detail, labels] = layersFor('usgs', true)
    const far = cameraAt(place, 3000, size)
    expect(tilesFor(far, size, 1, detail)).toEqual([])
    expect(tilesFor(far, size, 1, base).length).toBeGreaterThan(0)
    const near = cameraAt(place, 100, size)
    expect(tilesFor(near, size, 1, detail)[0].z).toBe(18) // The finest there is: 0.3 m a pixel.
    expect(tilesFor(near, size, 1, base)[0].z).toBe(16) // Never past what the tile cache holds.
    expect(tilesFor(near, size, 1, labels).length).toBeLessThanOrEqual(12)
  })

  it('leaves the names out for the plain style, and credits what is shown', () => {
    expect(layersFor('usgs', false).map((l) => l.name)).toEqual(['base', 'detail'])
    expect(layersFor('esri', true).map((l) => l.name)).toEqual(['base', 'labels'])
    expect(attribution('usgs', false)).not.toContain('Census')
    expect(attribution('esri', true)).toContain('Esri')
  })

  it('knows roughly where the free imagery is', () => {
    expect(inUSCoverage(place)).toBe(true)
    expect(inUSCoverage({ latitude: 61.2, longitude: -149.9 })).toBe(true)
    expect(inUSCoverage({ latitude: 51.5, longitude: -0.1 })).toBe(false)
  })
})

describe('autosave support', () => {
  const folder = () => mkdtemp(join(tmpdir(), 'autosave-'))
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e'

  it('notices a file written by someone else, but not a missing one', async () => {
    const path = join(await folder(), 'a.camplan')
    await writeFile(path, 'one')
    const stamp = await stampOf(path)
    expect(await changedOnDisk(path, stamp)).toBe(false)
    await utimes(path, new Date(), new Date(Date.now() + 5000))
    expect(await changedOnDisk(path, stamp)).toBe(true)
    expect(await changedOnDisk(`${path}.gone`, stamp)).toBe(false)
  })

  it('is on until switched off', async () => {
    const file = join(await folder(), 'settings.json')
    expect(await readAutosaveSetting(file)).toBe(true)
    await writeAutosaveSetting(file, false)
    expect(await readAutosaveSetting(file)).toBe(false)
  })

  it('keeps, lists and removes recovery copies', async () => {
    const where = join(await folder(), 'recovery')
    expect(await listRecoveries(where)).toEqual([])
    await writeRecovery(where, id, 'first')
    await writeRecovery(where, id, 'second')
    await writeFile(join(where, 'notes.txt'), 'not a recovery copy')
    expect((await listRecoveries(where)).map((r) => [r.id, r.text])).toEqual([[id, 'second']])
    expect(await readFile(join(where, `${id}.camplan.bak`), 'utf8').catch(() => 'none')).toBe('none')
    await removeRecovery(where, id)
    expect(await listRecoveries(where)).toEqual([])
  })
})

it('recognizes HEIC pictures', () => {
  const header = (brand: string) => new TextEncoder().encode(`\0\0\0\x18ftyp${brand}`)
  expect(isHEICBytes(header('heic'))).toBe(true)
  expect(isHEICBytes(header('mif1'))).toBe(true)
  expect(isHEICBytes(header('isom'))).toBe(false)
  expect(isHEICBytes(new Uint8Array([0xff, 0xd8, 0xff]))).toBe(false)
})
