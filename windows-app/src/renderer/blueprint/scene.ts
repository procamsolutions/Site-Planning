// Builds the 3D blueprint scene from the project. A port of Blueprint/BlueprintSceneController.swift
// from SceneKit to three.js, with the same sizes, colors and draw order.
import {
  AdditiveBlending, AmbientLight, BoxGeometry, BufferGeometry, CanvasTexture, Color, CylinderGeometry, DirectionalLight,
  DoubleSide, Euler, ExtrudeGeometry, Float32BufferAttribute, Group, LineBasicMaterial, LineSegments, Material, Mesh,
  MeshBasicMaterial, MeshPhongMaterial, Object3D, PlaneGeometry, Quaternion, Scene, Shape, SphereGeometry, Sprite,
  SpriteMaterial, SRGBColorSpace, Texture, TorusGeometry, Vector3,
} from 'three'
import type { CameraNode, Door, Point, Project, RecorderNode, UUID, WallSegment, WallWindow, CableRun } from '../../shared/model/types'
import type { Selection } from '../../shared/editor/store'
import {
  cablePath, cameraBasis, frustumCorners, lensPosition, scenePoint, wallAnchor, wiringCeiling, RACK_HEIGHT,
  type BlueprintOptions, type Vec3,
} from '../../shared/geometry/blueprint'
import { planBounds, type Rect } from '../../shared/geometry/bounds'
import { bands, pointFrom, visibility } from '../../shared/geometry/coverage'
import { doorGeometry, doorHeight, doorLeaves, wallLength, wallPieces, wallsForCoverage, windowGeometry, windowHead, type DoorGeometry, type WindowGeometry } from '../../shared/geometry/door'
import { floorOutlines } from '../../shared/geometry/floorOutline'
import { defaultFloorID, elevationMeters, scopedToFloor } from '../../shared/model/floors'
import { activeCameraCount } from '../../shared/model/project'
import { CEILING_DROP_ROD_METERS } from '../../shared/editor/store'
import { formatNumber } from '../../shared/export/format'
import { cableColor } from '../colors'
import { buildDeviceModel } from './devices'
import { deviceKindTitle } from '../../shared/model/devices'
import type { OfficeDevice } from '../../shared/model/types'

export const PALETTE = {
  background: 0x0e1722, floor: 0x1e2e42, gridMinor: 0x2e4462, gridMajor: 0x47668f, wallSide: 0x223042, wallCap: 0xe6f2ff,
  cyanTrim: 0x6fd8ff, fovSector: 0x3898ec, lensGlow: 0x5fe3ff, cameraBody: 0xe9eff6, pole: 0x8fa3b8, rack: 0x1a2533,
  selection: 0xffc94a, doorLeaf: 0x9cb9da, garageDoor: 0x7f95b0,
}

/** The camera-feed preview renders only the world layer, so labels, rings and view pyramids
 *  never appear in the simulated footage. */
export const WORLD_LAYER = 0
export const OVERLAY_LAYER = 1

/** The floor plan or satellite picture under the grid. */
export interface Underlay {
  key: string
  image: TexImageSource
  /** Where it sits on the plan, in meters. */
  rect: Rect
  /** A floor-plan drawing (shown inverted, and kept at ground level). */
  floorPlan: boolean
}

export interface SceneInput {
  project: Project
  currentFloorID: UUID | undefined
  options: BlueprintOptions
  selection: Selection | null
  underlay: Underlay | null
}

export interface Pick { kind: 'camera' | 'recorder' | 'device' | 'wall' | 'cable' | 'door' | 'window'; id: UUID }

/** Textures kept between rebuilds: labels by their text, and the underlay. */
export class TextureCache {
  private labels = new Map<string, { texture: Texture; width: number; height: number }>()
  private under: { key: string; texture: Texture } | null = null

  label(lines: string[]) {
    const key = lines.join('\n')
    let entry = this.labels.get(key)
    if (!entry) {
      if (this.labels.size > 500) this.clearLabels()
      entry = drawLabel(lines)
      this.labels.set(key, entry)
    }
    return entry
  }

  underlay(underlay: Underlay): Texture {
    if (this.under?.key !== underlay.key) {
      this.under?.texture.dispose()
      const texture = new Texture(underlay.image as unknown as HTMLCanvasElement)
      texture.colorSpace = SRGBColorSpace
      texture.anisotropy = 4
      texture.needsUpdate = true
      this.under = { key: underlay.key, texture }
    }
    return this.under.texture
  }

