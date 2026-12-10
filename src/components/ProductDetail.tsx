import {
  CAMERAS,
  RECORDER,
  cableSchedule,
  cableTotals,
  defaultPans,
  fmt,
  hfovDegrees,
  identificationMeters,
  recognitionMeters,
} from '../model/site';
import { PlanSvg } from './PlanSvg';

const FEATURES: { title: string; body: string; status: 'current' | 'planned' }[] = [
  {
    title: 'Camera & recorder schedules',
    body: 'Lens, sensor, resolution, mounting height, IP, MAC and serial for every camera; channels and storage for every NVR or DVR.',
    status: 'current',
  },
  {
    title: 'Cable lengths & routes',
    body: 'Draw each run with its bends. Lengths add vertical rise and a slack allowance, totaled by cable type and 1000 ft box.',
    status: 'current',
  },
  {
    title: 'Portable project files',
    body: 'One .camplan file per site with the floor plan embedded, so the whole project travels with the job.',
    status: 'current',
  },
  {
    title: 'Switch & patch-panel documentation',
    body: 'Port-by-port records for switches and patch panels, linked to the cameras they serve.',
    status: 'planned',
  },
  {
    title: 'Site photos & annotations',
    body: 'Survey photos pinned to the plan, with notes for mounting points and obstructions.',
    status: 'planned',
  },
  {
    title: 'Multi-floor organization',
    body: 'Separate levels within one project, each with its own plan, cameras and runs.',
    status: 'planned',
  },
];

function StatusTag({ status }: { status: 'current' | 'planned' }) {
  return status === 'current' ? (
    <span className="status status--current">In current build</span>
  ) : (
    <span className="status status--planned">Planned</span>
  );
}

export function ProductDetail() {
  const pans = defaultPans();
  const cam = CAMERAS[0];
  const rows = cableSchedule();
  const totals = cableTotals();

  return (
    <section className="section product" id="product" aria-labelledby="product-title">
      <div className="container">
        <header className="section-head section-head--split reveal">
          <div>
            <p className="eyebrow">Product</p>
            <h2 id="product-title" className="h2">
              The details that make the job easier.
            </h2>
          </div>
          <p className="section-head__aside">
            Auvren is a desktop planning tool for installers: import a floor plan or satellite view, set the scale, place
            cameras and recorders, draw walls and cable runs, and export the package. The macOS app is in active development.
          </p>
        </header>

        {/* Composition 1: the workspace */}
        <figure className="app-window reveal">
          <div className="app-window__chrome">
            <span className="app-window__lights" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="app-window__title">Harbor Supply Co.camplan</span>
            <span className="app-window__seg" aria-hidden="true">
              <b>2D Plan</b>
              <span>3D Blueprint</span>
              <span>Split View</span>
            </span>
          </div>
          <div className="app-window__body">
            <div className="app-side">
              <p className="app-side__h">Cameras</p>
              <ul>
                {CAMERAS.map((c) => (
                  <li key={c.id} className={c.id === cam.id ? 'is-sel' : ''}>
                    <span className="app-side__dot" />
                    {c.name}
                    <small>{c.area}</small>
                  </li>
                ))}
              </ul>
              <p className="app-side__h">Recorders</p>
              <ul>
                <li>
                  <span className="app-side__dot app-side__dot--rec" />
                  {RECORDER.name}
                  <small>
                    {CAMERAS.length} of {RECORDER.channels} channels
                  </small>
                </li>
              </ul>
              <p className="app-side__h">Cable runs</p>
              <ul>
                {rows.map((r) => (
                  <li key={r.id}>
                    <span className="app-side__dot app-side__dot--cable" />
                    {r.id}
                    <small className="num">{fmt.m(r.totalM)}</small>
                  </li>
                ))}
              </ul>
            </div>
            <div className="app-canvas">
              <PlanSvg projection="top" pans={pans} selected={cam.id} showZone={false} showDims context />
            </div>
            <div className="app-inspector">
              <p className="app-inspector__h">{cam.name}</p>
              <dl>
                <div>
                  <dt>Preset</dt>
                  <dd>4mm Turret 4MP</dd>
                </div>
                <div>
                  <dt>Focal length</dt>
                  <dd className="num">{cam.focalMM} mm</dd>
                </div>
                <div>
                  <dt>Sensor</dt>
                  <dd className="num">{cam.sensorName}</dd>
                </div>
                <div>
                  <dt>Horizontal FOV</dt>
                  <dd className="num">{hfovDegrees(cam).toFixed(1)}°</dd>
                </div>
                <div>
                  <dt>Identification</dt>
                  <dd className="num">{fmt.m(identificationMeters(cam))}</dd>
                </div>
                <div>
                  <dt>Recognition</dt>
                  <dd className="num">{fmt.m(recognitionMeters(cam))}</dd>
                </div>
                <div>
                  <dt>Mount height</dt>
                  <dd className="num">{fmt.m(cam.mountHeight)}</dd>
                </div>
                <div>
                  <dt>IP address</dt>
                  <dd className="num">{cam.ip}</dd>
                </div>
                <div>
                  <dt>Recorder</dt>
                  <dd>
                    {RECORDER.name} · ch {cam.channel}
                  </dd>
                </div>
              </dl>
              <div className="app-inspector__bar">
                <span>Cable</span>
                <span className="num">
                  {fmt.m(rows[0].totalM)} · {fmt.ft(rows[0].totalFt)}
                </span>
              </div>
            </div>
          </div>
          <figcaption className="app-window__caption">
            <span className="status status--illustrative">Illustrative interface</span>
            Recreated for this page from the macOS app in development, using the sample site. Not a screenshot of released
            software.
          </figcaption>
        </figure>

        {/* Composition 2: the documentation layer */}
        <div className="detail-split">
          <figure className="ports-visual reveal">
            <div className="ports-visual__device">
              <span className="ports-visual__label">
                {RECORDER.name} · PoE ports
              </span>
              <div className="ports-visual__ports">
                {Array.from({ length: RECORDER.channels }, (_, i) => {
                  const c = CAMERAS.find((x) => x.poePort === i + 1);
                  return (
                    <span key={i} className={c ? 'is-used' : ''}>
                      <b>{i + 1}</b>
                      <small>{c ? c.name : '—'}</small>
                    </span>
                  );
                })}
              </div>
            </div>
            <ul className="ports-visual__runs">
              {CAMERAS.map((c, i) => (
                <li key={c.id}>
                  <span className="num">P{c.poePort}</span>
                  <span className="ports-visual__line" aria-hidden="true" />
                  <span>{rows[i].id}</span>
                  <span className="ports-visual__line" aria-hidden="true" />
                  <span>{c.name}</span>
                  <span className="num muted">{fmt.ft(rows[i].totalFt)}</span>
                </li>
              ))}
            </ul>
            <div className="ports-visual__foot">
              <span>Cat6 total</span>
              <span className="num">
                {fmt.m(totals.meters)} · {fmt.ft(totals.feet)} · {totals.boxes} box
              </span>
            </div>
            <figcaption>
              <span className="status status--planned">Planned · concept</span> Port documentation as we intend to present it.
              Today the app records each camera&apos;s recorder and channel.
            </figcaption>
          </figure>

          <ul className="feature-list">
            {FEATURES.map((f) => (
              <li key={f.title} className="feature-list__item reveal">
                <div className="feature-list__head">
                  <h3>{f.title}</h3>
                  <StatusTag status={f.status} />
                </div>
                <p>{f.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
