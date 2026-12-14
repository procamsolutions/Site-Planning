import * as THREE from './three-lite';
import {
  CAMERAS,
  ENTRY_ZONE,
  OPENINGS,
  RECORDER,
  ROOMS,
  SITE,
  WALLS,
  coveragePolygon,
  entryZoneCoverage,
  type CameraSpec,
  type Vec2,
} from '../model/site';
import type { DemoController, Frame } from './demoController';
import { buildCameraModel } from './cameraModels';
import { GROUND_KINDS, KIND_LABEL, type CameraKind } from '../model/floors';
import { BUILDING_TOP, LEVEL_HEIGHT, buildUpperFloors, type UpperFloors } from './upperFloors';

/** Screen rectangle (CSS px, relative to the canvas) the site should be framed into. */
export interface FocusRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const COLORS = {
  gridMinor: 0x1c1d21,
  gridMajor: 0x2d2f35,
  floor: 0x141518,
  lineExt: 0xefdcc4,
  lineInt: 0x9a8f80,
  site: 0x3c3e44,
  wall: 0x24262b,
  wallCap: 0xf4efe7,
  wallEdge: 0xcfb08e,
  coverage: 0xff6a2b,
  selected: 0xffb547,
  cable: 0xd88a4f,
  cableSel: 0xffb547,
  zoneGap: 0xb48cff,
  zoneOk: 0x3ddc97,
  camBody: 0xf2efea,
  rack: 0x17181b,
};

const H = SITE.wallHeight;
const CABLE_Y = H + 0.18;
const RAD = Math.PI / 180;
const p3 = (p: Vec2, y = 0) => new THREE.Vector3(p.x, y, p.y);

/** Resample a 3D polyline to evenly spaced points (for draw-on and traveling highlights). */
function resample(points: THREE.Vector3[], step = 0.12): THREE.Vector3[] {
  const out: THREE.Vector3[] = [points[0].clone()];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const n = Math.max(1, Math.ceil(a.distanceTo(b) / step));
    for (let k = 1; k <= n; k++) out.push(a.clone().lerp(b, k / n));
  }
  return out;
}

function wallRect(a: Vec2, b: Vec2, thick: number): Vec2[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const nx = (-dy / len) * (thick / 2);
  const ny = (dx / len) * (thick / 2);
  return [
    { x: a.x + nx, y: a.y + ny },
    { x: b.x + nx, y: b.y + ny },
    { x: b.x - nx, y: b.y - ny },
    { x: a.x - nx, y: a.y - ny },
  ];
}

interface CamRig {
  spec: CameraSpec;
  group: THREE.Group;
  hit: THREE.Mesh;
  symbol: THREE.Mesh;
  fan: THREE.Mesh;
  fanGeo: THREE.BufferGeometry;
  curtain: THREE.Mesh;
  curtainGeo: THREE.BufferGeometry;
  outline: THREE.LineLoop;
  outlineGeo: THREE.BufferGeometry;
  key: string;
  cable: THREE.Line;
  cablePts: number;
  pulse: THREE.Line;
  label: HTMLElement;
}

interface Label {
  el: HTMLElement;
  pos: THREE.Vector3;
  kind: 'room' | 'dim' | 'cam' | 'rec' | 'zone';
  /** Set for labels on floors 2–3: shown only while that floor is highlighted. */
  floor?: number;
}