  private clearLabels(): void {
    for (const { texture } of this.labels.values()) texture.dispose()
    this.labels.clear()
  }

  dispose(): void {
    this.clearLabels()
    this.under?.texture.dispose()
    this.under = null
  }
}

// MARK: Materials and primitives

/** `PlatformColor.scaled(by:)`: the sRGB components multiplied. */
function scaled(color: number | Color, k: number): Color {
  const rgb = { r: 0, g: 0, b: 0 }
  new Color(color).getRGB(rgb, SRGBColorSpace)
  return new Color().setRGB(rgb.r * k, rgb.g * k, rgb.b * k, SRGBColorSpace)
}

interface Flat { opacity?: number; additive?: boolean; depthWrite?: boolean }

function constant(color: number | Color, { opacity = 1, additive = false, depthWrite = true }: Flat = {}): MeshBasicMaterial {
  return new MeshBasicMaterial({
    color, opacity, transparent: opacity < 1 || additive, depthWrite: depthWrite && !additive,
    ...(additive ? { blending: AdditiveBlending, side: DoubleSide } : {}),
  })
}

const lit = (color: number | Color): MeshPhongMaterial =>
  new MeshPhongMaterial({ color, emissive: scaled(color, 0.35), specular: 0x1c1c1c, shininess: 24 })

const mesh = (geometry: BufferGeometry, material: Material | Material[], position?: Vec3): Mesh => {
  const result = new Mesh(geometry, material)
  if (position) result.position.set(...position)
  return result
}

const UP = new Vector3(0, 1, 0)

function cylinder(a: Vec3, b: Vec3, radius: number, material: Material): Mesh | null {
  const direction = new Vector3(...b).sub(new Vector3(...a))
  const length = direction.length()
  if (!(length > 1e-4)) return null
  direction.divideScalar(length)
  const result = mesh(new CylinderGeometry(radius, radius, length, 12), material,
    [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2])
  result.quaternion.copy(new Quaternion().setFromUnitVectors(UP, direction))
  return result
}

/** A box running from `a` to `b` on the plan, between two heights. Face order: ends, top, bottom, sides. */
function planBox(
  a: Point, b: Point, bottom: number, top: number, thickness: number, material: Material | Material[], lengthPadding = 0,
): Mesh | null {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1])
  if (!(length > 0.005 && top > bottom)) return null
  const result = mesh(new BoxGeometry(length + lengthPadding, top - bottom, thickness), material,
    scenePoint([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], (bottom + top) / 2))
  result.rotation.y = Math.atan2(-(b[1] - a[1]), b[0] - a[0])
  return result
}

const add = (parent: Object3D, ...children: (Object3D | null)[]): void => {
  for (const child of children) if (child) parent.add(child)
}

function lines(segments: [Vec3, Vec3][], color: number, opacity = 1): Object3D {
  if (!segments.length) return new Group()
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(segments.flat(2), 3))
  const result = new LineSegments(geometry, new LineBasicMaterial({ color, opacity, transparent: true, depthWrite: false }))
  result.renderOrder = 2
  return result
}

const overlayOnly = (object: Object3D): void => object.traverse((child) => child.layers.set(OVERLAY_LAYER))

// MARK: Floor, grid and underlay

function underlayMesh(underlay: Underlay, opacity: number, textures: TextureCache): Mesh {
  const { rect } = underlay
  const material = new MeshBasicMaterial({
    map: textures.underlay(underlay), color: underlay.floorPlan ? 0x8fc3f0 : 0x9db8dd, opacity, transparent: true, depthWrite: false,
  })
  const result = mesh(new PlaneGeometry(rect.width, rect.height), material,
    scenePoint([rect.x + rect.width / 2, rect.y + rect.height / 2], -0.01))
  result.rotation.x = -Math.PI / 2 // Lay flat; the image's top edge faces -z (plan "up").
  result.renderOrder = -10
  return result
}

function ground(bounds: Rect): Group {
  const minX = Math.floor(bounds.x), maxX = Math.ceil(bounds.x + bounds.width)
  const minY = Math.floor(bounds.y), maxY = Math.ceil(bounds.y + bounds.height)
  // Listed as transparent so it's drawn after anything underground, which it then hides.
  const material = new MeshBasicMaterial({ color: PALETTE.floor, transparent: true, depthWrite: false })
  const plane = mesh(new PlaneGeometry(maxX - minX, maxY - minY), material, scenePoint([(minX + maxX) / 2, (minY + maxY) / 2], -0.02))
  plane.rotation.x = -Math.PI / 2
  plane.renderOrder = -20

  const minor: [Vec3, Vec3][] = [], major: [Vec3, Vec3][] = []
  for (let x = minX; x <= maxX; x++) (x % 5 === 0 ? major : minor).push([[x, 0.002, minY], [x, 0.002, maxY]])
  for (let y = minY; y <= maxY; y++) (y % 5 === 0 ? major : minor).push([[minX, 0.002, y], [maxX, 0.002, y]])
  const group = new Group()
  group.add(plane, lines(minor, PALETTE.gridMinor), lines(major, PALETTE.gridMajor))
  return group
}

