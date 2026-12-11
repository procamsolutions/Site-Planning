import { forwardRef, memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  CAMERAS,
  RECORDER,
  cableSchedule,
  cableTotals,
  defaultPans,
  entryZoneCoverage,
  fmt,
  hfovDegrees,
  recognitionMeters,
} from '../model/site';
import { DemoController, T, floorAt } from '../scene/demoController';
import { FLOOR_INFO, GROUND_KINDS, KIND_LABEL, UPPER_FLOORS, cameraInfo } from '../model/floors';
import type { FocusRect, HeroScene as HeroSceneType } from '../scene/HeroScene';
import { usePrefersReducedMotion, webglAvailable } from '../hooks';
import { PlanSvg } from './PlanSvg';
import { useAccess } from './access';

type SceneStatus = 'poster' | 'ready' | 'fallback';

/** Re-render at animation rate while the intro plays, returning the demo clock. */
function useDemoClock(controller: DemoController, active: boolean) {
  const [t, setT] = useState(controller.snapshot.t);
  useEffect(() => {
    if (!active) {
      setT(controller.snapshot.t);
      return;
    }
    let raf = 0;
    let last = 0;
    const loop = (now: number) => {
      if (now - last > 50) {
        last = now;
        setT(controller.snapshot.t);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [controller, active]);
  return t;
}

export function Hero() {
  const reduced = usePrefersReducedMotion();
  const controller = useMemo(() => new DemoController(reduced), []); // eslint-disable-line react-hooks/exhaustive-deps
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [status, setStatus] = useState<SceneStatus>('poster');
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const labelsRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HeroSceneType | null>(null);
  const calloutRef = useRef<HTMLElement>(null);
  const povRef = useRef<HTMLDivElement>(null);
  const tourRef = useRef<HTMLDivElement>(null);
  const { openReport } = useAccess();

  // Reduced motion switched on mid-visit: settle immediately.
  useEffect(() => {
    if (reduced && !controller.snapshot.done) controller.skip();
  }, [reduced, controller]);

  const focus = useCallback((doc: number): FocusRect => {
    const el = stageRef.current;
    if (!el) return { x: 0, y: 0, w: 1, h: 1 };
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (w < 1180) return { x: 6, y: 6, w: w - 12, h: h - 12 };
    const left = Math.max(w * 0.4, 500);
    // On narrower desktops the document preview overlays the scene instead of reframing it.
    const right = w - 24 - (w >= 1180 ? doc * (DOC_COLUMN + 20) : 0);
    return { x: left, y: 92, w: right - left, h: h - 92 - 48 };
  }, []);

  // Lazy-load the 3D scene after first paint. The poster keeps the first screen intentional.
  useEffect(() => {
    let cancelled = false;
    if (!webglAvailable()) {
      controller.skip();
      setStatus('fallback');
      return;
    }
    const idle = (cb: () => void) => {
      const w = window as Window & { requestIdleCallback?: (c: () => void, o?: { timeout: number }) => number };
      if (w.requestIdleCallback) w.requestIdleCallback(cb, { timeout: 600 });
      else window.setTimeout(cb, 120);
    };
    idle(() => {
      import('../scene/HeroScene')
        .then(({ HeroScene }) => {
          if (cancelled || !canvasRef.current || !stageRef.current || !labelsRef.current) return;
          try {
            sceneRef.current = new HeroScene({
              canvas: canvasRef.current,
              root: stageRef.current,
              labelLayer: labelsRef.current,
              controller,
              reducedMotion: reduced,
              focus,
              callout: calloutRef.current,
              pov: povRef.current,
              tour: tourRef.current,
            });
            requestAnimationFrame(() => !cancelled && setStatus('ready'));
          } catch {
            controller.skip();
            setStatus('fallback');
          }
        })
        .catch(() => {
          controller.skip();
          setStatus('fallback');
        });
    });
    return () => {
      cancelled = true;
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, [controller, focus]); // eslint-disable-line react-hooks/exhaustive-deps

  const t = useDemoClock(controller, state.playing && !state.done);
  const displayedPans = state.done ? state.pans : controller.displayedPans();
  const floor = state.done ? state.floor : floorAt(t);
  const info = floor ? FLOOR_INFO[floor - 1] : null;
  const povInfo = state.pov ? cameraInfo(state.pov) : null;
  const showInspector = floor === 0 && (state.done || t >= 7.4);
  const showDoc = state.docOpen && (state.done || t >= T.tourEnd);

  return (
    <section className={`hero hero--${status} ${state.done ? 'is-settled' : ''}`} id="top" aria-labelledby="hero-title">
      <div className="hero__stage" ref={stageRef}>
        <div className="hero__poster" aria-hidden="true">
          {status !== 'fallback' && <Poster reduced={reduced} />}
        </div>
        {status === 'fallback' && (
          <div className="hero__fallback">
            <PlanSvg
              projection={state.view}
              pans={state.pans}
              selected={state.selected}
              showCoverage={state.showCoverage}
              showCables={state.showCables}
              showZone
              showDims={state.view === 'top'}
              title="Illustrative planning demo: a retail and warehouse site with three cameras, coverage areas and cable routes."
            />
          </div>
        )}
        <canvas
          ref={canvasRef}
          className="hero__canvas"
          aria-label="Illustrative planning demo: a 3D model of a three-story building with a retail and warehouse ground floor. A blueprint rises into walls, upper floors stack on top, each floor is highlighted with its own cameras and wiring, three cameras show their coverage, and cable routes run back to the recorder, ending with the installation package."
          role="img"
        />
        <div ref={labelsRef} className="hero__labels" aria-hidden="true" />
        <div ref={tourRef} className="hero__tour" aria-hidden="true">
          {status === 'ready' && !state.done && <FloorTour floor={floor} />}
        </div>
        <div className="hero__pov" data-open={!!state.pov && status === 'ready'} aria-hidden={!state.pov}>
          <div className="hero__pov-head">
            <span>
              <strong>{state.pov}</strong>
              {povInfo ? ` · Floor ${povInfo.floor} · ${KIND_LABEL[povInfo.kind]}` : ''}
            </span>
            <button className="icon-btn icon-btn--xs" onClick={() => controller.closePov()} aria-label="Close camera view" tabIndex={state.pov ? 0 : -1}>
              <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
                <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <div ref={povRef} className="hero__pov-view" role="img" aria-label={state.pov ? `Simulated view from ${state.pov}` : undefined} />
          <p className="hero__pov-note">Simulated from the plan · not camera footage</p>
        </div>
        {state.done && status === 'ready' && (
          <div className="hero__cam-keys">
            {CAMERAS.map((c) => (
              <button key={c.id} className="visually-hidden-focusable" onClick={() => controller.viewFrom(c.id)}>
                View from {c.name}, {c.area}
              </button>
            ))}
            {UPPER_FLOORS.flatMap((plan, i) =>
              plan.cameras.map((c) => (
                <button key={c.id} className="visually-hidden-focusable" onClick={() => controller.viewFrom(c.id)}>
                  View from {c.id}, floor {i + 2}, {KIND_LABEL[c.kind]}
                </button>
              )),
            )}
          </div>
        )}
      </div>
      <div className="hero__shade" aria-hidden="true" />

      {status === 'ready' && (state.done || floor > 0) && (
        <div className="hero__floors" data-pov={!!state.pov}>
          <div className="hero__floors-bar" role="group" aria-label="Highlight a floor">
            {[0, 1, 2, 3].map((n) => (
              <button key={n} aria-pressed={floor === n} disabled={!state.done} onClick={() => controller.setFloor(n)}>
                {n === 0 ? 'All' : `Floor ${n}`}
              </button>
            ))}
          </div>
          <p className="hero__floors-caption" aria-live="polite">
            {info && (
              <>
                {info.title}
                <span>{info.types}</span>
              </>
            )}
          </p>
        </div>
      )}

      <div className="hero__content container">
        <p className="eyebrow hero__eyebrow">CCTV planning &amp; installation documentation</p>
        <h1 id="hero-title" className="hero__title">
          <span className="line">See the install.</span>
          <span className="line line--accent">Before it starts.</span>
        </h1>
        <p className="hero__lede">
          Plan camera coverage, map cable routes, and turn your site survey into a clear installation package.
        </p>
        <div className="hero__actions">
          <a className="btn btn--primary btn--lg" href="#workflow">
            Explore the demo
          </a>
          <button className="btn btn--ghost btn--lg" onClick={openReport}>
            View sample report
          </button>
        </div>
      </div>

      <Inspector ref={calloutRef} visible={showInspector} selected={state.selected} pans={displayedPans} />
      <DocPreview visible={showDoc} onOpen={openReport} />

    </section>
  );
}

const DOC_COLUMN = 252;

const Poster = memo(function Poster({ reduced }: { reduced: boolean }) {
  return (
    <PlanSvg
      projection={reduced ? 'iso' : 'top'}
      pans={defaultPans()}
      showCoverage={reduced}
      showCables={reduced}
      showLabels={false}
      selected={reduced ? 'CAM-01' : null}
      className="hero__poster-svg"
    />
  );
});

interface TourCam {
  id: string;
  kind: string;
  lens: string;
  resolution: string;
  fov: string;
  range: string;
}

/** Spec cards for each floor's cameras, shown during the intro's floor tour. */
const TOUR: TourCam[][] = [
  CAMERAS.map((c) => ({
    id: c.id,
    kind: KIND_LABEL[GROUND_KINDS[c.id]],
    lens: `${c.focalMM} mm`,
    resolution: c.resolutionName,
    fov: `${hfovDegrees(c).toFixed(0)}°`,
    range: fmt.m(recognitionMeters(c)),
  })),
  ...UPPER_FLOORS.map((plan) =>
    plan.cameras.map((c) => ({
      id: c.id,
      kind: KIND_LABEL[c.kind],
      lens: c.lens,
      resolution: c.resolution,
      fov: `${c.hfov}°`,
      range: `${c.range.toFixed(1)} m`,
    })),
  ),
];

const FloorTour = memo(function FloorTour({ floor }: { floor: number }) {
  return (
    <>
      {TOUR.map((cams, i) => (
        <div key={i} className="hero__tour-group" data-floor={i + 1} data-active={floor === i + 1}>
          {cams.map((c) => (
            <div key={c.id} className="tour-card" data-cam={c.id}>
              <div className="tour-card__head">
                <strong>{c.id}</strong>
                <span>{c.kind}</span>
              </div>
              <div className="tour-card__view" />
              <dl className="tour-card__specs">
                <div>
                  <dt>Lens</dt>
                  <dd>{c.lens}</dd>
                </div>
                <div>
                  <dt>Sensor</dt>
                  <dd>{c.resolution}</dd>
                </div>
                <div>
                  <dt>FOV</dt>
                  <dd>{c.fov}</dd>
                </div>
                <div>
                  <dt>Range</dt>
                  <dd>{c.range}</dd>
                </div>
              </dl>
            </div>
          ))}
        </div>
      ))}
    </>
  );
});

const Inspector = forwardRef<HTMLElement, { visible: boolean; selected: string; pans: Record<string, number> }>(
  function Inspector({ visible, selected, pans }, ref) {
  const cam = CAMERAS.find((c) => c.id === selected)!;
  const cov = entryZoneCoverage(pans);
  const covered = cov >= 0.999;
  return (
    <aside ref={ref} className="hero__inspector panel" data-visible={visible} aria-label="Camera inspector">
      <div className="panel__head">
        <span className="inspector__title">
          <strong>{cam.name}</strong>
          <span>{cam.area}</span>
        </span>
        <span className="tag">Sample</span>
      </div>
      <dl className="readout">
        <div>
          <dt>Direction</dt>
          <dd>{fmt.deg(((pans[cam.id] % 360) + 360) % 360)}</dd>
        </div>
        <div>
          <dt>Horizontal FOV</dt>
          <dd>{hfovDegrees(cam).toFixed(1)}°</dd>
        </div>
        <div>
          <dt>Recognition</dt>
          <dd>{fmt.m(recognitionMeters(cam))}</dd>
        </div>
        <div>
          <dt>Lens</dt>
          <dd>
            {cam.focalMM} mm · {cam.resolutionName}
          </dd>
        </div>
        <div>
          <dt>Recorder</dt>
          <dd>
            {RECORDER.name} · ch {cam.channel}
          </dd>
        </div>
      </dl>
      <p className={`inspector__check ${covered ? 'is-ok' : 'is-gap'}`} role="status">
        <span className="inspector__check-dot" aria-hidden="true" />
        Entry zone {covered ? 'covered' : `${Math.round(cov * 100)}% covered`}
      </p>
    </aside>
  );
});

const DocPreview = memo(function DocPreview({ visible, onOpen }: { visible: boolean; onOpen: () => void }) {
  const totals = cableTotals();
  const rows = cableSchedule();
  return (
    <aside className="hero__doc" data-visible={visible} aria-label="Installation package preview">
      <div className="doc-stack">
        <div className="doc-sheet" style={{ ['--i' as string]: 0 }}>
          <span className="doc-sheet__label">
            Camera schedule <span>02</span>
          </span>
          <table className="mini-table">
            <tbody>
              {CAMERAS.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{c.focalMM} mm</td>
                  <td>ch {c.channel}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="doc-sheet" style={{ ['--i' as string]: 1 }}>
          <span className="doc-sheet__label">
            Cable summary <span>03</span>
          </span>
          <table className="mini-table">
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{r.id}</td>
                  <td>{r.to}</td>
                  <td>{fmt.ft(r.totalFt)}</td>
                </tr>
              ))}
              <tr className="is-total">
                <td colSpan={2}>Total Cat6</td>
                <td>{fmt.ft(totals.feet)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="doc-sheet" style={{ ['--i' as string]: 2 }}>
          <span className="doc-sheet__label">
            Port documentation <span>04</span>
          </span>
          <div className="mini-ports" aria-hidden="true">
            {Array.from({ length: 8 }, (_, i) => (
              <span key={i} className={i < 3 ? 'is-used' : ''}>
                {i + 1}
              </span>
            ))}
          </div>
        </div>
        <div className="doc-sheet doc-sheet--layout" style={{ ['--i' as string]: 3 }}>
          <span className="doc-sheet__label">
            Site layout <span>01</span>
          </span>
          <PlanSvg projection="top" pans={defaultPans()} showLabels={false} context={false} paper className="doc-sheet__plan" />
        </div>
      </div>
      <div className="hero__doc-foot">
        <span>
          <span className="ok-dot" aria-hidden="true" /> Installation package · floor 1
        </span>
        <button className="link-btn" onClick={onOpen} tabIndex={visible ? 0 : -1}>
          Preview report →
        </button>
      </div>
    </aside>
  );
});
