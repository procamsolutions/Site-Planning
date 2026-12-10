// The picture under the 3D grid (Blueprint/BlueprintSync.swift): the floor plan, inverted to
// light-on-dark, or satellite imagery of the plan's surroundings.
import { createContext, useEffect, useState } from 'react'
import type { ProjectStore } from '../../shared/editor/store'
import { planBounds, type Rect } from '../../shared/geometry/bounds'
import type { FloorPlanImage } from '../floorplan'
import { imagerySource } from '../../shared/geometry/imagery'
import { composeImagery, MAP_CHANGED } from '../imagery'
import type { Underlay } from './scene'

export const UnderlayContext = createContext<Underlay | null>(null)

const MAX_TEXTURE = 4096
const MAP_PIXELS = 2048
const SNAP = 20
let images = 0

function load(url: string): Promise<HTMLImageElement> {
  const image = new Image()
  image.src = url
  return image.decode().then(() => image)
}

/** White paper → dark, dark linework → light. */
async function inverted(plan: FloorPlanImage): Promise<HTMLCanvasElement> {
  const image = await load(plan.url)
  const scale = Math.min(1, MAX_TEXTURE / Math.max(image.naturalWidth, image.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
  const context = canvas.getContext('2d')!
  context.fillStyle = 'white'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.drawImage(image, 0, 0, canvas.width, canvas.height)
  context.globalCompositeOperation = 'difference'
  context.fillRect(0, 0, canvas.width, canvas.height)
  return canvas
}

/** Snapped to 20 m so small edits don't fetch imagery again. */
export function satelliteRect(bounds: Rect): Rect {
  return {
    x: Math.floor(bounds.x / SNAP) * SNAP, y: Math.floor(bounds.y / SNAP) * SNAP,
    width: Math.ceil(bounds.width / SNAP + 1) * SNAP, height: Math.ceil(bounds.height / SNAP + 1) * SNAP,
  }
}

/** Builds the underlay while something 3D is on screen (`active`). */
export function useUnderlay(store: ProjectStore, plan: FloorPlanImage | null, active: boolean): Underlay | null {
  const { project } = store
  const isMap = project.canvasMode === 'map'
  const [hasKey, setHasKey] = useState(false)
  const [drawing, setDrawing] = useState<{ plan: FloorPlanImage; image: HTMLCanvasElement; key: string } | null>(null)
  const [satellite, setSatellite] = useState<Underlay | null>(null)

  useEffect(() => {
    const check = () => void window.api.mapStatus().then((s) => setHasKey(s.hasKey))
    check()
    window.addEventListener(MAP_CHANGED, check)
    return () => window.removeEventListener(MAP_CHANGED, check)
  }, [])

  useEffect(() => {
    if (!active || isMap || !plan || drawing?.plan === plan) return
    let current = true
    void inverted(plan).then((image) => { if (current) setDrawing({ plan, image, key: `plan:${++images}` }) }, () => {})
    return () => { current = false }
  }, [active, isMap, plan, drawing])

  const origin = isMap && active ? project.mapOrigin : undefined
  const rect = origin ? satelliteRect(planBounds(project, undefined, SNAP)) : null
  const source = imagerySource(hasKey), labels = store.mapLabels
  const request = origin && rect ? [source, labels, origin.latitude, origin.longitude, rect.x, rect.y, rect.width, rect.height].join(',') : ''
  useEffect(() => {
    if (!origin || !rect) return
    const key = `map:${request}`
    if (satellite?.key === key) return
    let current = true
    const scale = MAP_PIXELS / 3 / Math.max(rect.width, rect.height)
    void composeImagery(origin, rect, { width: rect.width * scale, height: rect.height * scale }, source, labels)
      .then(load)
      // Without network or imagery the blueprint just renders without it.
      .then((image) => { if (current) setSatellite({ key, image, rect, floorPlan: false }) }, () => { if (current) setSatellite(null) })
    return () => { current = false }
    // `request` stands for the origin and rectangle.
  }, [request]) // eslint-disable-line react-hooks/exhaustive-deps

  const [underlay, setUnderlay] = useState<Underlay | null>(null)
  const ppm = project.pixelsPerMeter
  useEffect(() => {
    if (isMap) setUnderlay(origin && satellite ? satellite : null)
    else if (plan && drawing?.plan === plan && ppm > 0) {
      const rect = { x: 0, y: 0, width: plan.width / ppm, height: plan.height / ppm }
      setUnderlay({ key: drawing.key, image: drawing.image, rect, floorPlan: true })
    } else setUnderlay(null)
  }, [isMap, satellite, drawing, plan, ppm, !!origin]) // eslint-disable-line react-hooks/exhaustive-deps
  return underlay
}