/** An opaque slab shaped like the outline of a level's walls; without a closed outline, the
 *  walls' bounds padded by 1 m, or `fallback` when the level has no walls. */
function slab(walls: WallSegment[], fallback: Rect | null): Object3D | null {
  const thickness = 0.2
  const material = lit(scaled(PALETTE.floor, 1.25))
  const outlines = floorOutlines(walls)
  if (outlines.length) {
    const group = new Group()
    for (const outline of outlines) {
      const shape = new Shape()
      outline.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)))
      const geometry = new ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false })
      // The shape's (x, y) is plan (x, y); tipping it over maps plan y onto the scene's z.
      geometry.rotateX(Math.PI / 2)
      group.add(mesh(geometry, material, [0, -0.04, 0]))
    }
    return group
  }
  const points = walls.flatMap((w) => [w.start, w.end])
  let bounds = fallback
  if (points.length) {
    const xs = points.map((p) => p[0]), ys = points.map((p) => p[1])
    bounds = {
      x: Math.min(...xs) - 1, y: Math.min(...ys) - 1,
      width: Math.max(...xs) - Math.min(...xs) + 2, height: Math.max(...ys) - Math.min(...ys) + 2,
    }
  }
  if (!bounds) return null
  return mesh(new BoxGeometry(bounds.width, thickness, bounds.height), material,
    scenePoint([bounds.x + bounds.width / 2, bounds.y + bounds.height / 2], -0.04 - thickness / 2))
}

// MARK: Walls and doors

function wallNode(wall: WallSegment, doors: Door[], windows: WallWindow[] = []): Group {
  const node = new Group()
  node.userData.pick = { kind: 'wall', id: wall.id } satisfies Pick
  const length = wallLength(wall)
  if (!(length > 0.01)) return node

  if (wall.kind === 'Doorway') {
    // Bold dashed threshold on the floor; never blocks the view.
    const angle = Math.atan2(-(wall.end[1] - wall.start[1]), wall.end[0] - wall.start[0])
    const material = constant(PALETTE.wallCap)
    for (let offset = 0; offset < length; offset += 0.35 + 0.22) {
      const dash = Math.min(0.35, length - offset)
      const t = (offset + dash / 2) / length
      const strip = mesh(new BoxGeometry(dash, 0.006, 0.07), material, scenePoint(
        [wall.start[0] + (wall.end[0] - wall.start[0]) * t, wall.start[1] + (wall.end[1] - wall.start[1]) * t], 0.012))
      strip.rotation.y = angle
      node.add(strip)
    }
    // Doors placed on a doorway still stand in it, at their own height.
    for (const door of doors) {
      const geometry = doorGeometry(door, wall)
      if (geometry) node.add(doorNode(door, geometry, Math.min(doorHeight(door), wall.heightMeters)))
    }
    return node
  }

  const fence = wall.kind === 'Low Fence'
  const height = fence ? Math.min(wall.heightMeters, 2.8) / 2 : wall.heightMeters
  const thickness = Math.max(wall.thicknessMeters, 0.02)
  const side = lit(PALETTE.wallSide)
  const capColor = fence ? PALETTE.cyanTrim : PALETTE.wallCap
  const cap = constant(capColor)
  const trim = constant(capColor, { opacity: 0.9 })

  /** A block of wall between two heights, with a glowing top edge. */
  const block = (a: Point, b: Point, bottom: number, top: number) => add(node,
    planBox(a, b, bottom, top, thickness, [side, side, cap, side, side, side]),
    planBox(a, b, top - 0.0125, top + 0.0125, thickness + 0.02, trim, 0.01))

  // Wall left standing around the doors and windows, plus a header over each opening.
  for (const piece of wallPieces(wall, doors, windows)) block(piece.start, piece.end, 0, height)
  for (const win of windows) {
    const geometry = windowGeometry(win, wall)
    if (!geometry) continue
    // Wall under the sill and over the head, with the glass between.
    const sill = Math.min(Math.max(win.sillHeightMeters, 0), height)
    const head = Math.min(Math.max(windowHead(win), sill), height)
    if (sill > 0.02) block(geometry.jambStart, geometry.jambEnd, 0, sill)
    if (height > head + 0.02) block(geometry.jambStart, geometry.jambEnd, head, height)
    if (head > sill + 0.02) node.add(windowNode(win, geometry, sill, head))
  }
  for (const door of doors) {
    const geometry = doorGeometry(door, wall)
    if (!geometry) continue
    // The door's own height (its inspector slider), up to the wall's set height. A low fence is
    // drawn shorter than that, so a gate in it can stand taller than the fence.
    const top = Math.min(doorHeight(door), wall.heightMeters)
    if (height > top + 0.02) block(geometry.jambStart, geometry.jambEnd, top, height)
    node.add(doorNode(door, geometry, top))
  }
  return node
}

