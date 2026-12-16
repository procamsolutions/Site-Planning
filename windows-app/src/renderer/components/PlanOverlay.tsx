// Walls, doors, coverage, cables and devices drawn over a background. Pure: it draws
// what it's given, so the canvas and the PDF report share it (Canvas/PlanOverlayView.swift).
import type { CameraNode, CanvasMode, Door, OfficeDevice, Point, Project, RecorderNode, WallSegment, WallWindow } from '../../shared/model/types'
import { deviceKindTitle } from '../../shared/model/devices'
import { Icon } from './Icon'
import { coverage, routeMidpoint, unoccludedOutline, pointFrom, type CoveragePolygon } from '../../shared/geometry/coverage'
import { doorGeometry, doorLeaves, swingArc, wallPieces, wallsForCoverage, windowGeometry } from '../../shared/geometry/door'
import { activeCameraCount, totalLengthMeters } from '../../shared/model/project'
import { isValidIPv4 } from '../../shared/model/defaults'
import { formatNumber } from '../../shared/export/format'
import { formatLength } from '../../shared/model/units'
import { CABLE_STYLE, DORI_COLORS, cableColor, css, halo, wallColor } from '../colors'
import type { CanvasTool, Selection } from '../../shared/editor/store'

const ACCENT = '#0a84ff'
export const HANDLE_DISTANCE = 60

export interface OverlayProps {
  /** Only the floor being drawn. */
  plan: Project
  /** The whole project, for channel counts. */
  project: Project
  toView: (p: Point) => Point
  showCoverage: boolean
  showCallouts: boolean
  /** Office device name tags; follows `showCallouts` when not given. */
  showDeviceCallouts?: boolean
  showBadges: boolean
  selection?: Selection | null
  selectedWalls?: Set<string>
  tool?: CanvasTool
  routing?: boolean
  otherWalls?: WallSegment[]
  /** Canvas size in view units, so labels near an edge flip to the side with room. */
  size?: { width: number; height: number }
}

const attr = (points: Point[]) => points.map((p) => `${p[0]},${p[1]}`).join(' ')

const coverageCache = new WeakMap<CameraNode, { key: string; polygons: CoveragePolygon[]; outline: Point[] }>()
const wallKeys = new WeakMap<object, number>()
let nextWallKey = 0
const keyOf = (value: object) => wallKeys.get(value) ?? (wallKeys.set(value, ++nextWallKey), nextWallKey)

/** Occlusion clipping is the expensive part, so it's cached until the camera or walls change. */
function coverageOf(plan: Project, camera: CameraNode, walls: () => WallSegment[]) {
  const key = `${keyOf(plan.walls)}/${keyOf(plan.doors)}`
  let cached = coverageCache.get(camera)
  if (!cached || cached.key !== key) {
    cached = { key, polygons: coverage(camera, walls()), outline: unoccludedOutline(camera) }
    coverageCache.set(camera, cached)
  }
  return cached
}

