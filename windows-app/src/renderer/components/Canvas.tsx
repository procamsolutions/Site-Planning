// The 2D plan: background, overlay, drafts, and mouse input
// (Canvas/FloorPlanCanvasView.swift and CanvasNavigationEvents.swift).
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { isMovable, type ProjectStore, type Selection } from '../../shared/editor/store'
import type { Point } from '../../shared/model/types'
import { distance, routeLength, routeMidpoint, segmentDistance } from '../../shared/geometry/coverage'
import { constrain, fit, panBy, toContent, toView as viewportToView, zoomBy } from '../../shared/geometry/viewport'
import { cameraAt, cameraForPlanRect, cameraForRegion, panMap, planProjection, zoomMap } from '../../shared/geometry/mapview'
import { imagerySource, inUSCoverage } from '../../shared/geometry/imagery'
import { coordinate } from '../../shared/geometry/mercator'
import { MAP_CHANGED } from '../imagery'
import { MapTiles } from './MapTiles'
import { MapControls } from './MapControls'
import { isMouseWheel } from '../wheel'
import { planBounds } from '../../shared/geometry/bounds'
import { DORI_LEVELS, DORI_PPM } from '../../shared/geometry/optics'
import { formatNumber } from '../../shared/export/format'
import { formatLength } from '../../shared/model/units'
import { totalLengthMeters } from '../../shared/model/project'
import { CABLE_STYLE, DORI_COLORS, automaticWallColor, cableColor, css } from '../colors'
import type { FloorPlanImage } from '../floorplan'
import { DeviceMarker, PlanOverlay, Tag } from './PlanOverlay'
import { useCursor } from '../useStore'

const WALL_JOIN = 12
const CAMERA_SNAP = 20
const DEVICE_TAP = 18
const LINE_TAP = 6

type Drag =
  | { type: 'pan'; last: Point }
  | { type: 'handle'; handle: 'rotate' | 'bend'; id: string; index: number }
  | { type: 'press'; start: Point; item: Selection | null; junction: { id: string; index: number } | null; moving: boolean; pansMap?: boolean }

interface Props {
  store: ProjectStore
  image: FloorPlanImage | null
  loadFailed: boolean
  onImport: () => void
  onDropFile: (file: File) => void
  /** Set to this canvas's zoom commands, for the menu. */
  commands: { current: { zoom: (factor: number) => void; fit: () => void } | null }
}