/** A window's glass pane, between its sill and head, with a frame bar at each. */
function windowNode(win: WallWindow, geometry: WindowGeometry, sill: number, head: number): Group {
  const node = new Group()
  node.userData.pick = { kind: 'window', id: win.id } satisfies Pick
  const glass = lit(new Color().setRGB(0.55, 0.75, 0.9, SRGBColorSpace))
  glass.transparent = true
  glass.opacity = 0.35
  glass.depthWrite = false
  glass.side = DoubleSide
  const pane = planBox(geometry.jambStart, geometry.jambEnd, sill, head, 0.02, glass)
  if (pane) { pane.renderOrder = 10; node.add(pane) }
  const frame = constant(PALETTE.cyanTrim, { opacity: 0.9 })
  for (const y of [sill, head]) add(node, planBox(geometry.jambStart, geometry.jambEnd, y - 0.0125, y + 0.0125, 0.05, frame))
  return node
}

/** Hinged leaves standing open on their swing side, or a closed garage panel. */
function doorNode(door: Door, geometry: DoorGeometry, height: number): Group {
  const node = new Group()
  node.userData.pick = { kind: 'door', id: door.id } satisfies Pick
  if (door.kind === 'Door' || door.kind === 'Double Door') {
    const material = lit(PALETTE.doorLeaf)
    for (const leaf of doorLeaves(geometry, door)) add(node, planBox(leaf.hinge, leaf.tip, 0.02, height - 0.02, 0.04, material))
  } else if (door.kind === 'Garage Door') {
    add(node, planBox(geometry.jambStart, geometry.jambEnd, 0, height, 0.06, lit(PALETTE.garageDoor)))
    const line = constant(PALETTE.wallCap, { opacity: 0.6 })
    for (let section = 1; section < 4; section++) {
      const y = (height * section) / 4
      add(node, planBox(geometry.jambStart, geometry.jambEnd, y - 0.01, y + 0.01, 0.07, line))
    }
  }
  return node
}

// MARK: Coverage

function sector(inner: Point[], outer: Point[]): Mesh | null {
  if (inner.length !== outer.length || inner.length < 2) return null
  const positions: number[] = [], indices: number[] = []
  inner.forEach((a, i) => positions.push(...scenePoint(a, 0.01), ...scenePoint(outer[i], 0.01)))
  for (let i = 0; i < inner.length - 1; i++) {
    const a = 2 * i
    indices.push(a, a + 1, a + 3, a, a + 3, a + 2)
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  const result = new Mesh(geometry, constant(scaled(PALETTE.fovSector, 0.25), { additive: true }))
  result.renderOrder = 5
  return result
}

function coverageNode(camera: CameraNode, walls: WallSegment[], options: BlueprintOptions): Group {
  const node = new Group()
  const list = bands(camera)
  const first = list[0], last = list[list.length - 1]
  const seen = last && visibility(camera, walls, last.outerRadius)
  if (!first || !last || !seen) return node

  const arcs = seen.arcs(first.innerRadius, last.outerRadius)
  add(node, sector(arcs.inner, arcs.outer))

  if (options.showRangeRings) {
    const segments: [Vec3, Vec3][] = []
    for (const band of list) {
      for (const strip of seen.ringSegments(band.outerRadius)) {
        for (let i = 1; i < strip.length; i++) segments.push([scenePoint(strip[i - 1], 0.015), scenePoint(strip[i], 0.015)])
      }
    }
    // Center line out to where the view along the yaw is blocked or ends.
    const pan = (camera.panDegrees * Math.PI) / 180
    const reach = Math.min(last.outerRadius, seen.reachAtAngle(pan))
    segments.push([scenePoint(camera.position, 0.015), scenePoint(pointFrom(camera.position, pan, reach), 0.015)])
    const rings = lines(segments, PALETTE.wallCap, 0.35)
    overlayOnly(rings)
    node.add(rings)
  }

  if (options.showFrustums) node.add(frustumNode(camera, last.outerRadius))
  return node
}

function frustumNode(camera: CameraNode, maxDistance: number): Group {
  const lens = lensPosition(camera)
  const corners = frustumCorners(camera, maxDistance)
  const node = new Group()
  node.add(lines([
    ...corners.map((c): [Vec3, Vec3] => [lens, c]),
    ...corners.map((c, i): [Vec3, Vec3] => [c, corners[(i + 1) % corners.length]]),
  ], PALETTE.lensGlow, 0.4))
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute([lens, ...corners].flat(), 3))
  geometry.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1])
  node.add(new Mesh(geometry, constant(scaled(PALETTE.lensGlow, 0.08), { additive: true })))
  overlayOnly(node)
  return node
}