export function PlanOverlay(props: OverlayProps) {
  const { plan, project, toView, selection, tool = 'select', size } = props
  const mode: CanvasMode = project.canvasMode
  const selected = (kind: Selection['kind'], id: string) => selection?.kind === kind && selection.id === id
  let seeThrough: WallSegment[] | undefined
  const walls = () => (seeThrough ??= wallsForCoverage(plan))

  return (
    <g>
      {props.showCoverage && (
        <g pointerEvents="none">
          {plan.cameras.map((camera) => {
            const isSelected = selected('camera', camera.id)
            const { polygons, outline } = coverageOf(plan, camera, walls)
            return (
              <g key={camera.id}>
                {polygons.map((polygon) => polygon.points.length >= 3 && (
                  <polygon key={polygon.band.level} points={attr(polygon.points.map(toView))}
                    fill={DORI_COLORS[polygon.band.level]}
                    fillOpacity={(isSelected ? 0.34 : 0.15) * (polygon.band.level === 'Detection' ? 0.6 : 1)} />
                ))}
                {outline.length >= 3 && (
                  <polygon points={attr(outline.map(toView))} fill="none" stroke="white" strokeDasharray="5 4"
                    strokeOpacity={isSelected ? 0.8 : 0.4} strokeWidth={isSelected ? 1.5 : 1} />
                )}
              </g>
            )
          })}
        </g>
      )}

      {props.otherWalls?.map((wall) => {
        const [a, b] = [toView(wall.start), toView(wall.end)]
        return <line key={wall.id} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke="gray" strokeOpacity={0.7} strokeWidth={1.5}
          strokeDasharray="4 4" pointerEvents="none" />
      })}

      {plan.walls.map((wall) => (
        <Wall key={wall.id} wall={wall} doors={plan.doors.filter((d) => d.wallID === wall.id)} windows={(plan.windows ?? []).filter((w) => w.wallID === wall.id)} toView={toView} mode={mode}
          selected={!!props.selectedWalls?.has(wall.id)} hittable={tool !== 'wall' && tool !== 'door'} />
      ))}

      {plan.doors.map((door) => {
        const wall = plan.walls.find((w) => w.id === door.wallID)
        return wall && <DoorSymbol key={door.id} door={door} wall={wall} toView={toView} mode={mode} selected={selected('door', door.id)} />
      })}

      {(plan.windows ?? []).map((win) => {
        const wall = plan.walls.find((w) => w.id === win.wallID)
        return wall && <WindowSymbol key={win.id} window={win} wall={wall} toView={toView} mode={mode} selected={selected('window', win.id)} />
      })}

      {plan.cableRuns.map((run) => {
        if (run.waypoints.length < 2) return null
        const points = attr(run.waypoints.map(toView))
        const isSelected = selected('cable', run.id)
        const width = isSelected ? 4 : 2.5
        const middle = isSelected ? routeMidpoint(run.waypoints) : null
        const junctions = tool === 'cable' && !props.routing
        return (
          <g key={run.id}>
            <g data-kind="cable" data-id={run.id} pointerEvents={tool === 'cable' ? 'none' : undefined} fill="none"
              strokeLinecap="round" strokeLinejoin="round">
              <polyline points={points} stroke="transparent" strokeWidth={12} />
              <polyline points={points} stroke="rgba(0,0,0,0.4)" strokeWidth={width + 2.5} />
              <polyline points={points} stroke={cableColor(run)} strokeWidth={width} strokeDasharray={CABLE_STYLE[run.cableType].dash} />
            </g>
            {middle && <Tag at={toView(middle)} text={`${run.cableType} · ${formatLength(totalLengthMeters(run))}`} dot={cableColor(run)} />}
            {(junctions || (isSelected && tool === 'select')) && run.waypoints.slice(1, -1).map((waypoint, i) => {
              const [x, y] = toView(waypoint)
              return junctions ? (
                <rect key={i} data-handle="junction" data-id={run.id} data-index={i + 1} x={x - 5} y={y - 5} width={10} height={10}
                  transform={`rotate(45 ${x} ${y})`} fill={cableColor(run)} stroke="white" strokeWidth={1.5}>
                  <title>Start a new cable from this junction</title>
                </rect>
              ) : (
                <circle key={i} data-handle="bend" data-id={run.id} data-index={i + 1} cx={x} cy={y} r={5.5} fill="white"
                  stroke={cableColor(run)} strokeWidth={2} />
              )
            })}
          </g>
        )
      })}

      {plan.recorders.map((recorder) => {
        const at = toView(recorder.position)
        return <Recorder key={recorder.id} recorder={recorder} at={at} toView={toView} selected={selected('recorder', recorder.id)}
          badge={props.showBadges ? { active: activeCameraCount(project, recorder), above: !!size && at[1] > size.height - 100 } : null} />
      })}

      {plan.devices.map((device) => {
        const [x, y] = toView(device.position)
        return <DeviceMarker key={device.id} device={device} x={x} y={y} selected={selected('device', device.id)}
          callout={props.showDeviceCallouts ?? props.showCallouts} left={!!size && x > size.width - 170} />
      })}

      {plan.cameras.map((camera) => {
        const [x, y] = toView(camera.position)
        const isSelected = selected('camera', camera.id)
        let handle: Point | null = null
        if (isSelected && tool === 'select') {
          const ahead = toView(pointFrom(camera.position, (camera.panDegrees * Math.PI) / 180, 1))
          const length = Math.hypot(ahead[0] - x, ahead[1] - y)
          if (length > 0) handle = [x + ((ahead[0] - x) / length) * HANDLE_DISTANCE, y + ((ahead[1] - y) / length) * HANDLE_DISTANCE]
        }
        return (
          <g key={camera.id}>
            {handle && (
              <g>
                <line x1={x} y1={y} x2={handle[0]} y2={handle[1]} stroke={ACCENT} strokeWidth={1.5} strokeDasharray="3 3" pointerEvents="none" />
                <g data-handle="rotate" data-id={camera.id} style={{ cursor: 'grab' }}>
                  <title>Drag to rotate · Shift snaps to 15°</title>
                  <circle cx={handle[0]} cy={handle[1]} r={13} fill="transparent" />
                  <circle cx={handle[0]} cy={handle[1]} r={9} fill={ACCENT} stroke="white" strokeWidth={1.5} />
                  <path d={`M${handle[0] - 4} ${handle[1]}a4 4 0 1 1 1.2 2.9 M${handle[0] - 4} ${handle[1] + 4}v-2.6h2.6`}
                    fill="none" stroke="white" strokeWidth={1.4} />
                </g>
              </g>
            )}
            <g data-kind="camera" data-id={camera.id}>
              <circle cx={x} cy={y} r={13} fill={isSelected ? ACCENT : '#007aff'} stroke="white" strokeWidth={2} />
              <path d={`M${x - 6} ${y - 4}h8v8h-8z M${x + 3} ${y - 1}l4-3v8l-4-3z`} fill="white" />
              {props.showCallouts && (
                <Callout camera={camera} x={x} y={y} selected={isSelected} left={!!size && x > size.width - 170} />
              )}
            </g>
          </g>
        )
      })}

      {plan.photos.map((photo) => {
        if (!photo.position) return null
        const [x, y] = toView(photo.position)
        return (
          <g key={photo.id} data-kind="photo" data-id={photo.id}>
            <title>{photo.caption || 'Site photo'}</title>
            <circle cx={x} cy={y} r={11} fill={selected('photo', photo.id) ? ACCENT : '#ff9500'} stroke="white" strokeWidth={2} />
            <path d={`M${x - 5} ${y - 3}h2.5l1-1.5h3l1 1.5h2.5v7h-10z M${x - 1.8} ${y + 0.5}a1.8 1.8 0 1 0 3.6 0a1.8 1.8 0 1 0-3.6 0`}
              fill="white" fillRule="evenodd" />
          </g>
        )
      })}
    </g>
  )
}