export function Canvas({ store, image, loadFailed, onImport, onDropFile, commands }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [shift, setShift] = useState(false)
  const [spaceHeld, setSpaceHeld] = useState(false)
  const [panning, setPanning] = useState(false)
  const drag = useRef<Drag | null>(null)
  const [mapKey, setMapKey] = useState({ hasKey: false, generation: 0 })
  const [imageryFailed, setImageryFailed] = useState(false)
  const [sharpening, setSharpening] = useState(false)

  const { project } = store
  const isMap = project.canvasMode === 'map'
  const origin = isMap ? project.mapOrigin : undefined
  // A satellite plan has no place on screen until the map has an origin for its meters; the
  // first placement anchors one at the view centre.
  const projection = isMap && origin && store.mapCamera ? planProjection(store.mapCamera, size, origin) : null
  const ready = isMap || (!!store.floorPlanSize && !!image)
  const placeable = isMap ? !!store.mapCamera : ready
  const scale = project.pixelsPerMeter

  const toView = (m: Point): Point => (isMap
    ? projection?.toView(m) ?? [0, 0]
    : viewportToView(store.viewport, [m[0] * scale, m[1] * scale]))
  const toMeters = (v: Point): Point => {
    if (isMap) return projection?.toMeters(v) ?? [0, 0]
    const p = toContent(store.viewport, v)
    return [p[0] / scale, p[1] / scale]
  }
  /** Plan meters spanned by `pixels` on screen, so snap targets feel the same at any zoom. */
  const metersFor = (pixels: number) => distance(toMeters([0, 0]), toMeters([pixels, 0]))
  const covered = !store.mapCamera || inUSCoverage(coordinate(store.mapCamera.center))

  const applyViewport = useCallback((viewport: ProjectStore['viewport']) => {
    const content = store.floorPlanSize
    store.set({ viewport: content ? constrain(viewport, content, size) : viewport })
  }, [size, store])

  const fitToView = useCallback(() => {
    if (size.width <= 100 || size.height <= 100) return
    if (isMap) {
      const { mapOrigin, mapRegion } = store.project
      if (store.isMapLocked) return
      const plan = store.floorProject
      if (mapOrigin && (plan.walls.length || plan.cameras.length || plan.recorders.length || plan.cableRuns.length)) {
        const rect = planBounds(plan)
        const byWidth = cameraForPlanRect(mapOrigin, rect, size)
        store.set({ mapCamera: { ...byWidth, scale: byWidth.scale * Math.min(1, (size.height * rect.width) / (size.width * rect.height)) } })
      } else if (mapRegion) store.set({ mapCamera: cameraForRegion(mapRegion, size) })
    } else if (store.floorPlanSize) {
      store.set({ viewport: fit(store.viewport, store.floorPlanSize, size), floorPlanNeedsFit: false })
    }
  }, [isMap, size, store])

  /** Zoom and pan, by the floor plan's viewport or the map's camera. A locked map holds still. */
  const zoom = useCallback((factor: number, anchor?: Point) => {
    const at = anchor ?? [size.width / 2, size.height / 2]
    if (!isMap) applyViewport(zoomBy(store.viewport, factor, at))
    else if (!store.isMapLocked && store.mapCamera) store.set({ mapCamera: zoomMap(store.mapCamera, size, factor, at) })
  }, [applyViewport, isMap, size, store])
  const pan = useCallback((dx: number, dy: number) => {
    if (!isMap) applyViewport(panBy(store.viewport, dx, dy))
    else if (!store.isMapLocked && store.mapCamera) store.set({ mapCamera: panMap(store.mapCamera, dx, dy) })
  }, [applyViewport, isMap, store])

  commands.current = { zoom, fit: fitToView }

  useLayoutEffect(() => {
    const element = container.current!
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => { store.set({ floorPlanNeedsFit: true }) }, [isMap, store])
  useEffect(() => {
    if (!isMap && store.floorPlanNeedsFit && ready) fitToView()
  }, [store.floorPlanNeedsFit, isMap, ready, fitToView, store])

  // The map opens where the project left it.
  useEffect(() => {
    if (!isMap || size.width <= 100) return
    const { mapRegion, mapOrigin } = store.project
    const mapCamera = store.mapCamera
      ?? (mapRegion ? cameraForRegion(mapRegion, size)
        // A new project starts over the United States, where the free imagery is.
        : cameraAt(mapOrigin ?? { latitude: 39.5, longitude: -98.35 }, mapOrigin ? 250 : 3_500_000, size))
    store.set({ mapCamera, mapViewSize: size })
  }, [isMap, size, store])

  // Keep the plan in reach when the window or a side panel changes size.
  useEffect(() => {
    if (!isMap && size.width > 100 && !store.floorPlanNeedsFit) applyViewport(store.viewport)
  }, [size, isMap, applyViewport, store])

  useEffect(() => { void window.api.mapStatus().then((s) => setMapKey((k) => ({ ...k, hasKey: s.hasKey }))) }, [])

  // Wheel and pinch: zoom around the pointer; touchpad two-finger scrolling pans.
  useEffect(() => {
    const element = container.current!
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const box = element.getBoundingClientRect()
      const anchor: Point = [event.clientX - box.left, event.clientY - box.top]
      const isWheel = isMouseWheel(event)
      if (event.ctrlKey || event.metaKey || event.altKey) zoom(Math.exp(-event.deltaY * (isWheel ? 0.0012 : 0.01)), anchor)
      else if (isWheel) zoom(Math.exp(-event.deltaY * 0.0012), anchor)
      else pan(-event.deltaX, -event.deltaY)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [zoom, pan])

  useEffect(() => {
    const typing = (target: EventTarget | null) => target instanceof Element && !!target.closest('input, textarea, select')
    const onKey = (event: KeyboardEvent) => {
      setShift(event.shiftKey)
      // Alt places a camera freely; don't let releasing it move focus to the menu bar.
      if (event.key === 'Alt' && !typing(event.target)) event.preventDefault()
      if (event.code === 'Space' && !typing(event.target)) {
        event.preventDefault()
        setSpaceHeld(event.type === 'keydown')
      }
    }
    const onBlur = () => { setSpaceHeld(false); setShift(false) }
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  const local = (event: React.PointerEvent): Point => {
    const box = container.current!.getBoundingClientRect()
    return [event.clientX - box.left, event.clientY - box.top]
  }

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    // Commit whatever is being typed before the canvas changes anything.
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    const at = local(event)
    // While the satellite map is unlocked a drag on empty space moves the map; a click still
    // places or selects, and items can still be dragged.
    const mapMoves = isMap && !store.isMapLocked
    if (event.button === 1 || (event.button === 0 && spaceHeld)) {
      drag.current = { type: 'pan', last: at }
      setPanning(true)
      return
    }
    if (event.button !== 0) return
    const target = event.target as Element
    const handle = target.closest<SVGElement>('[data-handle]')
    const kind = handle?.dataset.handle
    if (kind === 'rotate' || kind === 'bend') {
      drag.current = { type: 'handle', handle: kind, id: handle!.dataset.id!, index: Number(handle!.dataset.index ?? 0) }
      return
    }
    const element = target.closest<SVGElement>('[data-kind]')
    const item = element ? { kind: element.dataset.kind as Selection['kind'], id: element.dataset.id! } : null
    drag.current = {
      type: 'press', start: at, moving: false,
      pansMap: mapMoves && !(item && store.tool === 'select' && (isMovable(item) || item.kind === 'photo')),
      item,
      junction: kind === 'junction' ? { id: handle!.dataset.id!, index: Number(handle!.dataset.index) } : null,
    }
  }

  const onPointerMove = (event: React.PointerEvent) => {
    const at = local(event)
    const meters = toMeters(at)
    const current = drag.current
    setShift(event.shiftKey)
    if (placeable) store.setCursor(meters)
    if (!current) return
    if (current.type === 'press' && current.pansMap && distance(at, current.start) >= 3) {
      // A drag on the unlocked map: hand it over to panning.
      drag.current = { type: 'pan', last: current.start }
      setPanning(true)
      pan(at[0] - current.start[0], at[1] - current.start[1])
      drag.current.last = at
      return
    }
    if (current.type === 'pan') {
      pan(at[0] - current.last[0], at[1] - current.last[1])
      current.last = at
    } else if (current.type === 'handle') {
      store.setDragging(true)
      if (current.handle === 'rotate') store.aimCamera(current.id, meters, event.shiftKey ? 15 : undefined)
      else store.moveCableWaypoint(current.id, current.index, meters)
    } else if (current.item && store.tool === 'select' && (isMovable(current.item) || current.item.kind === 'photo')) {
      if (!current.moving && distance(at, current.start) < 3) return
      current.moving = true
      store.setDragging(true)
      if (!store.isSelected(current.item.kind, current.item.id)) store.select(current.item)
      store.move(current.item, meters, event.altKey ? 0 : metersFor(CAMERA_SNAP))
    }
  }

  const onPointerUp = (event: React.PointerEvent) => {
    const current = drag.current
    drag.current = null
    setPanning(false)
    store.setDragging(false)
    if (current?.type !== 'press' || current.moving || distance(local(event), current.start) > 6) return
    const extending = event.shiftKey || event.ctrlKey || event.metaKey
    if (current.junction) return store.startCableFromJunction(current.junction.id, current.junction.index)
    if (current.item) return store.handleItemClick(current.item, extending)
    if (!placeable) return
    if (isMap && !origin) store.anchorMapIfNeeded()
    const anchored = isMap && !projection && store.mapCamera && store.project.mapOrigin
      ? planProjection(store.mapCamera, size, store.project.mapOrigin) : null
    const meters = anchored ? anchored.toMeters(current.start) : toMeters(current.start)
    // With Select, a near miss on a device or line still selects it.
    if (store.tool === 'select') {
      const item = store.itemAt(meters, metersFor(DEVICE_TAP), metersFor(LINE_TAP))
      if (item) return store.handleItemClick(item, extending)
    }
    const snapDistance = store.tool === 'camera' || store.tool === 'door' ? CAMERA_SNAP : WALL_JOIN
    store.handleCanvasClick(meters, event.shiftKey, event.altKey ? 0 : metersFor(snapDistance))
  }

  const drop = (event: React.DragEvent) => {
    event.preventDefault()
    const file = event.dataTransfer.files[0]
    if (file) onDropFile(file)
  }

  const degrees = project.floorPlanRotationDegrees
  const center: Point = [size.width / 2, size.height / 2]

  return (
    <div ref={container} className={`canvas${spaceHeld ? ' space' : ''}${panning ? ' panning' : ''}`}
      onDragOver={(e) => e.preventDefault()} onDrop={drop}>
      {!ready ? (
        <div className="empty">
          <h2>{loadFailed ? 'Floor Plan Can’t Be Shown' : 'No Floor Plan'}</h2>
          <p>{loadFailed
            ? 'The floor plan in this file can’t be displayed on Windows. It stays in the file unchanged unless you import another.'
            : 'Import a PNG, JPEG, or PDF floor plan, or drag one here.'}</p>
          <button className="primary" onClick={onImport}>Import Floor Plan…</button>
        </div>
      ) : (
        <svg data-testid="plan" width={size.width} height={size.height} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
          onPointerUp={onPointerUp} onPointerLeave={() => store.setCursor(null)}
          onLostPointerCapture={() => store.setDragging(false)}>
          {!isMap && image && (
            <FloorImage store={store} image={image} />
          )}
          {isMap && store.mapCamera && size.width > 100 && (
            <MapTiles camera={store.mapCamera} size={size} source={imagerySource(mapKey.hasKey)} labels={store.mapLabels} covered={covered}
              generation={mapKey.generation} onFailed={setImageryFailed} onSharpening={setSharpening} />
          )}
          {placeable && (
            <>
              <PlanOverlay
                plan={store.floorProject} project={project} toView={toView} size={size}
                showCoverage={store.showCoverage} showCallouts={store.showCameraCallouts} showBadges={store.showRecorderBadges}
                showDeviceCallouts={store.showDeviceCallouts}
                selection={store.selection} selectedWalls={store.selectedWallIDs} tool={store.tool} routing={store.isRoutingCable}
                otherWalls={store.otherFloorsWalls}
              />
              <OtherFloorEndpoints store={store} toView={toView} />
              <HoverTag store={store} toView={toView} />
              <Draft store={store} toView={toView} shift={shift} metersFor={metersFor} />
            </>
          )}
        </svg>
      )}

      {isMap && (
        <MapControls store={store} hasKey={mapKey.hasKey} failed={imageryFailed} sharpening={sharpening}
          outsideCoverage={!covered}
          onKey={(hasKey) => {
            setImageryFailed(false)
            setMapKey((k) => ({ hasKey, generation: k.generation + 1 }))
            window.dispatchEvent(new Event(MAP_CHANGED))
          }} />
      )}

      {ready && (
        <>
          {store.showCoverage && (
            <div className="legend pill">
              {[...DORI_LEVELS].reverse().map((level) => (
                <span key={level} title={`${level}: ≥ ${formatNumber(DORI_PPM[level])} px/m`}>
                  <i style={{ background: DORI_COLORS[level] }} />{level}
                </span>
              ))}
            </div>
          )}
          <div className="zoom pill">
            <button title="Zoom Out (Ctrl+-)" disabled={isMap && store.isMapLocked} onClick={() => zoom(1 / 1.25)}>−</button>
            {!isMap && <span>{Math.round(store.viewport.zoom * 100)}%</span>}
            <button title="Zoom In (Ctrl+=)" disabled={isMap && store.isMapLocked} onClick={() => zoom(1.25)}>+</button>
            <button title="Zoom to Fit (Ctrl+0)" disabled={isMap && store.isMapLocked} onClick={fitToView}>Fit</button>
          </div>
          {!isMap && (
            <div className="compass pill">
              <button title="Rotate the plan 15° counterclockwise" onClick={() => store.setFloorPlanRotation(degrees - 15, center)}>↺</button>
              <button className="needle" title={degrees === 0 ? 'North is up' : `Rotated ${Math.round(degrees)}° · click to turn north up`}
                onClick={() => store.setFloorPlanRotation(0, center)}>
                <span style={{ transform: `rotate(${degrees}deg)` }}>N<br /><b>▲</b></span>
              </button>
              <button title="Rotate the plan 15° clockwise" onClick={() => store.setFloorPlanRotation(degrees + 15, center)}>↻</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function FloorImage({ store, image }: { store: ProjectStore; image: FloorPlanImage }) {
  const { zoom, offset, rotation } = store.viewport
  const cos = Math.cos(rotation) * zoom, sin = Math.sin(rotation) * zoom
  return (
    <image href={image.url} width={image.width} height={image.height} preserveAspectRatio="none"
      transform={`matrix(${cos} ${sin} ${-sin} ${cos} ${offset[0]} ${offset[1]})`} />
  )
}

/** While routing, devices on other floors appear faded and can be the cable's other end. */
function OtherFloorEndpoints({ store, toView }: { store: ProjectStore; toView: (p: Point) => Point }) {
  if (store.tool !== 'cable') return null
  const { cameras, recorders, devices } = store.otherFloorsDevices
  const marker = (kind: 'camera' | 'recorder', device: { id: string; name: string; floorID?: string; position: Point }) => {
    const [x, y] = toView(device.position)
    return (
      <g key={device.id} data-kind={kind} data-id={device.id} opacity={0.5}>
        <title>{device.name} on {store.floorLabel(device.floorID) ?? 'another floor'}</title>
        <circle cx={x} cy={y} r={13} fill={kind === 'camera' ? '#007aff' : '#5856d6'} stroke="white" strokeWidth={2} />
        <Tag at={[x, y + 40]} text={store.floorLabel(device.floorID) ?? ''} />
      </g>
    )
  }
  return (
    <>
      {recorders.map((r) => marker('recorder', r))}
      {cameras.map((c) => marker('camera', c))}
      {devices.map((d) => {
        const [x, y] = toView(d.position)
        return (
          <g key={d.id}>
            <DeviceMarker device={d} x={x} y={y} selected={false} callout={false} faded />
            <Tag at={[x, y + 40]} text={store.floorLabel(d.floorID) ?? ''} />
          </g>
        )
      })}
    </>
  )
}

function HoverTag({ store, toView }: { store: ProjectStore; toView: (p: Point) => Point }) {
  const at = useCursor(store)
  if (!at || (store.tool !== 'select' && store.tool !== 'cable')) return null
  const cursor = toView(at)
  const run = store.floorProject.cableRuns.find((r) =>
    r.waypoints.slice(1).some((b, i) => segmentDistance(cursor, toView(r.waypoints[i]), toView(b)) <= 8))
  const middle = run && !store.isSelected('cable', run.id) && routeMidpoint(run.waypoints)
  if (!run || !middle) return null
  return <Tag at={toView(middle)} text={`${run.cableType} · ${formatLength(totalLengthMeters(run))}`} dot={cableColor(run)} />
}

/** Previews of the wall, cable or reference line being drawn. */
function Draft({ store, toView, shift, metersFor }: {
  store: ProjectStore; toView: (p: Point) => Point; shift: boolean; metersFor: (pixels: number) => number
}) {
  const at = useCursor(store)
  const cursor = at && store.snappedDraftPoint(at, shift, metersFor(WALL_JOIN))
  const points = (list: Point[]) => list.map(toView).map((p) => `${p[0]},${p[1]}`).join(' ')
  const tagAt = (p: Point): Point => { const v = toView(p); return [v[0] + 40, v[1] - 8] }
  const cableDraft = store.isRoutingCable ? [...store.pendingCablePoints, ...(cursor ? [cursor] : [])] : []
  const draftColor = store.newCableColor ? css(store.newCableColor) : CABLE_STYLE[store.newCableType].color
  const { referenceStart: start } = store
  const end = store.referenceEnd ?? (store.tool === 'reference' ? at : null) ?? start
  return (
    <g pointerEvents="none">
      {store.pendingWallStart && cursor && (
        <>
          <polyline points={points([store.pendingWallStart, cursor])} strokeWidth={4} strokeLinecap="round" opacity={0.85}
            stroke={css(store.newWallColor ?? automaticWallColor(store.project.canvasMode, store.newWallKind))}
            strokeDasharray={store.newWallKind === 'Doorway' ? '10 6' : store.newWallKind === 'Low Fence' ? '0.5 7' : undefined} />
          <Tag at={tagAt(cursor)} text={formatLength(routeLength([store.pendingWallStart, cursor]))} />
        </>
      )}
      {store.isRoutingCable && (
        <>
          <polyline points={points(cableDraft)} fill="none" stroke={draftColor} strokeWidth={2.5} strokeDasharray="6 4"
            strokeLinecap="round" strokeLinejoin="round" />
          {store.pendingCablePoints[0] && (
            <circle cx={toView(store.pendingCablePoints[0])[0]} cy={toView(store.pendingCablePoints[0])[1]} r={22} fill="none"
              stroke={draftColor} strokeWidth={3} />
          )}
          {cursor && <Tag at={tagAt(cursor)} text={formatLength(routeLength(cableDraft))} />}
        </>
      )}
      {start && end && (
        <>
          <polyline points={points([start, end])} stroke="#ff3b30" strokeWidth={2} strokeDasharray="8 4" />
          {[start, end].map((p, i) => <circle key={i} cx={toView(p)[0]} cy={toView(p)[1]} r={4} fill="#ff3b30" />)}
          <Tag solid at={[(toView(start)[0] + toView(end)[0]) / 2, (toView(start)[1] + toView(end)[1]) / 2 - 6]}
            text={formatLength(distance(start, end), 2)} />
        </>
      )}
    </g>
  )
}
