// Unknown-field preservation, checked without the Apple decoder (which drops
// unknown keys, so comparing through it can't show that they survived).
import { describe, expect, it } from 'vitest'
import { produce } from 'immer'
import { decodeCamPlan, encodeCamPlan } from '../../src/shared/format/camplan'
import { recalibrateKeepingPixelPositions, snapCableEndpoints } from '../../src/shared/model/project'
import { patch, setPortCount } from '../../src/shared/model/rack'
import { fixtureText } from './helpers'

type Json = Record<string, any>

/** Adds a distinct unknown key to every object in the tree and returns where each went. */
function mark(node: unknown, path: string, marks: Map<string, string>): void {
  if (Array.isArray(node)) return node.forEach((v, i) => mark(v, `${path}[${i}]`, marks))
  if (!node || typeof node !== 'object') return
  for (const [key, value] of Object.entries(node as Json)) mark(value, `${path}.${key}`, marks)
  const marker = `future:${path}`
  ;(node as Json).xFuture = { marker, nested: [1, { deep: true }], nothing: null }
  marks.set(path, marker)
}

/** Every unknown value still present anywhere in the tree. */
function collect(node: unknown, found: Set<string> = new Set()): Set<string> {
  if (Array.isArray(node)) node.forEach((v) => collect(v, found))
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Json)) {
      if (key === 'xFuture') {
        expect(value.nested).toEqual([1, { deep: true }])
        expect(value.nothing).toBeNull()
        found.add(value.marker)
      } else collect(value, found)
    }
  }
  return found
}

function marked(name = 'apple-full.camplan') {
  const json = JSON.parse(fixtureText(name))
  const marks = new Map<string, string>()
  mark(json, '$', marks)
  return { text: JSON.stringify(json), markers: new Set(marks.values()), json }
}

describe('unknown fields', () => {
  it('survive an open and save, at every nesting level', () => {
    const { text, markers } = marked()
    // Guard against a thin fixture: the nested object kinds must all be present.
    for (const kind of [/^\$$/, /logins\[0\]$/, /ports\[0\]$/, /subject$/, /subject\.camera$/, /color$/, /sensorFormat$/, /resolution$/]) {
      expect([...markers].some((m) => kind.test(m.slice('future:'.length))), String(kind)).toBe(true)
    }
    const saved = JSON.parse(encodeCamPlan(decodeCamPlan(text)))
    expect(collect(saved)).toEqual(markers)
  })

  it('survive edits to the objects that hold them', () => {
    const { text, markers } = marked()
    const doc = decodeCamPlan(text)
    const edited = produce(doc.project, (p) => {
      p.name = 'Edited'
      p.floors[1].name = 'Mezzanine'
      p.cameras[0].position = [11, 12]
      p.cameras[0].panDegrees = 45
      p.cameras[0].name = 'Renamed'
      p.cameras[0].logins[0].username = 'changed-user'
      p.cameras[0].sensorFormat.widthMM = 7
      p.cameras[0].color!.red = 0.5
      p.recorders[0].position = [4, 4]
      p.recorders[0].totalChannels = 16
      const rack = p.recorders[0].rackDevices
      setPortCount(rack[0], 24)
      patch(rack, rack[0].id, 2, rack[1].id, 5)
      rack[1].ports[2].connection = 'Moved'
      p.walls[0].end = [19, 2]
      p.doors[0].centerOffsetMeters = 5
      p.photos[0].caption = 'New caption'
      p.cableRuns[0].slackPercentage = 15
      snapCableEndpoints(p)
      recalibrateKeepingPixelPositions(p, 400, 12)
    })
    const saved = JSON.parse(encodeCamPlan({ ...doc, project: edited }))
    // The unpatched old port keeps its marker: only its patch keys are removed.
    expect(collect(saved)).toEqual(markers)
    expect(saved.project.cameras[0].name).toBe('Renamed')
  })

  it('on a deleted item go with it, and nothing else is lost', () => {
    const { text, markers } = marked()
    const doc = decodeCamPlan(text)
    const edited = produce(doc.project, (p) => { p.walls.splice(1, 1) })
    const kept = collect(JSON.parse(encodeCamPlan({ ...doc, project: edited })))
    const gone = [...markers].filter((m) => !kept.has(m))
    expect(gone.length).toBeGreaterThan(0)
    expect(gone.every((m) => m.startsWith('future:$.project.walls[1]'))).toBe(true)
  })

  it('keep large integers exactly', () => {
    const text = fixtureText('apple-basic.camplan').replace('"formatVersion":1', '"formatVersion":1,"xBig":12345678901234567890')
    expect(encodeCamPlan(decodeCamPlan(text))).toContain('"xBig":12345678901234567890')
  })
})
