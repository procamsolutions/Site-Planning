// The 3D view with its display toolbar (Blueprint/BlueprintViews.swift).
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { WALL_THICKNESS_RANGE, type ProjectStore } from '../../shared/editor/store'
import { frameRect, newOrbit, orbitBy, panBy, zoomBy, type BlueprintOptions, type OrbitCamera } from '../../shared/geometry/blueprint'
import { contentBounds, type SceneInput, type Underlay } from '../blueprint/scene'
import { UnderlayContext } from '../blueprint/underlay'
import { BlueprintViewer } from '../blueprint/viewer'
import { isMouseWheel } from '../wheel'
import { NumberInput, Segmented, Slider } from './fields'
import { Icon, type IconName } from './Icon'
import { fromSmallDisplay, smallSymbol, toSmallDisplay, unitSystem } from '../../shared/model/units'

const ORBIT_DEGREES_PER_POINT = 0.35

/** What the scene is built from. It changes only when something visible in 3D does. */
export function useSceneInput(store: ProjectStore, underlay: Underlay | null): { input: SceneInput; changes: unknown[] } {
  const input: SceneInput = {
    project: store.project, currentFloorID: store.currentFloorID, options: store.blueprintOptions,
    selection: store.selection, underlay,
  }
  const live = [store.project, store.currentFloorID, store.blueprintOptions, store.selection?.kind, store.selection?.id,
    underlay?.key, underlay?.rect.width, underlay?.rect.height]
  // While something is dragged on the plan the scene holds still, and catches up when it's let go.
  const held = useRef<unknown[] | null>(null)
  if (store.dragging) held.current ??= live
  else held.current = null
  return { input, changes: held.current ?? live }
}

