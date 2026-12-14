/**
 * The illustrative demo site: a small retail + warehouse property.
 *
 * Every number shown on the website (coverage %, cable lengths, fields of view, report rows)
 * is derived from this one model, using the same optics conventions as the Auvren app:
 * - plan coordinates in meters, +x east, +y south (toward the street / viewer)
 * - pan 0° along +x, increasing toward +y
 * - horizontal FOV = 2·atan(sensorWidth / 2f)
 * - recognition distance = f · horizontalPixels / (sensorWidth · 125 px/m)  (IEC EN 62676-4 "R")
 *
 * It is a sample for demonstration. It is not a certified design and makes no claim about
 * real-world coverage.
 */

export interface Vec2 {
  x: number;
  y: number;
}

export interface Wall {
  a: Vec2;
  b: Vec2;
  exterior: boolean;
}

export interface Room {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Opening {
  id: string;
  label: string;
  a: Vec2;
  b: Vec2;
  kind: 'entry' | 'door' | 'dock';
}

export interface CameraSpec {
  id: string;
  name: string;
  area: string;
  position: Vec2;
  mountHeight: number;
  /** Final pan after the demo adjustment. */
  pan: number;
  /** Pan the intro starts from (leaves a gap that the intro then fixes). */
  introPan: number;
  model: string;
  focalMM: number;
  sensorName: string;
  sensorWidthMM: number;
  resolutionName: string;
  hPixels: number;
  ip: string;
  channel: number;
  poePort: number;
  cableType: 'Cat6';
  route: Vec2[];
  verticalRunM: number;
}

export const SITE = {
  name: 'Harbor Supply Co. — Sample site',
  address: '100 Sample Way, Example City (synthetic)',
  bounds: { minX: -4, minY: -4, maxX: 37, maxY: 27 },
  building: { x: 0, y: 0, w: 26, h: 16 },
  wallHeight: 3.2,
  slackPercent: 10,
};

export const ROOMS: Room[] = [
  { id: 'sales', name: 'Sales floor', x: 0, y: 6, w: 15, h: 10 },
  { id: 'office', name: 'Office', x: 0, y: 0, w: 6, h: 6 },
  { id: 'it', name: 'Network room', x: 6, y: 0, w: 3.5, h: 6 },
  { id: 'stock', name: 'Stock room', x: 9.5, y: 0, w: 5.5, h: 6 },
  { id: 'warehouse', name: 'Warehouse', x: 15, y: 0, w: 11, h: 16 },
];

export const OPENINGS: Opening[] = [
  { id: 'entry', label: 'Main entry', a: { x: 6, y: 16 }, b: { x: 8.6, y: 16 }, kind: 'entry' },
  { id: 'staff', label: 'Staff door', a: { x: 21.8, y: 16 }, b: { x: 23, y: 16 }, kind: 'door' },
  { id: 'dock', label: 'Dock door', a: { x: 26, y: 5 }, b: { x: 26, y: 9.4 }, kind: 'dock' },
];

const v = (x: number, y: number): Vec2 => ({ x, y });

/** Wall centerlines, already split around door openings. */
export const WALLS: Wall[] = [
  // Exterior: north, west
  { a: v(0, 0), b: v(26, 0), exterior: true },
  { a: v(0, 0), b: v(0, 16), exterior: true },
  // South (front) with main entry + staff door
  { a: v(0, 16), b: v(6, 16), exterior: true },
  { a: v(8.6, 16), b: v(21.8, 16), exterior: true },
  { a: v(23, 16), b: v(26, 16), exterior: true },
  // East with dock door
  { a: v(26, 0), b: v(26, 5), exterior: true },
  { a: v(26, 9.4), b: v(26, 16), exterior: true },
  // Interior: back-of-house line (y = 6) with office door and stock opening
  { a: v(0, 6), b: v(3, 6), exterior: false },
  { a: v(4.1, 6), b: v(11, 6), exterior: false },
  { a: v(13.2, 6), b: v(15, 6), exterior: false },
  // Office | network room
  { a: v(6, 0), b: v(6, 6), exterior: false },
  // Network room | stock room, with door
  { a: v(9.5, 0), b: v(9.5, 3.4), exterior: false },
  { a: v(9.5, 4.5), b: v(9.5, 6), exterior: false },
  // Retail | warehouse, with a door from the stock room
  { a: v(15, 0), b: v(15, 2), exterior: false },
  { a: v(15, 3.4), b: v(15, 16), exterior: false },
];

export const RECORDER = {
  id: 'NVR-01',
  name: 'NVR-01',
  model: '8-Ch PoE NVR · 4 TB (sample preset)',
  position: v(7.75, 1.1),
  channels: 8,
  storageTB: 4,
  ip: '192.168.10.20',
};

export const CAMERAS: CameraSpec[] = [
  {
    id: 'CAM-01',
    name: 'CAM-01',
    area: 'Sales floor & main entry',
    position: v(0.45, 6.45),
    mountHeight: 3.0,
    pan: 47,
    introPan: 8,
    model: '4mm Turret 4MP (sample preset)',
    focalMM: 4,
    sensorName: '1/2.7"',
    sensorWidthMM: 5.37,
    resolutionName: '4MP',
    hPixels: 2560,
    ip: '192.168.10.101',
    channel: 1,
    poePort: 1,
    cableType: 'Cat6',
    route: [v(7.75, 1.1), v(7.75, 5.55), v(0.45, 5.55), v(0.45, 6.45)],
    verticalRunM: 2.6,
  },
  {
    id: 'CAM-02',
    name: 'CAM-02',
    area: 'Warehouse floor',
    position: v(25.5, 0.5),
    mountHeight: 3.0,
    pan: 128,
    introPan: 128,
    model: '2.8mm Wide Dome 4K (sample preset)',
    focalMM: 2.8,
    sensorName: '1/1.8"',
    sensorWidthMM: 7.18,
    resolutionName: '4K (8MP)',
    hPixels: 3840,
    ip: '192.168.10.102',
    channel: 2,
    poePort: 2,
    cableType: 'Cat6',
    route: [v(7.75, 1.1), v(7.75, 0.55), v(25.5, 0.55), v(25.5, 0.5)],
    verticalRunM: 3.4,
  },
  {
    id: 'CAM-03',
    name: 'CAM-03',
    area: 'Loading dock apron',
    position: v(26.4, 15.6),
    mountHeight: 3.0,
    pan: -66,
    introPan: -66,
    model: '2.8–12mm Varifocal Bullet 4MP @ 2.8mm (sample preset)',
    focalMM: 2.8,
    sensorName: '1/2.7"',
    sensorWidthMM: 5.37,
    resolutionName: '4MP',
    hPixels: 2560,
    ip: '192.168.10.103',
    channel: 3,
    poePort: 3,
    cableType: 'Cat6',
    route: [v(7.75, 1.1), v(7.75, 0.85), v(24.8, 0.85), v(24.8, 15.35), v(26.4, 15.6)],
    verticalRunM: 3.0,
  },
];

/** Priority zone the intro checks: just inside the main entry. */
export const ENTRY_ZONE = { x: 5, y: 13.2, w: 4.6, h: 2.6, label: 'Entry zone' };

// ───────────────────────────── Optics ─────────────────────────────

const RAD = Math.PI / 180;

export function hfovDegrees(cam: CameraSpec): number {
  return (2 * Math.atan(cam.sensorWidthMM / (2 * cam.focalMM))) / RAD;
}

/** Recognition distance (125 px/m) in meters. */
export function recognitionMeters(cam: CameraSpec): number {
  return (cam.focalMM * cam.hPixels) / (cam.sensorWidthMM * 125);
}

/** Identification distance (250 px/m) in meters. */
export function identificationMeters(cam: CameraSpec): number {
  return (cam.focalMM * cam.hPixels) / (cam.sensorWidthMM * 250);
}

// ───────────────────────────── Geometry ─────────────────────────────

function raySegment(o: Vec2, dx: number, dy: number, a: Vec2, b: Vec2): number | null {
  const sx = b.x - a.x;
  const sy = b.y - a.y;
  const den = dx * sy - dy * sx;
  if (Math.abs(den) < 1e-12) return null;
  const ax = a.x - o.x;
  const ay = a.y - o.y;
  const t = (ax * sy - ay * sx) / den;
  const u = (ax * dy - ay * dx) / den;
  if (t > 1e-6 && u >= 0 && u <= 1) return t;
  return null;
}

/** Distance along a ray to the first wall, capped at `max`. */
export function castRay(o: Vec2, angleRad: number, max: number, walls: Wall[] = WALLS): number {
  const dx = Math.cos(angleRad);
  const dy = Math.sin(angleRad);
  let best = max;
  for (const w of walls) {
    const t = raySegment(o, dx, dy, w.a, w.b);
    if (t !== null && t < best) best = t;
  }
  return best;
}

/** Visible coverage polygon (camera origin first), clipped by walls. */
export function coveragePolygon(cam: CameraSpec, panDeg: number, rangeScale = 1, steps = 72): Vec2[] {
  const half = hfovDegrees(cam) / 2;
  const range = recognitionMeters(cam) * rangeScale;
  const pts: Vec2[] = [cam.position];
  for (let i = 0; i <= steps; i++) {
    const a = (panDeg - half + (2 * half * i) / steps) * RAD;
    const d = castRay(cam.position, a, range);
    pts.push({ x: cam.position.x + Math.cos(a) * d, y: cam.position.y + Math.sin(a) * d });
  }
  return pts;
}

function normDeg(d: number): number {
  let x = ((d % 360) + 540) % 360 - 180;
  if (x === -180) x = 180;
  return x;
}

export function pointVisible(cam: CameraSpec, panDeg: number, p: Vec2): boolean {
  const dx = p.x - cam.position.x;
  const dy = p.y - cam.position.y;
  const dist = Math.hypot(dx, dy);
  if (dist > recognitionMeters(cam) || dist < 0.05) return false;
  const ang = Math.atan2(dy, dx) / RAD;
  if (Math.abs(normDeg(ang - panDeg)) > hfovDegrees(cam) / 2) return false;
  return castRay(cam.position, ang * RAD, dist + 1) >= dist - 1e-6;
}

/** Sample points across the entry zone, on a fixed grid. */
const ZONE_SAMPLES: Vec2[] = (() => {
  const out: Vec2[] = [];
  const nx = 12;
  const ny = 7;
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++)
      out.push({
        x: ENTRY_ZONE.x + ((i + 0.5) / nx) * ENTRY_ZONE.w,
        y: ENTRY_ZONE.y + ((j + 0.5) / ny) * ENTRY_ZONE.h,
      });
  return out;
})();

