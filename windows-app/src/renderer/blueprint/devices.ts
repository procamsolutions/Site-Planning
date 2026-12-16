// 3D models of office devices (Blueprint/OfficeDeviceModel.swift), from SceneKit to three.js
// with the same sizes and colors. Each model is built in a local frame where +y is up and +z is
// the device's front. Wall devices hang on the face of the nearest full wall, facing away from
// it; others stand at their plan position and, near a wall, turn their back to it.
import {
  BoxGeometry, CapsuleGeometry, Color, CylinderGeometry, Group, Material, Mesh, MeshBasicMaterial, MeshPhongMaterial,
  Object3D, SphereGeometry, SRGBColorSpace, TorusGeometry,
} from 'three'
import type { OfficeDevice, Point, WallSegment } from '../../shared/model/types'
import { scenePoint, type Vec3 } from '../../shared/geometry/blueprint'

export const DEVICE_COLOR = 0x3fc8b8
const SELECTION = 0xffc94a

export type DeviceMount = 'wall' | 'ceiling' | 'surface'

export function deviceMount(device: OfficeDevice): DeviceMount {
  switch (device.kind) {
    case 'accessPoint': return 'ceiling'
    case 'speaker': return device.mountingHeightMeters >= 2.3 ? 'ceiling' : 'wall'
    case 'accessControl': case 'intercom': case 'display': case 'networkSwitch': return 'wall'
    default: return 'surface'
  }
}

/** The point on the face of the nearest full wall within `limit` meters, and the face's outward direction. */
export function nearestWallFace(p: Point, walls: WallSegment[], limit: number): { face: Point; normal: Point } | null {
  let best: { face: Point; normal: Point; distance: number } | null = null
  for (const wall of walls) {
    if (wall.kind !== 'Full Wall') continue
    const dx = wall.end[0] - wall.start[0], dy = wall.end[1] - wall.start[1]
    const lengthSquared = dx * dx + dy * dy
    if (!(lengthSquared > 0)) continue
    const t = Math.min(Math.max(((p[0] - wall.start[0]) * dx + (p[1] - wall.start[1]) * dy) / lengthSquared, 0), 1)
    const foot: Point = [wall.start[0] + dx * t, wall.start[1] + dy * t]
    const distance = Math.hypot(p[0] - foot[0], p[1] - foot[1])
    if (!(distance < limit && distance < (best?.distance ?? Infinity))) continue
    const length = Math.sqrt(lengthSquared)
    // Placed right on the wall line: pick one side.
    const normal: Point = distance > 0.001 ? [(p[0] - foot[0]) / distance, (p[1] - foot[1]) / distance] : [-dy / length, dx / length]
    const half = wall.thicknessMeters / 2
    best = { face: [foot[0] + normal[0] * half, foot[1] + normal[1] * half], normal, distance }
  }
  return best && { face: best.face, normal: best.normal }
}

/** The device's main housing turns the selection color; supports, details and screens keep theirs. */
class Materials {
  private cache = new Map<string, Material>()
  constructor(private selected: boolean) {}
  private get(key: string, make: () => Material): Material {
    let material = this.cache.get(key)
    if (!material) this.cache.set(key, (material = make()))
    return material
  }
  body = (hex: number) => this.get(`b${hex}`, () => lit(this.selected ? SELECTION : hex))
  part = (hex: number) => this.get(`p${hex}`, () => lit(hex))
  support = (hex: number) => this.get(`s${hex}`, () => lit(hex))
  glow = (hex: number) => this.get(`g${hex}`, () => new MeshBasicMaterial({ color: hex }))
}

/** Same fill as the rest of the blueprint, so faces away from the lights don't go black. */
function lit(hex: number): MeshPhongMaterial {
  const rgb = { r: 0, g: 0, b: 0 }
  new Color(hex).getRGB(rgb, SRGBColorSpace)
  const emissive = new Color().setRGB(rgb.r * 0.3, rgb.g * 0.3, rgb.b * 0.3, SRGBColorSpace)
  return new MeshPhongMaterial({ color: hex, emissive, specular: 0x4d4d4d, shininess: 24 })
}

function box(parent: Object3D, w: number, h: number, d: number, center: Vec3, material: Material): Mesh {
  const result = new Mesh(new BoxGeometry(w, h, d), material)
  result.position.set(...center)
  parent.add(result)
  return result
}

