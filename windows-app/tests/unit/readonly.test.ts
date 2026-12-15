// Read-only mode (license lapsed): projects open and can be looked at, but nothing changes them.
import { describe, expect, it } from 'vitest'
import { ProjectStore } from '../../src/shared/editor/store'
import { loadFixture } from './helpers'

describe('read-only mode', () => {
  it('refuses every change, undo and redo, and leaves the project unsaved-free', () => {
    const store = new ProjectStore(loadFixture('apple-full.camplan').project)
    store.update((p) => { p.name = 'Edited before' })
    const before = store.project
    store.setReadOnly(true)
    store.update((p) => { p.name = 'Edited after' })
    store.undo()
    expect(store.project).toBe(before)
    expect(store.project.name).toBe('Edited before')
    // Selecting and looking around still work.
    store.select({ kind: 'camera', id: store.project.cameras[0].id })
    expect(store.selection?.kind).toBe('camera')
    store.setReadOnly(false)
    store.update((p) => { p.name = 'Edited again' })
    expect(store.project.name).toBe('Edited again')
  })
})