/** Share (0–1) of the entry zone that falls inside at least one camera's recognition coverage. */
export function entryZoneCoverage(pans: Record<string, number>): number {
  let seen = 0;
  for (const p of ZONE_SAMPLES) {
    if (CAMERAS.some((c) => pointVisible(c, pans[c.id] ?? c.pan, p))) seen++;
  }
  return seen / ZONE_SAMPLES.length;
}

export function polylineLength(pts: Vec2[]): number {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return s;
}

export const M_TO_FT = 3.28084;

export interface CableRow {
  id: string;
  from: string;
  to: string;
  type: string;
  routedM: number;
  totalM: number;
  totalFt: number;
}

/** Same rule as the app: (horizontal route + vertical run) × (1 + slack). */
export function cableSchedule(): CableRow[] {
  return CAMERAS.map((c, i) => {
    const routed = polylineLength(c.route) + c.verticalRunM;
    const total = routed * (1 + SITE.slackPercent / 100);
    return {
      id: `C-${String(i + 1).padStart(2, '0')}`,
      from: RECORDER.name,
      to: c.name,
      type: c.cableType,
      routedM: routed,
      totalM: total,
      totalFt: total * M_TO_FT,
    };
  });
}

export function cableTotals() {
  const rows = cableSchedule();
  const m = rows.reduce((s, r) => s + r.totalM, 0);
  const ft = m * M_TO_FT;
  return { runs: rows.length, meters: m, feet: ft, boxes: Math.ceil(ft / 1000) };
}

export const fmt = {
  m: (n: number) => `${n.toFixed(1)} m`,
  ft: (n: number) => `${Math.round(n)} ft`,
  deg: (n: number) => `${Math.round(n)}°`,
  pct: (n: number) => `${Math.round(n * 100)}%`,
};

/** Default pans after the intro (the "fixed" design). */
export function defaultPans(): Record<string, number> {
  return Object.fromEntries(CAMERAS.map((c) => [c.id, c.pan]));
}

export function introPans(): Record<string, number> {
  return Object.fromEntries(CAMERAS.map((c) => [c.id, c.introPan]));
}
