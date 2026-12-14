import { useMemo } from 'react';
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
  type Vec2,
} from '../model/site';

export interface PlanSvgProps {
  projection?: 'top' | 'iso';
  pans: Record<string, number>;
  selected?: string | null;
  showCoverage?: boolean;
  showCables?: boolean;
  showZone?: boolean;
  showLabels?: boolean;
  showDims?: boolean;
  /** 0–1 wall height (iso only). */
  rise?: number;
  /** 0–1 draw progress for cable routes. */
  cableProgress?: number;
  /** Visual intensity for the site context (grid, property line). */
  context?: boolean;
  className?: string;
  title?: string;
  /** Use light "paper" colors (for the printed report). */
  paper?: boolean;
  onSelectCamera?: (id: string) => void;
}

const RAD = Math.PI / 180;
const ISO = { az: 24, el: 41 };
const CABLE_Y = SITE.wallHeight + 0.18;

function makeProjector(projection: 'top' | 'iso') {
  if (projection === 'top') return (x: number, y: number) => ({ sx: x, sy: y, depth: 0 });
  const az = ISO.az * RAD;
  const el = ISO.el * RAD;
  const d = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
  const r = [Math.cos(az), 0, -Math.sin(az)];
  // up = d × r
  const u = [d[1] * r[2] - d[2] * r[1], d[2] * r[0] - d[0] * r[2], d[0] * r[1] - d[1] * r[0]];
  return (x: number, y: number, h = 0) => {
    const P = [x, h, y];
    return {
      sx: P[0] * r[0] + P[1] * r[1] + P[2] * r[2],
      sy: -(P[0] * u[0] + P[1] * u[1] + P[2] * u[2]),
      depth: P[0] * d[0] + P[1] * d[1] + P[2] * d[2],
    };
  };
}

function wallRect(a: Vec2, b: Vec2, thick: number): Vec2[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ex = (dx / len) * (thick / 2);
  const ey = (dy / len) * (thick / 2);
  const nx = (-dy / len) * (thick / 2);
  const ny = (dx / len) * (thick / 2);
  return [
    { x: a.x - ex + nx, y: a.y - ey + ny },
    { x: b.x + ex + nx, y: b.y + ey + ny },
    { x: b.x + ex - nx, y: b.y + ey - ny },
    { x: a.x - ex - nx, y: a.y - ey - ny },
  ];
}