// MARK: Cables, cameras and recorders

function cableNode(run: CableRun, cameraHeight: number, rackHeight: number, ceiling: number, elevated: boolean): Group {
  const node = new Group()
  node.userData.pick = { kind: 'cable', id: run.id } satisfies Pick
  const path = cablePath(run, cameraHeight, ceiling, elevated, rackHeight)
  const color = new Color().setStyle(cableColor(run).replace(/rgba\((.+),[^,]+\)/, 'rgb($1)'))
  const material = new MeshPhongMaterial({ color, emissive: scaled(color, 0.45), specular: 0x555555, shininess: 24 })
  const radius = 0.03
  for (let i = 1; i < path.length; i++) add(node, cylinder(path[i - 1], path[i], radius, material))
  for (const point of path) node.add(mesh(new SphereGeometry(radius * 1.15, 12, 8), material, point))
  return node
}

/** Lens disc and its glow, `distance` along the housing's -z. */
function addLens(rig: Group, distance: number, radius: number): void {
  const disc = mesh(new CylinderGeometry(radius, radius, 0.01, 20), constant(PALETTE.lensGlow), [0, 0, distance])
  disc.rotation.x = Math.PI / 2
  const glow = mesh(new SphereGeometry(radius * 1.3, 16, 12), constant(scaled(PALETTE.lensGlow, 0.5), { additive: true }), [0, 0, distance - 0.015])
  rig.add(disc, glow)
}

