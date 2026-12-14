// The Windows app's side of licensing: it trusts only tokens the server signed for this
// computer, and it records who changed a project.
import { describe, expect, it } from 'vitest'
import { generateKeyPairSync, sign } from 'node:crypto'
import { permits, publicKeyFrom, verifyToken, type TokenPayload } from '../../src/main/licenseToken'
import { ProjectStore } from '../../src/shared/editor/store'
import { decodeCamPlan, encodeCamPlan, newDocument } from '../../src/shared/format/camplan'
import { emptyProject, newCamera, newWall } from '../../src/shared/model/defaults'
import { describeChanges } from '../../src/shared/model/activity'

/** Signed by the Node licensing server code (website/server/crypto.ts): the same token the Mac test checks. */
const SERVER_KEY = '4/oZREHmRMOmOenofi5bWw0VH8o4jjhCtAkTgMl3aDU='
const SERVER_TOKEN = 'eyJ2IjoxLCJwbGFuIjoieWVhcmx5IiwiZGV2IjoiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYiIsImxpYyI6IkwxIiwiaWF0IjoxODAwMDAwMDAwLCJleHAiOjE4MDEwMDAwMDB9.UAdVRdDStawKTYjb0-wd8qDlx88_TjN2pWRNL1ztZTWw7FEPbSfmPG1fWqEbVyrPbOqQ_acKibaGhNpR9iNODA'
const DEVICE = 'ab'.repeat(32)

describe('license tokens', () => {
  const key = publicKeyFrom(SERVER_KEY)

  it('accept a token the server signed', () => {
    expect(verifyToken(SERVER_TOKEN, key)).toMatchObject({ plan: 'yearly', dev: DEVICE, exp: 1_801_000_000 })
  })

  it('refuse edited, re-signed and made-up tokens', () => {
    const [body, signature] = SERVER_TOKEN.split('.')
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString()) as TokenPayload
    const edited = Buffer.from(JSON.stringify({ ...payload, exp: payload.exp + 10 ** 8 })).toString('base64url')
    expect(verifyToken(`${edited}.${signature}`, key)).toBeNull()
    const attacker = generateKeyPairSync('ed25519').privateKey
    expect(verifyToken(`${edited}.${sign(null, Buffer.from(edited), attacker).toString('base64url')}`, key)).toBeNull()
    for (const junk of ['', '.', 'a.b.c', body, 'x'.repeat(5000), 42, null]) expect(verifyToken(junk, key)).toBeNull()
    expect(verifyToken(SERVER_TOKEN, null)).toBeNull() // a build without a key fails closed
    expect(publicKeyFrom('')).toBeNull()
  })

  it('only run on their own computer, before they expire, with the clock not set back', () => {
    const p = verifyToken(SERVER_TOKEN, key)!
    const during = 1_800_500_000
    expect(permits(p, DEVICE, during, during)).toBe(true)
    expect(permits(p, 'cd'.repeat(32), during, during)).toBe(false)
    expect(permits(p, DEVICE, 1_801_000_001, during)).toBe(false)
    expect(permits(p, DEVICE, during, during + 2 * 86400)).toBe(false)
  })
})

describe('project history', () => {
  it('summarises changes in plain words', () => {
    const before = { ...emptyProject(), walls: [newWall([0, 0], [5, 0])] }
    const after = { ...before, cameras: [newCamera('A', [0, 0]), newCamera('B', [1, 1])], walls: [{ ...before.walls[0], heightMeters: 3.5 }] }
    expect(describeChanges(before, after)).toBe('Added 2 cameras; changed 1 wall')
    expect(describeChanges(after, { ...after, walls: [], pixelsPerMeter: 80 })).toBe('Deleted 1 wall; recalibrated the scale')
    expect(describeChanges(before, before)).toBeNull()
  })

  it('records edits with the editor’s name and employee ID, keeps them through undo, and saves them', () => {
    let now = Date.parse('2026-12-14T10:00:00Z')
    const store = new ProjectStore(emptyProject(), () => now)
    store.editor = { name: 'Wren Worker', employeeID: 'E-7K3QX9' }
    store.update((p) => { p.cameras.push(newCamera('Lobby', [1, 1])) })
    now += 1000
    store.update((p) => { p.walls.push(newWall([0, 0], [3, 0])) })
    store.updateActivityEntry()
    expect(store.activity).toHaveLength(1)
    expect(store.activity[0]).toMatchObject({ name: 'Wren Worker', employeeID: 'E-7K3QX9', summary: 'Created the project. Added 1 camera, 1 wall' })

    store.editor = { name: 'Boss', employeeID: 'E-BOSS01' }
    now += 1000
    store.update((p) => { p.walls = [] })
    store.updateActivityEntry()
    expect(store.activity.map((e) => e.employeeID)).toEqual(['E-7K3QX9', 'E-BOSS01'])
    // Undoing the boss's change takes their entry away (nothing net changed), not the history before it.
    store.undo()
    store.updateActivityEntry()
    expect(store.activity.map((e) => e.employeeID)).toEqual(['E-7K3QX9'])

    const saved = decodeCamPlan(encodeCamPlan(newDocument(store.projectForSaving())))
    expect(saved.project.activity?.[0].summary).toBe(store.activity[0].summary)
    // No history, no key in the file.
    expect(encodeCamPlan(newDocument(emptyProject()))).not.toContain('"activity"')
  })
})

describe('project history on save', () => {
  it('includes an edit saved right away, before its summary is written', () => {
    const store = new ProjectStore(emptyProject())
    store.editor = { name: 'Wren Worker', employeeID: 'E-7K3QX9' }
    store.update((p) => { p.cameras.push(newCamera('Lobby', [1, 1])) })
    // No pause: save at once.
    expect(store.projectForSaving().activity?.map((e) => e.summary)).toEqual(['Created the project. Added 1 camera'])
  })
})