function Wall({ wall, doors, windows, toView, mode, selected, hittable }: {
  wall: WallSegment; doors: Door[]; windows: WallWindow[]; toView: (p: Point) => Point; mode: CanvasMode; selected: boolean; hittable: boolean
}) {
  const color = wallColor(wall, mode)
  const d = wallPieces(wall, doors, windows).map((piece) => {
    const [a, b] = [toView(piece.start), toView(piece.end)]
    return `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`
  }).join('')
  const width = selected ? 5 : 4
  const style = wall.kind === 'Full Wall' ? { strokeWidth: width, strokeLinecap: 'round' as const }
    : wall.kind === 'Doorway' ? { strokeWidth: width - 1, strokeLinecap: 'butt' as const, strokeDasharray: '10 6' }
      : { strokeWidth: width - 1, strokeLinecap: 'round' as const, strokeDasharray: '0.5 7' }
  return (
    <g data-kind="wall" data-id={wall.id} fill="none" pointerEvents={hittable ? undefined : 'none'}>
      <title>{wall.kind}</title>
      {wall.kind === 'Full Wall' && <path d={d} stroke={halo(color)} strokeWidth={7} strokeLinecap="round" />}
      <path d={d} stroke={selected ? ACCENT : css(color)} {...style} />
      <path d={d} stroke="transparent" strokeWidth={12} strokeLinecap="round" />
    </g>
  )
}

