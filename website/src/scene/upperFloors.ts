import * as THREE from './three-lite';
import { RECORDER, SITE, type Vec2 } from '../model/site';
import { KIND_LABEL, UPPER_FLOORS, floorCoverage, type FloorCamera, type FloorPlan } from '../model/floors';
import { buildCameraModel } from './cameraModels';

/**
 * Floors 2 and 3 plus the roof, stacked on the planned ground floor.
 *
 * With no floor highlighted the two faces toward the viewer are glass and the two behind are
 * denser, so the plan stays readable through the building. Highlighting a floor lifts the levels
 * above it away and gives it a solid floor plate that covers everything underneath.
 */

/** Floor-to-floor height: the ground-floor walls plus a ceiling plenum for the cable runs. */
export const LEVEL_HEIGHT = SITE.wallHeight + 0.4;
export const FLOORS = 3;
export const BUILDING_TOP = LEVEL_HEIGHT * FLOORS + 0.7;

const COVERAGE = 0xff6a2b;
const CABLE = 0xffa24f;
const STEPS = 72;

export interface UpperState {
  /** 0–1: the floors dropping into place. */
  presence: number;
  /** 0–1: overall visibility (0 in plan view). */
  alpha: number;
  /** Highlight weight of floors 1–3. */
  focus: number[];
  /** Progress through each floor's reveal: 0 = not wired yet, 1 = complete. */
  run: number[];
}

export interface FloorLabel {
  /** 1-based floor number. */
  floor: number;
  kind: 'cam' | 'room' | 'rec';
  text: string;
  pos: THREE.Vector3;
}

/** A camera on floor 2 or 3, with what its point-of-view pass needs. */
export interface UpperCamera {
  spec: FloorCamera;
  floor: number;
  /** Height of this floor's slab. */
  base: number;
  /** Full-height interior of the floor, shown only while rendering from this camera. */
  room: THREE.Group;
  /** Invisible click target. */
  hit: THREE.Mesh;
}

export interface UpperFloors {
  group: THREE.Group;
  /** Objects that live outside the faded building: POV rooms and click targets. */
  extras: THREE.Object3D[];
  cameras: UpperCamera[];
  /** Floor 1 floor and ceiling for ground-floor points of view. */
  groundCeiling: THREE.Group;
  labels: FloorLabel[];
  update(state: UpperState): void;
}

type Fade = <M extends THREE.Material>(material: M) => M;

/** A set of materials that fade together, each from its own base opacity. */
function fadeSet() {
  const items: { material: THREE.Material; base: number }[] = [];
  const track: Fade = (material) => {
    material.transparent = true;
    items.push({ material, base: material.opacity });
    return material;
  };
  const apply = (factor: number, solidify = 0) => {
    for (const i of items) i.material.opacity = (i.base + (0.93 - i.base) * solidify) * factor;
  };
  return { track, apply };
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const span = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));

const standard = (color: number, opacity: number) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.1, opacity, depthWrite: false });
const flat = (color: number, opacity: number, blending?: THREE.Blending) =>
  new THREE.MeshBasicMaterial({
    color,
    opacity,
    depthWrite: false,
    side: THREE.DoubleSide,
    ...(blending ? { blending } : {}),
  });
const line = (color: number, opacity: number) => new THREE.LineBasicMaterial({ color, opacity });

/** Everything added here is hidden from the camera point-of-view pass (layer 1). */
function put<T extends THREE.Object3D>(parent: THREE.Group, obj: T, order = 6): T {
  obj.traverse((o) => {
    o.layers.set(1);
    o.renderOrder = order;
  });
  parent.add(obj);
  return obj;
}

function box(
  parent: THREE.Group,
  size: [number, number, number],
  at: [number, number, number],
  mat: THREE.Material,
  edge: THREE.LineBasicMaterial,
) {
  const geo = new THREE.BoxGeometry(...size);
  put(parent, new THREE.Mesh(geo, mat)).position.set(...at);
  put(parent, new THREE.LineSegments(new THREE.EdgesGeometry(geo), edge)).position.set(...at);
}

function lineSegments(positions: number[], mat: THREE.LineBasicMaterial) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  return new THREE.LineSegments(geo, mat);
}