/** A vertical cylinder centered on `center`. */
function cylinder(parent: Object3D, radius: number, height: number, center: Vec3, material: Material): Mesh {
  const result = new Mesh(new CylinderGeometry(radius, radius, Math.max(height, 0.001), 24), material)
  result.position.set(...center)
  parent.add(result)
  return result
}

/** A flat ring around the vertical axis. */
function ring(parent: Object3D, radius: number, pipe: number, center: Vec3, material: Material): Mesh {
  const geometry = new TorusGeometry(radius, pipe, 8, 48)
  geometry.rotateX(Math.PI / 2)
  const result = new Mesh(geometry, material)
  result.position.set(...center)
  parent.add(result)
  return result
}

/** A disc facing +z (a cylinder turned on its side). */
const disc = (parent: Object3D, radius: number, depth: number, center: Vec3, material: Material) => {
  cylinder(parent, radius, depth, center, material).rotation.x = Math.PI / 2
}

// MARK: Supports

/** A small table or desk whose top is at `top` (skipped for devices on the floor). */
function table(p: Object3D, top: number, w: number, d: number, material: Material): void {
  if (top <= 0.08) return
  box(p, w, 0.03, d, [0, top - 0.015, 0], material)
  const legHeight = top - 0.03
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    box(p, 0.035, legHeight, 0.035, [x * (w / 2 - 0.03), legHeight / 2, z * (d / 2 - 0.03)], material)
  }
}

/** A closed low cabinet whose top is at `top`, for small boxes that sit on a shelf. */
function cabinet(p: Object3D, top: number, w: number, d: number, material: Material): void {
  if (top > 0.08) box(p, w, top, d, [0, top / 2, 0], material)
}

/** A pedestal post for a wall device with no wall nearby. Returns the post's front face. */
function post(p: Object3D, height: number, m: Materials): number {
  box(p, 0.25, 0.02, 0.25, [0, 0.01, 0], m.support(0x2a323d))
  box(p, 0.08, height, 0.08, [0, height / 2, 0], m.support(0x4a5a6e))
  return 0.04
}

// MARK: Devices (each returns the height of its top)

type Build = (p: Object3D, h: number, m: Materials, onWall: boolean) => number

const printer: Build = (p, h, m) => {
  if (h > 0.05) box(p, 0.5, h, 0.46, [0, h / 2, 0], m.support(0x3a4656))
  box(p, 0.46, 0.26, 0.42, [0, h + 0.13, 0], m.body(0xdce3ea))
  box(p, 0.47, 0.05, 0.43, [0, h + 0.285, 0], m.body(0xeef2f6))
  box(p, 0.42, 0.075, 0.01, [0, h + 0.055, 0.212], m.part(0xb9c3ce))
  box(p, 0.34, 0.035, 0.01, [0, h + 0.19, 0.212], m.part(0x1e242c))
  const panel = box(p, 0.15, 0.02, 0.08, [0.13, h + 0.32, 0.17], m.part(0x2a323d))
  panel.rotation.x = 0.45
  box(panel, 0.1, 0.004, 0.05, [-0.015, 0.011, 0], m.glow(0x4fa8f0))
  return h + 0.34
}

const phone: Build = (p, h, m) => {
  table(p, h, 0.45, 0.35, m.support(0x3e4e63))
  box(p, 0.2, 0.035, 0.2, [0, h + 0.0175, 0], m.body(0x2a323d))
  const face = box(p, 0.2, 0.025, 0.19, [0, h + 0.06, 0], m.body(0x2a323d))
  face.rotation.x = 0.45
  box(face, 0.09, 0.004, 0.055, [0.03, 0.014, -0.045], m.glow(0x6fc3f5))
  for (let row = 0; row < 4; row++) for (let column = 0; column < 3; column++) {
    box(face, 0.018, 0.005, 0.012, [0.005 + column * 0.025, 0.014, 0.01 + row * 0.019], m.part(0xb9c3ce))
  }
  const handset = new Mesh(new CapsuleGeometry(0.022, 0.2 - 0.044, 6, 12), m.body(0x232a33))
  handset.position.set(-0.07, 0.028, 0)
  handset.rotation.x = Math.PI / 2
  face.add(handset)
  return h + 0.14
}