/** Plan symbol for a window: jamb ticks across the wall and two thin glass lines along it. */
function WindowSymbol({ window, wall, toView, mode, selected }: {
  window: WallWindow; wall: WallSegment; toView: (p: Point) => Point; mode: CanvasMode; selected: boolean
}) {
  const geometry = windowGeometry(window, wall)
  if (!geometry) return null
  const line = (a: Point, b: Point) => {
    const [p, q] = [toView(a), toView(b)]
    return `M${p[0]} ${p[1]}L${q[0]} ${q[1]}`
  }
  const normal: Point = [geometry.along[1], -geometry.along[0]]
  const half = Math.max(wall.thicknessMeters, 0.08) / 2
  const offset = (p: Point, by: number): Point => [p[0] + normal[0] * by, p[1] + normal[1] * by]
  const { jambStart, jambEnd } = geometry
  const lines = [jambStart, jambEnd].map((jamb) => line(offset(jamb, -half), offset(jamb, half))).join('')
    + [-half / 2, half / 2].map((side) => line(offset(jambStart, side), offset(jambEnd, side))).join('')
  const color = selected ? ACCENT : css(wallColor(wall, mode))
  return (
    <g data-kind="window" data-id={window.id} fill="none">
      <title>Window</title>
      <path d={lines} stroke={color} strokeWidth={selected ? 2.5 : 1.5} strokeLinecap="butt" />
      <path d={lines + line(jambStart, jambEnd)} stroke="transparent" strokeWidth={14} />
    </g>
  )
}

function DoorSymbol({ door, wall, toView, mode, selected }: {
  door: Door; wall: WallSegment; toView: (p: Point) => Point; mode: CanvasMode; selected: boolean
}) {
  const geometry = doorGeometry(door, wall)
  if (!geometry) return null
  const line = (a: Point, b: Point) => {
    const [p, q] = [toView(a), toView(b)]
    return `M${p[0]} ${p[1]}L${q[0]} ${q[1]}`
  }
  const n = geometry.swingNormal
  const offset = (p: Point, by: number): Point => [p[0] + n[0] * by, p[1] + n[1] * by]
  const tick = Math.max(wall.thicknessMeters, 0.08) / 2 + 0.12
  const { jambStart, jambEnd } = geometry
  let solid = [jambStart, jambEnd].map((jamb) => line(offset(jamb, -tick), offset(jamb, tick))).join('')
  let dashed = ''
  if (door.kind === 'Door' || door.kind === 'Double Door') {
    for (const leaf of doorLeaves(geometry, door)) {
      solid += line(leaf.hinge, leaf.tip)
      dashed += 'M' + swingArc(leaf).map(toView).map((p) => `${p[0]} ${p[1]}`).join('L')
    }
  } else if (door.kind === 'Garage Door') {
    solid += line(jambStart, jambEnd)
    const a = offset(jambStart, 0.6), b = offset(jambEnd, 0.6)
    dashed += line(jambStart, a) + line(a, b) + line(b, jambEnd)
  }
  const color = selected ? ACCENT : css(wallColor(wall, mode))
  return (
    <g data-kind="door" data-id={door.id} fill="none">
      <title>{door.kind}</title>
      <path d={solid} stroke={color} strokeWidth={selected ? 3 : 2} strokeLinecap="round" />
      <path d={dashed} stroke={color} strokeOpacity={0.85} strokeWidth={1.5} strokeDasharray="4 3" />
      <path d={solid + dashed + line(jambStart, jambEnd)} stroke="transparent" strokeWidth={12} />
    </g>
  )
}

/** HTML inside the SVG so the box sizes itself to its text; React escapes the text. */
function Callout({ camera, x, y, selected, left }: { camera: CameraNode; x: number; y: number; selected: boolean; left: boolean }) {
  return (
    <foreignObject x={left ? x - 217 : x + 17} y={y - 30} width={200} height={60} pointerEvents="none">
      <div className={`callout-holder${left ? ' left' : ''}`}>
        <div className={`callout${selected ? ' selected' : ''}`}>
          <div className="callout-name">{camera.name}</div>
          {camera.coverageAreaLabel && <div className="secondary">{camera.coverageAreaLabel}</div>}
          <div className={`mono ${camera.ipAddress && !isValidIPv4(camera.ipAddress) ? 'bad' : 'secondary'}`}>
            {camera.ipAddress || 'No IP'}
          </div>
        </div>
      </div>
    </foreignObject>
  )
}

