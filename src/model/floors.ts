/**
 * Floors 2 and 3 of the sample building: illustrative layouts, camera types and cable runs for
 * the hero scene. The report, cable schedule and drawings still cover floor 1 (`site.ts`) only.
 * Channels 4–8 fill the remaining inputs of the sample 8-channel recorder.
 */
import { castRay, type Vec2, type Wall } from './site';

export type CameraKind = 'turret' | 'dome' | 'bullet' | 'fisheye' | 'ptz' | 'panoramic';

export const KIND_LABEL: Record<CameraKind, string> = {
  turret: 'Turret',
  dome: 'Dome',
  bullet: 'Bullet',
  fisheye: 'Fisheye 360°',
  ptz: 'PTZ',
  panoramic: 'Panoramic 180°',
};

/** Camera types drawn on floor 1, matching the models in `site.ts`. */
export const GROUND_KINDS: Record<string, CameraKind> = { 'CAM-01': 'turret', 'CAM-02': 'dome', 'CAM-03': 'bullet' };

export interface FloorCamera {
  id: string;
  kind: CameraKind;
  position: Vec2;
  pan: number;
  hfov: number;
  range: number;
  /** Lens and sensor, as shown on the spec cards. */
  lens: string;
  resolution: string;
  /** Ceiling route on this floor, starting at the riser above the recorder. */
  route: Vec2[];
}

export interface FloorPlan {
  walls: Wall[];
  rooms: { name: string; at: Vec2 }[];
  cameras: FloorCamera[];
}

export const FLOOR_INFO = [
  { title: 'Floor 1 · Retail & warehouse', types: 'Turret · Dome · Bullet' },
  { title: 'Floor 2 · Offices', types: 'Dome · Fisheye 360° · Turret' },
  { title: 'Floor 3 · Workspace', types: 'PTZ · Panoramic 180°' },
];

const v = (x: number, y: number): Vec2 => ({ x, y });
const wall = (ax: number, ay: number, bx: number, by: number): Wall => ({ a: v(ax, ay), b: v(bx, by), exterior: false });
const RISER = v(7.75, 1.1);

const PERIMETER: Wall[] = [wall(0, 0, 26, 0), wall(26, 0, 26, 16), wall(26, 16, 0, 16), wall(0, 16, 0, 0)];

/** Index 0 is floor 2, index 1 is floor 3. */
export const UPPER_FLOORS: FloorPlan[] = [
  {
    walls: [
      wall(0, 6, 3, 6), wall(4.4, 6, 11, 6), wall(12.4, 6, 19, 6), wall(20.4, 6, 26, 6),
      wall(9, 0, 9, 6), wall(17, 0, 17, 6),
      wall(0, 9, 6, 9), wall(7.4, 9, 17, 9),
      wall(17, 9, 17, 11), wall(17, 12.4, 17, 16),
    ],
    rooms: [
      { name: 'Meeting rooms', at: v(13, 3) },
      { name: 'Open office', at: v(3.5, 11) },
      { name: 'Break room', at: v(21.5, 11) },
    ],
    cameras: [
      { id: 'CAM-04', kind: 'dome', position: v(0.5, 7.5), pan: 0, hfov: 70, range: 18, lens: '2.8 mm', resolution: '4MP', route: [RISER, v(7.75, 7.5), v(0.5, 7.5)] },
      { id: 'CAM-05', kind: 'fisheye', position: v(11, 12.6), pan: 0, hfov: 360, range: 5.5, lens: '1.4 mm', resolution: '12MP', route: [RISER, v(7.75, 12.6), v(11, 12.6)] },
      { id: 'CAM-06', kind: 'turret', position: v(25.5, 15.5), pan: -138, hfov: 82, range: 10, lens: '2.8 mm', resolution: '5MP', route: [RISER, v(7.75, 5.4), v(25.5, 5.4), v(25.5, 15.5)] },
    ],
  },
  {
    walls: [
      wall(18, 0, 18, 7), wall(18, 8.6, 18, 16),
      wall(18, 8, 21, 8), wall(22.4, 8, 26, 8),
      wall(6, 0, 6, 5), wall(0, 5, 3, 5), wall(4.4, 5, 6, 5),
    ],
    rooms: [
      { name: 'Workspace', at: v(10, 11) },
      { name: 'Director', at: v(3, 2.2) },
      { name: 'Records', at: v(22, 12) },
    ],
    cameras: [
      { id: 'CAM-07', kind: 'ptz', position: v(17.4, 15.4), pan: -146, hfov: 48, range: 17, lens: '4.8–120 mm · 25×', resolution: '4MP', route: [RISER, v(7.75, 5.6), v(17.4, 5.6), v(17.4, 15.4)] },
      { id: 'CAM-08', kind: 'panoramic', position: v(12.5, 0.4), pan: 90, hfov: 180, range: 8, lens: '3 × 2.8 mm', resolution: '3 × 4MP', route: [RISER, v(7.75, 0.4), v(12.5, 0.4)] },
    ],
  },
];

/** Which floor (1–3) a camera is on, and its type. */
export function cameraInfo(id: string): { floor: number; kind: CameraKind } {
  for (const [i, plan] of UPPER_FLOORS.entries()) {
    const cam = plan.cameras.find((c) => c.id === id);
    if (cam) return { floor: i + 2, kind: cam.kind };
  }
  return { floor: 1, kind: GROUND_KINDS[id] };
}

/** Coverage polygon on an upper floor, clipped by that floor's walls. Camera position first. */
export function floorCoverage(plan: FloorPlan, cam: FloorCamera, pan: number, open: number, steps = 72): Vec2[] {
  const walls = [...PERIMETER, ...plan.walls];
  const pts: Vec2[] = [cam.position];
  for (let i = 0; i <= steps; i++) {
    const a = ((pan - cam.hfov / 2 + (cam.hfov * i) / steps) * Math.PI) / 180;
    const d = castRay(cam.position, a, cam.range * open, walls);
    pts.push({ x: cam.position.x + Math.cos(a) * d, y: cam.position.y + Math.sin(a) * d });
  }
  return pts;
}
