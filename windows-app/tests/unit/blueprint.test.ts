// The 3D math, compared with values computed by BlueprintGeometry.swift.
import { describe, expect, it } from 'vitest'
import {
  cablePath, cameraBasis, frameRect, frustumCorners, newOrbit, orbitBy, orbitEye, panBy, wallAnchor, wiringCeiling, zoomBy,
  type OrbitCamera,
} from '../../src/shared/geometry/blueprint'
import { newCamera, newWall } from '../../src/shared/model/defaults'
import { loadFixture, reference } from './helpers'

const full = loadFixture('apple-full.camplan').project
const expected = reference.blueprint

// The Mac computes in 32-bit floats, so agreement is to about six significant figures.
const close = (actual: number[], want: number[], digits = 4): void => {
  expect(actual).toHaveLength(want.length)
  want.forEach((w, i) => expect(actual[i]).toBeCloseTo(w, digits))
}

describe('3D blueprint math matches the Mac', () => {
  it('camera orientation', () => {
    for (const row of expected.bases) {
      const basis = cameraBasis(row.pan, row.tilt)
      close(basis.forward, row.forward, 6)
      close(basis.right, row.right, 6)
      close(basis.up, row.up, 6)
    }
  })

  it('view pyramids', () => {
    expect(expected.frustums.length).toBeGreaterThan(0)
    for (const row of expected.frustums) {
      const camera = full.cameras.find((c) => c.id === row.camera)!
      frustumCorners(camera, 8).forEach((corner, i) => close(corner, row.near[i]))
      frustumCorners(camera, 200).forEach((corner, i) => close(corner, row.far[i]))
    }
  })

  it('cable paths', () => {
    expect(expected.paths.length).toBeGreaterThan(0)
    for (const row of expected.paths) {
      const run = full.cableRuns.find((r) => r.id === row.cable)!
      const path = cablePath(run, row.cameraHeight, row.ceiling, row.elevated, row.rack)
      expect(path).toHaveLength(row.path.length)
      path.forEach((point, i) => close(point, row.path[i]))
    }
  })

  it('orbit, zoom, pan and framing', () => {
    let orbit: OrbitCamera = newOrbit()
    const steps: ((o: OrbitCamera) => OrbitCamera)[] = [
      (o) => o,
      (o) => frameRect(o, { x: -3, y: 2, width: 40, height: 25 }),
      (o) => orbitBy(o, 300, 80),
      (o) => orbitBy(o, -500, -200),
      (o) => panBy(o, 120, -45, 640),
      (o) => zoomBy(o, 1000),
      (o) => zoomBy(o, 0.0001),
      (o) => zoomBy(o, -1),
    ]
    expect(expected.orbit).toHaveLength(steps.length)
    steps.forEach((step, i) => {
      const row = expected.orbit[i]
      orbit = step(orbit)
      close(orbit.target, row.target)
      close([orbit.yawDegrees, orbit.pitchDegrees, orbit.distance], [row.yaw, row.pitch, row.distance], 6)
      close(orbitEye(orbit), row.eye, 3)
    })
  })
})

describe('3D scene rules', () => {
  const wall = (x1: number, x2: number, height = 3) => ({ ...newWall([x1, 0], [x2, 0]), heightMeters: height, thicknessMeters: 0.2 })

  it('runs elevated cables under the tallest wall, never below 2.2 m', () => {
    expect(wiringCeiling([])).toBe(2.6)
    expect(wiringCeiling([wall(0, 1, 3), wall(1, 2, 4)])).toBeCloseTo(3.8)
    expect(wiringCeiling([wall(0, 1, 1)])).toBe(2.2)
  })

  it('anchors a wall camera on the near face of a close wall only', () => {
    const camera = newCamera('Camera 1', [2, 0.5])
    expect(wallAnchor(camera, [wall(0, 4)], 2.5)).toEqual([2, 2.5, 0.1])
    expect(wallAnchor({ ...camera, position: [2, 1] }, [wall(0, 4)], 2.5)).toBeNull()
    expect(wallAnchor(camera, [{ ...wall(0, 4), kind: 'Low Fence' }], 2.5)).toBeNull()
  })
})