function cameraNode(camera: CameraNode, walls: WallSegment[], selected: boolean, showLabel: boolean, textures: TextureCache): Group {
  const node = new Group()
  node.userData.pick = { kind: 'camera', id: camera.id } satisfies Pick
  const height = Math.max(camera.mountingHeightMeters, 0.3)
  const lens = scenePoint(camera.position, height)
  const { forward } = cameraBasis(camera.panDegrees, camera.tiltDegrees)
  const body = lit(selected ? PALETTE.selection : camera.color
    ? new Color().setRGB(camera.color.red, camera.color.green, camera.color.blue, SRGBColorSpace) : PALETTE.cameraBody)
  const support = lit(PALETTE.pole)

  // Support: pole from the ground, arm from the wall, or drop rod from the ceiling.
  if (camera.mount === 'Pole') {
    node.add(mesh(new CylinderGeometry(0.03, 0.03, height, 12), support, scenePoint(camera.position, height / 2)))
  } else if (camera.mount === 'Wall') {
    const flat = new Vector3(forward[0], 0, forward[2]).normalize().multiplyScalar(0.2)
    const anchor = wallAnchor(camera, walls, height) ?? [lens[0] - flat.x, lens[1], lens[2] - flat.z] as Vec3
    add(node, cylinder(anchor, lens, 0.022, support))
    const along = new Vector3(...lens).sub(new Vector3(...anchor))
    const direction = along.length() > 0.001 ? along.normalize() : new Vector3(0, 0, 1)
    add(node, cylinder(anchor, new Vector3(...anchor).addScaledVector(direction, 0.02).toArray(), 0.07, support))
  } else {
    const top: Vec3 = [lens[0], lens[1] + CEILING_DROP_ROD_METERS, lens[2]]
    add(node, cylinder(lens, top, 0.02, support), cylinder(top, [top[0], top[1] + 0.02, top[2]], 0.08, support))
  }

  // Housing, built facing -z and aimed along the camera's yaw and tilt.
  const rig = new Group()
  rig.position.set(...lens)
  // `Object3D.lookAt` turns +z toward its target, so aim it behind to point -z forward.
  rig.lookAt(lens[0] - forward[0], lens[1] - forward[1], lens[2] - forward[2])
  if (camera.bodyStyle === 'Bullet') {
    const tube = mesh(new CylinderGeometry(0.06, 0.06, 0.28, 20), body, [0, 0, -0.04])
    tube.rotation.x = Math.PI / 2
    rig.add(tube, mesh(new BoxGeometry(0.15, 0.018, 0.32), body, [0, 0.07, -0.06]))
    addLens(rig, -0.185, 0.038)
  } else if (camera.bodyStyle === 'Turret') {
    rig.add(mesh(new SphereGeometry(0.07, 20, 14), body))
    node.add(mesh(new CylinderGeometry(0.095, 0.095, 0.035, 24), body, [lens[0], lens[1] + 0.07, lens[2]]))
    addLens(rig, -0.068, 0.032)
  } else {
    // Flat base with a smoked bubble hanging under it; the lens inside aims.
    node.add(mesh(new CylinderGeometry(0.12, 0.12, 0.04, 28), body, [lens[0], lens[1] + 0.06, lens[2]]))
    const glass = lit(new Color().setRGB(0.42, 0.42, 0.42, SRGBColorSpace))
    glass.transparent = true
    glass.opacity = 0.6
    glass.depthWrite = false
    const bubble = mesh(new SphereGeometry(0.105, 24, 16), glass, [lens[0], lens[1] + 0.04, lens[2]])
    bubble.scale.set(1, 0.7, 1)
    node.add(bubble)
    addLens(rig, -0.05, 0.028)
  }
  node.add(rig)

  // Floor marker: ring and center dot under the camera.
  const marker = constant(selected ? PALETTE.selection : PALETTE.wallCap, { opacity: selected ? 1 : 0.55 })
  const torus = new TorusGeometry(selected ? 0.7 : 0.55, 0.012, 6, 64)
  torus.rotateX(Math.PI / 2)
  const ring = mesh(torus, marker, scenePoint(camera.position, 0.01))
  const dot = mesh(new CylinderGeometry(0.06, 0.06, 0.004, 24), marker, scenePoint(camera.position, 0.01))
  overlayOnly(ring)
  overlayOnly(dot)
  node.add(ring, dot)

  if (showLabel) {
    const text = [camera.name, ...(camera.coverageAreaLabel ? [camera.coverageAreaLabel] : []), camera.ipAddress || 'No IP']
    node.add(label(text, scenePoint(camera.position, height + 0.75), textures))
  }
  return node
}

function recorderNode(recorder: RecorderNode, active: number, selected: boolean, showLabel: boolean, textures: TextureCache): Group {
  const node = new Group()
  node.userData.pick = { kind: 'recorder', id: recorder.id } satisfies Pick
  const height = recorder.rackHeightMeters, width = recorder.rackWidthMeters, depth = 0.6
  node.position.set(...scenePoint(recorder.position))
  // Everything but the label turns with the rack; at 0° its front faces plan +y.
  const body = new Group()
  body.rotation.y = (-recorder.rotationDegrees * Math.PI) / 180
  node.add(body)
  body.add(mesh(new BoxGeometry(width, height, depth), lit(selected ? scaled(PALETTE.selection, 0.6) : PALETTE.rack), [0, height / 2, 0]))

  const bays = Math.max(1, Math.min(8, Math.trunc(height / 0.3)))
  const bayMaterial = constant(PALETTE.cyanTrim, { opacity: 0.6 })
  for (let i = 0; i < bays; i++) {
    body.add(mesh(new BoxGeometry(width * 0.83, 0.02, 0.01), bayMaterial, [0, (height * (i + 0.75)) / (bays + 1), depth / 2 + 0.005]))
  }
  const led = active > recorder.totalChannels ? 0xff3b30 : active === recorder.totalChannels ? 0xff9500 : 0x34c759
  body.add(mesh(new SphereGeometry(0.035, 12, 8), constant(led), [width / 2 - 0.08, Math.max(height - 0.1, height / 2), depth / 2 + 0.01]))

  if (showLabel) {
    node.add(label([recorder.name, recorder.ipAddress || 'No IP',
      `${active}/${recorder.totalChannels} Ch · ${formatNumber(recorder.storageCapacityTB, 0, 3)} TB`], [0, height + 0.7, 0], textures))
  }
  return node
}

// MARK: Labels