/** An opaque surface with a 1 m grid, used inside point-of-view rooms. */
function surface(parent: THREE.Group, y: number, color: number, gridColor: number, lineOffset: number) {
  const { x, y: z, w, h: d } = SITE.building;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, d),
    new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set(x + w / 2, y, z + d / 2);
  const grid: number[] = [];
  for (let gx = 1; gx < w; gx++) grid.push(x + gx, y + lineOffset, z, x + gx, y + lineOffset, z + d);
  for (let gz = 1; gz < d; gz++) grid.push(x, y + lineOffset, z + gz, x + w, y + lineOffset, z + gz);
  parent.add(mesh, lineSegments(grid, new THREE.LineBasicMaterial({ color: gridColor })));
}

/** Cable from the recorder, up the riser, along the ceiling and down to the camera. */
function cablePoints(route: Vec2[], base: number): THREE.Vector3[] {
  const ceiling = base + SITE.wallHeight + 0.18;
  const at = (p: Vec2, y: number) => new THREE.Vector3(p.x, y, p.y);
  const corners = [
    at(route[0], 1.9),
    ...route.map((p) => at(p, ceiling)),
    at(route[route.length - 1], base + SITE.wallHeight - 0.1),
  ];
  const out = [corners[0]];
  for (let i = 1; i < corners.length; i++) {
    const n = Math.max(1, Math.ceil(corners[i - 1].distanceTo(corners[i]) / 0.15));
    for (let k = 1; k <= n; k++) out.push(corners[i - 1].clone().lerp(corners[i], k / n));
  }
  return out;
}

function buildCamera(parent: THREE.Group, plan: FloorPlan, spec: FloorCamera, base: number, fade: Fade, fans: Fade) {
  const mount = base + SITE.wallHeight - 0.2;
  const model = buildCameraModel(spec.kind);
  model.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | undefined;
    if (m) fade(m);
  });
  put(parent, model, 8).position.set(spec.position.x, mount - 0.3, spec.position.y);

  // Cable: two offset lines read as a heavier run than WebGL's 1 px line.
  const pts = cablePoints(spec.route, base);
  const cableMat = fade(line(CABLE, 1));
  const cables = [0, 0.07].map((off) => {
    const geo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(p.x + off, p.y + off, p.z + off)));
    return put(parent, new THREE.Line(geo, cableMat), 7);
  });
  const pulseGeo = new THREE.BufferGeometry().setFromPoints(pts);
  const pulse = put(
    parent,
    new THREE.Line(pulseGeo, fade(new THREE.LineBasicMaterial({ color: 0xffffff, opacity: 1, depthTest: false }))),
    9,
  );

  const geometry = (indexed: boolean) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((STEPS + 2) * 3), 3));
    if (indexed) {
      const idx: number[] = [];
      for (let i = 1; i <= STEPS; i++) idx.push(0, i, i + 1);
      geo.setIndex(idx);
    }
    return geo;
  };
  const fanGeo = geometry(true);
  const curtainGeo = geometry(true);
  const rimGeo = geometry(false);
  const fan = put(parent, new THREE.Mesh(fanGeo, fans(flat(COVERAGE, 0.3))), 3);
  const curtain = put(parent, new THREE.Mesh(curtainGeo, fans(flat(COVERAGE, 0.08, THREE.AdditiveBlending))), 4);
  const rim = put(parent, new THREE.LineLoop(rimGeo, fans(line(COVERAGE, 0.9))), 5);
  for (const o of [fan, curtain, rim]) o.frustumCulled = false;

  let key = '';
  const cover = (pan: number, open: number) => {
    const next = `${pan.toFixed(1)}|${open.toFixed(3)}`;
    if (next === key) return;
    key = next;
    const poly = floorCoverage(plan, spec, pan, open, STEPS);
    const fanPos = fanGeo.getAttribute('position') as THREE.BufferAttribute;
    const curPos = curtainGeo.getAttribute('position') as THREE.BufferAttribute;
    const rimPos = rimGeo.getAttribute('position') as THREE.BufferAttribute;
    const full = spec.hfov >= 360;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      fanPos.setXYZ(i, p.x, base + 0.18, p.y);
      // A full circle has no spokes: skip the camera point in its outline.
      const r = full && i === 0 ? poly[1] : p;
      rimPos.setXYZ(i, r.x, base + 0.19, r.y);
      curPos.setXYZ(i, p.x, i === 0 ? mount - 0.1 : base + 0.18, p.y);
    }
    fanPos.needsUpdate = curPos.needsUpdate = rimPos.needsUpdate = true;
  };

  return (run: number, own: number) => {
    const pop = span(run, 0.02, 0.2);
    model.visible = pop > 0.01;
    model.scale.setScalar(Math.max(0.001, pop * (1 + 0.5 * own)));
    // A PTZ sweeps while its floor is being revealed.
    const sweep = spec.kind === 'ptz' && run < 1 ? Math.sin(run * Math.PI * 2) * 42 : 0;
    model.rotation.y = -((spec.pan + sweep) * Math.PI) / 180;

    const open = span(run, 0.18, 0.55);
    fan.visible = curtain.visible = rim.visible = own > 0.01 && open > 0.01;
    if (fan.visible) cover(spec.pan + sweep, 1 - Math.pow(1 - open, 3));

    const draw = span(run, 0.1, 0.55);
    for (const c of cables) {
      c.visible = draw > 0.001;
      c.geometry.setDrawRange(0, Math.max(2, Math.floor(pts.length * draw)));
    }
    const travel = span(run, 0.55, 0.97);
    pulse.visible = travel > 0 && travel < 1;
    pulseGeo.setDrawRange(Math.max(0, Math.floor((pts.length + 22) * travel) - 22), 22);
  };
}

