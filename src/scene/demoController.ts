import { cameraInfo } from '../model/floors';
import { CAMERAS, defaultPans, entryZoneCoverage, introPans } from '../model/site';

/** Intro choreography, in seconds. */
export const T = {
  surveyEnd: 3.2,
  planEnd: 6.2,
  coverageEnd: 9.6,
  routeEnd: 11.8,
  /** Floor-by-floor tour: when each floor's highlight begins, then the building closes up. */
  floors: [11.8, 14.4, 17.0],
  tourEnd: 19.6,
  end: 21.4,
};

/** Seconds a floor takes to play its cameras and wiring. */
const FLOOR_RUN = 1.9;

/**
 * Playback rate of the intro. The timeline above is authored at 1×; 1.35 plays the
 * whole intro in about 16 s instead of 21 s without changing its choreography.
 */
export const INTRO_SPEED = 1.35;

/** Settled interactions (view, floor and panel changes) ease this much faster than before. */
const REACT = 1.45;

/** The floor (1–3) highlighted at intro time `t`, or 0 for none. */
export function floorAt(t: number): number {
  if (t >= T.tourEnd) return 0;
  return T.floors.filter((start) => t >= start).length;
}

export const STAGES = ['Survey', 'Plan', 'Route', 'Hand over'] as const;
export type StageName = (typeof STAGES)[number];

export type ViewMode = 'iso' | 'top';

export interface DemoState {
  /** Intro clock in seconds. */
  t: number;
  playing: boolean;
  done: boolean;
  stage: number;
  pans: Record<string, number>;
  selected: string;
  showCoverage: boolean;
  showCables: boolean;
  view: ViewMode;
  /** Highlighted floor (1–3), or 0 for the whole building. */
  floor: number;
  /** Whether the installation-package preview is open beside the scene. */
  docOpen: boolean;
  /** Camera whose simulated point of view is shown, or null. */
  pov: string | null;
  /** Bumped whenever interactive state changes, so renderers can rebuild. */
  version: number;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const ease = (x: number) => {
  const t = clamp01(x);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};
export const easeOut = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
const span = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));

/** Everything a renderer needs for one frame of the intro (or the settled scene). */
export interface Frame {
  grid: number;
  extDraw: number;
  intDraw: number;
  labels: number;
  dims: number;
  symbols: number;
  /** 0 = top-down, 1 = isometric. */
  view: number;
  rise: number;
  /** Presence of floors 2–3 and the roof. */
  upper: number;
  /** Highlight weight of floors 1–3, and each floor's reveal progress. */
  floorFocus: number[];
  floorRun: number[];
  cams3d: number;
  recorder: number;
  cone: Record<string, number>;
  pans: Record<string, number>;
  zone: number;
  inspector: number;
  cableDraw: Record<string, number>;
  /** Traveling highlight position 0–1 along each route; negative when idle. */
  pulse: Record<string, number>;
  doc: number;
  orbit: number;
  showCoverage: boolean;
  showCables: boolean;
}

export function stageAt(t: number): number {
  if (t < T.surveyEnd) return 0;
  if (t < T.coverageEnd) return 1;
  if (t < T.routeEnd) return 2;
  return 3;
}

