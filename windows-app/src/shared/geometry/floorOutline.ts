// Port of Blueprint/FloorOutline.swift.
import type { Point, WallSegment } from '../model/types'

const TOLERANCE = 0.05

export function outlineArea(polygon: Point[]): number {
  if (polygon.length <= 2) return 0
  return polygon.reduce((sum, p, i) => {
    const next = polygon[(i + 1) % polygon.length]
    return sum + p[0] * next[1] - next[0] * p[1]
  }, 0) / 2
}

const near = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= TOLERANCE

function splitAtJunctions(segments: [Point, Point][]): [Point, Point][] {
  const ends = segments.flatMap(([a, b]) => [a, b])
  return segments.flatMap(([a, b]) => {
    const dx = b[0] - a[0], dy = b[1] - a[1]
    const lengthSquared = dx * dx + dy * dy
    if (!(lengthSquared > TOLERANCE * TOLERANCE)) return []
    const length = Math.sqrt(lengthSquared)
    const cuts = ends.flatMap((p) => {
      const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSquared
      if (!(t * length > TOLERANCE && (1 - t) * length > TOLERANCE)) return []
      return Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / length <= TOLERANCE ? [t] : []
    }).sort((x, y) => x - y)
    const points: Point[] = [a, ...cuts.map((t): Point => [a[0] + dx * t, a[1] + dy * t]), b]
    return points.slice(1).map((p, i): [Point, Point] => [points[i], p])
  })
}

function simplified(polygon: Point[]): Point[] {
  const points = [...polygon]
  let changed = true
  while (changed && points.length > 3) {
    changed = false
    for (let i = 0; i < points.length; i++) {
      const before = points[(i + points.length - 1) % points.length]
      const after = points[(i + 1) % points.length]
      if (near(before, after)) {
        points.splice(i, 1)
        points.splice(i % points.length, 1)
        changed = true
        break
      }
    }
  }
  return points
}

function outerBoundary(component: number[], nodes: Point[], neighbors: Set<number>[]): Point[] | null {
  let start = component[0]
  for (const i of component) {
    const [x, y] = nodes[i], [sx, sy] = nodes[start]
    if (x !== sx ? x < sx : y < sy) start = i
  }
  const angle = (from: number, to: number) => Math.atan2(nodes[to][1] - nodes[from][1], nodes[to][0] - nodes[from][0])
  const nextNode = (node: number, backAngle: number, previous: number | null): number | null => {
    let best: { node: number; turn: number } | null = null
    for (const candidate of neighbors[node]) {
      let turn = backAngle - angle(node, candidate)
      while (turn <= 1e-9) turn += 2 * Math.PI
      if (candidate === previous) turn = 2 * Math.PI + 1
      if (!best || turn < best.turn) best = { node: candidate, turn }
    }
    return best?.node ?? null
  }
  const first = nextNode(start, Math.PI, null)
  if (first === null) return null
  const path = [start]
  let previous = start, current = first
  const edgeCount = component.reduce((sum, i) => sum + neighbors[i].size, 0)
  for (let step = 0; step <= edgeCount; step++) {
    if (current === start && nextNode(current, angle(current, previous), previous) === first) {
      return simplified(path.map((i) => nodes[i]))
    }
    path.push(current)
    const next = nextNode(current, angle(current, previous), previous)
    if (next === null) return null
    previous = current
    current = next
  }
  return null
}

export function floorOutlines(walls: WallSegment[]): Point[][] {
  const segments = splitAtJunctions(walls.map((w): [Point, Point] => [w.start, w.end]))
  const nodes: Point[] = []
  const neighbors: Set<number>[] = []
  const nodeFor = (p: Point) => {
    const found = nodes.findIndex((n) => near(n, p))
    if (found >= 0) return found
    nodes.push(p)
    neighbors.push(new Set())
    return nodes.length - 1
  }
  for (const [a, b] of segments) {
    const i = nodeFor(a), j = nodeFor(b)
    if (i === j) continue
    neighbors[i].add(j)
    neighbors[j].add(i)
  }
  const visited = new Set<number>()
  const result: Point[][] = []
  for (let seed = 0; seed < nodes.length; seed++) {
    if (visited.has(seed) || !neighbors[seed].size) continue
    const component: number[] = [], stack = [seed]
    visited.add(seed)
    while (stack.length) {
      const current = stack.pop()!
      component.push(current)
      for (const next of neighbors[current]) if (!visited.has(next)) { visited.add(next); stack.push(next) }
    }
    const outline = outerBoundary(component, nodes, neighbors)
    if (outline && Math.abs(outlineArea(outline)) > 0.5) result.push(outline)
  }
  return result
}