export function PlanSvg({
  projection = 'iso',
  pans,
  selected = null,
  showCoverage = true,
  showCables = true,
  showZone = false,
  showLabels = true,
  showDims = false,
  rise = 1,
  cableProgress = 1,
  context = true,
  className,
  title,
  paper = false,
  onSelectCamera,
}: PlanSvgProps) {
  const P = useMemo(() => makeProjector(projection), [projection]);
  const pt = (x: number, y: number, h = 0) => {
    const p = P(x, y, h);
    return `${p.sx.toFixed(3)},${p.sy.toFixed(3)}`;
  };
  const poly = (pts: Vec2[], h = 0) => pts.map((p) => pt(p.x, p.y, h)).join(' ');

  const viewBox = useMemo(() => {
    const { minX, minY, maxX, maxY } = SITE.bounds;
    if (projection === 'top') return `${minX + 1} ${minY + 1} ${maxX - minX - 2} ${maxY - minY - 2}`;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const x of [-2.5, 34.5])
      for (const y of [-2.5, 25.5])
        for (const h of [0, SITE.wallHeight + 0.6]) {
          const p = P(x, y, h);
          x0 = Math.min(x0, p.sx);
          x1 = Math.max(x1, p.sx);
          y0 = Math.min(y0, p.sy);
          y1 = Math.max(y1, p.sy);
        }
    return `${(x0 - 0.5).toFixed(2)} ${(y0 - 0.5).toFixed(2)} ${(x1 - x0 + 1).toFixed(2)} ${(y1 - y0 + 1).toFixed(2)}`;
  }, [P, projection]);

  const c = paper
    ? {
        grid: '#ebeae8',
        gridMajor: '#dddad6',
        floor: '#f9f9f8',
        ext: '#312f2b',
        int: '#767069',
        wallTop: '#312f2b',
        wallSide: '#dedbd7',
        wallSide2: '#cdc9c4',
        cov: '#e7703d',
        sel: '#d6660a',
        cable: '#ec662d',
        label: '#312f2b',
        sub: '#767069',
        site: '#c9c6c1',
      }
    : {
        grid: '#1c1d21',
        gridMajor: '#2d2f35',
        floor: '#141518',
        ext: '#efdcc4',
        int: '#9a8f80',
        wallTop: '#f3eee8',
        wallSide: '#24262b',
        wallSide2: '#2e3036',
        cov: '#ff6a2b',
        sel: '#ffb547',
        cable: '#d88a4f',
        label: '#edeae5',
        sub: '#9e9890',
        site: '#3c3e44',
      };

  const b = SITE.building;
  const h = SITE.wallHeight * rise;

  // Walls sorted back-to-front for the iso view.
  const walls = useMemo(() => {
    return WALLS.map((w) => {
      const r = wallRect(w.a, w.b, w.exterior ? 0.3 : 0.16);
      const cx = (w.a.x + w.b.x) / 2;
      const cy = (w.a.y + w.b.y) / 2;
      return { w, r, depth: P(cx, cy, 0).depth };
    }).sort((a, z) => a.depth - z.depth);
  }, [P]);

  const covPolys = useMemo(
    () => CAMERAS.map((cam) => ({ cam, pts: coveragePolygon(cam, pans[cam.id] ?? cam.pan, 1, 48) })),
    [pans],
  );
  const zoneCov = entryZoneCoverage(pans);
  const zoneOk = zoneCov >= 0.999;

  const routes = CAMERAS.map((cam) => {
    const pts: { x: number; y: number; h: number }[] = [{ ...cam.route[0], h: 1.9 }];
    for (const p of cam.route) pts.push({ ...p, h: CABLE_Y });
    const last = cam.route[cam.route.length - 1];
    pts.push({ ...last, h: cam.mountHeight });
    return { cam, d: pts.map((p, i) => `${i ? 'L' : 'M'}${pt(p.x, p.y, projection === 'iso' ? p.h * rise : 0)}`).join(' ') };
  });

  const sw = projection === 'top' ? 0.09 : 0.08;

  return (
    <svg
      className={className}
      viewBox={viewBox}
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      preserveAspectRatio="xMidYMid meet"
    >
      {context && (
        <g opacity={0.9}>
          {Array.from({ length: 40 }, (_, i) => i - 3).map((x) => (
            <line
              key={`gx${x}`}
              {...(() => {
                const a = P(x, -3);
                const z = P(x, 26);
                return { x1: a.sx, y1: a.sy, x2: z.sx, y2: z.sy };
              })()}
              stroke={x % 5 === 0 ? c.gridMajor : c.grid}
              strokeWidth={0.05}
            />
          ))}
          {Array.from({ length: 30 }, (_, i) => i - 3).map((y) => (
            <line
              key={`gy${y}`}
              {...(() => {
                const a = P(-3, y);
                const z = P(36, y);
                return { x1: a.sx, y1: a.sy, x2: z.sx, y2: z.sy };
              })()}
              stroke={y % 5 === 0 ? c.gridMajor : c.grid}
              strokeWidth={0.05}
            />
          ))}
          <polygon
            points={poly([
              { x: -2.5, y: -2.5 },
              { x: 35, y: -2.5 },
              { x: 35, y: 25.5 },
              { x: -2.5, y: 25.5 },
            ])}
            fill="none"
            stroke={c.site}
            strokeWidth={0.07}
            strokeDasharray="0.6 0.35"
          />
          {Array.from({ length: 9 }, (_, i) => i * 2.75).map((x) => (
            <line
              key={`p${x}`}
              {...(() => {
                const a = P(x, 20);
                const z = P(x, 25.5);
                return { x1: a.sx, y1: a.sy, x2: z.sx, y2: z.sy };
              })()}
              stroke={c.site}
              strokeWidth={0.06}
            />
          ))}
          <polygon
            points={poly([
              { x: 26, y: 3 },
              { x: 34, y: 3 },
              { x: 34, y: 11.4 },
              { x: 26, y: 11.4 },
            ])}
            fill="none"
            stroke={c.site}
            strokeWidth={0.06}
            strokeDasharray="0.5 0.3"
          />
        </g>
      )}

      <polygon
        points={poly([
          { x: b.x, y: b.y },
          { x: b.x + b.w, y: b.y },
          { x: b.x + b.w, y: b.y + b.h },
          { x: b.x, y: b.y + b.h },
        ])}
        fill={c.floor}
      />

      {showZone && (
        <polygon
          points={poly([
            { x: ENTRY_ZONE.x, y: ENTRY_ZONE.y },
            { x: ENTRY_ZONE.x + ENTRY_ZONE.w, y: ENTRY_ZONE.y },
            { x: ENTRY_ZONE.x + ENTRY_ZONE.w, y: ENTRY_ZONE.y + ENTRY_ZONE.h },
            { x: ENTRY_ZONE.x, y: ENTRY_ZONE.y + ENTRY_ZONE.h },
          ])}
          fill={zoneOk ? 'rgba(61,220,151,.12)' : 'rgba(242,182,74,.16)'}
          stroke={zoneOk ? '#3ddc97' : '#b48cff'}
          strokeWidth={0.07}
          strokeDasharray="0.35 0.2"
        />
      )}

      {showCoverage &&
        covPolys.map(({ cam, pts }) => {
          const isSel = cam.id === selected;
          return (
            <polygon
              key={cam.id}
              className="plan-cone"
              points={poly(pts)}
              fill={isSel ? c.sel : c.cov}
              fillOpacity={isSel ? 0.26 : paper ? 0.14 : 0.17}
              stroke={isSel ? c.sel : c.cov}
              strokeOpacity={isSel ? 0.95 : 0.6}
              strokeWidth={0.06}
            />
          );
        })}

      {/* Floor outlines (plan linework). */}
      {walls.map(({ w, r }, i) => (
        <polygon
          key={`o${i}`}
          points={poly(r)}
          fill={projection === 'top' ? (w.exterior ? c.ext : c.int) : 'none'}
          fillOpacity={projection === 'top' ? (paper ? 0.9 : 0.35) : 0}
          stroke={w.exterior ? c.ext : c.int}
          strokeWidth={sw * 0.6}
          opacity={projection === 'iso' ? 0.5 : 1}
        />
      ))}

      {/* Raised walls (iso). */}
      {projection === 'iso' &&
        rise > 0.01 &&
        walls.map(({ r }, i) => {
          const faces = [0, 1, 2, 3].map((k) => {
            const a = r[k];
            const z = r[(k + 1) % 4];
            const depth = P((a.x + z.x) / 2, (a.y + z.y) / 2, 0).depth;
            return { a, z, depth, k };
          });
          faces.sort((f1, f2) => f1.depth - f2.depth);
          return (
            <g key={`w${i}`}>
              {faces.map((f) => (
                <polygon
                  key={f.k}
                  points={[pt(f.a.x, f.a.y), pt(f.z.x, f.z.y), pt(f.z.x, f.z.y, h), pt(f.a.x, f.a.y, h)].join(' ')}
                  fill={f.k % 2 ? c.wallSide2 : c.wallSide}
                  stroke={paper ? '#a49f98' : '#7d7365'}
                  strokeOpacity={0.45}
                  strokeWidth={0.03}
                />
              ))}
              <polygon points={poly(r, h)} fill={c.wallTop} />
            </g>
          );
        })}

      {showCables &&
        routes.map(({ cam, d }) => (
          <path
            key={cam.id}
            className="plan-cable"
            d={d}
            fill="none"
            stroke={cam.id === selected ? c.sel : c.cable}
            strokeWidth={0.1}
            strokeLinejoin="round"
            pathLength={1}
            strokeDasharray="1 1"
            strokeDashoffset={1 - cableProgress}
          />
        ))}

      {/* Recorder */}
      {(() => {
        const rp = RECORDER.position;
        const hh = projection === 'iso' ? 1.9 * rise : 0;
        return (
          <g>
            <polygon
              points={poly(
                [
                  { x: rp.x - 0.4, y: rp.y - 0.35 },
                  { x: rp.x + 0.4, y: rp.y - 0.35 },
                  { x: rp.x + 0.4, y: rp.y + 0.35 },
                  { x: rp.x - 0.4, y: rp.y + 0.35 },
                ],
                hh,
              )}
              fill={paper ? '#312f2b' : '#201f1c'}
              stroke={c.sel}
              strokeWidth={0.06}
            />
            {showLabels && (
              <text
                className="plan-label"
                {...(() => {
                  const p = P(rp.x, rp.y, hh + 0.4);
                  return { x: p.sx, y: p.sy - 0.6 };
                })()}
                fill={c.label}
                fontSize={0.85}
                textAnchor="middle"
              >
                {RECORDER.name}
              </text>
            )}
          </g>
        );
      })()}

      {/* Cameras */}
      {CAMERAS.map((cam) => {
        const pan = pans[cam.id] ?? cam.pan;
        const hh = projection === 'iso' ? cam.mountHeight * rise : 0;
        const o = P(cam.position.x, cam.position.y, hh);
        const tip = P(cam.position.x + Math.cos(pan * RAD) * 1.3, cam.position.y + Math.sin(pan * RAD) * 1.3, hh);
        const isSel = cam.id === selected;
        const Tag = onSelectCamera ? 'a' : 'g';
        return (
          <Tag
            key={cam.id}
            {...(onSelectCamera
              ? {
                  role: 'button',
                  tabIndex: -1,
                  onClick: () => onSelectCamera(cam.id),
                  style: { cursor: 'pointer' },
                }
              : {})}
          >
            <line x1={o.sx} y1={o.sy} x2={tip.sx} y2={tip.sy} stroke={isSel ? c.sel : c.cov} strokeWidth={0.14} />
            <circle cx={o.sx} cy={o.sy} r={0.5} fill={paper ? '#fff' : '#f2f0ed'} stroke={isSel ? c.sel : c.cov} strokeWidth={0.14} />
            {isSel && <circle cx={o.sx} cy={o.sy} r={0.95} fill="none" stroke={c.sel} strokeWidth={0.07} />}
            {showLabels && (
              <text className="plan-label" x={o.sx} y={o.sy - 1.05} fill={c.label} fontSize={0.8} textAnchor="middle">
                {cam.name}
              </text>
            )}
          </Tag>
        );
      })}

      {showLabels &&
        ROOMS.map((r) => {
          const p = P(r.x + r.w / 2, r.y + r.h / 2, 0);
          return (
            <text
              key={r.id}
              className="plan-label plan-label--room"
              x={p.sx}
              y={p.sy}
              fill={c.sub}
              fontSize={r.w * r.h < 60 ? 0.5 : 0.72}
              textAnchor="middle"
            >
              {r.w * r.h < 60 && projection === 'iso' ? '' : r.name}
            </text>
          );
        })}

      {showDims && (
        <g stroke={c.int} strokeWidth={0.05} fill={c.sub} fontSize={0.7}>
          <line x1={P(0, -1.4).sx} y1={P(0, -1.4).sy} x2={P(26, -1.4).sx} y2={P(26, -1.4).sy} />
          <line x1={P(-1.4, 0).sx} y1={P(-1.4, 0).sy} x2={P(-1.4, 16).sx} y2={P(-1.4, 16).sy} />
          <text x={P(13, -1.9).sx} y={P(13, -1.9).sy} textAnchor="middle" stroke="none">
            26.0 m
          </text>
          <text
            x={P(-2.1, 8).sx}
            y={P(-2.1, 8).sy}
            textAnchor="middle"
            stroke="none"
            transform={projection === 'top' ? `rotate(-90 ${P(-2.1, 8).sx} ${P(-2.1, 8).sy})` : undefined}
          >
            16.0 m
          </text>
        </g>
      )}

      {showLabels &&
        OPENINGS.filter((o) => o.kind === 'entry').map((o) => {
          const p = P((o.a.x + o.b.x) / 2, o.a.y + 1.4, 0);
          return (
            <text key={o.id} className="plan-label" x={p.sx} y={p.sy} fill={c.sub} fontSize={0.6} textAnchor="middle">
              {o.label}
            </text>
          );
        })}
    </svg>
  );
}