export function introFrame(t: number): Frame {
  const intro = introPans();
  const final = defaultPans();
  const adjust = ease(span(t, 8.3, 9.4));
  const pans = { ...intro, 'CAM-01': intro['CAM-01'] + (final['CAM-01'] - intro['CAM-01']) * adjust };
  const order = ['CAM-02', 'CAM-03', 'CAM-01'];
  const cone: Record<string, number> = {};
  const cableDraw: Record<string, number> = {};
  const pulse: Record<string, number> = {};
  order.forEach((id, i) => {
    cone[id] = easeOut(span(t, 6.2 + i * 0.42, 6.95 + i * 0.42));
  });
  CAMERAS.forEach((c, i) => {
    cableDraw[c.id] = ease(span(t, T.coverageEnd + i * 0.3, T.coverageEnd + 1.1 + i * 0.3));
    const p = span(t, 10.5 + i * 0.35, 11.5 + i * 0.35);
    pulse[c.id] = p > 0 && p < 1 ? p : -1;
  });
  const edges = [...T.floors, T.tourEnd];
  const floorFocus = T.floors.map((start, i) => ease(span(t, start, start + 0.45)) * (1 - ease(span(t, edges[i + 1], edges[i + 1] + 0.45))));
  const floorRun = T.floors.map((start) => span(t, start, start + FLOOR_RUN));
  // Floor 1 is already wired: its highlight sends a second pulse down each run.
  const again = span(floorRun[0], 0.2, 0.9);
  if (again > 0 && again < 1) for (const c of CAMERAS) pulse[c.id] = again;
  return {
    floorFocus,
    floorRun,
    grid: easeOut(span(t, 0, 0.9)),
    extDraw: ease(span(t, 0.15, 1.6)),
    intDraw: ease(span(t, 0.9, 2.3)),
    labels: easeOut(span(t, 1.5, 2.6)),
    dims: easeOut(span(t, 1.9, 2.9)) * (1 - span(t, 4.4, 5.2)),
    symbols: easeOut(span(t, 2.3, 3.0)) * (1 - span(t, 5.2, 5.9)),
    view: ease(span(t, 3.2, 5.6)),
    rise: ease(span(t, 3.6, 5.6)),
    upper: easeOut(span(t, 5.0, 6.6)),
    cams3d: easeOut(span(t, 5.1, 6.0)),
    recorder: easeOut(span(t, 4.8, 5.8)),
    cone,
    pans,
    zone: easeOut(span(t, 7.7, 8.2)),
    inspector: easeOut(span(t, 7.4, 7.9)),
    cableDraw,
    pulse,
    doc: easeOut(span(t, T.tourEnd, T.tourEnd + 1.2)),
    orbit: ease(span(t, 11.2, T.end)),
    showCoverage: true,
    showCables: true,
  };
}

/** The settled, interactive frame. */
export function settledFrame(s: DemoState, viewBlend: number): Frame {
  const ones = Object.fromEntries(CAMERAS.map((c) => [c.id, 1]));
  const idle = Object.fromEntries(CAMERAS.map((c) => [c.id, -1]));
  return {
    grid: 1,
    extDraw: 1,
    intDraw: 1,
    labels: 1,
    dims: 1 - viewBlend,
    symbols: 0,
    view: viewBlend,
    rise: 1,
    upper: 1,
    floorFocus: [0, 0, 0],
    floorRun: [1, 1, 1],
    cams3d: 1,
    recorder: 1,
    cone: ones,
    pans: s.pans,
    zone: 1,
    inspector: 1,
    cableDraw: ones,
    pulse: idle,
    doc: 1,
    orbit: 1,
    showCoverage: s.showCoverage,
    showCables: s.showCables,
  };
}

type Listener = () => void;

/**
 * Owns the demo's clock and interactive state. Renderers read it every frame; React
 * subscribes for coarse changes (stage, playback, selection, toggles).
 */
export class DemoController {
  private state: DemoState;
  private listeners = new Set<Listener>();
  private raf = 0;
  private last = 0;
  /** Smoothed 0–1 view blend for interactive view switching. */
  viewBlend = 1;
  /** Smoothed 0–1 presence of the document column (settled state). */
  docBlend = 0;
  /** Short traveling highlight on the selected camera's route after an interaction. */
  pulseStart = -1;
  pulseCam = '';
  /** Smoothed highlight weight of floors 1–3 once the intro is over. */
  private floorBlend = [0, 0, 0];
  private floorStart = -1;
  private reducedMotion: boolean;