export function buildUpperFloors(): UpperFloors {
  const { x, y: z, w, h: d } = SITE.building;
  const cx = x + w / 2;
  const cz = z + d / 2;
  const group = new THREE.Group();
  const labels: FloorLabel[] = [];

  /** One facade of one level: a wall panel with an evenly spaced row of windows. */
  const facade = (
    parent: THREE.Group,
    level: number,
    face: 'north' | 'south' | 'east' | 'west',
    wallMat: THREE.Material,
    paneMat: THREE.Material,
    frameMat: THREE.LineBasicMaterial,
    inward = false,
  ) => {
    const alongX = face === 'north' || face === 'south';
    const length = alongX ? w : d;
    const base = level * LEVEL_HEIGHT;
    // Windows sit just outside the wall plane.
    const out = (face === 'south' || face === 'east' ? 0.03 : -0.03) * (inward ? -1 : 1);
    const plane = face === 'north' ? z : face === 'south' ? z + d : face === 'west' ? x : x + w;
    const start = alongX ? x : z;
    const at = (u: number, py: number, offset = 0): [number, number, number] =>
      alongX ? [u, py, plane + offset] : [plane + offset, py, u];

    const wallMesh = put(parent, new THREE.Mesh(new THREE.PlaneGeometry(length, LEVEL_HEIGHT), wallMat));
    wallMesh.position.set(...at(start + length / 2, base + LEVEL_HEIGHT / 2));
    if (!alongX) wallMesh.rotation.y = Math.PI / 2;

    const bays = Math.round(length / 3.2);
    const bay = length / bays;
    const ww = bay * 0.62;
    const wh = 1.7;
    const sill = base + 1.05;
    const frames: number[] = [];
    for (let i = 0; i < bays; i++) {
      const u = start + bay * (i + 0.5);
      const pane = put(parent, new THREE.Mesh(new THREE.PlaneGeometry(ww, wh), paneMat));
      pane.position.set(...at(u, sill + wh / 2, out));
      if (!alongX) pane.rotation.y = Math.PI / 2;
      const u0 = u - ww / 2;
      const u1 = u + ww / 2;
      const y1 = sill + wh;
      const seg = (a: number, ay: number, b: number, by: number) => frames.push(...at(a, ay, out), ...at(b, by, out));
      seg(u0, sill, u1, sill);
      seg(u1, sill, u1, y1);
      seg(u1, y1, u0, y1);
      seg(u0, y1, u0, sill);
      seg(u, sill, u, y1);
    }
    put(parent, lineSegments(frames, frameMat));
  };

  /** The floor as its own cameras see it: floor, ceiling, full-height walls and windows. */
  const povRoom = (plan: FloorPlan, level: number) => {
    const base = level * LEVEL_HEIGHT;
    const room = new THREE.Group();
    surface(room, base + 0.15, 0x303138, 0x474952, 0.01);
    surface(room, base + SITE.wallHeight + 0.08, 0x151619, 0x2a2c32, -0.01);
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x5c606a, roughness: 0.85, side: THREE.DoubleSide });
    const paneMat = new THREE.MeshBasicMaterial({ color: 0x7ea6bd, side: THREE.DoubleSide });
    const edgeMat = new THREE.LineBasicMaterial({ color: 0xe2c6a3 });
    for (const face of ['north', 'south', 'east', 'west'] as const) {
      facade(room, level, face, wallMat, paneMat, edgeMat, true);
    }
    const height = SITE.wallHeight - 0.1;
    for (const wl of plan.walls) {
      const alongX = wl.a.y === wl.b.y;
      const len = Math.hypot(wl.b.x - wl.a.x, wl.b.y - wl.a.y);
      box(
        room,
        [alongX ? len : 0.16, height, alongX ? 0.16 : len],
        [(wl.a.x + wl.b.x) / 2, base + 0.15 + height / 2, (wl.a.y + wl.b.y) / 2],
        wallMat,
        edgeMat,
      );
    }
    room.traverse((o) => o.layers.set(0));
    room.visible = false;
    return room;
  };

  const extras: THREE.Object3D[] = [];
  const upperCameras: UpperCamera[] = [];
  const groundCeiling = new THREE.Group();
  surface(groundCeiling, 0.02, 0x303138, 0x474952, 0.01);
  surface(groundCeiling, SITE.wallHeight + 0.08, 0x151619, 0x2a2c32, -0.01);
  groundCeiling.visible = false;
  extras.push(groundCeiling);

  // Levels 1 and 2 are floors 2 and 3.
  const levels = UPPER_FLOORS.map((plan, index) => {
    const level = index + 1;
    const floor = level + 1;
    const base = level * LEVEL_HEIGHT;

    const shell = new THREE.Group();
    const inside = new THREE.Group();
    group.add(shell, inside);

    const slab = fadeSet();
    const back = fadeSet();
    const front = fadeSet();
    const walls = fadeSet();
    const gear = fadeSet();
    const fans = fadeSet();
    const plate = fadeSet();

    box(shell, [w + 0.4, 0.22, d + 0.4], [cx, base, cz], slab.track(standard(0x8d8478, 0.1)), slab.track(line(0xefdcc4, 0.75)));
    const backWall = back.track(standard(0x5a5e68, 0.7));
    const backPane = back.track(flat(0xffc27a, 0.55));
    const backFrame = back.track(line(0xe2c6a3, 0.7));
    const frontWall = front.track(standard(0x8a8f9a, 0.2));
    const frontPane = front.track(flat(0xa9d2ea, 0.3));
    const frontFrame = front.track(line(0xe2c6a3, 0.7));
    facade(shell, level, 'north', backWall, backPane, backFrame);
    facade(shell, level, 'west', backWall, backPane, backFrame);
    facade(shell, level, 'south', frontWall, frontPane, frontFrame);
    facade(shell, level, 'east', frontWall, frontPane, frontFrame);

    // Solid floor plate, shown only while this floor is highlighted.
    const plateMat = plate.track(new THREE.MeshBasicMaterial({ color: 0x1b1c21, opacity: 1 }));
    const plateMesh = put(inside, new THREE.Mesh(new THREE.PlaneGeometry(w + 0.4, d + 0.4), plateMat), 1);
    plateMesh.rotation.x = -Math.PI / 2;
    plateMesh.position.set(cx, base + 0.14, cz);
    const grid: number[] = [];
    for (let gx = 2; gx < w; gx += 2) grid.push(x + gx, base + 0.15, z, x + gx, base + 0.15, z + d);
    for (let gz = 2; gz < d; gz += 2) grid.push(x, base + 0.15, z + gz, x + w, base + 0.15, z + gz);
    put(inside, lineSegments(grid, plate.track(line(0x34363e, 1))), 2);
    const rim = new THREE.BoxGeometry(w + 0.4, 0.22, d + 0.4);
    put(inside, new THREE.LineSegments(new THREE.EdgesGeometry(rim), plate.track(line(COVERAGE, 1))), 8).position.set(cx, base, cz);

    const partition = walls.track(standard(0x4a4d56, 0.95));
    const cap = walls.track(line(0xf4efe7, 0.95));
    for (const wl of plan.walls) {
      const alongX = wl.a.y === wl.b.y;
      const len = Math.hypot(wl.b.x - wl.a.x, wl.b.y - wl.a.y);
      box(
        inside,
        [alongX ? len : 0.16, 1.5, alongX ? 0.16 : len],
        [(wl.a.x + wl.b.x) / 2, base + 0.89, (wl.a.y + wl.b.y) / 2],
        partition,
        cap,
      );
    }

    const room = povRoom(plan, level);
    extras.push(room);

    const cameras = plan.cameras.map((spec) => {
      const hit = new THREE.Mesh(new THREE.SphereGeometry(1.1, 10, 8), new THREE.MeshBasicMaterial({ visible: false }));
      hit.position.set(spec.position.x, base + SITE.wallHeight - 0.4, spec.position.y);
      hit.userData.camId = spec.id;
      extras.push(hit);
      upperCameras.push({ spec, floor, base, room, hit });
      labels.push({
        floor,
        kind: 'cam',
        text: `${spec.id} · ${KIND_LABEL[spec.kind]}`,
        pos: new THREE.Vector3(spec.position.x, base + SITE.wallHeight + 0.75, spec.position.y),
      });
      return buildCamera(inside, plan, spec, base, gear.track, fans.track);
    });
    for (const r of plan.rooms) {
      labels.push({ floor, kind: 'room', text: r.name, pos: new THREE.Vector3(r.at.x, base + 0.3, r.at.y) });
    }
    labels.push({
      floor,
      kind: 'rec',
      text: `Riser → ${RECORDER.name}`,
      pos: new THREE.Vector3(RECORDER.position.x, base + SITE.wallHeight + 1.5, RECORDER.position.y),
    });

    return { shell, inside, slab, back, front, walls, gear, fans, plate, plateMat, cameras };
  });

  // Roof slab, parapet and two rooftop units.
  const roof = new THREE.Group();
  group.add(roof);
  const roofFade = fadeSet();
  const roofY = FLOORS * LEVEL_HEIGHT;
  const slabMat = roofFade.track(standard(0x8d8478, 0.1));
  const edge = roofFade.track(line(0xefdcc4, 0.75));
  const behind = roofFade.track(standard(0x5a5e68, 0.7));
  const ahead = roofFade.track(standard(0x8a8f9a, 0.2));
  const unit = roofFade.track(standard(0x9a958d, 0.85));
  box(roof, [w + 0.4, 0.22, d + 0.4], [cx, roofY, cz], slabMat, edge);
  box(roof, [w + 0.4, 0.55, 0.2], [cx, roofY + 0.38, z - 0.1], behind, edge);
  box(roof, [w + 0.4, 0.55, 0.2], [cx, roofY + 0.38, z + d + 0.1], ahead, edge);
  box(roof, [0.2, 0.55, d], [x - 0.1, roofY + 0.38, cz], behind, edge);
  box(roof, [0.2, 0.55, d], [x + w + 0.1, roofY + 0.38, cz], ahead, edge);
  box(roof, [2.6, 0.9, 1.8], [x + 4.5, roofY + 0.56, z + 4], unit, edge);
  box(roof, [1.8, 0.7, 1.4], [x + 8, roofY + 0.46, z + 3.6], unit, edge);

  // Floor 1 highlight: an outline around the top of the ground-floor walls.
  const mark = new THREE.BoxGeometry(w + 0.4, 0.1, d + 0.4);
  const markFade = fadeSet();
  const ground = put(group, new THREE.LineSegments(new THREE.EdgesGeometry(mark), markFade.track(line(COVERAGE, 1))), 8);
  ground.position.set(cx, SITE.wallHeight, cz);

  return {
    group,
    extras,
    cameras: upperCameras,
    groundCeiling,
    labels,
    update({ presence, alpha, focus, run }) {
      group.visible = presence > 0.002 && alpha > 0.002;
      group.position.y = (1 - presence) * 3;
      const a = presence * alpha;

      levels.forEach((l, index) => {
        const i = index + 1; // position of this floor in `focus`
        const under = clamp01(focus.slice(0, i).reduce((s, f) => s + f, 0)); // a lower floor is highlighted
        const over = clamp01(focus.slice(i + 1).reduce((s, f) => s + f, 0)); // a higher floor is highlighted
        const own = focus[i];
        const shown = a * (1 - under);

        // Lower floors lift this one out of the way.
        l.shell.position.y = under * 3.5;
        l.inside.position.y = under * 3.5;
        l.shell.visible = shown > 0.002;
        l.inside.visible = shown * (1 - over) > 0.002;

        l.slab.apply(shown);
        // Own highlight opens the walls; floors beneath a highlight turn solid.
        l.back.apply(shown * (1 - 0.45 * own), over * 0.8);
        l.front.apply(shown * (1 - 0.85 * own), over * 0.8);

        const interior = shown * (1 - over);
        l.plate.apply(a * own);
        l.plateMat.depthWrite = own > 0.5;
        l.walls.apply(interior * (0.14 + 0.86 * own));
        l.gear.apply(interior);
        l.fans.apply(interior * own);
        for (const camera of l.cameras) camera(run[i], own);
      });

      const all = clamp01(focus[0] + focus[1] + focus[2]);
      roof.position.y = all * 4;
      roof.visible = a * (1 - all) > 0.002;
      roofFade.apply(a * (1 - all));
      markFade.apply(a * focus[0]);
      ground.visible = focus[0] > 0.01;
    },
  };
}