const LABEL_RESOLUTION = 3
const METERS_PER_POINT = 0.011
const css = (color: number, alpha = 1) => `rgba(${(color >> 16) & 255}, ${(color >> 8) & 255}, ${color & 255}, ${alpha})`

/** The label's text drawn on a canvas, sized in points. */
function drawLabel(text: string[]): { texture: Texture; width: number; height: number } {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')!
  const font = (i: number) => i === 0 ? '600 12px "Segoe UI", system-ui, sans-serif'
    : i === text.length - 1 ? '10px Consolas, Menlo, monospace' : '10px "Segoe UI", system-ui, sans-serif'
  const rowHeight = (i: number) => (i === 0 ? 15 : 13)
  const widths = text.map((line, i) => { context.font = font(i); return context.measureText(line).width })
  const width = Math.ceil(Math.min(Math.max(...widths), 320)) + 14
  const height = text.reduce((sum, _, i) => sum + rowHeight(i) + (i ? 1 : 0), 0) + 8
  canvas.width = width * LABEL_RESOLUTION
  canvas.height = height * LABEL_RESOLUTION
  context.scale(LABEL_RESOLUTION, LABEL_RESOLUTION)
  context.beginPath()
  context.roundRect(0.5, 0.5, width - 1, height - 1, 5)
  context.fillStyle = css(PALETTE.background, 0.85)
  context.fill()
  context.strokeStyle = css(PALETTE.cyanTrim, 0.6)
  context.stroke()
  context.textBaseline = 'middle'
  let y = 4
  text.forEach((line, i) => {
    context.font = font(i)
    context.fillStyle = css(i === 0 ? PALETTE.wallCap : PALETTE.cyanTrim)
    context.fillText(line, 7, y + rowHeight(i) / 2, 320)
    y += rowHeight(i) + 1
  })
  const texture = new CanvasTexture(canvas)
  texture.colorSpace = SRGBColorSpace
  return { texture, width, height }
}

/** A camera-facing label, anchored at its bottom edge and drawn over the geometry. */
function label(text: string[], position: Vec3, textures: TextureCache): Sprite {
  const { texture, width, height } = textures.label(text)
  const sprite = new Sprite(new SpriteMaterial({ map: texture, depthTest: false, depthWrite: false, transparent: true }))
  sprite.center.set(0.5, 0)
  sprite.position.set(...position)
  sprite.userData.size = [width * METERS_PER_POINT, height * METERS_PER_POINT]
  sprite.scale.set(sprite.userData.size[0], sprite.userData.size[1], 1)
  sprite.renderOrder = 100
  sprite.layers.set(OVERLAY_LAYER)
  return sprite
}

/** Grows labels as the view zooms out, so they stay readable. */
export function scaleLabels(labels: Sprite[], distance: number): void {
  const factor = Math.max(1, distance / 18)
  for (const sprite of labels) sprite.scale.set(sprite.userData.size[0] * factor, sprite.userData.size[1] * factor, 1)
}

// MARK: Scene

function lights(): Object3D[] {
  // SceneKit measures light in lumens (1000 = full); three.js's physical lights divide by π.
  const light = (color: number, lumens: number, euler: [number, number, number]) => {
    const result = new DirectionalLight(color, (lumens / 1000) * Math.PI)
    result.position.copy(new Vector3(0, 0, -1).applyEuler(new Euler(...euler, 'XYZ')).negate())
    return result
  }
  return [new AmbientLight(0xa8c4e8, 0.38 * Math.PI), light(0xdce8f7, 1100, [-0.9, 0.7, 0]), light(0x7fa3d1, 350, [-0.6, -2.4, 0])]
}

export interface BuiltScene { scene: Scene; labels: Sprite[]; bounds: Rect }

export const contentBounds = (input: SceneInput): Rect => planBounds(input.project, input.underlay?.rect)

/** Every floor is drawn at its elevation so the building stacks up; the current floor is solid
 *  and selectable, the others faded. */
