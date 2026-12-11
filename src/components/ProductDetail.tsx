import { CAMERAS, RECORDER, cableSchedule, cableTotals, fmt } from '../model/site';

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
    status: 'current',
  },
  {
    title: 'Site photos & annotations',
    body: 'Survey photos pinned to the plan, with notes for mounting points and obstructions.',
    status: 'current',
  },
  {
    title: 'Multi-floor organization',
    body: 'Separate levels within one project, each with its own plan, cameras and runs.',
    status: 'current',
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

        {/* Composition 1: the workspace, as a real capture of the macOS app. */}
        <figure className="app-shot reveal">
          <img
            src="/images/app-macos-1400.png"
            srcSet="/images/app-macos-1400.png 1400w, /images/app-macos-2800.png 2800w"
            sizes="(min-width: 1240px) 1160px, 100vw"
            width={1400}
            height={900}
            loading="lazy"
            decoding="async"
            alt="The Auvren macOS app in its 3D view: the three-story Harbor Supply sample building with cable runs from the NVR-01 recorder to labelled cameras, and the floor, recorder and camera lists in the sidebar."
          />
          <figcaption className="app-window__caption">
            <span className="status status--current">macOS app</span>
            Screenshot of the macOS app (development build): the sample site in the 3D view.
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
              <span className="status status--current">In current build</span> Each recorder port documented with its cable
              run and camera.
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
