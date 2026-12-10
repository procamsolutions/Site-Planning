import * as THREE from './three-lite';
import { SITE } from '../model/site';

/**
 * Floors 2 and 3 plus the roof, stacked on the planned ground floor. Visual massing only:
 * no cameras, cables or report values come from these levels.
 *
 * The two faces toward the viewer (south, east) are clear glass and the two behind
 * (north, west) are denser, so the ground-floor plan stays readable through the building.
 */

/** Floor-to-floor height: the ground-floor walls plus a ceiling plenum for the cable runs. */
export const LEVEL_HEIGHT = SITE.wallHeight + 0.4;
export const FLOORS = 3;
export const BUILDING_TOP = LEVEL_HEIGHT * FLOORS + 0.7;

interface Faded {
  material: { opacity: number };
  base: number;
}

export interface UpperFloors {
  group: THREE.Group;
  /** `presence` 0–1 drops the floors into place; `alpha` 0–1 fades them (0 in plan view). */
  update(presence: number, alpha: number): void;
}

export function buildUpperFloors(): UpperFloors {
  const { x, y: z, w, h: d } = SITE.building;
  const group = new THREE.Group();
  const faded: Faded[] = [];

  const track = <M extends { opacity: number }>(material: M): M => {
    faded.push({ material, base: material.opacity });
    return material;
  };
  const solid = (color: number, opacity: number) =>
    track(new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.1, transparent: true, opacity, depthWrite: false }));
  const flat = (color: number, opacity: number) =>
    track(new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide }));
  const line = (color: number, opacity: number) => track(new THREE.LineBasicMaterial({ color, transparent: true, opacity }));

  const slabMat = solid(0x8d8478, 0.1);
  const slabEdge = line(0xefdcc4, 0.75);
  const backWall = solid(0x5a5e68, 0.7);
  const frontWall = solid(0x8a8f9a, 0.2);
  const backPane = flat(0xffc27a, 0.55);
  const frontPane = flat(0xa9d2ea, 0.3);
  const frame = line(0xe2c6a3, 0.7);
  const unitMat = solid(0x9a958d, 0.85);

  const add = <T extends THREE.Mesh | THREE.LineSegments>(obj: T): T => {
    obj.renderOrder = 6;
    obj.layers.set(1); // Hidden from the camera point-of-view pass.
    group.add(obj);
    return obj;
  };

  const box = (bw: number, bh: number, bd: number, cx: number, cy: number, cz: number, mat: THREE.Material, edge: THREE.LineBasicMaterial) => {
    const geo = new THREE.BoxGeometry(bw, bh, bd);
    add(new THREE.Mesh(geo, mat)).position.set(cx, cy, cz);
    add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), edge)).position.set(cx, cy, cz);
  };

  const cx = x + w / 2;
  const cz = z + d / 2;

  /** One facade of one level: a wall panel with an evenly spaced row of windows. */
  const facade = (level: number, face: 'north' | 'south' | 'east' | 'west') => {
    const alongX = face === 'north' || face === 'south';
    const front = face === 'south' || face === 'east';
    const length = alongX ? w : d;
    const base = level * LEVEL_HEIGHT;
    // Windows sit just outside the wall plane.
    const out = face === 'south' || face === 'east' ? 0.03 : -0.03;
    const plane = face === 'north' ? z : face === 'south' ? z + d : face === 'west' ? x : x + w;
    const start = alongX ? x : z;
    const at = (u: number, py: number, offset = 0): [number, number, number] =>
      alongX ? [u, py, plane + offset] : [plane + offset, py, u];

    const wall = add(new THREE.Mesh(new THREE.PlaneGeometry(length, LEVEL_HEIGHT), front ? frontWall : backWall));
    wall.position.set(...at(start + length / 2, base + LEVEL_HEIGHT / 2));
    if (!alongX) wall.rotation.y = Math.PI / 2;

    const bays = Math.round(length / 3.2);
    const bay = length / bays;
    const ww = bay * 0.62;
    const wh = 1.7;
    const sill = base + 1.05;
    const frames: number[] = [];
    for (let i = 0; i < bays; i++) {
      const u = start + bay * (i + 0.5);
      const pane = add(new THREE.Mesh(new THREE.PlaneGeometry(ww, wh), front ? frontPane : backPane));
      pane.position.set(...at(u, sill + wh / 2, out));
      if (!alongX) pane.rotation.y = Math.PI / 2;
      const u0 = u - ww / 2;
      const u1 = u + ww / 2;
      const y0 = sill;
      const y1 = sill + wh;
      const seg = (a: number, ay: number, b: number, by: number) => frames.push(...at(a, ay, out), ...at(b, by, out));
      seg(u0, y0, u1, y0);
      seg(u1, y0, u1, y1);
      seg(u1, y1, u0, y1);
      seg(u0, y1, u0, y0);
      seg(u, y0, u, y1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(frames, 3));
    add(new THREE.LineSegments(geo, frame));
  };

  for (let level = 1; level < FLOORS; level++) {
    box(w + 0.4, 0.22, d + 0.4, cx, level * LEVEL_HEIGHT, cz, slabMat, slabEdge);
    for (const face of ['north', 'south', 'east', 'west'] as const) facade(level, face);
  }

  // Roof slab, parapet and two rooftop units.
  const roofY = FLOORS * LEVEL_HEIGHT;
  box(w + 0.4, 0.22, d + 0.4, cx, roofY, cz, slabMat, slabEdge);
  box(w + 0.4, 0.55, 0.2, cx, roofY + 0.38, z - 0.1, backWall, slabEdge);
  box(w + 0.4, 0.55, 0.2, cx, roofY + 0.38, z + d + 0.1, frontWall, slabEdge);
  box(0.2, 0.55, d, x - 0.1, roofY + 0.38, cz, backWall, slabEdge);
  box(0.2, 0.55, d, x + w + 0.1, roofY + 0.38, cz, frontWall, slabEdge);
  box(2.6, 0.9, 1.8, x + 4.5, roofY + 0.56, z + 4, unitMat, frame);
  box(1.8, 0.7, 1.4, x + 8, roofY + 0.46, z + 3.6, unitMat, frame);

  return {
    group,
    update(presence, alpha) {
      group.visible = presence > 0.002 && alpha > 0.002;
      group.position.y = (1 - presence) * 3;
      for (const f of faded) f.material.opacity = f.base * presence * alpha;
    },
  };
}
