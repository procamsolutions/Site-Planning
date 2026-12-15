// Compares the TypeScript ports with values computed by the Apple code.
import { describe, expect, it } from 'vitest'
import * as coverageGeometry from '../../src/shared/geometry/coverage'
import { doorGeometry, doorLeaves, swingArc, wallsForCoverage } from '../../src/shared/geometry/door'
import { floorOutlines } from '../../src/shared/geometry/floorOutline'
import { planBounds } from '../../src/shared/geometry/bounds'
import { coordinate, mapPoint, metersPerMapPoint } from '../../src/shared/geometry/mercator'
import { doriDistances, fieldOfView } from '../../src/shared/geometry/optics'
import { elevationMeters, scopedToFloor, storeyHeight } from '../../src/shared/model/floors'
import { formatFixed } from '../../src/shared/export/format'
import { cameraCSV, deviceCSV, installationSchedule } from '../../src/shared/export/schedule'
import { portMapCSV } from '../../src/shared/export/portmap'
import { loadFixture, reference } from './helpers'

const close = (actual: unknown, expected: unknown, digits = 7): void => {
  if (typeof expected === 'number') expect(actual as number).toBeCloseTo(expected, digits)
  else if (Array.isArray(expected)) {
    expect(actual).toHaveLength(expected.length)
    expected.forEach((e, i) => close((actual as unknown[])[i], e, digits))
  } else if (expected && typeof expected === 'object') {
    for (const [k, e] of Object.entries(expected)) close((actual as Record<string, unknown>)[k], e, digits)
  } else expect(actual).toBe(expected)
}

const full = loadFixture('apple-full.camplan').project

describe('parity with the Apple calculations', () => {
  it('field of view and DORI distances', () => {
    for (const row of reference.optics) {
      const fov = fieldOfView(row.sensor, row.focal)
      close([fov.horizontalDegrees, fov.verticalDegrees, fov.diagonalDegrees], row.fov, 10)
      const d = doriDistances(row.sensor, row.focal, row.resolution)
      close([d.Detection, d.Observation, d.Recognition, d.Identification], row.dori, 10)
    }
  })

  it('walls as cameras see them, and coverage polygons', () => {
    const ground = scopedToFloor(full, full.floors[0].id)
    const walls = wallsForCoverage(ground)
    close(walls.map((w) => [w.start, w.end]), reference.coverageWalls)
    for (const expected of reference.coverage) {
      const camera = ground.cameras.find((c) => c.id === expected.camera)!
      const polygons = coverageGeometry.coverage(camera, walls)
      expect(polygons.map((p) => p.band.level)).toEqual(expected.polygons.map((p: any) => p.level))
      polygons.forEach((p, i) => close(p.points, expected.polygons[i].points))
      close(coverageGeometry.unoccludedOutline(camera), expected.outline)
    }
  })

  it('45° snapping and polyline midpoint', () => {
    for (const row of reference.snaps) close(coverageGeometry.snapToAngle(row.point, [0, 0]), row.snapped)
    close(coverageGeometry.routeMidpoint([[0, 0], [4, 0], [4, 10]]), reference.midpoint)
  })

  it('door geometry, leaves and swing arcs', () => {
    for (const expected of reference.doors) {
      const door = full.doors.find((d) => d.id === expected.door)!
      const g = doorGeometry(door, full.walls.find((w) => w.id === door.wallID)!)!
      close(g.jambStart, expected.jambStart)
      close(g.jambEnd, expected.jambEnd)
      close(g.swingNormal, expected.swingNormal)
      const leaves = doorLeaves(g, door)
      close(leaves.map((l) => [l.hinge, l.tip, l.closedTip]), expected.leaves)
      close(leaves.map((l) => swingArc(l, 4)), expected.arcs)
    }
  })

  it('floor heights, elevations and outlines', () => {
    for (const row of reference.elevations) {
      close(storeyHeight(full, full.floors.find((f) => f.id === row.id)!), row.storey)
      close(elevationMeters(full, row.id), row.elevation)
    }
    const walls = reference.outlineWalls.map(([start, end]: any) => ({ ...full.walls[0], start, end }))
    const outlines = floorOutlines(walls)
    expect(outlines).toHaveLength(reference.outlines.length)
    outlines.forEach((o, i) => close(o, reference.outlines[i]))
  })

  it('the satellite projection matches MapKit', () => {
    for (const row of reference.mercator) {
      close(mapPoint(row.origin), row.mapPoint, 3)
      expect(metersPerMapPoint(row.origin.latitude)).toBeCloseTo(row.metersPerMapPoint, 9)
      const o = mapPoint(row.origin), k = metersPerMapPoint(row.origin.latitude)
      for (const p of row.points) {
        const c = coordinate([o[0] + p.meters[0] / k, o[1] + p.meters[1] / k])
        expect(c.latitude).toBeCloseTo(p.latitude, 8)
        expect(c.longitude).toBeCloseTo(p.longitude, 8)
      }
    }
  })

  it('C-style number formatting', () => {
    for (const row of reference.formatFixed) expect(formatFixed(row.value, row.digits), `${row.value} .${row.digits}`).toBe(row.text)
  })

  it('camera schedule CSV, byte for byte', () => {
    for (const name of ['basic', 'full'] as const) {
      const schedule = installationSchedule(loadFixture(`apple-${name}.camplan`).project)
      const expected = reference.schedules[name]
      expect(cameraCSV(schedule, 'en-US')).toBe(expected.cameraCSV)
      // Same bytes, except that typed text starting like a formula gets a guard apostrophe.
      expect(deviceCSV(schedule)).toBe(expected.deviceCSV.replace(',=1+1,', ",'=1+1,"))
      close(schedule.cables.map((c) => ({ from: c.from, to: c.to, routed: c.routedMeters, total: c.totalMeters })), expected.cables)
      close(schedule.cableTotals.map((t) => ({ type: t.type, meters: t.totalMeters, boxes: t.boxes })), expected.totals)
      close(schedule.recorders.map((r) => r.cableMeters), expected.recorderCable)
    }
  })

  it('camera name ordering', () => {
    const project = { ...full, recorders: [], cableRuns: [] }
    project.cameras = reference.names.map((name: string) => ({ ...full.cameras[1], name, assignedRecorderID: undefined, channelNumber: undefined }))
    expect(installationSchedule(project).cameras.map((c) => c.name)).toEqual(reference.sortedNames)
  })

  it('plan bounds', () => {
    const r = planBounds(full, undefined, 2)
    close([r.x, r.y, r.width, r.height], reference.bounds)
  })

  it('port map CSV', () => {
    expect(portMapCSV(full.recorders[0].rackDevices, full.cameras, false, full.devices)).toBe(reference.portMapCSV)
  })
})