export class HeroScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(26, 1, 0.5, 400);
  private root: HTMLElement;
  private labelLayer: HTMLElement;
  private controller: DemoController;
  private reducedMotion: boolean;
  private focus: (doc: number) => FocusRect;
  private callout: HTMLElement | null;
  private povEl: HTMLElement | null;
  /** Camera-view cards shown above the building during the intro's floor tour. */
  private tourEl: HTMLElement | null;
  private tourLeader!: SVGSVGElement;
  /** Cards whose view is already drawn ("id@WxH"): each view renders once, not every frame. */
  private tourDrawn = new Set<string>();
  private povCamera = new THREE.PerspectiveCamera(50, 16 / 9, 0.15, 80);
  /** Extra fill used only for the POV pass, so the interior reads at eye level. */
  private povFill = new THREE.HemisphereLight(0xfff1e4, 0x6b5a4c, 2.2);
  private raycaster = new THREE.Raycaster();

  private size = { w: 1, h: 1 };
  private raf = 0;
  private visible = true;
  private disposed = false;
  private needsRender = true;
  private lastVersion = -1;
  private pointer = { x: 0, y: 0, tx: 0, ty: 0 };
  private fits: Fit[] = [];
  private target = new THREE.Vector3(16, 0, 10.75);
  /** Look-at points: the ground plan from above, the whole building in isometric. */
  private topTarget = new THREE.Vector3();
  private isoTarget = new THREE.Vector3();
  private upper!: UpperFloors;

  private gridMat!: THREE.LineBasicMaterial;
  private gridMajorMat!: THREE.LineBasicMaterial;
  private floorMat!: THREE.MeshBasicMaterial;
  private glowMat!: THREE.MeshBasicMaterial;
  private extLines!: THREE.LineSegments;
  private intLines!: THREE.LineSegments;
  private siteLines!: THREE.LineSegments;
  private siteMat!: THREE.LineDashedMaterial;
  private dimLines!: THREE.LineSegments;
  private wallGroups: THREE.Group[] = [];
  private wallCaps: THREE.Mesh[] = [];
  private wallMat!: THREE.MeshStandardMaterial;
  private wallEdgeMat!: THREE.LineBasicMaterial;
  private recorder!: THREE.Group;
  private zoneMesh!: THREE.Mesh;
  private zoneMat!: THREE.MeshBasicMaterial;
  private zoneLine!: THREE.LineLoop;
  private zoneLineMat!: THREE.LineDashedMaterial;
  private selRing!: THREE.Mesh;
  private rigs: CamRig[] = [];
  private labels: Label[] = [];
  private zoneLabel!: HTMLElement;
  private zoneText = '';
  private io: IntersectionObserver;
  private ro: ResizeObserver;
  private unsub: () => void;

  constructor(opts: {
    canvas: HTMLCanvasElement;
    root: HTMLElement;
    labelLayer: HTMLElement;
    controller: DemoController;
    reducedMotion: boolean;
    focus: (doc: number) => FocusRect;
    callout?: HTMLElement | null;
    pov?: HTMLElement | null;
    tour?: HTMLElement | null;
  }) {
    this.root = opts.root;
    this.labelLayer = opts.labelLayer;
    this.controller = opts.controller;
    this.reducedMotion = opts.reducedMotion;
    this.focus = opts.focus;
    this.callout = opts.callout ?? null;
    this.povEl = opts.pov ?? null;
    this.tourEl = opts.tour ?? null;
    this.camera.layers.enable(1);
    this.povCamera.layers.set(0);

    this.renderer = new THREE.WebGLRenderer({
      canvas: opts.canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.leader = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.leader.setAttribute('class', 'scene-leader');
    this.leader.innerHTML = '<path d="" /><circle r="3.5" />';
    this.labelLayer.appendChild(this.leader);
    this.tourLeader = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.tourLeader.setAttribute('class', 'scene-leader scene-leader--tour');
    this.tourLeader.innerHTML = '<path d="" /><circle r="3" />'.repeat(3);
    this.labelLayer.appendChild(this.tourLeader);
    this.build();
    this.resize();

    this.io = new IntersectionObserver(([e]) => {
      this.visible = e.isIntersecting;
      if (this.visible) this.start();
    });
    this.io.observe(this.root);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(this.root);
    document.addEventListener('visibilitychange', this.onVisibility);
    this.root.addEventListener('pointermove', this.onPointerMove);
    this.root.addEventListener('pointerleave', this.onPointerLeave);
    opts.canvas.addEventListener('click', this.onClick);
    this.unsub = this.controller.subscribe(() => {
      this.needsRender = true;
      this.start();
    });
    this.start();
  }

  // ───────────────────────────── Build ─────────────────────────────

  private build() {
    const s = this.scene;
    const { minX, minY, maxX, maxY } = SITE.bounds;

    s.add(new THREE.HemisphereLight(0xff9b70, 0x0d0c0b, 1.1));
    this.povFill.visible = false;
    s.add(this.povFill);
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(-18, 30, 26);
    s.add(key);
    const rim = new THREE.DirectionalLight(0xffb547, 0.5);
    rim.position.set(30, 12, -20);
    s.add(rim);

    // Soft ground glow under the site, so the model sits on something.
    const glowTex = this.radialTexture();
    this.glowMat = new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, depthWrite: false, opacity: 0 });
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(70, 56), this.glowMat);
    glow.rotation.x = -Math.PI / 2;
    glow.position.set(15, -0.02, 11);
    s.add(glow);

    // Blueprint grid: 1 m minor, 5 m major.
    const minor: number[] = [];
    const major: number[] = [];
    for (let x = minX; x <= maxX; x++) (x % 5 === 0 ? major : minor).push(x, 0, minY, x, 0, maxY);
    for (let z = minY; z <= maxY; z++) (z % 5 === 0 ? major : minor).push(minX, 0, z, maxX, 0, z);
    this.gridMat = new THREE.LineBasicMaterial({ color: COLORS.gridMinor, transparent: true, opacity: 0 });
    this.gridMajorMat = new THREE.LineBasicMaterial({ color: COLORS.gridMajor, transparent: true, opacity: 0 });
    s.add(this.segments(minor, this.gridMat), this.segments(major, this.gridMajorMat));

    // Building slab.
    const b = SITE.building;
    this.floorMat = new THREE.MeshBasicMaterial({ color: COLORS.floor, transparent: true, opacity: 0 });
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(b.w, b.h), this.floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(b.x + b.w / 2, 0.01, b.y + b.h / 2);
    s.add(floor);

    // Wall outlines (architectural double lines), drawn on in sequence.
    const ext: number[] = [];
    const int: number[] = [];
    for (const w of WALLS) {
      const r = wallRect(w.a, w.b, w.exterior ? 0.3 : 0.16);
      const arr = w.exterior ? ext : int;
      const order = [
        [0, 1],
        [3, 2],
        [1, 2],
        [0, 3],
      ];
      for (const [i, j] of order) arr.push(r[i].x, 0.03, r[i].y, r[j].x, 0.03, r[j].y);
    }
    // Door swings and openings.
    const arc = (cx: number, cz: number, r: number, a0: number, a1: number) => {
      const n = 14;
      for (let i = 0; i < n; i++) {
        const t0 = a0 + ((a1 - a0) * i) / n;
        const t1 = a0 + ((a1 - a0) * (i + 1)) / n;
        int.push(cx + Math.cos(t0) * r, 0.03, cz + Math.sin(t0) * r, cx + Math.cos(t1) * r, 0.03, cz + Math.sin(t1) * r);
      }
    };
    arc(6, 16, 1.3, -Math.PI / 2, 0); // entry leaf L
    arc(8.6, 16, 1.3, Math.PI, Math.PI * 1.5); // entry leaf R
    arc(3, 6, 1.1, 0, Math.PI / 2); // office
    arc(9.5, 3.4, 1.1, Math.PI / 2, Math.PI); // network room
    arc(21.8, 16, 1.2, -Math.PI / 2, 0); // staff door
    for (let z = 5; z < 9.4; z += 0.55) int.push(26, 0.03, z, 26, 0.03, Math.min(9.4, z + 0.3)); // dock door
    this.extLines = this.segments(ext, new THREE.LineBasicMaterial({ color: COLORS.lineExt, transparent: true }));
    this.intLines = this.segments(int, new THREE.LineBasicMaterial({ color: COLORS.lineInt, transparent: true }));
    s.add(this.extLines, this.intLines);

    // Site context: property line, curb, parking stalls, dock apron.
    const site: number[] = [];
    const rect = (x0: number, z0: number, x1: number, z1: number) =>
      site.push(x0, 0.02, z0, x1, 0.02, z0, x1, 0.02, z0, x1, 0.02, z1, x1, 0.02, z1, x0, 0.02, z1, x0, 0.02, z1, x0, 0.02, z0);
    rect(-2.5, -2.5, 35, 25.5);
    site.push(-2.5, 0.02, 18, 24, 0.02, 18);
    for (let x = 0; x <= 22; x += 2.75) site.push(x, 0.02, 20, x, 0.02, 25.5);
    rect(26, 3, 34, 11.4);
    this.siteMat = new THREE.LineDashedMaterial({
      color: COLORS.site,
      dashSize: 0.6,
      gapSize: 0.35,
      transparent: true,
      opacity: 0,
    });
    this.siteLines = this.segments(site, this.siteMat);
    this.siteLines.computeLineDistances();
    s.add(this.siteLines);

    // Dimension lines.
    const dims: number[] = [];
    const dz = -1.4;
    const dx = -1.4;
    dims.push(0, 0.03, dz, 26, 0.03, dz, 0, 0.03, dz - 0.4, 0, 0.03, dz + 0.4, 26, 0.03, dz - 0.4, 26, 0.03, dz + 0.4);
    dims.push(dx, 0.03, 0, dx, 0.03, 16, dx - 0.4, 0.03, 0, dx + 0.4, 0.03, 0, dx - 0.4, 0.03, 16, dx + 0.4, 0.03, 16);
    this.dimLines = this.segments(dims, new THREE.LineBasicMaterial({ color: COLORS.lineInt, transparent: true }));
    s.add(this.dimLines);
    this.addLabel('dim', '26.0 m', new THREE.Vector3(13, 0, dz - 0.1));
    this.addLabel('dim', '16.0 m', new THREE.Vector3(dx - 0.1, 0, 8));

    // Room labels.
    for (const r of ROOMS) {
      const el = this.addLabel('room', '', new THREE.Vector3(r.x + r.w / 2, 0.1, r.y + r.h / 2));
      if (r.w * r.h < 60) el.classList.add('is-small');
      el.innerHTML = `<span>${r.name}</span><small>${(r.w * r.h).toFixed(0)} m²</small>`;
    }
    for (const o of OPENINGS) {
      const mid = { x: (o.a.x + o.b.x) / 2, y: (o.a.y + o.b.y) / 2 };
      const off = o.kind === 'dock' ? { x: 1.7, y: 0 } : { x: 0, y: o.kind === 'entry' ? 2.3 : 1.3 };
      this.addLabel('room', o.label, new THREE.Vector3(mid.x + off.x, 0.1, mid.y + off.y)).classList.add('is-minor');
    }

    // Walls.
    this.wallMat = new THREE.MeshStandardMaterial({ color: COLORS.wall, roughness: 0.85, metalness: 0.05 });
    this.wallEdgeMat = new THREE.LineBasicMaterial({ color: COLORS.wallEdge, transparent: true, opacity: 0.32 });
    const capMat = new THREE.MeshBasicMaterial({ color: COLORS.wallCap });
    for (const w of WALLS) {
      const len = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      const thick = w.exterior ? 0.3 : 0.16;
      const g = new THREE.Group();
      g.position.set((w.a.x + w.b.x) / 2, 0, (w.a.y + w.b.y) / 2);
      g.rotation.y = -Math.atan2(w.b.y - w.a.y, w.b.x - w.a.x);
      const geo = new THREE.BoxGeometry(len + thick * 0.999, H, thick);
      geo.translate(0, H / 2, 0);
      const mesh = new THREE.Mesh(geo, this.wallMat);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), this.wallEdgeMat);
      g.add(mesh, edges);
      g.scale.y = 0.001;
      g.visible = false;
      this.wallGroups.push(g);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(len + thick, 0.05, thick + 0.02), capMat);
      cap.position.copy(g.position);
      cap.rotation.y = g.rotation.y;
      cap.visible = false;
      this.wallCaps.push(cap);
      s.add(g, cap);
    }

    // Recorder rack.
    this.recorder = new THREE.Group();
    const rackGeo = new THREE.BoxGeometry(0.8, 1.9, 0.7);
    rackGeo.translate(0, 0.95, 0);
    this.recorder.add(new THREE.Mesh(rackGeo, new THREE.MeshStandardMaterial({ color: COLORS.rack, roughness: 0.6 })));
    this.recorder.add(
      new THREE.LineSegments(
        new THREE.EdgesGeometry(rackGeo),
        new THREE.LineBasicMaterial({ color: COLORS.selected, transparent: true, opacity: 0.55 }),
      ),
    );
    const ledMat = new THREE.MeshBasicMaterial({ color: COLORS.selected });
    for (let i = 0; i < 4; i++) {
      const led = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.03, 0.02), ledMat);
      led.position.set(0, 0.5 + i * 0.32, 0.36);
      this.recorder.add(led);
    }
    this.recorder.position.copy(p3(RECORDER.position));
    this.recorder.scale.setScalar(0.001);
    s.add(this.recorder);
    this.addLabel('rec', RECORDER.name, p3(RECORDER.position, 2.3));

    // Entry zone.
    this.zoneMat = new THREE.MeshBasicMaterial({ color: COLORS.zoneGap, transparent: true, opacity: 0, depthWrite: false });
    this.zoneMesh = new THREE.Mesh(new THREE.PlaneGeometry(ENTRY_ZONE.w, ENTRY_ZONE.h), this.zoneMat);
    this.zoneMesh.rotation.x = -Math.PI / 2;
    this.zoneMesh.position.set(ENTRY_ZONE.x + ENTRY_ZONE.w / 2, 0.05, ENTRY_ZONE.y + ENTRY_ZONE.h / 2);
    this.zoneMesh.layers.set(1);
    s.add(this.zoneMesh);
    const zx0 = ENTRY_ZONE.x;
    const zx1 = ENTRY_ZONE.x + ENTRY_ZONE.w;
    const zy0 = ENTRY_ZONE.y;
    const zy1 = ENTRY_ZONE.y + ENTRY_ZONE.h;
    const zg = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(zx0, 0.06, zy0),
      new THREE.Vector3(zx1, 0.06, zy0),
      new THREE.Vector3(zx1, 0.06, zy1),
      new THREE.Vector3(zx0, 0.06, zy1),
    ]);
    this.zoneLineMat = new THREE.LineDashedMaterial({
      color: COLORS.zoneGap,
      dashSize: 0.35,
      gapSize: 0.2,
      transparent: true,
      opacity: 0,
    });
    this.zoneLine = new THREE.LineLoop(zg, this.zoneLineMat);
    this.zoneLine.computeLineDistances();
    this.zoneLine.layers.set(1);
    s.add(this.zoneLine);
    this.zoneLabel = this.addLabel('zone', '', new THREE.Vector3(zx0 + ENTRY_ZONE.w / 2, 0.1, zy0 + ENTRY_ZONE.h / 2));

    // Selection ring.
    this.selRing = new THREE.Mesh(
      new THREE.RingGeometry(0.75, 0.86, 48),
      new THREE.MeshBasicMaterial({ color: COLORS.selected, transparent: true, opacity: 0, depthWrite: false }),
    );
    this.selRing.rotation.x = -Math.PI / 2;
    this.selRing.layers.set(1);
    s.add(this.selRing);

    for (const spec of CAMERAS) this.rigs.push(this.buildCamera(spec));

    this.upper = buildUpperFloors();
    s.add(this.upper.group, ...this.upper.extras);
    for (const l of this.upper.labels) {
      const el = this.addLabel(l.kind, l.text, l.pos);
      if (l.kind === 'room') el.classList.add('is-upper');
      this.labels[this.labels.length - 1].floor = l.floor;
    }
  }

  private buildCamera(spec: CameraSpec): CamRig {
    const s = this.scene;
    // Plan symbol (stage 1).
    const symbol = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.55, 40),
      new THREE.MeshBasicMaterial({ color: COLORS.selected, transparent: true, opacity: 0, depthWrite: false }),
    );
    symbol.rotation.x = -Math.PI / 2;
    symbol.layers.set(1);
    symbol.position.copy(p3(spec.position, 0.05));
    s.add(symbol);

    // 3D camera, shaped by type.
    const group = buildCameraModel(GROUND_KINDS[spec.id]);
    group.position.copy(p3(spec.position, spec.mountHeight - 0.3));
    group.scale.setScalar(0.001);
    group.visible = false;
    s.add(group);

    const hit = new THREE.Mesh(new THREE.SphereGeometry(1.1, 10, 8), new THREE.MeshBasicMaterial({ visible: false }));
    hit.position.copy(p3(spec.position, spec.mountHeight - 0.4));
    hit.userData.camId = spec.id;
    s.add(hit);

    // Coverage: floor fan, translucent view curtain and outline. Geometry is rebuilt on change.
    const steps = 72;
    const fanGeo = new THREE.BufferGeometry();
    fanGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((steps + 2) * 3), 3));
    const fanIdx: number[] = [];
    for (let i = 1; i <= steps; i++) fanIdx.push(0, i, i + 1);
    fanGeo.setIndex(fanIdx);
    const fan = new THREE.Mesh(
      fanGeo,
      new THREE.MeshBasicMaterial({
        color: COLORS.coverage,
        transparent: true,
        opacity: 0.2,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
    );
    fan.renderOrder = 2;
    const curtainGeo = new THREE.BufferGeometry();
    curtainGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((steps + 2) * 3), 3));
    curtainGeo.setIndex(fanIdx);
    const curtain = new THREE.Mesh(
      curtainGeo,
      new THREE.MeshBasicMaterial({
        color: COLORS.coverage,
        transparent: true,
        opacity: 0.07,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      }),
    );
    curtain.renderOrder = 3;
    const outlineGeo = new THREE.BufferGeometry();
    outlineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((steps + 2) * 3), 3));
    const outline = new THREE.LineLoop(
      outlineGeo,
      new THREE.LineBasicMaterial({ color: COLORS.coverage, transparent: true, opacity: 0.7 }),
    );
    fan.layers.set(1);
    curtain.layers.set(1);
    outline.layers.set(1);
    s.add(fan, curtain, outline);

    // Cable route: rack top → ceiling plenum → along route → drop to camera.
    const r = spec.route;
    const pts: THREE.Vector3[] = [p3(r[0], 1.9), p3(r[0], CABLE_Y)];
    for (let i = 1; i < r.length; i++) pts.push(p3(r[i], CABLE_Y));
    pts.push(p3(r[r.length - 1], spec.mountHeight - 0.05));
    const dense = resample(pts);
    const cableGeo = new THREE.BufferGeometry().setFromPoints(dense);
    const cable = new THREE.Line(
      cableGeo,
      new THREE.LineBasicMaterial({ color: COLORS.cable, transparent: true, opacity: 0.9 }),
    );
    cable.renderOrder = 4;
    const pulseGeo = new THREE.BufferGeometry().setFromPoints(dense);
    const pulse = new THREE.Line(
      pulseGeo,
      new THREE.LineBasicMaterial({
        color: 0xf6f3ef,
        transparent: true,
        opacity: 1,
        blending: THREE.AdditiveBlending,
        depthTest: false,
      }),
    );
    pulse.renderOrder = 5;
    pulse.visible = false;
    cable.layers.set(1);
    pulse.layers.set(1);
    s.add(cable, pulse);

    const label = this.addLabel('cam', spec.name, p3(spec.position, spec.mountHeight + 0.55));
    return {
      spec,
      group,
      hit,
      symbol,
      fan,
      fanGeo,
      curtain,
      curtainGeo,
      outline,
      outlineGeo,
      key: '',
      cable,
      cablePts: dense.length,
      pulse,
      label,
    };
  }

  private segments(arr: number[], mat: THREE.LineBasicMaterial | THREE.LineDashedMaterial) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
    return new THREE.LineSegments(g, mat);
  }

  private addLabel(kind: Label['kind'], text: string, pos: THREE.Vector3): HTMLElement {
    const el = document.createElement('div');
    el.className = `scene-label scene-label--${kind}`;
    el.textContent = text;
    el.setAttribute('aria-hidden', 'true');
    this.labelLayer.appendChild(el);
    this.labels.push({ el, pos, kind });
    return el;
  }

  private radialTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d')!;
    const grd = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    grd.addColorStop(0, 'rgba(169, 80, 41,0.55');
    grd.addColorStop(0.45, 'rgba(74, 64, 51,0.22');
    grd.addColorStop(1, 'rgba(29, 26, 20,0');
    g.fillStyle = grd;
    g.fillRect(0, 0, 256, 256);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  // ───────────────────────────── Layout ─────────────────────────────

  private resize() {
    const rect = this.root.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    this.size = { w, h };
    const mobile = w < 760;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, mobile ? 1.5 : 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.computeFit();
    this.needsRender = true;
    this.start();
  }

  /** Fit the site into the focus rects (with and without the document column) for both views. */
  private computeFit() {
    const boxOf = (height: number) => new THREE.Box3(new THREE.Vector3(-2, 0, -2), new THREE.Vector3(33, height, 21));
    const topBox = boxOf(H);
    const isoBox = boxOf(BUILDING_TOP);
    topBox.getCenter(this.topTarget);
    isoBox.getCenter(this.isoTarget);
    const tanHalf = Math.tan((this.camera.fov * RAD) / 2);
    const { h } = this.size;
    const extent = (box: THREE.Box3, az: number, el: number) => {
      const centre = box.getCenter(new THREE.Vector3());
      const corners: THREE.Vector3[] = [];
      for (const x of [box.min.x, box.max.x])
        for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) corners.push(new THREE.Vector3(x, y, z));
      const dir = this.dir(az, el);
      const m = new THREE.Matrix4().lookAt(dir, new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
      const right = new THREE.Vector3().setFromMatrixColumn(m, 0);
      const up = new THREE.Vector3().setFromMatrixColumn(m, 1);
      let minR = Infinity;
      let maxR = -Infinity;
      let minU = Infinity;
      let maxU = -Infinity;
      for (const c of corners) {
        const d = c.clone().sub(centre);
        minR = Math.min(minR, d.dot(right));
        maxR = Math.max(maxR, d.dot(right));
        minU = Math.min(minU, d.dot(up));
        maxU = Math.max(maxU, d.dot(up));
      }
      return { w: maxR - minR, h: maxU - minU };
    };
    const topExt = extent(topBox, 0, 89.4);
    const isoExt = extent(isoBox, ISO.az, ISO.el);
    this.fits = [0, 1].map((doc) => {
      const f = this.focus(doc);
      // Pixels per meter that fits both axes inside the focus rect, then the matching distance.
      const dist = (e: { w: number; h: number }, margin: number) =>
        h / (2 * tanHalf * Math.min((f.w * margin) / e.w, (f.h * margin) / e.h));
      return { cx: f.x + f.w / 2, cy: f.y + f.h / 2, topDist: dist(topExt, 0.92), isoDist: dist(isoExt, 1.06), rect: f };
    });
  }

  private dir(azDeg: number, elDeg: number) {
    const az = azDeg * RAD;
    const el = elDeg * RAD;
    return new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
  }

  // ───────────────────────────── Loop ─────────────────────────────

  private start() {
    if (this.raf || this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
  }

  private loop = (now: number) => {
    this.raf = 0;
    if (this.disposed) return;
    this.controller.tick(now);
    const moving = this.updatePointer();
    const snap = this.controller.snapshot;
    if (snap.version !== this.lastVersion) {
      this.lastVersion = snap.version;
      this.needsRender = true;
    }
    if (this.visible && !document.hidden && (this.needsRender || this.controller.animating || moving)) {
      this.apply(this.controller.frame());
      this.renderPov();
      this.renderTour();
      this.renderer.render(this.scene, this.camera);
      this.placeLabels();
      this.needsRender = false;
    }
    // Keep looping only while something can change; otherwise wait for an event to restart.
    if (this.visible && !document.hidden && (this.controller.animating || moving || this.needsRender)) {
      this.start();
    }
  };

  private updatePointer(): boolean {
    const p = this.pointer;
    const dx = p.tx - p.x;
    const dy = p.ty - p.y;
    if (Math.abs(dx) < 0.0005 && Math.abs(dy) < 0.0005) {
      p.x = p.tx;
      p.y = p.ty;
      return false;
    }
    p.x += dx * 0.063;
    p.y += dy * 0.063;
    return true;
  }

  /** Apply one frame of state to the scene graph. */
  private apply(f: Frame) {
    const snap = this.controller.snapshot;
    // Camera move: top-down → isometric, with a slow settle orbit and slight pointer depth.
    const v = f.view;
    const [a, b] = this.fits;
    const d = f.doc;
    const lerp = (x: number, y: number) => x + (y - x) * d;
    const topDist = lerp(a.topDist, b.topDist);
    const isoDist = lerp(a.isoDist, b.isoDist);
    const { w, h } = this.size;
    this.camera.setViewOffset(w, h, w / 2 - lerp(a.cx, b.cx), h / 2 - lerp(a.cy, b.cy), w, h);
    const az = ISO.az * v + f.orbit * 5 * v + this.pointer.x * 2.4 * v;
    const el = 89.4 + (ISO.el - 89.4) * v - this.pointer.y * 1.6 * v;
    const dist = topDist + (isoDist - topDist) * v;
    this.target.lerpVectors(this.topTarget, this.isoTarget, v);
    const pos = this.dir(az, el).multiplyScalar(dist * (1 - 0.03 * f.orbit * v)).add(this.target);
    this.camera.position.copy(pos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.target);
    this.camera.updateProjectionMatrix();
    this.viewAmount = v;
    this.docAmount = d;
    this.calloutAlpha = f.inspector * f.cams3d * (1 - Math.max(...f.floorFocus));

    this.gridMat.opacity = 0.9 * f.grid;
    this.gridMajorMat.opacity = 0.95 * f.grid;
    this.floorMat.opacity = 0.9 * f.grid;
    this.glowMat.opacity = f.grid;
    this.siteMat.opacity = 0.9 * f.extDraw;
    this.drawRange(this.extLines, f.extDraw);
    this.drawRange(this.intLines, f.intDraw);
    (this.extLines.material as THREE.LineBasicMaterial).opacity = 1 - 0.55 * f.rise;
    (this.intLines.material as THREE.LineBasicMaterial).opacity = 0.9 - 0.4 * f.rise;
    (this.dimLines.material as THREE.LineBasicMaterial).opacity = f.dims * 0.9;
    this.dimLines.visible = f.dims > 0.01;

    for (let i = 0; i < this.wallGroups.length; i++) {
      const g = this.wallGroups[i];
      g.visible = f.rise > 0.002;
      g.scale.y = Math.max(0.002, f.rise);
      const cap = this.wallCaps[i];
      cap.visible = f.rise > 0.02;
      cap.position.y = H * f.rise + 0.02;
    }
    this.recorder.scale.setScalar(Math.max(0.001, f.recorder));
    this.upper.update({ presence: f.upper, alpha: v, focus: f.floorFocus, run: f.floorRun });
    // A highlighted upper floor covers the ground floor, so its overlays step back.
    const ground = 1 - Math.max(f.floorFocus[1], f.floorFocus[2]) * v;
    this.floorFocus = f.floorFocus.map((x) => x * v);

    const selected = snap.selected;
    const selectedRig = this.rigs.find((r) => r.spec.id === selected)!;
    for (const rig of this.rigs) {
      const id = rig.spec.id;
      const isSel = id === selected && f.inspector > 0.5;
      (rig.symbol.material as THREE.MeshBasicMaterial).opacity = f.symbols;
      rig.symbol.visible = f.symbols > 0.01;
      rig.group.visible = f.cams3d > 0.01;
      rig.group.scale.setScalar(Math.max(0.001, f.cams3d * 1.0));
      const pan = f.pans[id];
      rig.group.rotation.y = -pan * RAD;

      const open = f.cone[id] ?? 0;
      const coverVisible = f.showCoverage && open > 0.01 && ground > 0.01;
      rig.fan.visible = rig.curtain.visible = rig.outline.visible = coverVisible;
      if (coverVisible) {
        this.updateCone(rig, pan, open);
        const color = isSel ? COLORS.selected : COLORS.coverage;
        (rig.fan.material as THREE.MeshBasicMaterial).color.setHex(color);
        (rig.fan.material as THREE.MeshBasicMaterial).opacity = (isSel ? 0.26 : 0.17) * Math.min(1, open * 1.5) * ground;
        (rig.curtain.material as THREE.MeshBasicMaterial).color.setHex(color);
        (rig.curtain.material as THREE.MeshBasicMaterial).opacity = (isSel ? 0.1 : 0.06) * v * ground;
        (rig.outline.material as THREE.LineBasicMaterial).color.setHex(color);
        (rig.outline.material as THREE.LineBasicMaterial).opacity = (isSel ? 0.95 : 0.55) * ground;
      }

      const draw = f.cableDraw[id] ?? 0;
      rig.cable.visible = f.showCables && draw > 0.001 && ground > 0.5;
      rig.cable.geometry.setDrawRange(0, Math.max(2, Math.floor(rig.cablePts * draw)));
      const isCableSel = id === selected && snap.done;
      (rig.cable.material as THREE.LineBasicMaterial).color.setHex(isCableSel ? COLORS.cableSel : COLORS.cable);
      const pulse = f.pulse[id] ?? -1;
      rig.pulse.visible = f.showCables && pulse >= 0 && ground > 0.5;
      if (pulse >= 0) {
        const len = 18;
        const start = Math.floor((rig.cablePts + len) * pulse) - len;
        rig.pulse.geometry.setDrawRange(Math.max(0, start), Math.max(2, Math.min(len, start + len)));
        (rig.pulse.material as THREE.LineBasicMaterial).opacity = Math.sin(Math.PI * pulse) * 0.4 + 0.6;
      }
    }

    // Selection ring under the selected camera.
    const ringA = f.inspector * f.cams3d * ground;
    (this.selRing.material as THREE.MeshBasicMaterial).opacity = 0.9 * ringA;
    this.selRing.visible = ringA > 0.01;
    this.selRing.position.copy(p3(selectedRig.spec.position, 0.07));

    // Entry zone: amber when partly uncovered, green once covered.
    const cov = entryZoneCoverage(f.pans);
    const covered = cov >= 0.999;
    const zoneA = f.zone * (f.showCoverage ? 1 : 0.6) * ground;
    this.zoneMat.color.setHex(covered ? COLORS.zoneOk : COLORS.zoneGap);
    this.zoneMat.opacity = (covered ? 0.12 : 0.18) * zoneA;
    this.zoneLineMat.color.setHex(covered ? COLORS.zoneOk : COLORS.zoneGap);
    this.zoneLineMat.opacity = 0.95 * zoneA;
    this.zoneMesh.visible = this.zoneLine.visible = zoneA > 0.01;
    const text = covered ? 'Entry zone · covered' : `Entry zone · ${Math.round(cov * 100)}% covered`;
    if (text !== this.zoneText) {
      this.zoneText = text;
      this.zoneLabel.textContent = text;
      this.zoneLabel.classList.toggle('is-ok', covered);
    }
    this.labelAlpha = { room: f.labels * ground, dim: f.dims, cam: f.cams3d * ground, rec: f.recorder * ground, zone: zoneA };
    const typed = f.floorFocus[0] > 0.5;
    if (typed !== this.typed) {
      this.typed = typed;
      for (const rig of this.rigs) {
        rig.label.textContent = typed ? `${rig.spec.name} · ${KIND_LABEL[GROUND_KINDS[rig.spec.id]]}` : rig.spec.name;
      }
    }
    for (const rig of this.rigs) rig.label.classList.toggle('is-selected', rig.spec.id === selected && f.inspector > 0.5);
  }

  private labelAlpha: Record<Label['kind'], number> = { room: 0, dim: 0, cam: 0, rec: 0, zone: 0 };
  private viewAmount = 0;
  private floorFocus = [0, 0, 0];
  private typed = false;
  private leader!: SVGSVGElement;
  private docAmount = 0;
  private calloutAlpha = 0;

  private updateCone(rig: CamRig, pan: number, open: number) {
    const key = `${pan.toFixed(2)}|${open.toFixed(3)}`;
    if (key === rig.key) return;
    rig.key = key;
    const spec = rig.spec;
    const poly = coveragePolygon(spec, pan, open, 72);
    const fanPos = rig.fanGeo.getAttribute('position') as THREE.BufferAttribute;
    const curPos = rig.curtainGeo.getAttribute('position') as THREE.BufferAttribute;
    const outPos = rig.outlineGeo.getAttribute('position') as THREE.BufferAttribute;
    const apexY = spec.mountHeight - 0.35;
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i];
      fanPos.setXYZ(i, p.x, 0.04, p.y);
      outPos.setXYZ(i, p.x, 0.045, p.y);
      if (i === 0) curPos.setXYZ(0, p.x, apexY, p.y);
      else curPos.setXYZ(i, p.x, 0.04, p.y);
    }
    fanPos.needsUpdate = curPos.needsUpdate = outPos.needsUpdate = true;
    rig.fanGeo.computeBoundingSphere();
    rig.curtainGeo.computeBoundingSphere();
    rig.outlineGeo.computeBoundingSphere();
  }

  private drawRange(obj: THREE.LineSegments, p: number) {
    const total = (obj.geometry.getAttribute('position') as THREE.BufferAttribute).count;
    const count = Math.floor((total / 2) * p) * 2;
    obj.geometry.setDrawRange(0, count);
    obj.visible = count > 0;
  }

  private placeLabels() {
    const { w, h } = this.size;
    const v = new THREE.Vector3();
    this.labelLayer.classList.toggle('is-iso', this.viewAmount > 0.5);
    this.placeCallout(v);
    for (const l of this.labels) {
      const a = l.floor ? this.floorFocus[l.floor - 1] : this.labelAlpha[l.kind];
      if (a <= 0.01) {
        if (l.el.style.opacity !== '0') l.el.style.opacity = '0';
        continue;
      }
      v.copy(l.pos).project(this.camera);
      const x = (v.x * 0.5 + 0.5) * w;
      const y = (-v.y * 0.5 + 0.5) * h;
      l.el.style.opacity = String(a);
      l.el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) translate(-50%, -50%)`;
    }
  }

  /**
   * Dock the inspector callout in the open lower-left corner of the stage and draw a thin
   * leader line from it to the selected camera.
   */
  private placeCallout(v: THREE.Vector3) {
    const el = this.callout;
    const path = this.leader.firstElementChild as SVGPathElement;
    const dot = this.leader.lastElementChild as SVGCircleElement;
    const { w, h } = this.size;
    if (!el || w < 1180 || this.calloutAlpha < 0.01) {
      if (el && w < 1180 && el.style.transform) el.style.transform = '';
      this.leader.style.opacity = '0';
      return;
    }
    const rig = this.rigs.find((r) => r.spec.id === this.controller.snapshot.selected);
    if (!rig) return;
    const [a, b] = this.fits;
    const d = this.docAmount;
    const rx = a.rect.x + (b.rect.x - a.rect.x) * d;
    const ry = a.rect.y + (b.rect.y - a.rect.y) * d;
    const rh = a.rect.h + (b.rect.h - a.rect.h) * d;
    const cw = el.offsetWidth || 220;
    const ch = el.offsetHeight || 200;
    // Clear the hero copy column on the left.
    const left = Math.max(rx + 4, Math.min(rx + 90, w * 0.46));
    const top = Math.max(ry, ry + rh - ch - 10);
    el.style.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0)`;

    v.copy(p3(rig.spec.position, rig.spec.mountHeight)).project(this.camera);
    const x = (v.x * 0.5 + 0.5) * w;
    const y = (-v.y * 0.5 + 0.5) * h;
    // Leave the card from its top edge, run up, then across to the camera.
    const sx = Math.min(Math.max(x, left + 24), left + cw - 24);
    const sy = top;
    const elbowY = Math.min(y + 26, sy - 12);
    path.setAttribute('d', `M${sx.toFixed(1)} ${sy.toFixed(1)} V${elbowY.toFixed(1)} L${x.toFixed(1)} ${y.toFixed(1)}`);
    dot.setAttribute('cx', x.toFixed(1));
    dot.setAttribute('cy', y.toFixed(1));
    this.leader.style.opacity = String(this.calloutAlpha * (y < sy - 20 ? 1 : 0));
  }

  // ───────────────────────────── Events ─────────────────────────────

  private onVisibility = () => {
    if (!document.hidden) {
      this.needsRender = true;
      this.start();
    }
  };

  private onPointerMove = (e: PointerEvent) => {
    if (this.reducedMotion || e.pointerType !== 'mouse') return;
    const r = this.root.getBoundingClientRect();
    this.pointer.tx = ((e.clientX - r.left) / r.width - 0.5) * 2;
    this.pointer.ty = ((e.clientY - r.top) / r.height - 0.5) * 2;
    this.start();
    const id = this.pick(e.clientX, e.clientY);
    this.renderer.domElement.style.cursor = id ? 'pointer' : '';
  };

  private onClick = (e: MouseEvent) => {
    const id = this.pick(e.clientX, e.clientY);
    if (id) this.controller.viewFrom(id);
  };

  private pick(cx: number, cy: number): string | null {
    // Cameras become clickable only once the intro has finished.
    if (!this.controller.snapshot.done) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    // Only cameras on the floors currently showing can be clicked.
    const floor = this.controller.snapshot.floor;
    const targets = [
      ...(floor <= 1 ? this.rigs.map((rg) => rg.hit) : []),
      ...this.upper.cameras.filter((c) => !floor || c.floor === floor).map((c) => c.hit),
    ];
    const hits = this.raycaster.intersectObjects(targets);
    return hits.length ? (hits[0].object.userData.camId as string) : null;
  }

  /** Where a camera looks from, and which room has to be shown for it. */
  private povSource(id: string) {
    const rig = this.rigs.find((rg) => rg.spec.id === id);
    if (rig) {
      const spec = rig.spec;
      const { x, y } = spec.position;
      const b = SITE.building;
      const indoors = x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
      return {
        kind: GROUND_KINDS[id] as CameraKind,
        position: spec.position,
        base: 0,
        eyeY: spec.mountHeight - 0.35,
        pan: this.controller.displayedPans()[id],
        hfov: (2 * Math.atan(spec.sensorWidthMM / (2 * spec.focalMM))) / RAD,
        room: indoors ? this.upper.groundCeiling : null,
        model: rig.group as THREE.Group | null,
      };
    }
    const cam = this.upper.cameras.find((c) => c.spec.id === id);
    if (!cam) return null;
    return {
      kind: cam.spec.kind,
      position: cam.spec.position,
      base: cam.base,
      eyeY: cam.base + SITE.wallHeight - 0.35,
      pan: cam.spec.pan,
      hfov: cam.spec.hfov,
      room: cam.room as THREE.Group | null,
      model: null as THREE.Group | null,
    };
  }

  /**
   * Simulated view from the chosen camera. Drawn into a corner of the shared WebGL canvas first,
   * copied into the POV panel's 2D canvas, then overwritten by the main render in the same frame.
   * A fisheye looks straight down in a circle; a panoramic unit shows three views side by side.
   */
  private renderPov() {
    const id = this.controller.snapshot.pov;
    if (id && this.povEl) this.renderView(id, this.povEl);
  }

  /** Draw camera `id`'s simulated view into a canvas inside `el`. Returns false if nothing was drawn. */
  private renderView(id: string, el: HTMLElement): boolean {
    const src = this.povSource(id);
    if (!src) return false;
    const pw = Math.min(el.clientWidth, this.size.w);
    const ph = Math.min(el.clientHeight, this.size.h);
    if (pw < 4 || ph < 4) return false;
    let out = el.querySelector('canvas');
    if (!out) {
      out = document.createElement('canvas');
      out.setAttribute('aria-hidden', 'true');
      el.appendChild(out);
    }
    const dpr = this.renderer.getPixelRatio();
    const dw = Math.round(pw * dpr);
    const dh = Math.round(ph * dpr);
    if (out.width !== dw || out.height !== dh) {
      out.width = dw;
      out.height = dh;
    }

    const rd = this.renderer;
    const h = this.size.h;
    const cam = this.povCamera;
    const wasVisible = src.model?.visible ?? false;
    if (src.model) src.model.visible = false;
    if (src.room) src.room.visible = true;
    this.povFill.visible = true;
    // Floor 1 walls are charcoal in the model; light them like the upper floors for this pass.
    this.wallMat.color.setHex(0x5c606a);
    rd.setScissorTest(true);
    rd.setClearColor(0x0b0b0d, 1);

    const view = (left: number, width: number) => {
      rd.setScissor(left, h - ph, width, ph);
      rd.setViewport(left, h - ph, width, ph);
      rd.render(this.scene, cam);
    };
    rd.setScissor(0, h - ph, pw, ph);
    rd.clear();

    const fisheye = src.kind === 'fisheye';
    const { x, y } = src.position;
    if (fisheye) {
      const yaw = src.pan * RAD;
      cam.aspect = 1;
      cam.fov = 132;
      cam.updateProjectionMatrix();
      cam.position.set(x, src.base + SITE.wallHeight - 0.15, y);
      cam.up.set(Math.cos(yaw), 0, Math.sin(yaw));
      cam.lookAt(x, src.base, y);
      view(Math.floor((pw - ph) / 2), ph);
    } else {
      const slices = src.kind === 'panoramic' ? 3 : 1;
      const width = Math.floor(pw / slices);
      const hfov = (src.hfov / slices) * RAD;
      const tilt = 14 * RAD;
      cam.aspect = width / ph;
      cam.fov = (2 * Math.atan(Math.tan(hfov / 2) / cam.aspect)) / RAD;
      cam.updateProjectionMatrix();
      cam.up.set(0, 1, 0);
      for (let i = 0; i < slices; i++) {
        const yaw = src.pan * RAD + (i - (slices - 1) / 2) * hfov;
        cam.position.set(x + Math.cos(yaw) * 0.45, src.eyeY, y + Math.sin(yaw) * 0.45);
        cam.lookAt(
          cam.position.x + Math.cos(yaw) * Math.cos(tilt),
          src.eyeY - Math.sin(tilt),
          cam.position.z + Math.sin(yaw) * Math.cos(tilt),
        );
        view(i * width, width);
      }
    }

    rd.setClearColor(0x000000, 0);
    rd.setScissorTest(false);
    rd.setViewport(0, 0, this.size.w, h);
    if (src.model) src.model.visible = wasVisible;
    if (src.room) src.room.visible = false;
    this.povFill.visible = false;
    this.wallMat.color.setHex(COLORS.wall);

    // Top-left of the drawing buffer holds the POV render; copy it before the main pass clears it.
    const ctx = out.getContext('2d');
    if (!ctx) return false;
    ctx.fillStyle = '#0b0b0d';
    ctx.fillRect(0, 0, dw, dh);
    ctx.save();
    if (fisheye) {
      ctx.beginPath();
      ctx.arc(dw / 2, dh / 2, dh / 2 - 2, 0, Math.PI * 2);
      ctx.clip();
    }
    ctx.drawImage(rd.domElement, 0, 0, dw, dh, 0, 0, dw, dh);
    ctx.restore();
    if (src.kind === 'panoramic') {
      ctx.fillStyle = 'rgba(255, 181, 71, 0.55)';
      for (const i of [1, 2]) ctx.fillRect(Math.round((dw * i) / 3) - 1, 0, 2, dh);
    }
    return true;
  }

  /**
   * Intro floor tour: place the active floor's camera cards just above that floor, draw each
   * card's view once, and run a thin leader from every card down to its camera.
   */
  private renderTour() {
    const root = this.tourEl;
    const svg = this.tourLeader;
    const group = root?.querySelector<HTMLElement>('[data-active="true"]');
    if (!root || !group) {
      svg.style.opacity = '0';
      if (!root?.firstElementChild) this.tourDrawn.clear();
      return;
    }
    const floor = Number(group.dataset.floor);
    const { w, h } = this.size;
    const v = new THREE.Vector3();
    const b = SITE.building;
    const topY = floor * LEVEL_HEIGHT + 0.6;
    let minY = Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    for (const [x, z] of [[b.x, b.y], [b.x + b.w, b.y], [b.x, b.y + b.h], [b.x + b.w, b.y + b.h]]) {
      v.set(x, topY, z).project(this.camera);
      const sx = (v.x * 0.5 + 0.5) * w;
      minX = Math.min(minX, sx);
      maxX = Math.max(maxX, sx);
      minY = Math.min(minY, (-v.y * 0.5 + 0.5) * h);
    }
    const gw = group.offsetWidth;
    const gh = group.offsetHeight;
    // Stay below the floor selector and caption when they sit at the top of the stage (desktop).
    // On phones they sit below the scene, so the cards only keep clear of the stage's top edge.
    const bar = this.root.parentElement?.querySelector('.hero__floors-caption');
    const barBottom = bar ? bar.getBoundingClientRect().bottom - this.root.getBoundingClientRect().top : -1;
    const floorTop = barBottom > 0 && barBottom < h * 0.4 ? barBottom + 10 : 8;
    const left = Math.min(Math.max((minX + maxX) / 2 - gw / 2, 8), w - gw - 8);
    const top = Math.max(floorTop, minY - gh - 22);
    root.style.transform = `translate3d(${left.toFixed(1)}px, ${top.toFixed(1)}px, 0)`;

    const cards = group.querySelectorAll<HTMLElement>('[data-cam]');
    const alpha = this.floorFocus[floor - 1] ?? 0;
    cards.forEach((card, i) => {
      const id = card.dataset.cam!;
      const view = card.querySelector<HTMLElement>('.tour-card__view');
      const key = `${id}@${view?.clientWidth}x${view?.clientHeight}`;
      if (view && !this.tourDrawn.has(key) && this.renderView(id, view)) this.tourDrawn.add(key);

      const path = svg.children[i * 2] as SVGPathElement | undefined;
      const dot = svg.children[i * 2 + 1] as SVGCircleElement | undefined;
      if (!path || !dot) return;
      const hit =
        this.rigs.find((r) => r.spec.id === id)?.hit ?? this.upper.cameras.find((c) => c.spec.id === id)?.hit;
      if (!hit) return;
      hit.getWorldPosition(v).project(this.camera);
      const x = (v.x * 0.5 + 0.5) * w;
      const y = (-v.y * 0.5 + 0.5) * h;
      const sx = left + card.offsetLeft + card.offsetWidth / 2;
      const sy = top + card.offsetTop + card.offsetHeight;
      const ok = y > sy + 16;
      path.setAttribute('d', ok ? `M${sx.toFixed(1)} ${sy.toFixed(1)} V${((sy + y) / 2).toFixed(1)} L${x.toFixed(1)} ${y.toFixed(1)}` : '');
      dot.setAttribute('cx', x.toFixed(1));
      dot.setAttribute('cy', y.toFixed(1));
      dot.style.opacity = ok ? '1' : '0';
    });
    for (let i = cards.length; i < 3; i++) {
      (svg.children[i * 2] as SVGPathElement).setAttribute('d', '');
      (svg.children[i * 2 + 1] as SVGCircleElement).style.opacity = '0';
    }
    svg.style.opacity = String(alpha);
  }

  private onPointerLeave = () => {
    this.pointer.tx = 0;
    this.pointer.ty = 0;
    this.start();
  };

  /** Re-measure the focus rect (call when the surrounding layout changes). */
  relayout() {
    this.resize();
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.io.disconnect();
    this.ro.disconnect();
    this.unsub();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.root.removeEventListener('pointermove', this.onPointerMove);
    this.root.removeEventListener('pointerleave', this.onPointerLeave);
    this.renderer.domElement.removeEventListener('click', this.onClick);
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (mat) {
        for (const mm of Array.isArray(mat) ? mat : [mat]) {
          const map = (mm as THREE.MeshBasicMaterial).map;
          if (map) map.dispose();
          mm.dispose();
        }
      }
    });
    this.renderer.dispose();
    for (const l of this.labels) l.el.remove();
  }
}

interface Fit {
  rect: FocusRect;
  cx: number;
  cy: number;
  topDist: number;
  isoDist: number;
}

/** Isometric viewing angles (degrees). */
const ISO = { az: 24, el: 41 };