  constructor(reducedMotion: boolean) {
    this.reducedMotion = reducedMotion;
    this.state = {
      t: reducedMotion ? T.end : 0,
      playing: !reducedMotion,
      done: reducedMotion,
      stage: reducedMotion ? 3 : 0,
      pans: reducedMotion ? defaultPans() : introPans(),
      selected: 'CAM-01',
      showCoverage: true,
      showCables: true,
      view: 'iso',
      floor: 0,
      docOpen: true,
      pov: null,
      version: 0,
    };
    this.docBlend = reducedMotion ? 1 : 0;
  }

  get snapshot(): DemoState {
    return this.state;
  }

  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getSnapshot = () => this.state;

  private set(patch: Partial<DemoState>, bump = false) {
    this.state = { ...this.state, ...patch, version: bump ? this.state.version + 1 : this.state.version };
    this.listeners.forEach((l) => l());
  }

  /** Advance the clock. Call from the renderer's frame loop. */
  tick(now: number) {
    const dt = this.last ? Math.min(0.1, (now - this.last) / 1000) : 0;
    this.last = now;
    const s = this.state;
    const target = s.view === 'iso' ? 1 : 0;
    this.viewBlend += (target - this.viewBlend) * Math.min(1, dt * 5.5 * REACT);
    if (Math.abs(target - this.viewBlend) < 0.001) this.viewBlend = target;
    this.floorBlend = this.floorBlend.map((b, i) => {
      const goal = s.floor === i + 1 ? 1 : 0;
      const next = b + (goal - b) * Math.min(1, dt * 6 * REACT);
      return Math.abs(goal - next) < 0.002 ? goal : next;
    });
    if (s.done) {
      const dt2 = s.docOpen ? 1 : 0;
      this.docBlend += (dt2 - this.docBlend) * Math.min(1, dt * 4.5 * REACT);
      if (Math.abs(dt2 - this.docBlend) < 0.001) this.docBlend = dt2;
    }
    if (!s.playing || s.done) return;
    const t = Math.min(T.end, s.t + dt * INTRO_SPEED);
    const stage = stageAt(t);
    if (t >= T.end) {
      this.docBlend = 1;
      this.set({ t, stage: 3, done: true, playing: false, pans: introFrame(T.end).pans }, true);
    } else {
      // Only notify React when something coarse changes.
      if (stage !== s.stage) this.set({ t, stage });
      else this.state = { ...s, t };
    }
  }

  /** Current frame for renderers. */
  frame(): Frame {
    const s = this.state;
    if (!s.done) return introFrame(s.t);
    const f = settledFrame(s, this.viewBlend);
    f.doc = this.docBlend;
    f.floorFocus = this.floorBlend;
    if (this.floorStart >= 0 && s.floor) {
      const p = (performance.now() - this.floorStart) / ((FLOOR_RUN / INTRO_SPEED) * 1000);
      if (p >= 1) this.floorStart = -1;
      else {
        f.floorRun[s.floor - 1] = p;
        const again = span(p, 0.2, 0.9);
        if (s.floor === 1 && again > 0 && again < 1) f.pulse = Object.fromEntries(CAMERAS.map((c) => [c.id, again]));
      }
    }
    if (this.pulseStart >= 0) {
      const p = (performance.now() - this.pulseStart) / 800;
      if (p >= 1) this.pulseStart = -1;
      else f.pulse = { ...f.pulse, [this.pulseCam]: p };
    }
    return f;
  }

  /** Is anything still moving (so the renderer must keep drawing)? */
  get animating(): boolean {
    const s = this.state;
    const target = s.view === 'iso' ? 1 : 0;
    const docTarget = s.docOpen ? 1 : 0;
    return (
      (s.playing && !s.done) ||
      this.viewBlend !== target ||
      this.pulseStart >= 0 ||
      this.floorStart >= 0 ||
      this.floorBlend.some((b, i) => b !== (s.floor === i + 1 ? 1 : 0)) ||
      (s.done && this.docBlend !== docTarget)
    );
  }

  /** Selected camera and coverage as currently displayed. */
  displayedPans(): Record<string, number> {
    return this.state.done ? this.state.pans : introFrame(this.state.t).pans;
  }

