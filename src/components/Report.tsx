import {
  CAMERAS,
  RECORDER,
  SITE,
  cableSchedule,
  cableTotals,
  defaultPans,
  fmt,
  hfovDegrees,
  identificationMeters,
  recognitionMeters,
} from '../model/site';
import { LogoMark } from './Logo';
import { PlanSvg } from './PlanSvg';

export const REPORT_PAGES = [
  { id: 'cover', title: 'Cover & site overview' },
  { id: 'layout', title: 'Camera layout' },
  { id: 'equipment', title: 'Equipment schedule' },
  { id: 'cables', title: 'Cable summary' },
  { id: 'ports', title: 'Port documentation' },
] as const;

export type ReportPageId = (typeof REPORT_PAGES)[number]['id'];

const pans = defaultPans();

function PageFrame({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div className="rp">
      <header className="rp__head">
        <span className="rp__brand">
          <LogoMark size={14} /> Installation package
        </span>
        <span className="rp__sample">Sample report</span>
      </header>
      <div className="rp__titlebar">
        <span className="rp__num">{String(n).padStart(2, '0')}</span>
        <h3 className="rp__title">{title}</h3>
      </div>
      <div className="rp__body">{children}</div>
      <footer className="rp__foot">
        <span>Synthetic site data · Not for installation · {SITE.name}</span>
        <span>
          Page {n} of {REPORT_PAGES.length}
        </span>
      </footer>
    </div>
  );
}