const workstation: Build = (p, h, m) => {
  table(p, h, 1.2, 0.6, m.support(0x3e4e63))
  box(p, 0.22, 0.012, 0.16, [0, h + 0.006, -0.17], m.body(0x2a323d))
  box(p, 0.045, 0.2, 0.03, [0, h + 0.11, -0.2], m.body(0x2a323d))
  box(p, 0.58, 0.35, 0.03, [0, h + 0.32, -0.17], m.body(0x161b22))
  box(p, 0.55, 0.32, 0.004, [0, h + 0.32, -0.154], m.glow(0x2f6fa8))
  box(p, 0.44, 0.018, 0.14, [0, h + 0.009, 0.1], m.body(0x2a323d))
  box(p, 0.41, 0.004, 0.11, [0, h + 0.019, 0.1], m.part(0x59636f))
  box(p, 0.06, 0.025, 0.1, [0.32, h + 0.0125, 0.1], m.body(0x2a323d))
  const towerX = h > 0.3 ? 0.4 : 0.75
  box(p, 0.2, 0.44, 0.45, [towerX, 0.22, -0.05], m.body(0x232a33))
  box(p, 0.012, 0.012, 0.004, [towerX, 0.39, 0.177], m.glow(0x5fe3ff))
  return h + 0.5
}

const accessPoint: Build = (p, h, m) => {
  cylinder(p, 0.045, 0.02, [0, h + 0.01, 0], m.part(0x8fa3b8))
  cylinder(p, 0.11, 0.035, [0, h - 0.0175, 0], m.body(0xe9eff6))
  ring(p, 0.07, 0.004, [0, h - 0.036, 0], m.glow(DEVICE_COLOR))
  cylinder(p, 0.014, 0.003, [0, h + 0.001, 0], m.glow(DEVICE_COLOR))
  return h + 0.02
}

const networkSwitch: Build = (p, h, m, onWall) => {
  const rail = m.support(0x4a5a6e)
  let frontZ: number, top: number
  if (onWall) {
    box(p, 0.52, 0.3, 0.01, [0, h, 0.005], rail)
    for (const side of [-1, 1]) box(p, 0.01, 0.3, 0.32, [side * 0.255, h, 0.16], rail)
    frontZ = 0.31
    top = h + 0.15
  } else {
    const postHeight = h + 0.3
    for (const side of [-1, 1]) {
      box(p, 0.03, postHeight, 0.06, [side * 0.25, postHeight / 2, 0], rail)
      box(p, 0.08, 0.02, 0.4, [side * 0.25, 0.01, 0], rail)
    }
    frontZ = 0.15
    top = postHeight
  }
  box(p, 0.44, 0.044, 0.3, [0, h, frontZ - 0.15], m.body(0x2a323d))
  for (let row = 0; row < 2; row++) for (let port = 0; port < 12; port++) {
    const x = -0.17 + port * 0.024 + Math.trunc(port / 6) * 0.01
    box(p, 0.016, 0.012, 0.004, [x, h + 0.008 - row * 0.016, frontZ + 0.001], m.part(0x0b0e12))
  }
  for (let led = 0; led < 4; led++) box(p, 0.006, 0.006, 0.004, [0.17 + led * 0.012, h + 0.008, frontZ + 0.001], m.glow(0x4ce38a))
  return top
}

const router: Build = (p, h, m) => {
  cabinet(p, h, 0.45, 0.35, m.support(0x3a4656))
  box(p, 0.3, 0.045, 0.2, [0, h + 0.0225, 0], m.body(0x232a33))
  for (let led = 0; led < 5; led++) box(p, 0.008, 0.006, 0.004, [-0.1 + led * 0.03, h + 0.03, 0.101], m.glow(0x4ce38a))
  for (const side of [-1, 1]) cylinder(p, 0.007, 0.18, [side * 0.12, h + 0.13, -0.09], m.body(0x232a33)).rotation.z = -side * 0.2
  return h + 0.24
}

const modem: Build = (p, h, m) => {
  cabinet(p, h, 0.4, 0.3, m.support(0x3a4656))
  box(p, 0.1, 0.012, 0.15, [0, h + 0.006, 0], m.body(0xdce3ea))
  box(p, 0.055, 0.22, 0.17, [0, h + 0.122, 0], m.body(0xe9eff6))
  for (let led = 0; led < 4; led++) box(p, 0.008, 0.008, 0.004, [0, h + 0.18 - led * 0.025, 0.086], m.glow(0x5fe3ff))
  return h + 0.24
}

const cardReader: Build = (p, h, m, onWall) => {
  const back = onWall ? 0 : post(p, h + 0.08, m)
  box(p, 0.05, 0.13, 0.022, [0, h, back + 0.011], m.body(0x20262e))
  box(p, 0.036, 0.045, 0.003, [0, h - 0.035, back + 0.023], m.part(0x59636f))
  disc(p, 0.014, 0.003, [0, h + 0.03, back + 0.023], m.glow(0x4ce38a))
  return h + 0.07
}

