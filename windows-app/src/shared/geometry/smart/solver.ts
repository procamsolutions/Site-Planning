// Solves hard geometric constraints for the smallest total vertex displacement. Mirrors
// `ConstraintSolver.swift`.
//
// With vertex coordinates x, constraint residuals C(x) and Jacobian J = ∂C/∂x (central differences,
// so every constraint kind shares one code path), each Newton step is
//     Δx = −Jᵀ (J Jᵀ)⁺ C
// the minimum-norm solution of J Δx = −C. Among all valid configurations it picks the one closest to
// the sketch, and a constraint is never traded against a preference: rows are equations, not
// weighted penalties. (J Jᵀ)⁺ comes from a symmetric Jacobi eigen-decomposition; the number of
// eigenvalues above the threshold is the numerical rank, which separates redundant constraints
// (rank < rows, residual 0) from conflicts (residual stays > 0).
import type { Point } from '../../model/types'

export interface SolverRow {
  vertices: number[]
  label: string
  /** The persisted constraint this row came from; undefined for temporary rows (anchors, direction). */
  sourceID?: string
  eval: (p: Point[]) => number
}

export interface SolveResult { positions: Point[]; converged: boolean; maxResidual: number; iterations: number; rank: number; residuals: number[] }

const FD_STEP = 1e-6
const RANK_THRESHOLD = 1e-7

const maxAbs = (v: number[]) => v.reduce((m, x) => Math.max(m, Math.abs(x)), 0)
export const residuals = (rows: SolverRow[], x: Point[]) => rows.map((r) => r.eval(r.vertices.map((v) => x[v])))

function jacobian(rows: SolverRow[], x: Point[]): { jac: number[][]; columns: number[] } {
  const columnOf = new Map<number, number>()
  const columns: number[] = []
  for (const row of rows) for (const v of row.vertices) if (!columnOf.has(v)) { columnOf.set(v, columns.length); columns.push(v) }
  const jac = rows.map(() => new Array<number>(columns.length * 2).fill(0))
  rows.forEach((row, r) => {
    const base = row.vertices.map((v) => x[v])
    row.vertices.forEach((v, k) => {
      for (const axis of [0, 1] as const) {
        const plus = base.map((p) => [p[0], p[1]] as Point), minus = base.map((p) => [p[0], p[1]] as Point)
        plus[k][axis] += FD_STEP; minus[k][axis] -= FD_STEP
        jac[r][columnOf.get(v)! * 2 + axis] += (row.eval(plus) - row.eval(minus)) / (2 * FD_STEP)
      }
    })
  })
  return { jac, columns }
}

/** Eigenvalues and eigenvectors (as columns) of a symmetric matrix by cyclic Jacobi rotations. */
export function symmetricEigen(matrix: number[][]): { values: number[]; vectors: number[][] } {
  const n = matrix.length
  const a = matrix.map((r) => [...r])
  const v: number[][] = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)))
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i][j] * a[i][j]
    if (off < 1e-24) break
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      if (Math.abs(a[p][q]) <= 1e-300) continue
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q])
      const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
      const c = 1 / Math.sqrt(t * t + 1), s = t * c
      for (let k = 0; k < n; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq }
      for (let k = 0; k < n; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk }
      for (let k = 0; k < n; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq }
    }
  }
  return { values: a.map((r, i) => r[i]), vectors: v }
}

function minimumNormStep(jac: number[][], columns: number[], residual: number[]): { step: Map<number, [number, number]>; rank: number } {
  const m = jac.length
  const a = Array.from({ length: m }, () => new Array<number>(m).fill(0))
  for (let i = 0; i < m; i++) for (let j = i; j < m; j++) {
    let s = 0
    for (let k = 0; k < jac[i].length; k++) s += jac[i][k] * jac[j][k]
    a[i][j] = s; a[j][i] = s
  }
  const { values, vectors } = symmetricEigen(a)
  const top = Math.max(0, ...values)
  const threshold = Math.max(top * RANK_THRESHOLD, 1e-14)
  let rank = 0
  const y = new Array<number>(m).fill(0)
  values.forEach((lambda, k) => {
    if (!(lambda > threshold)) return
    rank++
    let dot = 0
    for (let i = 0; i < m; i++) dot += vectors[i][k] * residual[i]
    for (let i = 0; i < m; i++) y[i] += (vectors[i][k] * dot) / lambda
  })
  const step = new Map<number, [number, number]>()
  columns.forEach((vertex, col) => {
    let dx = 0, dy = 0
    for (let i = 0; i < m; i++) { dx -= jac[i][col * 2] * y[i]; dy -= jac[i][col * 2 + 1] * y[i] }
    if (dx !== 0 || dy !== 0) step.set(vertex, [dx, dy])
  })
  return { step, rank }
}

export function solve(positions: Point[], rows: SolverRow[], tolerance = 1e-10, maxIterations = 80): SolveResult {
  let x = positions.map((p) => [p[0], p[1]] as Point)
  let c = residuals(rows, x)
  if (rows.length === 0) return { positions: x, converged: true, maxResidual: 0, iterations: 0, rank: 0, residuals: [] }
  let iterations = 0
  while (iterations < maxIterations) {
    const { jac, columns } = jacobian(rows, x)
    const { step } = minimumNormStep(jac, columns, c)
    if (maxAbs(c) < tolerance) break
    iterations++
    let alpha = 1
    let improved = false
    const before = maxAbs(c)
    for (let i = 0; i < 12; i++) {
      const trial = x.map((p) => [p[0], p[1]] as Point)
      for (const [vertex, [dx, dy]] of step) { trial[vertex][0] = x[vertex][0] + alpha * dx; trial[vertex][1] = x[vertex][1] + alpha * dy }
      const tc = residuals(rows, trial)
      if (maxAbs(tc) < before) { x = trial; c = tc; improved = true; break }
      alpha /= 2
    }
    if (!improved) break
  }
  const { jac, columns } = jacobian(rows, x)
  const rank = minimumNormStep(jac, columns, c).rank
  const m = maxAbs(c)
  return { positions: x, converged: m < 1e-7, maxResidual: m, iterations, rank, residuals: c }
}

/** Rank of the constraint Jacobian at `positions`. */
export function rankOf(positions: Point[], rows: SolverRow[]): number {
  if (rows.length === 0) return 0
  const { jac, columns } = jacobian(rows, positions)
  return minimumNormStep(jac, columns, new Array(rows.length).fill(0)).rank
}
