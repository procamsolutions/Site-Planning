// `BlueprintGeometry.planBounds`: everything in the project, padded, at least 20 m square.
import type { Point, Project } from '../model/types'

export interface Rect { x: number; y: number; width: number; height: number }

export function planBounds(p: Project, extra?: Rect, margin = 6): Rect {
  const points: Point[] = [
    ...p.cameras.map((c) => c.position), ...p.recorders.map((r) => r.position), ...p.devices.map((d) => d.position),
    ...p.walls.flatMap((w) => [w.start, w.end]), ...p.cableRuns.flatMap((c) => c.waypoints),
  ]
  if (extra) points.push([extra.x, extra.y], [extra.x + extra.width, extra.y + extra.height])
  if (!points.length) return { x: -15, y: -15, width: 30, height: 30 }
  let [minX, minY] = points[0], [maxX, maxY] = points[0]
  for (const [x, y] of points) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x)
    minY = Math.min(minY, y); maxY = Math.max(maxY, y)
  }
  const width = Math.max(maxX - minX + 2 * margin, 20), height = Math.max(maxY - minY + 2 * margin, 20)
  return { x: (minX + maxX) / 2 - width / 2, y: (minY + maxY) / 2 - height / 2, width, height }
}