export function BlueprintPane({ store, commands }: {
  store: ProjectStore
  /** Takes the menu's zoom commands while the 3D view is on its own. */
  commands: { current: { zoom: (factor: number) => void; fit: () => void } | null }
}) {
  const stage = useRef<HTMLDivElement>(null)
  const [viewer, setViewer] = useState<BlueprintViewer | null>(null)
  const [failed, setFailed] = useState(false)
  const drag = useRef<{ x: number; y: number; pan: boolean; moved: boolean } | null>(null)
  const { input, changes } = useSceneInput(store, useContext(UnderlayContext))
  const options = store.blueprintOptions

  const show = (view = viewer) => {
    if (view && store.orbit) view.setOrbit(store.orbit, store.blueprintOptions.isometric)
  }
  const move = (change: (orbit: OrbitCamera) => OrbitCamera) => {
    if (!store.orbit) return
    store.orbit = change(store.orbit)
    show()
  }
  const reset = () => {
    store.orbit = frameRect(newOrbit(), contentBounds(input))
    show()
  }
  const zoom = (factor: number) => move((o) => zoomBy(o, factor))
  if (store.viewMode === 'blueprint') commands.current = { zoom, fit: reset }

  useLayoutEffect(() => {
    const element = stage.current!
    let view: BlueprintViewer
    try {
      view = new BlueprintViewer()
    } catch {
      setFailed(true)
      return
    }
    element.appendChild(view.canvas)
    setViewer(view)
    const observer = new ResizeObserver(([entry]) => {
      view.resize(entry.contentRect.width, entry.contentRect.height)
      if (store.orbit) view.setOrbit(store.orbit, store.blueprintOptions.isometric)
    })
    observer.observe(element)
    return () => {
      observer.disconnect()
      view.canvas.remove()
      view.dispose()
      setViewer(null)
    }
  }, [store])

  useEffect(() => {
    if (!viewer) return
    store.orbit ??= frameRect(newOrbit(), contentBounds(input))
    viewer.build(input)
    show()
  }, [viewer, ...changes]) // eslint-disable-line react-hooks/exhaustive-deps

  // Wheel zooms; two-finger scrolling pans; pinch (or Ctrl/Alt with scrolling) zooms.
  useEffect(() => {
    const element = stage.current!
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const wheel = isMouseWheel(event)
      if (wheel) zoom(Math.exp(-event.deltaY * 0.0012))
      else if (event.ctrlKey || event.metaKey || event.altKey) zoom(Math.exp(-event.deltaY * 0.01))
      else move((o) => panBy(o, -event.deltaX, -event.deltaY, element.clientHeight))
    }
    // Alt-drag pans; don't let releasing Alt move focus to the menu bar.
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Alt') event.preventDefault() }
    element.addEventListener('wheel', onWheel, { passive: false })
    window.addEventListener('keydown', onKey)
    window.addEventListener('keyup', onKey)
    return () => {
      element.removeEventListener('wheel', onWheel)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('keyup', onKey)
    }
  })

  const toggle = (key: keyof BlueprintOptions & ('showLabels' | 'showWiring' | 'elevatedCableRouting' | 'showRangeRings' | 'showFrustums' | 'solidFloors'),
    icon: IconName, title: string, help = title, disabled = false) => (
    <button aria-label={title} title={help} aria-pressed={options[key]} disabled={disabled}
      onClick={() => store.set({ blueprintOptions: { ...options, [key]: !options[key] } })}><Icon name={icon} size={15} /></button>
  )
  const thickness = store.currentFloorWallThickness
  // Shown in inches when the app uses feet; steps of 1 in or 0.05 m.
  const feet = unitSystem() === 'feet'
  const shown = toSmallDisplay(thickness)
  const step = feet ? 1 : 0.05
  const setShown = (value: number) => {
    const meters = fromSmallDisplay(value)
    store.setWallThickness(feet ? meters : Math.round(meters * 1000) / 1000)
  }
  const needsKey = store.project.canvasMode === 'map' && !input.underlay && !!store.project.mapOrigin

  return (
    <section className="blueprint" aria-label="3D blueprint view">
      <div className="stage" ref={stage}
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          drag.current = { x: e.clientX, y: e.clientY, pan: e.button !== 0 || e.altKey, moved: false }
        }}
        onPointerMove={(e) => {
          const from = drag.current
          if (!from) return
          const dx = e.clientX - from.x, dy = e.clientY - from.y
          if (!from.moved && Math.hypot(dx, dy) < 3) return
          drag.current = { ...from, x: e.clientX, y: e.clientY, moved: true }
          const height = e.currentTarget.clientHeight
          move((o) => from.pan ? panBy(o, dx, dy, height) : orbitBy(o, dx * ORBIT_DEGREES_PER_POINT, dy * ORBIT_DEGREES_PER_POINT))
        }}
        onPointerUp={(e) => {
          const from = drag.current
          drag.current = null
          if (!from || from.moved || e.button !== 0 || !viewer) return
          const box = e.currentTarget.getBoundingClientRect()
          store.select(viewer.pick(e.clientX - box.left, e.clientY - box.top))
        }}
        onPointerCancel={() => { drag.current = null }} />
      {failed && <div className="empty"><p>This computer couldn’t start 3D graphics. The 2D plan and exports work as usual. To draw 3D without the graphics card, choose View › Use Software 3D.</p></div>}
      <div className="bar" role="toolbar" aria-label="3D display">
        {toggle('showLabels', 'tag', 'Labels')}
        {toggle('showWiring', 'wiring', 'Wiring')}
        {toggle('elevatedCableRouting', 'ceiling', 'Ceiling Routing', 'Route cables up the wall and along the ceiling instead of along the floor', !options.showWiring)}
        {toggle('showRangeRings', 'rings', 'Range Rings')}
        {toggle('showFrustums', 'frustum', 'Frustums', 'Show each camera’s 3D view pyramid')}
        {toggle('solidFloors', 'floors', 'Solid Floors', 'Draw a solid slab under each floor to separate the levels; off lets you see through them')}
        <span className="divider" />
        <span className="stepper" title="Wall thickness for every wall on this floor and for new walls; change one wall in its inspector">
          <Icon name="wall" size={14} />
          <NumberInput label="Wall Thickness" value={shown} onCommit={setShown} />
          <span className="unit">{smallSymbol()}</span>
          <button aria-label="Thinner Walls" disabled={thickness <= WALL_THICKNESS_RANGE[0]} onClick={() => setShown(shown - step)}>−</button>
          <button aria-label="Thicker Walls" disabled={thickness >= WALL_THICKNESS_RANGE[1]} onClick={() => setShown(shown + step)}>+</button>
        </span>
        <span className="divider" />
        <Segmented label="Projection" value={options.isometric ? 'iso' : 'persp'}
          options={[['persp', 'Perspective', 'Perspective'], ['iso', 'Isometric', 'Isometric']]}
          onChange={(v) => store.set({ blueprintOptions: { ...options, isometric: v === 'iso' } })} />
        <span className="divider" />
        <Slider label="Underlay opacity" min={0} max={1} step={0.05} value={options.underlayOpacity}
          onChange={(v) => store.set({ blueprintOptions: { ...options, underlayOpacity: v } })} />
        <button aria-label="Reset View" title="Reset View" onClick={reset}><Icon name="scope" size={15} /></button>
      </div>
      {needsKey && <div className="notice">No satellite picture under the grid yet. It appears once imagery loads; check the internet connection if it doesn’t.</div>}
      <div className="controls-hint">Drag to orbit · Alt or right-drag, or two-finger scroll, to pan · wheel or pinch to zoom</div>
    </section>
  )
}
