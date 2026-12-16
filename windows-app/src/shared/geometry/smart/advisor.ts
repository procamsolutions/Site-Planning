// Recommends the fewest additional measurements that fully determine a room's shape. Mirrors
// `MeasurementAdvisor.swift`.
//
// The shape of a polygon with n corners has 2n − 3 degrees of freedom once rigid motion is ignored.
// Each independent constraint removes one; rank(J) of the existing constraints says how many are
// already removed. A candidate is useful only if adding it raises the rank, so a measurement that
// repeats known information is never suggested. Candidates are tried cheapest first (a wall length,
// then a diagonal) until no freedom is left. Suggestions are requests, never values.
import type { Point, UUID } from '../../model/types'
import type { GeometryConstraint, VertexRef } from '../../model/measure'
import type { Room, WallTopology } from './topology'
import { rowsFor } from './engine'
import { rankOf, type SolverRow } from './solver'

export interface MeasurementSuggestion {
  kind: 'wallLength' | 'diagonal'
  key: string
  wallID?: UUID
  points: VertexRef[]
  /** Plan positions of the physical endpoints to highlight. */
  highlight: Point[]
  reason: string
}

export interface RoomCompleteness { cornerCount: number; remainingShapeDOF: number; suggestions: MeasurementSuggestion[]; isFullyDetermined: boolean }

export function analyzeRoom(room: Room, topo: WallTopology, constraints: GeometryConstraint[], skipped: ReadonlySet<string> = new Set()): RoomCompleteness {
  const corners = room.corners
  const n = corners.length
  if (n < 3) return { cornerCount: n, remainingShapeDOF: 0, suggestions: [], isFullyDetermined: true }
  const cornerSet = new Set(corners)
  const collect = () => {
    const rows: SolverRow[] = []
    for (const c of constraints) {
      if (c.kind === 'fixedPoint') continue
      const r = rowsFor(c, topo)
      if (r && r.length > 0 && r.every((row) => row.vertices.every((v) => cornerSet.has(v)))) rows.push(...r)
    }
    return rows
  }
  const positions = topo.positions
  const dof = (rs: SolverRow[]) => Math.max(0, 2 * n - 3 - rankOf(positions, rs))
  let rows = collect()
  let current = dof(rows)

  const candidates: { cost: number; suggestion: MeasurementSuggestion; row: SolverRow }[] = []
  for (const w of room.wallIDs) {
    const ends = topo.verticesOf(w)
    if (!ends || !cornerSet.has(ends[0]) || !cornerSet.has(ends[1])) continue
    const key = `wallLength:${w}`
    if (skipped.has(key)) continue
    candidates.push({ cost: 1, row: { vertices: [ends[0], ends[1]], label: 'wallLength', eval: (p) => Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) - 1 },
      suggestion: { kind: 'wallLength', key, wallID: w, points: [], highlight: [positions[ends[0]], positions[ends[1]]], reason: 'Measure this wall to fix its length.' } })
  }
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    if (j === i + 1 || (i === 0 && j === n - 1)) continue   // adjacent corners are wall lengths
    const a = corners[i], b = corners[j]
    const key = `diagonal:${a}-${b}`
    if (skipped.has(key) || !topo.incident[a][0] || !topo.incident[b][0]) continue
    const length = Math.hypot(positions[b][0] - positions[a][0], positions[b][1] - positions[a][1])
    candidates.push({ cost: 2 + length / 100, row: { vertices: [a, b], label: 'distance', eval: (p) => Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) - 1 },
      suggestion: { kind: 'diagonal', key, points: [topo.incident[a][0], topo.incident[b][0]], highlight: [positions[a], positions[b]],
        reason: "Measure diagonally between these two corners to determine the room's actual shape." } })
  }
  candidates.sort((x, y) => x.cost - y.cost)

  const suggestions: MeasurementSuggestion[] = []
  const used = new Set<string>()
  while (current > 0) {
    let picked = false
    for (const cand of candidates) {
      if (used.has(cand.suggestion.key)) continue
      const trial = [...rows, cand.row]
      const d = dof(trial)
      if (d < current) { rows = trial; current = d; used.add(cand.suggestion.key); suggestions.push(cand.suggestion); picked = true; break }
    }
    if (!picked) break
  }
  const remaining = dof(collect())
  return { cornerCount: n, remainingShapeDOF: remaining, suggestions, isFullyDetermined: remaining === 0 }
}