  entryCoverage(): number {
    return entryZoneCoverage(this.displayedPans());
  }

  play() {
    if (this.state.done) return;
    this.last = 0;
    this.set({ playing: true });
  }
  pause() {
    this.set({ playing: false });
  }
  toggle() {
    if (this.state.playing) this.pause();
    else this.play();
  }
  replay() {
    this.last = 0;
    this.viewBlend = 1;
    this.set(
      {
        t: 0,
        playing: true,
        done: false,
        stage: 0,
        pans: introPans(),
        selected: 'CAM-01',
        showCoverage: true,
        showCables: true,
        view: 'iso',
        floor: 0,
        docOpen: true,
      },
      true,
    );
    this.docBlend = 0;
    this.floorBlend = [0, 0, 0];
  }
  skip() {
    this.viewBlend = this.state.view === 'iso' ? 1 : 0;
    if (!this.state.done) this.docBlend = 1;
    this.set({ t: T.end, playing: false, done: true, stage: 3, pans: defaultPans() }, true);
  }
  /** First hands-on interaction gives the scene the full stage. */
  private interacted(): Partial<DemoState> {
    return { docOpen: false };
  }
  toggleDoc() {
    this.ensureSettled();
    this.set({ docOpen: !this.state.docOpen }, true);
  }

  /** Interactive controls settle the intro first so the visitor is never locked in. */
  private ensureSettled() {
    if (!this.state.done) this.skip();
  }

  /** Show a camera's point of view. Only after the intro has finished; never skips it. */
  viewFrom(id: string) {
    if (!this.state.done) return;
    const { floor } = cameraInfo(id);
    if (floor === 1) {
      // `selected` drives the floor 1 inspector, so only floor 1 cameras change it.
      this.set({ selected: id, pov: id, floor: this.state.floor > 1 ? 0 : this.state.floor, docOpen: false }, true);
      return;
    }
    if (this.state.floor !== floor) this.setFloor(floor);
    this.set({ pov: id, docOpen: false }, true);
  }
  /** Highlight one floor and replay its cameras and wiring (0 shows the whole building). */
  setFloor(floor: number) {
    if (!this.state.done) return;
    this.floorStart = floor && !this.reducedMotion ? performance.now() : -1;
    if (this.reducedMotion) this.floorBlend = [1, 2, 3].map((n) => (n === floor ? 1 : 0));
    this.set({ floor, view: 'iso', pov: null }, true);
  }
  closePov() {
    this.set({ pov: null }, true);
  }
  select(id: string) {
    this.ensureSettled();
    this.pulseCam = id;
    this.pulseStart = this.state.showCables ? performance.now() : -1;
    this.set({ selected: id, floor: 0, ...this.interacted() }, true);
  }
  setPan(id: string, deg: number) {
    this.ensureSettled();
    const d = Math.round(((deg % 360) + 540) % 360 - 180);
    this.set({ pans: { ...this.state.pans, [id]: d }, ...this.interacted() }, true);
  }
  setCoverage(on: boolean) {
    this.ensureSettled();
    this.set({ showCoverage: on, ...this.interacted() }, true);
  }
  setCables(on: boolean) {
    this.ensureSettled();
    this.set({ showCables: on, ...this.interacted() }, true);
  }
  setView(view: ViewMode) {
    this.ensureSettled();
    this.set({ view, floor: 0, ...this.interacted() }, true);
  }
  reset() {
    this.set(
      {
        t: T.end,
        playing: false,
        done: true,
        stage: 3,
        pans: defaultPans(),
        selected: 'CAM-01',
        showCoverage: true,
        showCables: true,
        view: 'iso',
        floor: 0,
        docOpen: false,
      },
      true,
    );
  }

  /** Standalone clock for renderers without their own loop (e.g. SVG fallback). */
  startClock(onFrame: () => void) {
    const loop = (now: number) => {
      this.tick(now);
      onFrame();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }
  stopClock() {
    cancelAnimationFrame(this.raf);
  }
}
