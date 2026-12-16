import Foundation
import CoreGraphics

/// Recommends the fewest additional measurements that fully determine a room's shape.
///
/// The shape of a polygon with n corners has 2n − 3 degrees of freedom once rigid motion is
/// ignored. Each independent constraint removes one; `rank(J)` of the existing constraints says how
/// many are already removed. A candidate measurement is useful only if adding it raises the rank,
/// so a measurement that merely repeats known information is never suggested. Candidates are tried
/// cheapest first (a wall length, then a diagonal, then an angle) and the loop repeats until no
/// freedom is left. Nothing is invented: suggestions are requests, never values.
nonisolated struct MeasurementSuggestion: Hashable, Sendable {
    nonisolated enum Kind: String, Sendable { case wallLength, diagonal, angle }
    var kind: Kind
    var key: String
    var wallID: UUID?
    var points: [VertexRef] = []
    /// Plan positions of the physical endpoints to highlight.
    var highlight: [CGPoint]
    var reason: String
}

nonisolated struct RoomCompleteness: Sendable {
    var cornerCount: Int
    var remainingShapeDOF: Int
    var suggestions: [MeasurementSuggestion]
    var isFullyDetermined: Bool { remainingShapeDOF == 0 }
}

nonisolated enum MeasurementAdvisor {
    static func analyze(room: WallTopology.Room, topo: WallTopology, constraints: [GeometryConstraint], skipped: Set<String> = []) -> RoomCompleteness {
        let corners = room.corners
        let n = corners.count
        guard n >= 3 else { return RoomCompleteness(cornerCount: n, remainingShapeDOF: 0, suggestions: []) }
        let cornerSet = Set(corners)
        var rows: [SolverRow] = []
        for c in constraints {
            guard let r = GeometryEngine.rows(for: c, topo: topo), !r.isEmpty, !["fixedPoint"].contains(c.kind.rawValue) else { continue }
            if r.allSatisfy({ Set($0.vertices).isSubset(of: cornerSet) }) { rows += r }
        }
        let positions = topo.positions
        func dof(_ rs: [SolverRow]) -> Int { max(0, 2 * n - 3 - ConstraintSolver.rank(positions: positions, rows: rs)) }
        var current = dof(rows)
        let start = current
        var out: [MeasurementSuggestion] = []

        // Candidates in cost order.
        var candidates: [(cost: Double, suggestion: MeasurementSuggestion, row: SolverRow)] = []
        for w in room.wallIDs {
            guard let (s, e) = topo.vertices(of: w), cornerSet.contains(s), cornerSet.contains(e) else { continue }
            let key = "wallLength:\(w.uuidString)"
            guard !skipped.contains(key) else { continue }
            let row = SolverRow(vertices: [s, e], label: "wallLength", sourceID: nil) { p in hypot(Double(p[1].x - p[0].x), Double(p[1].y - p[0].y)) - 1 }
            candidates.append((1, MeasurementSuggestion(kind: .wallLength, key: key, wallID: w, highlight: [topo.positions[s], topo.positions[e]], reason: "Measure this wall to fix its length."), row))
        }
        for i in 0..<n { for j in (i + 1)..<n {
            let a = corners[i], b = corners[j]
            if (j == i + 1) || (i == 0 && j == n - 1) { continue }  // adjacent corners are wall lengths
            let key = "diagonal:\(a)-\(b)"
            guard !skipped.contains(key) else { continue }
            guard let ra = topo.incident[a].first, let rb = topo.incident[b].first else { continue }
            let length = hypot(Double(positions[b].x - positions[a].x), Double(positions[b].y - positions[a].y))
            let row = SolverRow(vertices: [a, b], label: "distance", sourceID: nil) { p in hypot(Double(p[1].x - p[0].x), Double(p[1].y - p[0].y)) - 1 }
            candidates.append((2 + length / 100, MeasurementSuggestion(kind: .diagonal, key: key, points: [ra, rb], highlight: [positions[a], positions[b]],
                reason: "Measure diagonally between these two corners to determine the room's actual shape."), row))
        } }
        candidates.sort { $0.cost < $1.cost }

        var used = Set<String>()
        while current > 0 {
            var picked = false
            for cand in candidates where !used.contains(cand.suggestion.key) {
                let trial = rows + [cand.row]
                let d = dof(trial)
                if d < current {
                    rows = trial; current = d; used.insert(cand.suggestion.key); out.append(cand.suggestion); picked = true; break
                }
            }
            if !picked { break }
        }
        _ = start
        return RoomCompleteness(cornerCount: n, remainingShapeDOF: dof(roomRows(constraints, topo, cornerSet)), suggestions: out)
    }

    private static func roomRows(_ constraints: [GeometryConstraint], _ topo: WallTopology, _ cornerSet: Set<Int>) -> [SolverRow] {
        var rows: [SolverRow] = []
        for c in constraints {
            guard let r = GeometryEngine.rows(for: c, topo: topo), !r.isEmpty, c.kind != "fixedPoint" else { continue }
            if r.allSatisfy({ Set($0.vertices).isSubset(of: cornerSet) }) { rows += r }
        }
        return rows
    }
}
