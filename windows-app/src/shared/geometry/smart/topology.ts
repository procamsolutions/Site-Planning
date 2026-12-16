// Connectivity derived from wall coordinates. Mirrors `WallTopology.swift`.
//
// Walls do not store vertex IDs: two endpoints are the same corner only when they lie within
// VERTEX_TOLERANCE (1 mm), so walls that merely sit near one another are never merged. A T-junction
// is an endpoint that lies on another wall's interior. Nothing here modifies a project.
import type { Point, WallSegment, UUID } from '../../model/types'
import type { VertexRef } from '../../model/measure'

export const VERTEX_TOLERANCE = 0.001

export interface Attachment { vertex: number; host: UUID; distanceFromHostStart: number }

export interface Room {
  /** Walls around the room in order, each listed once per consecutive run. */
  wallIDs: UUID[]
  vertices: number[]
  /** Boundary vertices where the boundary turns. */
  corners: number[]
  signedArea: number
  area: number
  perimeter: number
}

export const refKey = (r: VertexRef) => `${r.wallID}:${r.end}`
export const wallLengthOf = (w: { start: Point; end: Point }) => Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1])

export class WallTopology {
  positions: Point[] = []
  incident: VertexRef[][] = []
  attachments: Attachment[] = []
  private vertexOf = new Map<string, number>()
  private wallById = new Map<UUID, WallSegment>()

  constructor(readonly walls: readonly WallSegment[]) {
    for (const w of walls) this.wallById.set(w.id, w)
    this.cluster()
    this.findAttachments()
  }

  vertex(ref: VertexRef): number | undefined { return this.vertexOf.get(refKey(ref)) }
  wall(id: UUID): WallSegment | undefined { return this.wallById.get(id) }

  verticesOf(wallID: UUID): [number, number] | undefined {
    const s = this.vertexOf.get(`${wallID}:0`), e = this.vertexOf.get(`${wallID}:1`)
    return s === undefined || e === undefined ? undefined : [s, e]
  }

  sharedVertex(a: UUID, b: UUID): number | undefined {
    const va = this.verticesOf(a), vb = this.verticesOf(b)
    if (!va || !vb) return undefined
    for (const v of va) if (v === vb[0] || v === vb[1]) return v
    return undefined
  }