export function buildScene(input: SceneInput, textures: TextureCache): BuiltScene {
  const { project, options, selection, underlay } = input
  const currentID = input.currentFloorID ?? defaultFloorID(project)
  const scene = new Scene()
  scene.background = new Color(PALETTE.background)
  scene.add(...lights())
  const bounds = contentBounds(input)

  // The ground stays at street level while editing upper floors; on a basement it drops to
  // that level, and floors beneath it are hidden under the ground.
  const groundElevation = Math.min(elevationMeters(project, currentID), 0)
  if (underlay && options.underlayOpacity > 0) {
    const plane = underlayMesh(underlay, options.underlayOpacity, textures)
    if (underlay.floorPlan) plane.position.y += groundElevation
    scene.add(plane)
  }
  const base = ground(bounds)
  base.position.y = groundElevation
  scene.add(base)

  for (const floor of project.floors) {
    const current = floor.id === currentID
    const level = new Group()
    level.position.y = elevationMeters(project, floor.id)
    const underground = level.position.y < groundElevation - 0.01
    const scoped = scopedToFloor(project, floor.id)
    buildFloor(scoped, project, level, current, options, selection, textures)

    if (options.solidFloors) {
      const floorSlab = slab(scoped.walls, current ? bounds : null)
      if (floorSlab) {
        const holder = new Group()
        holder.position.y = level.position.y
        holder.add(floorSlab)
        // Outside the faded group, so every level's slab stays fully opaque.
        if (underground) holder.traverse((child) => hideUnderGround(child))
        scene.add(holder)
      }
    }
    if (!current) {
      const faded = new Set<Material>()
      level.traverse((child) => {
        // Only the current floor's items can be picked.
        delete child.userData.pick
        for (const material of materialsOf(child)) {
          if (faded.has(material)) continue
          faded.add(material)
          material.transparent = true
          material.opacity *= 0.6
        }
        if (underground) child.renderOrder = -30
      })
    }
    scene.add(level)
  }

  const labels: Sprite[] = []
  scene.traverse((child) => { if (child instanceof Sprite) labels.push(child) })
  return { scene, labels, bounds }
}

const materialsOf = (object: Object3D): Material[] => {
  const material = (object as Mesh).material
  return Array.isArray(material) ? material : material ? [material] : []
}

/** Drawn before the opaque ground so it covers them, the way soil hides a basement. */
function hideUnderGround(object: Object3D): void {
  object.renderOrder = -30
  for (const material of materialsOf(object)) material.transparent = true
}

function buildFloor(
  floor: Project, project: Project, parent: Group, current: boolean, options: BlueprintOptions,
  selection: Selection | null, textures: TextureCache,
): void {
  for (const wall of floor.walls) parent.add(wallNode(wall, floor.doors.filter((d) => d.wallID === wall.id), (floor.windows ?? []).filter((w) => w.wallID === wall.id)))
  if (current) {
    // Cameras see through doorways and openings.
    const walls = wallsForCoverage(floor)
    for (const camera of floor.cameras) parent.add(coverageNode(camera, walls, options))
  }
  if (options.showWiring) {
    const ceiling = wiringCeiling(floor.walls)
    for (const run of floor.cableRuns) {
      const cameraHeight = project.cameras.find((c) => c.id === run.cameraID)?.mountingHeightMeters
        ?? project.devices.find((d) => d.id === run.deviceID)?.mountingHeightMeters ?? ceiling
      const rackHeight = project.recorders.find((r) => r.id === run.recorderID)?.rackHeightMeters ?? RACK_HEIGHT
      parent.add(cableNode(run, cameraHeight, rackHeight, ceiling, options.elevatedCableRouting))
    }
  }
  const showLabels = options.showLabels && current
  const is = (kind: 'camera' | 'recorder' | 'device', id: UUID) => current && selection?.kind === kind && selection.id === id
  for (const recorder of floor.recorders) {
    parent.add(recorderNode(recorder, activeCameraCount(project, recorder), is('recorder', recorder.id), showLabels, textures))
  }
  for (const camera of floor.cameras) parent.add(cameraNode(camera, floor.walls, is('camera', camera.id), showLabels, textures))
  for (const device of floor.devices) parent.add(deviceNode(device, floor.walls, is('device', device.id), showLabels, textures))
}

/** An office device: its own model for each kind, with a label. */
function deviceNode(device: OfficeDevice, walls: WallSegment[], selected: boolean, showLabel: boolean, textures: TextureCache): Group {
  const model = buildDeviceModel(device, walls, selected)
  model.node.userData.pick = { kind: 'device', id: device.id } satisfies Pick
  overlayOnly(model.ring)
  if (showLabel) model.node.add(label([device.name, deviceKindTitle(device), device.ipAddress || 'No IP'], model.labelAnchor, textures))
  return model.node
}

/** Frees the GPU memory of a built scene (cached textures stay). */
export function disposeScene(scene: Scene): void {
  scene.traverse((child) => {
    ;(child as Mesh).geometry?.dispose()
    for (const material of materialsOf(child)) material.dispose()
  })
}
