// The multi-page site report (Export/SiteReport.swift), as static HTML for printing.
// React escapes every project string, and nothing here reads device logins.
import { renderToStaticMarkup } from 'react-dom/server'
import type { Point, Project } from '../../shared/model/types'
import { CABLE_TYPES } from '../../shared/model/types'
import { installationSchedule, lensDescription, type InstallationSchedule } from '../../shared/export/schedule'
import { formatNumber } from '../../shared/export/format'
import { formatLength } from '../../shared/model/units'
import { defaultFloorID, scopedToFloor } from '../../shared/model/floors'
import { planBounds, type Rect } from '../../shared/geometry/bounds'
import { DORI_LEVELS, FEET_PER_METER } from '../../shared/geometry/optics'
import { CABLE_STYLE, DORI_COLORS } from '../colors'
import { PlanOverlay } from '../components/PlanOverlay'
import type { FloorPlanImage } from '../floorplan'
import reportCSS from './report.css?inline'
import overlayCSS from '../overlay.css?inline'

export interface ReportOptions {
  title: string
  siteAddress: string
  preparedBy: string
  notes: string
  includeCoverage: boolean
  generatedAt: Date
}

const ROWS_PER_PAGE = 24
const DRAWING = { width: 718, height: 400 }

type Page =
  | { section: 'Site Layout' }
  | { section: 'Recorder Schedule'; rows: InstallationSchedule['recorders'] }
  | { section: 'Camera & Network Schedule'; rows: InstallationSchedule['cameras'] }
  | { section: 'Office Device Schedule'; rows: InstallationSchedule['devices'] }
  | { section: 'Cable Bill of Materials'; rows: InstallationSchedule['cables']; totals: boolean }

/** Splits rows into page-sized slices; an empty table still gets one page. */
function chunks<T>(rows: T[]): T[][] {
  if (!rows.length) return [[]]
  return Array.from({ length: Math.ceil(rows.length / ROWS_PER_PAGE) }, (_, i) => rows.slice(i * ROWS_PER_PAGE, (i + 1) * ROWS_PER_PAGE))
}

export function reportPages(schedule: InstallationSchedule): Page[] {
  const pages: Page[] = [{ section: 'Site Layout' }]
  for (const rows of chunks(schedule.recorders)) pages.push({ section: 'Recorder Schedule', rows })
  for (const rows of chunks(schedule.cameras)) pages.push({ section: 'Camera & Network Schedule', rows })
  // Only projects with office devices get this section.
  if (schedule.devices.length) for (const rows of chunks(schedule.devices)) pages.push({ section: 'Office Device Schedule', rows })
  const cables = chunks(schedule.cables)
  cables.forEach((rows, i) => {
    const last = i === cables.length - 1
    // Totals share the last page when there's room for them.
    const fits = rows.length + schedule.cableTotals.length + 4 <= ROWS_PER_PAGE
    pages.push({ section: 'Cable Bill of Materials', rows, totals: last && fits })
    if (last && !fits) pages.push({ section: 'Cable Bill of Materials', rows: [], totals: true })
  })
  return pages
}

type Column = [title: string, width: number, right?: boolean]