const intercom: Build = (p, h, m, onWall) => {
  const back = onWall ? 0 : post(p, h + 0.12, m)
  box(p, 0.13, 0.22, 0.03, [0, h, back + 0.015], m.body(0xa9b4c0))
  const lens = new Mesh(new SphereGeometry(0.012, 12, 8), m.part(0x0b0e12))
  lens.position.set(0, h + 0.075, back + 0.03)
  p.add(lens)
  disc(p, 0.035, 0.005, [0, h + 0.015, back + 0.032], m.part(0x2a323d))
  disc(p, 0.018, 0.005, [0, h - 0.06, back + 0.032], m.glow(DEVICE_COLOR))
  return h + 0.11
}

const display: Build = (p, h, m, onWall) => {
  let back: number
  if (onWall) {
    box(p, 0.3, 0.2, 0.05, [0, h, 0.025], m.support(0x4a5a6e))
    back = 0.05
  } else {
    box(p, 0.7, 0.03, 0.45, [0, 0.015, 0], m.support(0x2a323d))
    box(p, 0.08, h, 0.06, [0, h / 2, 0], m.support(0x2a323d))
    back = 0.03
  }
  box(p, 1.24, 0.72, 0.035, [0, h, back + 0.0175], m.body(0x161b22))
  box(p, 1.2, 0.68, 0.004, [0, h, back + 0.036], m.glow(0x2e6fb0))
  return h + 0.36
}

/** Flush with the ceiling; the grille shows on both faces so it reads from above too. */
const ceilingSpeaker: Build = (p, h, m) => {
  cylinder(p, 0.125, 0.02, [0, h - 0.01, 0], m.body(0xe9eff6))
  for (const y of [0.001, -0.021]) {
    cylinder(p, 0.1, 0.002, [0, h + y, 0], m.part(0xaeb8c4))
    for (const radius of [0.035, 0.07]) ring(p, radius, 0.003, [0, h + y, 0], m.part(0x7f8c9a))
  }
  return h + 0.02
}

const wallSpeaker: Build = (p, h, m, onWall) => {
  let back: number
  if (onWall) {
    box(p, 0.04, 0.04, 0.05, [0, h, 0.025], m.support(0x8fa3b8))
    back = 0.05
  } else {
    cylinder(p, 0.2, 0.02, [0, 0.01, 0], m.support(0x2a323d))
    cylinder(p, 0.018, h - 0.14, [0, (h - 0.14) / 2, 0], m.support(0x8fa3b8))
    back = -0.08
  }
  box(p, 0.18, 0.28, 0.16, [0, h, back + 0.08], m.body(0x232a33))
  disc(p, 0.06, 0.006, [0, h - 0.05, back + 0.162], m.part(0x0b0e12))
  disc(p, 0.022, 0.006, [0, h + 0.08, back + 0.162], m.part(0x0b0e12))
  return h + 0.14
}

const serverCabinet: Build = (p, h, m) => {
  const height = Math.max(h + 0.3, 0.6)
  const frame = m.body(0x1c232d)
  box(p, 0.6, 0.05, 0.8, [0, 0.025, 0], frame)
  box(p, 0.6, 0.02, 0.8, [0, height - 0.01, 0], frame)
  for (const side of [-1, 1]) box(p, 0.02, height, 0.8, [side * 0.29, height / 2, 0], frame)
  box(p, 0.56, height, 0.02, [0, height / 2, -0.39], frame)
  const count = Math.max(Math.trunc((height - 0.2) / 0.12), 1)
  for (let index = 0; index < count; index++) {
    const y = 0.12 + index * 0.11
    box(p, 0.48, 0.085, 0.7, [0, y, -0.01], m.part(0x39434f))
    box(p, 0.012, 0.012, 0.004, [0.2, y, 0.341], m.glow(0x5fe3ff))
    box(p, 0.012, 0.012, 0.004, [0.17, y, 0.341], m.glow(0x4ce38a))
  }
  const glass = new MeshPhongMaterial({ color: 0x2a3a4e, transparent: true, opacity: 0.65, depthWrite: false })
  box(p, 0.56, height - 0.07, 0.01, [0, height / 2, 0.395], glass)
  return height
}