/** A printer, phone or other office device: its type's icon in a rounded square, with a callout. */
export function DeviceMarker({ device, x, y, selected, callout, left = false, faded = false }: {
  device: OfficeDevice; x: number; y: number; selected: boolean; callout: boolean; left?: boolean; faded?: boolean
}) {
  return (
    <g data-kind="device" data-id={device.id} opacity={faded ? 0.5 : undefined}>
      <title>{`${deviceKindTitle(device)} ${device.name}`}</title>
      <rect x={x - 13} y={y - 13} width={26} height={26} rx={7} fill={selected ? ACCENT : '#30b0a0'} stroke="white" strokeWidth={2} />
      <g transform={`translate(${x - 7} ${y - 7})`} color="white" pointerEvents="none"><Icon name={device.kind} size={14} /></g>
      {callout && (
        <foreignObject x={left ? x - 217 : x + 17} y={y - 30} width={200} height={60} pointerEvents="none">
          <div className={`callout-holder${left ? ' left' : ''}`}>
            <div className={`callout${selected ? ' selected' : ''}`}>
              <div className="callout-name">{device.name}</div>
              <div className="secondary">{device.locationLabel || deviceKindTitle(device)}</div>
              <div className={`mono ${device.ipAddress && !isValidIPv4(device.ipAddress) ? 'bad' : 'secondary'}`}>
                {device.ipAddress || 'No IP'}
              </div>
            </div>
          </div>
        </foreignObject>
      )}
    </g>
  )
}

function Recorder({ recorder, at: [x, y], toView, selected, badge }: {
  recorder: RecorderNode; at: Point; toView: (p: Point) => Point; selected: boolean; badge: { active: number; above: boolean } | null
}) {
  const radians = (recorder.rotationDegrees * Math.PI) / 180
  const tip = toView([recorder.position[0] - Math.sin(radians), recorder.position[1] + Math.cos(radians)])
  const front = (Math.atan2(tip[1] - y, tip[0] - x) * 180) / Math.PI
  const color = selected ? ACCENT : '#5856d6'
  const status = badge && (badge.active > recorder.totalChannels ? 'over' : badge.active === recorder.totalChannels ? 'full' : 'free')
  return (
    <g data-kind="recorder" data-id={recorder.id}>
      <path d={`M${x + 25} ${y}l-7-5v10z`} fill={color} transform={`rotate(${front} ${x} ${y})`} />
      <rect x={x - 16} y={y - 16} width={32} height={32} rx={6} fill={color} stroke="white" strokeWidth={2} />
      <path d={`M${x - 8} ${y - 8}h16v6h-16z M${x - 8} ${y + 2}h16v6h-16z M${x - 5} ${y - 5}h.1 M${x - 5} ${y + 5}h.1`}
        fill="none" stroke="white" strokeWidth={1.6} strokeLinecap="round" />
      {badge && (
        <foreignObject x={x - 100} y={badge.above ? y - 84 : y + 18} width={200} height={66} pointerEvents="none">
          <div className={`badge-holder${badge.above ? ' above' : ''}`}>
            <div className={`callout centered${selected ? ' selected' : ''}`}>
              <div className="callout-name">{recorder.name}</div>
              <div className={`mono ${recorder.ipAddress && !isValidIPv4(recorder.ipAddress) ? 'bad' : 'secondary'}`}>
                {recorder.ipAddress || 'No IP'}
              </div>
              <div>
                <span className="secondary">{formatNumber(recorder.storageCapacityTB)} TB </span>
                <span className={`channels ${status}`}>{badge.active}/{recorder.totalChannels} Ch</span>
              </div>
            </div>
          </div>
        </foreignObject>
      )}
    </g>
  )
}

export function Tag({ at: [x, y], text, dot, solid }: { at: Point; text: string; dot?: string; solid?: boolean }) {
  return (
    <foreignObject x={x - 120} y={y - 24} width={240} height={22} pointerEvents="none">
      <div className="badge-holder">
        <div className={`tag${solid ? ' reference' : ''}`}>
          {dot && <span className="dot" style={{ background: dot }} />}
          {text}
        </div>
      </div>
    </foreignObject>
  )
}