  private cluster() {
    const cell = VERTEX_TOLERANCE * 2
    const parent: number[] = []
    const refs: VertexRef[] = []
    const points: Point[] = []
    for (const w of this.walls) {
      ;([[0, w.start], [1, w.end]] as const).forEach(([end, p]) => {
        refs.push({ wallID: w.id, end }); points.push(p); parent.push(parent.length)
      })
    }
    const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i] } return i }
    const grid = new Map<string, number[]>()
    points.forEach((p, i) => {
      const kx = Math.floor(p[0] / cell), ky = Math.floor(p[1] / cell)
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const j of grid.get(`${kx + dx},${ky + dy}`) ?? []) {
          if (Math.hypot(p[0] - points[j][0], p[1] - points[j][1]) <= VERTEX_TOLERANCE) parent[find(i)] = find(j)
        }
      }
      const key = `${kx},${ky}`
      grid.set(key, [...(grid.get(key) ?? []), i])
    })
    const index = new Map<number, number>()
    points.forEach((p, i) => {
      const root = find(i)
      let v = index.get(root)
      if (v === undefined) { v = this.positions.length; index.set(root, v); this.positions.push([p[0], p[1]]); this.incident.push([]) }
      this.vertexOf.set(refKey(refs[i]), v)
      this.incident[v].push(refs[i])
    })
  }

  private findAttachments() {
    this.positions.forEach((p, v) => {
      for (const w of this.walls) {
        if (this.incident[v].some((r) => r.wallID === w.id)) continue
        const dx = w.end[0] - w.start[0], dy = w.end[1] - w.start[1]
        const len = Math.hypot(dx, dy)
        if (len <= 1e-9) continue
        const t = ((p[0] - w.start[0]) * dx + (p[1] - w.start[1]) * dy) / len
        if (!(t > VERTEX_TOLERANCE && t < len - VERTEX_TOLERANCE)) continue
        const off = Math.abs(((p[0] - w.start[0]) * dy - (p[1] - w.start[1]) * dx) / len)
        if (off <= VERTEX_TOLERANCE) this.attachments.push({ vertex: v, host: w.id, distanceFromHostStart: t })
      }
    })
  }

  /** Enclosed rooms, by tracing faces of the planar graph (walls split at T-junctions). */
  rooms(): Room[] {
    interface Edge { a: number; b: number; wall: UUID }
    const edges: Edge[] = []
    const seen = new Set<string>()
    for (const w of this.walls) {
      const ends = this.verticesOf(w.id)
      if (!ends || ends[0] === ends[1]) continue
      const chain: [number, number][] = [[0, ends[0]], [wallLengthOf(w), ends[1]]]
      for (const at of this.attachments) if (at.host === w.id) chain.push([at.distanceFromHostStart, at.vertex])
      chain.sort((x, y) => x[0] - y[0])
      for (let i = 0; i < chain.length - 1; i++) {
        const a = chain[i][1], b = chain[i + 1][1]
        const key = `${Math.min(a, b)},${Math.max(a, b)}`
        if (a === b || seen.has(key)) continue
        seen.add(key)
        edges.push({ a, b, wall: w.id })
      }
    }
    const around: { to: number; edge: number; angle: number }[][] = this.positions.map(() => [])
    edges.forEach((e, i) => {
      const pa = this.positions[e.a], pb = this.positions[e.b]
      around[e.a].push({ to: e.b, edge: i, angle: Math.atan2(pb[1] - pa[1], pb[0] - pa[0]) })
      around[e.b].push({ to: e.a, edge: i, angle: Math.atan2(pa[1] - pb[1], pa[0] - pb[0]) })
    })
    around.forEach((list) => list.sort((x, y) => x.angle - y.angle))

    const used = new Set<string>()
    const rooms: Room[] = []
    for (const e of edges) {
      for (const [from, to] of [[e.a, e.b], [e.b, e.a]] as const) {
        if (used.has(`${from},${to}`)) continue
        const loop: [number, number, UUID][] = []
        let cu = from, cv = to, guard = 0
        while (!used.has(`${cu},${cv}`) && guard < edges.length * 2 + 4) {
          used.add(`${cu},${cv}`); guard++
          const edgeIndex = around[cu].find((n) => n.to === cv)!.edge
          loop.push([cu, cv, edges[edgeIndex].wall])
          const list = around[cv]
          const back = list.findIndex((n) => n.to === cu)
          if (back < 0) break
          const next = list[(back - 1 + list.length) % list.length]
          cu = cv; cv = next.to
        }
        if (loop.length < 3 || cu !== from || cv !== to) continue
        let area = 0, perimeter = 0
        for (const [a, b] of loop) {
          const p = this.positions[a], q = this.positions[b]
          area += p[0] * q[1] - q[0] * p[1]
          perimeter += Math.hypot(q[0] - p[0], q[1] - p[1])
        }
        area /= 2
        if (!(area > 1e-4)) continue
        const wallIDs: UUID[] = []
        for (const [, , w] of loop) if (wallIDs[wallIDs.length - 1] !== w) wallIDs.push(w)
        if (wallIDs.length > 1 && wallIDs[0] === wallIDs[wallIDs.length - 1]) wallIDs.pop()
        const verts = loop.map((l) => l[0])
        const corners: number[] = []
        verts.forEach((v, i) => {
          const p = this.positions[verts[(i + verts.length - 1) % verts.length]], q = this.positions[v], r = this.positions[verts[(i + 1) % verts.length]]
          const cross = (q[0] - p[0]) * (r[1] - q[1]) - (q[1] - p[1]) * (r[0] - q[0])
          const scale = Math.hypot(q[0] - p[0], q[1] - p[1]) * Math.hypot(r[0] - q[0], r[1] - q[1])
          if (scale > 0 && Math.abs(cross) / scale > 1e-4) corners.push(v)
        })
        rooms.push({ wallIDs, vertices: verts, corners, signedArea: area, area: Math.abs(area), perimeter })
      }
    }
    return rooms
  }
}

export const roomKey = (r: { wallIDs: UUID[] }) => [...r.wallIDs].sort().join('|')
