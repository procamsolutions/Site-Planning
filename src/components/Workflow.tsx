import { useEffect, useRef, useState } from 'react';
import { CAMERAS, RECORDER, cableSchedule, cableTotals, defaultPans, fmt, hfovDegrees } from '../model/site';
import { PlanSvg } from './PlanSvg';

const CHAPTERS = [
  {
    n: '01',
    kicker: 'Plan the coverage',
    title: 'Plan the coverage',
    body: 'Place cameras, compare viewing angles, and document the areas that matter.',
    points: ['Lens, sensor and resolution drive each field of view', 'Walls clip coverage the way they do on site', 'Mark priority zones and check them'],
  },
  {
    n: '02',
    kicker: 'Map the installation',
    title: 'Map the installation',
    body: 'Connect cameras to recorders, route cables, and organize equipment details.',
    points: ['Route each run back to its recorder', 'Lengths include vertical rise and slack', 'Channels and capacity stay in view'],
  },
  {
    n: '03',
    kicker: 'Deliver the documentation',
    title: 'Deliver the documentation',
    body: 'Export a site report, camera schedule, and installation records your team can actually use.',
    points: ['PDF site report with the layout', 'CSV camera schedule for spreadsheets', 'One portable project file per site'],
  },
];

function Visual({ step }: { step: number }) {
  const pans = defaultPans();
  const totals = cableTotals();
  const rows = cableSchedule();
  return (
    <div className="wf-visual" data-step={step}>
      <div className="wf-visual__frame">
        <div className="wf-visual__plan">
          <PlanSvg
            projection="iso"
            pans={pans}
            selected={step === 0 ? 'CAM-01' : null}
            showCoverage
            showCables={step >= 1}
            cableProgress={step >= 1 ? 1 : 0}
            showZone={step === 0}
            showLabels
            className={`wf-plan wf-plan--${step}`}
          />
        </div>

        <div className="wf-card wf-card--coverage" aria-hidden={step !== 0}>
          <span className="wf-card__kicker">Coverage check · sample</span>
          <ul>
            {CAMERAS.map((c) => (
              <li key={c.id}>
                <span>{c.name}</span>
                <span className="num">{hfovDegrees(c).toFixed(0)}° FOV</span>
              </li>
            ))}
          </ul>
          <p className="wf-card__ok">
            <span className="ok-dot" aria-hidden="true" /> Entry zone covered
          </p>
        </div>

        <div className="wf-card wf-card--cables" aria-hidden={step !== 1}>
          <span className="wf-card__kicker">
            Cable runs · {RECORDER.name} · {CAMERAS.length}/{RECORDER.channels} ch
          </span>
          <ul>
            {rows.map((r) => (
              <li key={r.id}>
                <span>
                  {r.id} → {r.to}
                </span>
                <span className="num">{fmt.ft(r.totalFt)}</span>
              </li>
            ))}
          </ul>
          <p className="wf-card__total">
            <span>Total Cat6</span>
            <span className="num">{fmt.ft(totals.feet)}</span>
          </p>
        </div>

        <div className="wf-docs" aria-hidden={step !== 2}>
          {['Site report.pdf', 'Camera schedule.csv', 'Harbor Supply.camplan'].map((name, i) => (
            <div key={name} className="wf-doc" style={{ ['--i' as string]: i }}>
              <span className={`wf-doc__icon wf-doc__icon--${['pdf', 'csv', 'proj'][i]}`} aria-hidden="true">
                {['PDF', 'CSV', 'FILE'][i]}
              </span>
              <span className="wf-doc__name">{name}</span>
              <span className="wf-doc__meta">{['5 pages · layout, schedules, cables', '3 cameras · IP · channel', 'Floor plan embedded'][i]}</span>
            </div>
          ))}
        </div>
      </div>
      <p className="wf-visual__caption">Illustrative · same sample site at each step</p>
    </div>
  );
}

export function Workflow() {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLElement | null)[]>([]);

  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.index));
        }
      },
      { rootMargin: '-45% 0px -45% 0px' },
    );
    refs.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <section className="section workflow" id="workflow" aria-labelledby="workflow-title">
      <div className="container">
        <header className="section-head reveal">
          <p className="eyebrow">From survey to handover</p>
          <h2 id="workflow-title" className="h2">
            One site. A clear plan.
          </h2>
        </header>
        <div className="workflow__grid">
          <div className="workflow__sticky">
            <Visual step={active} />
          </div>
          <ol className="workflow__chapters">
            {CHAPTERS.map((c, i) => (
              <li
                key={c.n}
                ref={(el) => {
                  refs.current[i] = el;
                }}
                data-index={i}
                className="chapter"
                data-active={active === i}
              >
                <span className="chapter__n num">{c.n}</span>
                <h3 className="chapter__title">{c.title}</h3>
                <p className="chapter__body">{c.body}</p>
                <ul className="chapter__points">
                  {c.points.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
                <div className="chapter__visual-mobile">
                  <Visual step={i} />
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