const ups: Build = (p, h, m) => {
  const base = Math.max(h - 0.2, 0)
  table(p, base, 0.35, 0.55, m.support(0x3e4e63))
  box(p, 0.16, 0.4, 0.45, [0, base + 0.2, 0], m.body(0x1e242c))
  box(p, 0.07, 0.035, 0.004, [0, base + 0.32, 0.226], m.glow(0x6fc3f5))
  disc(p, 0.01, 0.004, [0, base + 0.26, 0.226], m.glow(0x4ce38a))
  return base + 0.4
}

const kiosk: Build = (p, h, m) => {
  const height = Math.max(h, 1.0)
  box(p, 0.5, 0.04, 0.4, [0, 0.02, 0], m.support(0x2a323d))
  box(p, 0.56, height - 0.04, 0.07, [0, 0.04 + (height - 0.04) / 2, 0], m.body(0x20262e))
  const screenHeight = Math.min(0.9, height * 0.55)
  box(p, 0.5, screenHeight, 0.004, [0, height - 0.06 - screenHeight / 2, 0.036], m.glow(0x2f6fa8))
  return height
}

const posTerminal: Build = (p, h, m) => {
  table(p, h, 0.6, 0.4, m.support(0x3e4e63))
  box(p, 0.14, 0.03, 0.14, [0, h + 0.015, -0.05], m.body(0x232a33))
  box(p, 0.04, 0.1, 0.03, [0, h + 0.08, -0.07], m.body(0x232a33))
  const screen = box(p, 0.3, 0.21, 0.025, [0, h + 0.2, -0.06], m.body(0x161b22))
  screen.rotation.x = -0.3
  box(screen, 0.28, 0.19, 0.004, [0, 0, 0.0135], m.glow(0x4fa8f0))
  box(p, 0.08, 0.025, 0.15, [0.2, h + 0.0125, 0.08], m.body(0x232a33))
  box(p, 0.06, 0.004, 0.07, [0.2, h + 0.027, 0.1], m.part(0x59636f))
  box(p, 0.05, 0.004, 0.03, [0.2, h + 0.027, 0.04], m.glow(0x6fc3f5))
  return h + 0.32
}

const genericDevice: Build = (p, h, m) => {
  cabinet(p, h, 0.4, 0.35, m.support(0x3a4656))
  box(p, 0.25, 0.18, 0.2, [0, h + 0.09, 0], m.body(DEVICE_COLOR))
  box(p, 0.012, 0.012, 0.004, [0.09, h + 0.14, 0.101], m.glow(0x4ce38a))
  return h + 0.18
}

const BUILDERS: Record<Exclude<OfficeDevice['kind'], 'speaker'>, Build> = {
  printer, ipPhone: phone, workstation, accessPoint, networkSwitch, router, modem, accessControl: cardReader,
  intercom, display, server: serverCabinet, ups, kiosk, posTerminal, other: genericDevice,
}

export interface DeviceModel {
  /** In floor coordinates. */
  node: Group
  /** The plan ring, shown only in the overlay layer. */
  ring: Mesh
  /** Where the label goes, just above the model. */
  labelAnchor: Vec3
  /** A wall-mounted device found a wall to hang on. */
  onWall: boolean
}

export function buildDeviceModel(device: OfficeDevice, walls: WallSegment[], selected: boolean): DeviceModel {
  const mount = deviceMount(device)
  const h = Math.max(device.mountingHeightMeters, 0)
  const wall = mount === 'ceiling' ? null : nearestWallFace(device.position, walls, mount === 'wall' ? 1.2 : 0.8)

  const node = new Group()
  const rig = new Group()
  rig.position.set(...scenePoint(mount === 'wall' ? wall?.face ?? device.position : device.position))
  // Local +z (the front) points along the wall's outward normal.
  if (wall) rig.rotation.y = Math.atan2(wall.normal[0], wall.normal[1])
  node.add(rig)

  const m = new Materials(selected)
  const onWall = mount === 'wall' && !!wall
  const build = device.kind === 'speaker' ? (mount === 'ceiling' ? ceilingSpeaker : wallSpeaker) : BUILDERS[device.kind]
  const top = build(rig, h, m, onWall)

  // Floor ring marks the device's spot on the plan, like the cameras' rings.
  const ringMesh = ring(node, selected ? 0.4 : 0.3, 0.01, scenePoint(device.position, 0.01),
    new MeshBasicMaterial({ color: selected ? SELECTION : DEVICE_COLOR, transparent: !selected, opacity: selected ? 1 : 0.7 }))

  const at = rig.position
  return { node, ring: ringMesh, labelAnchor: [at.x, at.y + top + 0.3, at.z], onWall }
}
