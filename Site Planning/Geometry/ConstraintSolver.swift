import Foundation
import CoreGraphics

/// One scalar equation C(x) = 0 over the positions of a few vertices (units: meters).
nonisolated struct SolverRow {
    var vertices: [Int]
    var label: String
    /// The persisted constraint this row came from; `nil` for temporary rows (anchors, direction).
    var sourceID: UUID?
    var eval: @Sendable ([CGPoint]) -> Double
}

nonisolated struct SolveResult {
    var positions: [CGPoint]
    var converged: Bool
    var maxResidual: Double
    var iterations: Int
    /// Numerical rank of the constraint Jacobian at the solution.
    var rank: Int
    var residuals: [Double]
}

/// Solves hard geometric constraints for the smallest total vertex displacement.
///
/// Mathematics. With vertex coordinates x, constraint residuals C(x) and Jacobian J = ∂C/∂x
/// (central differences, so every constraint kind shares one code path), each Newton step is
///     Δx = −Jᵀ (J Jᵀ)⁺ C
/// the minimum-norm solution of J Δx = −C. Among all valid configurations it therefore picks the
/// one closest to the user's sketch, and a constraint is never traded against a preference: rows
/// are equations, not weighted penalties. (J Jᵀ)⁺ is a pseudo-inverse from a symmetric Jacobi
/// eigen-decomposition; its eigenvalue count above the threshold is the numerical rank, which
/// identifies redundant constraints (rank < rows, residual 0) and conflicts (residual stays > 0).
/// A converged solution is not necessarily unique: callers read degrees of freedom from `rank`.
nonisolated enum ConstraintSolver {
    static let fdStep = 1e-6
    static let rankThreshold = 1e-7

    static func residuals(_ rows: [SolverRow], at x: [CGPoint]) -> [Double] {
        rows.map { row in row.eval(row.vertices.map { x[$0] }) }
    }

    static func solve(positions: [CGPoint], rows: [SolverRow], tolerance: Double = 1e-10, maxIterations: Int = 80) -> SolveResult {
        var x = positions
        var c = residuals(rows, at: x)
        var rank = 0
        var iterations = 0
        func maxAbs(_ v: [Double]) -> Double { v.reduce(0) { max($0, abs($1)) } }
        guard !rows.isEmpty else { return SolveResult(positions: x, converged: true, maxResidual: 0, iterations: 0, rank: 0, residuals: []) }
        while iterations < maxIterations {
            let (jac, columns) = jacobian(rows, at: x)
            let (step, r) = minimumNormStep(jac: jac, columns: columns, residual: c)
            rank = r
            if maxAbs(c) < tolerance { break }
            iterations += 1
            // Backtracking line search on the residual norm.
            var alpha = 1.0
            var improved = false
            let before = maxAbs(c)
            for _ in 0..<12 {
                var trial = x
                for (vertex, (dx, dy)) in step {
                    trial[vertex] = CGPoint(x: Double(x[vertex].x) + alpha * dx, y: Double(x[vertex].y) + alpha * dy)
                }
                let tc = residuals(rows, at: trial)
                if maxAbs(tc) < before { x = trial; c = tc; improved = true; break }
                alpha /= 2
            }
            if !improved { break }
        }
        let (jac, columns) = jacobian(rows, at: x)
        rank = minimumNormStep(jac: jac, columns: columns, residual: c).1
        let m = maxAbs(c)
        return SolveResult(positions: x, converged: m < 1e-7, maxResidual: m, iterations: iterations, rank: rank, residuals: c)
    }

    /// Rank of the constraint Jacobian at `positions`.
    static func rank(positions: [CGPoint], rows: [SolverRow]) -> Int {
        guard !rows.isEmpty else { return 0 }
        let (jac, columns) = jacobian(rows, at: positions)
        return minimumNormStep(jac: jac, columns: columns, residual: Array(repeating: 0, count: rows.count)).1
    }

    // MARK: Linear algebra

    /// Dense row-major Jacobian over the vertices the rows touch, and the vertex of each column pair.
    private static func jacobian(_ rows: [SolverRow], at x: [CGPoint]) -> ([[Double]], [Int]) {
        var columnOf: [Int: Int] = [:]
        var columns: [Int] = []
        for row in rows { for v in row.vertices where columnOf[v] == nil { columnOf[v] = columns.count; columns.append(v) } }
        var jac = Array(repeating: Array(repeating: 0.0, count: columns.count * 2), count: rows.count)
        for (r, row) in rows.enumerated() {
            let base = row.vertices.map { x[$0] }
            for (k, v) in row.vertices.enumerated() {
                for axis in 0..<2 {
                    var plus = base, minus = base
                    if axis == 0 {
                        plus[k].x += fdStep; minus[k].x -= fdStep
                    } else {
                        plus[k].y += fdStep; minus[k].y -= fdStep
                    }
                    jac[r][columnOf[v]! * 2 + axis] += (row.eval(plus) - row.eval(minus)) / (2 * fdStep)
                }
            }
        }
        return (jac, columns)
    }

    private static func minimumNormStep(jac: [[Double]], columns: [Int], residual: [Double]) -> ([Int: (Double, Double)], Int) {
        let m = jac.count
        var a = Array(repeating: Array(repeating: 0.0, count: m), count: m)
        for i in 0..<m { for j in i..<m {
            var s = 0.0
            for k in 0..<jac[i].count { s += jac[i][k] * jac[j][k] }
            a[i][j] = s; a[j][i] = s
        } }
        let (values, vectors) = symmetricEigen(a)
        let top = values.max() ?? 0
        let threshold = max(top * rankThreshold, 1e-14)
        var rank = 0
        // y = V diag(1/λ) Vᵀ c
        var y = Array(repeating: 0.0, count: m)
        for (k, lambda) in values.enumerated() where lambda > threshold {
            rank += 1
            var dot = 0.0
            for i in 0..<m { dot += vectors[i][k] * residual[i] }
            for i in 0..<m { y[i] += vectors[i][k] * dot / lambda }
        }
        var step: [Int: (Double, Double)] = [:]
        for (col, vertex) in columns.enumerated() {
            var dx = 0.0, dy = 0.0
            for i in 0..<m { dx -= jac[i][col * 2] * y[i]; dy -= jac[i][col * 2 + 1] * y[i] }
            if dx != 0 || dy != 0 { step[vertex] = (dx, dy) }
        }
        return (step, rank)
    }

    /// Eigenvalues and eigenvectors (columns) of a symmetric matrix by cyclic Jacobi rotations.
    static func symmetricEigen(_ matrix: [[Double]]) -> ([Double], [[Double]]) {
        let n = matrix.count
        var a = matrix
        var v = (0..<n).map { i in (0..<n).map { $0 == i ? 1.0 : 0.0 } }
        for _ in 0..<60 {
            var off = 0.0
            for i in 0..<n { for j in (i + 1)..<max(n, i + 1) { off += a[i][j] * a[i][j] } }
            if off < 1e-24 { break }
            for p in 0..<n { for q in (p + 1)..<max(n, p + 1) {
                guard abs(a[p][q]) > 1e-300 else { continue }
                let theta = (a[q][q] - a[p][p]) / (2 * a[p][q])
                let t = (theta >= 0 ? 1.0 : -1.0) / (abs(theta) + (theta * theta + 1).squareRoot())
                let c = 1 / (t * t + 1).squareRoot(), s = t * c
                for k in 0..<n {
                    let akp = a[k][p], akq = a[k][q]
                    a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq
                }
                for k in 0..<n {
                    let apk = a[p][k], aqk = a[q][k]
                    a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk
                }
                for k in 0..<n {
                    let vkp = v[k][p], vkq = v[k][q]
                    v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq
                }
            } }
        }
        return ((0..<n).map { a[$0][$0] }, v)
    }
}
