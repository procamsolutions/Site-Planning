// Port of Canvas/CanvasViewport.swift. view = offset + R(content × zoom).
import type { Point } from '../model/types'

export interface Size { width: number; height: number }
export interface Viewport { zoom: number; offset: Point; rotation: number }

export const ZOOM_RANGE = [0.1, 8] as const
export const newViewport = (rotation = 0): Viewport => ({ zoom: 1, offset: [0, 0], rotation })

export function toView(v: Viewport, content: Point): Point {
  const x = content[0] * v.zoom, y = content[1] * v.zoom
  const c = Math.cos(v.rotation), s = Math.sin(v.rotation)
  return [v.offset[0] + x * c - y * s, v.offset[1] + x * s + y * c]
}

export function toContent(v: Viewport, view: Point): Point {
  const dx = view[0] - v.offset[0], dy = view[1] - v.offset[1]
  const c = Math.cos(v.rotation), s = Math.sin(v.rotation)
  return [(dx * c + dy * s) / v.zoom, (-dx * s + dy * c) / v.zoom]
}

export function viewBounds(v: Viewport, size: Size): { x: number; y: number; width: number; height: number } {
  const corners: Point[] = [[0, 0], [size.width, 0], [0, size.height], [size.width, size.height]]
  const mapped = corners.map((p) => toView(v, p))
  const xs = mapped.map((p) => p[0]), ys = mapped.map((p) => p[1])
  const x = Math.min(...xs), y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

function pin(v: Viewport, content: Point, at: Point): Viewport {
  const placed = toView({ ...v, offset: [0, 0] }, content)
  return { ...v, offset: [at[0] - placed[0], at[1] - placed[1]] }
}

const clampZoom = (z: number) => Math.min(Math.max(z, ZOOM_RANGE[0]), ZOOM_RANGE[1])

export function setZoom(v: Viewport, zoom: number, anchor: Point): Viewport {
  if (!(Number.isFinite(zoom) && zoom > 0)) return v
  const content = toContent(v, anchor)
  return pin({ ...v, zoom: clampZoom(zoom) }, content, anchor)
}
export const zoomBy = (v: Viewport, factor: number, anchor: Point): Viewport => setZoom(v, v.zoom * factor, anchor)

export function setRotation(v: Viewport, rotation: number, pivot: Point): Viewport {
  if (!Number.isFinite(rotation)) return v
  const content = toContent(v, pivot)
  return pin({ ...v, rotation }, content, pivot)
}

export const panBy = (v: Viewport, dx: number, dy: number): Viewport => ({ ...v, offset: [v.offset[0] + dx, v.offset[1] + dy] })

export function fit(v: Viewport, content: Size, view: Size, fillFraction = 0.95): Viewport {
  if (!(content.width > 0 && content.height > 0 && view.width > 0 && view.height > 0)) return v
  const c = Math.abs(Math.cos(v.rotation)), s = Math.abs(Math.sin(v.rotation))
  const boxWidth = content.width * c + content.height * s
  const boxHeight = content.width * s + content.height * c
  const zoom = clampZoom(Math.min(view.width / boxWidth, view.height / boxHeight) * fillFraction)
  return pin({ ...v, zoom }, [content.width / 2, content.height / 2], [view.width / 2, view.height / 2])
}

export function constrain(v: Viewport, content: Size, view: Size, margin = 64): Viewport {
  const b = viewBounds(v, content)
  const mx = Math.min(margin, b.width), my = Math.min(margin, b.height)
  const minX = Math.min(Math.max(b.x, mx - b.width), view.width - mx)
  const minY = Math.min(Math.max(b.y, my - b.height), view.height - my)
  return panBy(v, minX - b.x, minY - b.y)
}
