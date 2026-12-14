import { describe, expect, it } from 'vitest'
import { CamPlanError, decodeCamPlan, encodeCamPlan } from '../../src/shared/format/camplan'
import { fixtureText, loadFixture } from './helpers'

const envelope = (project: object, extra: object = {}) =>
  JSON.stringify({ formatVersion: 1, savedAt: '2026-01-01T00:00:00Z', project, ...extra })

describe('.camplan codec', () => {
  it.each(['apple-basic', 'apple-full', 'apple-satellite', 'apple-pdf-plan'])('%s saves back the same data', (name) => {
    const original = JSON.parse(fixtureText(`${name}.camplan`))
    const saved = JSON.parse(encodeCamPlan(loadFixture(`${name}.camplan`)))
    expect(saved.project).toEqual(original.project)
    expect(saved.formatVersion).toBe(1)
    expect(saved.savedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/)
  })

  it('fills the same defaults as the Apple decoder', () => {
    const { project } = decodeCamPlan(envelope({
      walls: [{ start: [0, 0], end: [1, 0] }],
      cameras: [{}], recorders: [{ rackDevices: [{ kind: 'Patch Panel' }] }], cableRuns: [{}], photos: [], floors: null,
    }))
    expect(project).toMatchObject({ name: 'Untitled Layout', canvasMode: 'floorPlan', pixelsPerMeter: 50, doors: [] })
    expect(project.floors).toHaveLength(1)
    expect(project.floors[0]).toMatchObject({ name: 'Ground Floor', level: 0, heightMeters: 3.5 })
    expect(project.walls[0]).toMatchObject({ kind: 'Full Wall', heightMeters: 2.8, thicknessMeters: 0.03, floorID: project.floors[0].id })
    expect(project.cameras[0]).toMatchObject({ name: 'Camera', tiltDegrees: 15, focalLengthMM: 2.8, mount: 'Pole', bodyStyle: 'Bullet', logins: [] })
    expect(project.recorders[0]).toMatchObject({ name: 'Recorder', totalChannels: 8, storageCapacityTB: 4 })
    expect(project.recorders[0].rackDevices[0]).toMatchObject({ name: 'Patch Panel', isPoE: false, ports: [] })
    expect(project.cableRuns[0]).toMatchObject({ cableType: 'Cat6', slackPercentage: 10, waypoints: [] })
  })

  it('omits nil optionals and uppercases identifiers', () => {
    const { project } = decodeCamPlan(envelope({ cameras: [{ id: '00000000-aaaa-4000-8000-00000000000a', assignedRecorderID: null }] }))
    expect(project.cameras[0].id).toBe('00000000-AAAA-4000-8000-00000000000A')
    expect('assignedRecorderID' in project.cameras[0]).toBe(false)
  })

  it.each(['2026-01-01T00:00:00.123Z', '2026-01-01T00:00:00+0200', '2026-01-01T00:00:00+02'])('accepts the date %s, as Apple does', (date) => {
    const { envelope: kept } = decodeCamPlan(`{"formatVersion":1,"savedAt":"${date}","project":{}}`)
    expect(kept.savedAt).toBe(date)
  })

  it('rejects a newer format version clearly', () => {
    const text = fixtureText('apple-basic.camplan').replace('"formatVersion":1', '"formatVersion":2')
    expect(() => decodeCamPlan(text)).toThrow('This project was saved by a newer version of the app.')
  })

  it.each([
    ['not JSON', 'not a project'],
    ['no envelope', '{"project":{}}'],
    ['date without a time zone', '{"formatVersion":1,"savedAt":"2026-01-01T00:00:00","project":{}}'],
    ['wall without an end', envelope({ walls: [{ start: [0, 0] }] })],
    ['door without a wall', envelope({ doors: [{}] })],
    ['photo without an image', envelope({ photos: [{}] })],
    ['damaged base64', envelope({ floorPlanImageData: 'abc$' })],
    ['unknown wall kind', envelope({ walls: [{ start: [0, 0], end: [1, 0], kind: 'Glass' }] })],
    ['color missing opacity', envelope({ walls: [{ start: [0, 0], end: [1, 0], color: { red: 1, green: 1, blue: 1 } }] })],
    ['fractional channel', envelope({ cameras: [{ channelNumber: 1.5 }] })],
  ])('rejects %s', (_name, text) => {
    expect(() => decodeCamPlan(text)).toThrow(CamPlanError)
  })

  it('never puts file contents in error messages', () => {
    const text = envelope({ cameras: [{ logins: [{ password: 4242424242 }] }] })
    expect(() => decodeCamPlan(text)).toThrow(/password/)
    try { decodeCamPlan(text) } catch (error) { expect((error as Error).message).not.toContain('4242') }
  })

  it('keeps broken references instead of failing or dropping them', () => {
    const orphan = '00000000-0000-4000-8000-0000000000FF'
    const { project } = decodeCamPlan(envelope({ cableRuns: [{ cameraID: orphan }], doors: [{ wallID: orphan }] }))
    expect(project.cableRuns[0].cameraID).toBe(orphan)
    expect(project.doors[0].wallID).toBe(orphan)
  })

  it('refuses to write numbers Apple could not read', () => {
    const doc = loadFixture('apple-basic.camplan')
    doc.project.pixelsPerMeter = Number.NaN
    expect(() => encodeCamPlan(doc)).toThrow(CamPlanError)
  })
})