export function ReportPage({ id }: { id: ReportPageId }) {
  const totals = cableTotals();
  const cables = cableSchedule();
  const n = REPORT_PAGES.findIndex((p) => p.id === id) + 1;
  const title = REPORT_PAGES[n - 1].title;

  switch (id) {
    case 'cover':
      return (
        <div className="rp rp--cover">
          <header className="rp__head">
            <span className="rp__brand">
              <LogoMark size={14} /> Installation package
            </span>
            <span className="rp__sample">Sample report</span>
          </header>
          <div className="rp-cover">
            <p className="rp-cover__kicker">CCTV installation package</p>
            <h3 className="rp-cover__title">Harbor Supply Co.</h3>
            <p className="rp-cover__sub">Retail &amp; warehouse · synthetic sample site</p>
            <div className="rp-cover__plan">
              <PlanSvg projection="iso" pans={pans} selected={null} paper showLabels={false} context={false} />
            </div>
            <dl className="rp-cover__meta">
              <div>
                <dt>Site address</dt>
                <dd>{SITE.address}</dd>
              </div>
              <div>
                <dt>Prepared by</dt>
                <dd>Auvren sample data</dd>
              </div>
              <div>
                <dt>Status</dt>
                <dd>Sample, not a real project</dd>
              </div>
            </dl>
            <dl className="rp-stats">
              <div>
                <dt>Cameras</dt>
                <dd>{CAMERAS.length}</dd>
              </div>
              <div>
                <dt>Recorder channels</dt>
                <dd>
                  {CAMERAS.length} / {RECORDER.channels}
                </dd>
              </div>
              <div>
                <dt>Cable runs</dt>
                <dd>{totals.runs}</dd>
              </div>
              <div>
                <dt>Total cable</dt>
                <dd>{fmt.ft(totals.feet)}</dd>
              </div>
            </dl>
          </div>
          <footer className="rp__foot">
            <span>Synthetic site data · Not for installation · {SITE.name}</span>
            <span>Page 1 of {REPORT_PAGES.length}</span>
          </footer>
        </div>
      );
    case 'layout':
      return (
        <PageFrame n={n} title={title}>
          <div className="rp-layout">
            <PlanSvg projection="top" pans={pans} paper showDims showZone selected={null} context />
          </div>
          <ul className="rp-legend">
            <li>
              <i className="lg lg--cov" /> Recognition coverage (125 px/m)
            </li>
            <li>
              <i className="lg lg--cable" /> Cable route to {RECORDER.name}
            </li>
            <li>
              <i className="lg lg--zone" /> Priority zone: main entry
            </li>
          </ul>
          <p className="rp-note">
            Coverage is clipped by full-height walls. Distances are horizontal and calculated from the sample lens, sensor and
            resolution. Verify on site before installation.
          </p>
        </PageFrame>
      );
    case 'equipment':
      return (
        <PageFrame n={n} title={title}>
          <h4 className="rp-h">Recorder</h4>
          <table className="rp-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Model</th>
                <th>IP address</th>
                <th className="num">Channels</th>
                <th className="num">Storage</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{RECORDER.name}</td>
                <td>{RECORDER.model}</td>
                <td className="mono">{RECORDER.ip}</td>
                <td className="num">
                  {CAMERAS.length} / {RECORDER.channels}
                </td>
                <td className="num">{RECORDER.storageTB} TB</td>
              </tr>
            </tbody>
          </table>
          <h4 className="rp-h">Cameras</h4>
          <table className="rp-table">
            <thead>
              <tr>
                <th>Camera</th>
                <th>Area</th>
                <th>Lens · sensor</th>
                <th className="num">H-FOV</th>
                <th className="num">Recog.</th>
                <th className="num">Ident.</th>
                <th className="num">Height</th>
                <th className="num">Dir.</th>
              </tr>
            </thead>
            <tbody>
              {CAMERAS.map((c) => (
                <tr key={c.id}>
                  <td>
                    <strong>{c.name}</strong>
                  </td>
                  <td>{c.area}</td>
                  <td>
                    {c.focalMM} mm · {c.sensorName} · {c.resolutionName}
                  </td>
                  <td className="num">{hfovDegrees(c).toFixed(1)}°</td>
                  <td className="num">{fmt.m(recognitionMeters(c))}</td>
                  <td className="num">{fmt.m(identificationMeters(c))}</td>
                  <td className="num">{fmt.m(c.mountHeight)}</td>
                  <td className="num">{fmt.deg(((pans[c.id] % 360) + 360) % 360)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <h4 className="rp-h">Models</h4>
          <table className="rp-table rp-table--compact">
            <tbody>
              {CAMERAS.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{c.model}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="rp-note">
            Recog. / Ident.: farthest horizontal distance with at least 125 / 250 px/m (IEC EN 62676-4) for the sample lens and
            sensor. Model names are generic presets, not product recommendations.
          </p>
        </PageFrame>
      );
    case 'cables':
      return (
        <PageFrame n={n} title={title}>
          <table className="rp-table">
            <thead>
              <tr>
                <th>Run</th>
                <th>From</th>
                <th>To</th>
                <th>Type</th>
                <th className="num">Routed</th>
                <th className="num">Slack</th>
                <th className="num">Total</th>
                <th className="num">Total (ft)</th>
              </tr>
            </thead>
            <tbody>
              {cables.map((r) => (
                <tr key={r.id}>
                  <td>
                    <strong>{r.id}</strong>
                  </td>
                  <td>{r.from}</td>
                  <td>{r.to}</td>
                  <td>{r.type}</td>
                  <td className="num">{fmt.m(r.routedM)}</td>
                  <td className="num">{SITE.slackPercent}%</td>
                  <td className="num">{fmt.m(r.totalM)}</td>
                  <td className="num">{fmt.ft(r.totalFt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="rp-totals">
            <div>
              <span>Cat6 total</span>
              <strong className="num">
                {fmt.m(totals.meters)} · {fmt.ft(totals.feet)}
              </strong>
            </div>
            <div>
              <span>1000 ft boxes</span>
              <strong className="num">{totals.boxes}</strong>
            </div>
            <div>
              <span>Runs</span>
              <strong className="num">{totals.runs}</strong>
            </div>
          </div>
          <div className="rp-routes">
            <PlanSvg projection="top" pans={pans} paper showCoverage={false} showLabels selected={null} context={false} />
          </div>
          <p className="rp-note">
            Lengths include each run&apos;s vertical rise and a {SITE.slackPercent}% service-loop allowance. Routes follow the
            ceiling plenum and are illustrative.
          </p>
        </PageFrame>
      );
    case 'ports':
      return (
        <PageFrame n={n} title={title}>
          <p className="rp-lede">
            {RECORDER.name} · {RECORDER.model} · <span className="mono">{RECORDER.ip}</span>
          </p>
          <div className="rp-ports" aria-label="Recorder PoE ports">
            {Array.from({ length: RECORDER.channels }, (_, i) => {
              const cam = CAMERAS.find((c) => c.poePort === i + 1);
              return (
                <div key={i} className={`rp-port ${cam ? 'is-used' : ''}`}>
                  <span className="rp-port__n">{i + 1}</span>
                  <span className="rp-port__cam">{cam ? cam.name : 'Spare'}</span>
                </div>
              );
            })}
          </div>
          <table className="rp-table">
            <thead>
              <tr>
                <th className="num">Port</th>
                <th className="num">Channel</th>
                <th>Camera</th>
                <th>IP address</th>
                <th>Cable</th>
                <th>Area</th>
              </tr>
            </thead>
            <tbody>
              {CAMERAS.map((c, i) => (
                <tr key={c.id}>
                  <td className="num">{c.poePort}</td>
                  <td className="num">{c.channel}</td>
                  <td>
                    <strong>{c.name}</strong>
                  </td>
                  <td className="mono">{c.ip}</td>
                  <td>{cables[i].id}</td>
                  <td>{c.area}</td>
                </tr>
              ))}
              {Array.from({ length: RECORDER.channels - CAMERAS.length }, (_, i) => (
                <tr key={`s${i}`} className="is-spare">
                  <td className="num">{CAMERAS.length + i + 1}</td>
                  <td className="num">{CAMERAS.length + i + 1}</td>
                  <td colSpan={4}>Spare</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="rp-note">
            Sample addresses on a private subnet. Credentials are never included in an installation package. Port and switch
            documentation is shown in its planned report format.
          </p>
        </PageFrame>
      );
  }
}