function Table({ columns, rows, over = new Set<number>(), empty }: { columns: Column[]; rows: string[][]; over?: Set<number>; empty: string }) {
  const total = columns.reduce((sum, [, width]) => sum + width + 6, 0)
  return (
    <table style={{ width: `${total}pt` }}>
      <colgroup>{columns.map(([title, width]) => <col key={title} style={{ width: `${width + 6}pt` }} />)}</colgroup>
      <thead><tr>{columns.map(([title, , right]) => <th key={title} className={right ? 'right' : undefined}>{title}</th>)}</tr></thead>
      <tbody>
        {!rows.length && <tr><td className="empty-row" colSpan={columns.length}>{empty}</td></tr>}
        {rows.map((row, i) => (
          <tr key={i} className={over.has(i) ? 'over' : undefined}>
            {row.map((value, j) => <td key={j} className={columns[j][2] ? 'right' : undefined}>{value}</td>)}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

const dash = (value: string | undefined) => value || '—'
const one = (value: number, locale?: string) => formatNumber(value, 1, 1, locale)
const whole = (value: number, locale?: string) => formatNumber(value, 0, 0, locale)

function Content({ page, schedule, locale }: { page: Page; schedule: InstallationSchedule; locale?: string }) {
  if (page.section === 'Recorder Schedule') {
    return (
      <Table empty="No recorders placed."
        columns={[['Recorder', 120], ['Type', 34], ['Model', 90], ['IP Address', 80], ['Serial Number', 100], ['Storage', 48, true],
          ['Used', 36, true], ['Available', 48, true], ['Cable', 100, true]]}
        rows={page.rows.map((r) => [r.name, r.type, dash(r.model), dash(r.ipAddress), dash(r.serialNumber),
          `${formatNumber(r.storageTB, 0, 6, locale)} TB`, `${r.channelsUsed}/${r.channelsTotal}`,
          r.channelsUsed > r.channelsTotal ? `OVER by ${r.channelsUsed - r.channelsTotal}` : String(Math.max(0, r.channelsTotal - r.channelsUsed)),
          formatLength(r.cableMeters, 1, locale)])}
        over={new Set(page.rows.flatMap((r, i) => (r.channelsUsed > r.channelsTotal ? [i] : [])))} />
    )
  }
  if (page.section === 'Camera & Network Schedule') {
    return (
      <>
        <Table empty="No cameras placed."
          columns={[['Recorder', 70], ['Ch #', 26, true], ['Camera', 84], ['Coverage Area', 88], ['IP Address', 72], ['Serial Number', 78],
            ['Lens / Resolution', 104], ['Mount', 38, true], ['HFOV', 36, true], ['Max ID Distance', 64, true]]}
          rows={page.rows.map((r) => [dash(r.recorderName), r.channel === undefined ? '—' : String(r.channel), r.name, dash(r.coverageArea),
            dash(r.ipAddress), dash(r.serialNumber), `${lensDescription(r, locale)} · ${r.resolution}`,
            formatLength(r.mountHeightMeters, 1, locale), `${whole(r.horizontalFOVDegrees, locale)}°`,
            formatLength(r.maxIdentificationMeters, 1, locale)])} />
        <p className="note">Max ID distance: farthest range with ≥ 250 px/m (IEC EN 62676-4 identification) for the lens and sensor.</p>
      </>
    )
  }
  if (page.section === 'Office Device Schedule') {
    return (
      <Table empty="No office devices placed."
        columns={[['Type', 84], ['Device', 84], ['Location', 84], ['IP Address', 70], ['MAC Address', 84], ['Serial Number', 70],
          ['Jack', 36], ['Wired To', 64], ['Cable', 50, true]]}
        rows={page.rows.map((r) => [r.type, r.name, dash([r.location, r.floor].filter(Boolean).join(' · ')), dash(r.ipAddress),
          dash(r.macAddress), dash(r.serialNumber), dash(r.jack), dash(r.recorderName),
          r.cableMeters === undefined ? '—' : formatLength(r.cableMeters, 0, locale)])} />
    )
  }
  if (page.section !== 'Cable Bill of Materials') return null
  const totals = schedule.cableTotals.map((t) => [t.type, String(t.runCount), one(t.totalMeters, locale), whole(t.totalFeet, locale), String(t.boxes)])
  if (totals.length > 1) {
    totals.push(['All types', String(schedule.cables.length), one(schedule.totalCableMeters, locale),
      whole(schedule.totalCableMeters * FEET_PER_METER, locale), ''])
  }
  return (
    <>
      {(page.rows.length > 0 || !page.totals) && (
        <Table empty="No cable runs routed."
          columns={[['#', 24, true], ['From', 130], ['To', 130], ['Type', 70], ['Routed', 70, true], ['Slack', 44, true],
            ['Total (m)', 70, true], ['Total (ft)', 70, true]]}
          rows={page.rows.map((r) => [String(r.number), r.from, r.to, r.type, formatLength(r.routedMeters, 1, locale),
            `${formatNumber(r.slackPercent, 0, 6, locale)}%`, one(r.totalMeters, locale), whole(r.totalMeters * FEET_PER_METER, locale)])} />
      )}
      {page.totals && (
        <>
          <h3>Totals by Cable Type</h3>
          <Table empty="No cable runs routed." rows={totals}
            columns={[['Cable Type', 120], ['Runs', 50, true], ['Total (m)', 90, true], ['Total (ft)', 90, true], ['1000 ft Boxes', 90, true]]} />
          <p className="note">Lengths include each run’s service-loop slack and vertical rise.</p>
        </>
      )}
    </>
  )
}

/** The default floor fitted to the page, with the other floors' walls faint, as on the Mac. */
/** A satellite picture covering `rect`, in plan meters. */
export interface Imagery { url: string; rect: Rect; attribution: string }

function frame(project: Project, underlay?: Rect) {
  const bounds = planBounds(project, underlay, 2)
  const { width, height } = DRAWING
  const scale = Math.min(width / bounds.width, height / bounds.height)
  const origin: Point = [(width - bounds.width * scale) / 2 - bounds.x * scale, (height - bounds.height * scale) / 2 - bounds.y * scale]
  const toView = (p: Point): Point => [origin[0] + p[0] * scale, origin[1] + p[1] * scale]
  return { scale, origin, toView }
}

/** The plan area, in meters, that the site layout of a satellite project shows. */
export function mapDrawingArea(project: Project): { rect: Rect; size: { width: number; height: number } } {
  const { scale, origin } = frame(project)
  const rect = { x: -origin[0] / scale, y: -origin[1] / scale, width: DRAWING.width / scale, height: DRAWING.height / scale }
  return { rect, size: DRAWING }
}

function Drawing({ project, image, imagery, includeCoverage }: {
  project: Project; image: FloorPlanImage | null; imagery?: Imagery; includeCoverage: boolean
}) {
  const underlay: Rect | undefined = image && project.canvasMode === 'floorPlan' && project.pixelsPerMeter > 0
    ? { x: 0, y: 0, width: image.width / project.pixelsPerMeter, height: image.height / project.pixelsPerMeter }
    : undefined
  const { width, height } = DRAWING
  const { scale, toView } = frame(project, underlay)
  const floor = defaultFloorID(project)

  // A round length near 100 points for the scale bar.
  const target = 100 / scale
  const base = 10 ** Math.floor(Math.log10(target))
  const meters = [1, 2, 5, 10].map((s) => s * base).reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a))
  const bar = meters * scale

  return (
    <svg className="drawing" width={`${width}pt`} height={`${height}pt`} viewBox={`0 0 ${width} ${height}`}>
      <rect width={width} height={height} fill="#f7f7f7" />
      {underlay && image && (
        <image href={image.url} x={toView([0, 0])[0]} y={toView([0, 0])[1]} width={underlay.width * scale}
          height={underlay.height * scale} preserveAspectRatio="none" />
      )}
      {imagery && (
        <image href={imagery.url} x={toView([imagery.rect.x, imagery.rect.y])[0]} y={toView([imagery.rect.x, imagery.rect.y])[1]}
          width={imagery.rect.width * scale} height={imagery.rect.height * scale} preserveAspectRatio="none" />
      )}
      <PlanOverlay plan={scopedToFloor(project, floor)} project={project} toView={toView} size={DRAWING}
        showCoverage={includeCoverage} showCallouts showBadges
        otherWalls={project.walls.filter((w) => (w.floorID ?? floor) !== floor)} />
      <g transform={`translate(8 ${height - 28})`}>
        <rect width={Math.max(bar + 8, 70)} height={22} fill="white" opacity={0.85} />
        <rect x={4} y={4} width={bar / 2} height={4} fill="black" />
        <rect x={4 + bar / 2} y={4} width={bar / 2} height={4} fill="white" />
        <rect x={4} y={4} width={bar} height={4} fill="none" stroke="black" strokeWidth={0.5} />
        <text x={4} y={18} fontSize={7} fontWeight={600}>
          {formatNumber(meters, 0, 3)} m ({formatNumber(meters * FEET_PER_METER, 0, 0)} ft)
        </text>
      </g>
      {imagery && (
        <text x={width - 4} y={height - 4} textAnchor="end" fontSize={6} fill="white" stroke="black" strokeWidth={2} paintOrder="stroke">
          {imagery.attribution}
        </text>
      )}
    </svg>
  )
}

export function reportHTML(
  project: Project, options: ReportOptions, image: FloorPlanImage | null, locale?: string, imagery?: Imagery,
): string {
  const schedule = installationSchedule(project)
  const pages = reportPages(schedule)
  const generated = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(options.generatedAt)
  const summary = (label: string, value: string) => <div className="summary"><label>{label.toUpperCase()}</label><b>{value}</b></div>

  const body = renderToStaticMarkup(
    <>
      {pages.map((page, i) => (
        <section className="page" key={i}>
          <header><h1>{page.section}</h1><span>{options.title}</span></header>
          <main>
            {page.section === 'Site Layout' ? (
              <>
                <div className="info">
                  <div className="about">
                    <h2>{options.title}</h2>
                    {options.siteAddress && <div className="address">{options.siteAddress}</div>}
                    {options.notes && <div className="notes">{options.notes}</div>}
                  </div>
                  {summary('Cameras', String(schedule.cameras.length))}
                  {summary('Recorders', String(schedule.recorders.length))}
                  {!!schedule.devices.length && summary('Devices', String(schedule.devices.length))}
                  {summary('Cable', `${whole(schedule.totalCableMeters * FEET_PER_METER, locale)} ft`)}
                  {summary('Basis', project.canvasMode === 'map' ? 'Satellite' : 'Floor plan')}
                </div>
                <Drawing project={project} image={image} imagery={imagery} includeCoverage={options.includeCoverage} />
                <div className="keys">
                  {options.includeCoverage && [...DORI_LEVELS].reverse().map((level) => (
                    <span key={level}><i style={{ background: DORI_COLORS[level] }} />{level}</span>
                  ))}
                  <div className="spacer" />
                  {CABLE_TYPES.map((type) => (
                    <span key={type}>
                      <svg width="16pt" height="8pt" viewBox="0 0 16 8">
                        <path d="M0 4H16" stroke={CABLE_STYLE[type].color} strokeWidth={2} strokeDasharray={CABLE_STYLE[type].dash} />
                      </svg>
                      {type}
                    </span>
                  ))}
                </div>
              </>
            ) : <Content page={page} schedule={schedule} locale={locale} />}
          </main>
          <footer>
            <span>{options.title} · Generated {generated}{options.preparedBy && ` · Prepared by ${options.preparedBy}`}</span>
            <span>Page {i + 1} of {pages.length}</span>
          </footer>
        </section>
      ))}
    </>,
  )
  const title = renderToStaticMarkup(<title>{`${options.title} – Site Report`}</title>)
  return `<!DOCTYPE html><html><head><meta charset="utf-8">${title}<style>${reportCSS}${overlayCSS}</style></head><body>${body}</body></html>`
}
