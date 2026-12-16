import Foundation
import CoreGraphics

nonisolated enum Anchor: String, Sendable, CaseIterable { case start, end, center, auto }

nonisolated enum Resolution: String, Sendable {
    case remeasure, keepPending, reviewPrevious, replaceExisting, unlockConstraint, captureDiagonal, chooseAnchor, resizeOpening
}

/// Why a proposed edit was refused, in architectural terms. The project is never touched.
nonisolated struct Diagnosis: Sendable {
    nonisolated enum Reason: String, Sendable {
        case invalidValue, unknownTarget, conflict, cannotSolve, degenerateWall, selfIntersection, roomInverted
        case openingInvalid, locked, connectivityLost
    }
    var reason: Reason
    var message: String
    var affectedWallIDs: [UUID] = []
    var conflictingConstraintIDs: [UUID] = []
    var resolutions: [Resolution] = []
}

nonisolated struct GeometryDiff: Sendable {
    struct Move: Sendable { var refs: [VertexRef]; var from: CGPoint; var to: CGPoint }
    var moves: [Move] = []
    var changedWallIDs: [UUID] = []
    var changedOpeningIDs: [UUID] = []
    var affectedRoomCount = 0
    var maxDisplacement: Double = 0
}

nonisolated struct SolveAnalysis: Sendable {
    var rowCount = 0
    var rank = 0
    /// Constraints beyond what is needed (rank < rows with no residual).
    var redundantRows = 0
    /// Degrees of freedom the shape still has after this solve (rigid motion excluded).
    var remainingShapeDOF = 0
    var iterations = 0
}

nonisolated struct GeometryProposal: Sendable {
    var project: ProjectModel
    var diff: GeometryDiff
    var analysis: SolveAnalysis
    var baseSignature: Int
    var measurementID: UUID?
    var constraintID: UUID?
}

nonisolated enum GeometryOutcome: Sendable {
    case proposed(GeometryProposal)
    case failed(Diagnosis)
}

nonisolated struct PrecisionRequest: Sendable {
    var floorID: UUID?
    /// The rule to impose. Its `value` is meters (radians for `angle`).
    var constraint: GeometryConstraint
    var anchor: Anchor = .auto
    /// The reading behind the edit, if any. Kept raw and unchanged in the project.
    var reading: Reading?
    /// Keep the constraint so later edits honour it. Set when it is locked or a measurement backs it.
    var persist: Bool = false
    /// The user has agreed to replace a locked or verified value on the same target.
    var replaceExisting: Bool = false
    var displayUnit: MeasurementParser.Unit = .feet
}

/// Applies one precision edit as a transaction: build constraints → solve → validate → diff.
/// `propose` is a pure function of its inputs; committing is a single assignment of
/// `proposal.project`, so a failed or stale proposal can never leave partial geometry behind.
nonisolated enum GeometryEngine {
    static let residualTolerance = 1e-6
    static let minimumWallLength = 0.01

    static func signature(of project: ProjectModel) -> Int {
        var h = Hasher()
        h.combine(project.walls); h.combine(project.doors); h.combine(project.windows)
        h.combine(project.constraints); h.combine(project.measurements)
        return h.finalize()
    }

    // MARK: Propose

    static func propose(_ request: PrecisionRequest, in project: ProjectModel) -> GeometryOutcome {
        let floorID = request.floorID
        let floorWalls = project.walls.filter { $0.floorID == floorID }
        let topo = WallTopology(walls: floorWalls)
        var constraint = request.constraint
        constraint.floorID = floorID

        if let v = constraint.value, !v.isFinite { return .failed(invalid("That value isn't a valid number.")) }
        switch constraint.kind.rawValue {
        case "wallLength", "distance":
            guard let v = constraint.value, v >= minimumWallLength, v <= 300 else {
                return .failed(invalid("A length must be between 1 cm and 300 m."))
            }
        default: break
        }

        guard var rowsForNew = rows(for: constraint, topo: topo) else {
            return .failed(Diagnosis(reason: .unknownTarget, message: "That wall or corner no longer exists on this floor.", resolutions: [.remeasure]))
        }

        // An existing rule on the same target with a different value needs the user's say-so.
        let existing = project.constraints.filter { $0.floorID == floorID && sameTarget($0, constraint) }
        if let old = existing.first(where: { ($0.locked || isVerified($0, project)) && abs(($0.value ?? 0) - (constraint.value ?? 0)) > residualTolerance }),
           !request.replaceExisting {
            return .failed(Diagnosis(
                reason: .locked,
                message: "\(describe(constraint, topo, request.displayUnit).capitalizedFirst) is \(old.locked ? "locked" : "verified") at \(format(old.value ?? 0, old, request.displayUnit)). The new reading, \(format(constraint.value ?? 0, constraint, request.displayUnit)), conflicts with it.",
                affectedWallIDs: constraint.wallIDs, conflictingConstraintIDs: [old.id],
                resolutions: [.remeasure, .keepPending, .reviewPrevious, .replaceExisting]))
        }
        let kept = project.constraints.filter { c in c.floorID != floorID || !existing.contains(where: { $0.id == c.id }) }
        let persisted = kept.filter { $0.floorID == floorID }

        // Rows: stored constraints, the new one, implicit structure, temporary anchors.
        var all: [SolverRow] = []
        var placed: [UUID: Bool] = [:]
        for c in persisted {
            if let r = rows(for: c, topo: topo) { all += r; placed[c.id] = true }
        }
        for i in rowsForNew.indices { rowsForNew[i].sourceID = nil }
        let newRows = rowsForNew + temporaryRows(for: constraint, anchor: request.anchor, topo: topo, persisted: persisted)

        // Only the connected set of constraints that the edit touches is solved.
        let selected = connectedRows(seed: newRows, pool: all, topo: topo)
        let system = selected.rows
        let solved = ConstraintSolver.solve(positions: topo.positions, rows: system)
        guard solved.converged else {
            return .failed(diagnoseFailure(request: request, constraint: constraint, topo: topo, system: system, persisted: persisted))
        }

        // Write the new coordinates back to every wall end of each moved vertex.
        var newWalls = project.walls
        let indexByID = Dictionary(uniqueKeysWithValues: newWalls.enumerated().map { ($1.id, $0) })
        var moves: [GeometryDiff.Move] = []
        var changed = Set<UUID>()
        for v in topo.positions.indices {
            let old = topo.positions[v], now = solved.positions[v]
            guard hypot(Double(now.x - old.x), Double(now.y - old.y)) > 1e-12 else { continue }
            moves.append(.init(refs: topo.incident[v], from: old, to: now))
            for ref in topo.incident[v] {
                guard let i = indexByID[ref.wallID] else { continue }
                if ref.end == 0 { newWalls[i].start = now } else { newWalls[i].end = now }
                changed.insert(ref.wallID)
            }
        }

        // Openings keep their physical width and their offset from the reference end.
        var newDoors = project.doors, newWindows = project.windows
        var changedOpenings = Set<UUID>()
        let fromEnd = Set(persisted.filter { $0.kind == "openingOffset" && $0.refs.first?.end == 1 }.compactMap(\.openingID))
        for id in changed {
            guard let w0 = project.walls.first(where: { $0.id == id }), let w1 = newWalls.first(where: { $0.id == id }) else { continue }
            let delta = w1.lengthMeters - w0.lengthMeters
            for i in newDoors.indices where newDoors[i].wallID == id && fromEnd.contains(newDoors[i].id) {
                newDoors[i].centerOffsetMeters += delta; changedOpenings.insert(newDoors[i].id)
            }
            for i in newWindows.indices where newWindows[i].wallID == id && fromEnd.contains(newWindows[i].id) {
                newWindows[i].centerOffsetMeters += delta; changedOpenings.insert(newWindows[i].id)
            }
        }

        var next = project
        next.walls = newWalls; next.doors = newDoors; next.windows = newWindows

        // Persist the constraint and the raw reading.
        var storedConstraintID: UUID?
        var storedMeasurementID: UUID?
        next.constraints = kept
        if var m = request.reading {
            if let old = existing.compactMap({ $0.measurementID }).first, m.supersedesID == nil { m.supersedesID = old }
            if m.floorID == nil { m.floorID = floorID }
            if m.target == nil { m.target = target(of: constraint) }
            storedMeasurementID = m.id
            next.measurements.removeAll { $0.id == m.id }   // re-assigning an inbox reading replaces it
            next.measurements.append(m)
            constraint.measurementID = m.id
        }
        if request.persist || request.reading != nil && constraint.locked {
            next.constraints.append(constraint); storedConstraintID = constraint.id
        }

        if let bad = validate(before: project, after: next, floorID: floorID, changed: changed, topoBefore: topo, unit: request.displayUnit) {
            return .failed(bad)
        }

        var diff = GeometryDiff(moves: moves, changedWallIDs: Array(changed), changedOpeningIDs: Array(changedOpenings))
        diff.maxDisplacement = moves.map { hypot(Double($0.to.x - $0.from.x), Double($0.to.y - $0.from.y)) }.max() ?? 0
        let roomsBefore = topo.rooms()
        diff.affectedRoomCount = roomsBefore.filter { !$0.key.isDisjoint(with: changed) }.count

        let n = Set(selected.rows.flatMap(\.vertices)).count
        var analysis = SolveAnalysis(rowCount: system.count, rank: solved.rank, iterations: solved.iterations)
        analysis.redundantRows = max(0, system.count - solved.rank)
        analysis.remainingShapeDOF = max(0, 2 * n - 3 - shapeRank(rows: system, positions: solved.positions))
        return .proposed(GeometryProposal(project: next, diff: diff, analysis: analysis, baseSignature: signature(of: project), measurementID: storedMeasurementID, constraintID: storedConstraintID))
    }

    /// A proposal is only valid for the project revision it was computed from.
    static func isStale(_ proposal: GeometryProposal, against project: ProjectModel) -> Bool {
        proposal.baseSignature != signature(of: project)
    }

    // MARK: Rows

    private static func dist(_ a: CGPoint, _ b: CGPoint) -> Double { hypot(Double(b.x - a.x), Double(b.y - a.y)) }

    /// Equations for a constraint, or nil when something it names is missing.
    static func rows(for c: GeometryConstraint, topo: WallTopology) -> [SolverRow]? {
        let id = c.id
        func v(_ ref: VertexRef) -> Int? { topo.vertex(ref) }
        switch c.kind.rawValue {
        case "wallLength":
            guard let w = c.wallIDs.first, let (s, e) = topo.vertices(of: w), let value = c.value, s != e else { return nil }
            return [SolverRow(vertices: [s, e], label: "wallLength", sourceID: id) { p in dist(p[0], p[1]) - value }]
        case "distance":
            guard c.refs.count == 2, let a = v(c.refs[0]), let b = v(c.refs[1]), let value = c.value, a != b else { return nil }
            return [SolverRow(vertices: [a, b], label: "distance", sourceID: id) { p in dist(p[0], p[1]) - value }]
        case "horizontal", "vertical":
            guard c.refs.count == 2, let a = v(c.refs[0]), let b = v(c.refs[1]), a != b else { return nil }
            let horizontal = c.kind == "horizontal"
            return [SolverRow(vertices: [a, b], label: c.kind.rawValue, sourceID: id) { p in Double(horizontal ? p[0].y - p[1].y : p[0].x - p[1].x) }]
        case "fixedPoint":
            guard let r = c.refs.first, let a = v(r), let x = c.value, let y = c.value2 else { return nil }
            return [SolverRow(vertices: [a], label: "fixedX", sourceID: id) { p in Double(p[0].x) - x },
                    SolverRow(vertices: [a], label: "fixedY", sourceID: id) { p in Double(p[0].y) - y }]
        case "angle", "parallel", "perpendicular":
            guard c.wallIDs.count == 2, let s = topo.sharedVertex(c.wallIDs[0], c.wallIDs[1]),
                  let (a0, a1) = topo.vertices(of: c.wallIDs[0]), let (b0, b1) = topo.vertices(of: c.wallIDs[1]) else { return nil }
            let o1 = a0 == s ? a1 : a0, o2 = b0 == s ? b1 : b0
            guard o1 != s, o2 != s, o1 != o2 else { return nil }
            let lc = (dist(topo.positions[s], topo.positions[o1]) + dist(topo.positions[s], topo.positions[o2])) / 2
            let kind = c.kind.rawValue
            let target = c.value ?? 0
            return [SolverRow(vertices: [s, o1, o2], label: kind, sourceID: id) { p in
                let u = (Double(p[1].x - p[0].x), Double(p[1].y - p[0].y)), w = (Double(p[2].x - p[0].x), Double(p[2].y - p[0].y))
                let cross = u.0 * w.1 - u.1 * w.0, dot = u.0 * w.0 + u.1 * w.1
                let n = max(hypot(u.0, u.1) * hypot(w.0, w.1), 1e-12)
                switch kind {
                case "parallel": return cross / n * lc
                case "perpendicular": return dot / n * lc
                default:
                    var d = atan2(cross, dot) - target
                    // Direction-aware: the sketch decides which side the angle opens to.
                    while d > .pi { d -= 2 * .pi }
                    while d < -.pi { d += 2 * .pi }
                    return d * lc
                }
            }]
        case "rectangle":
            guard c.wallIDs.count == 4 else { return nil }
            var corners: [Int] = []
            for i in 0..<4 { guard let s = topo.sharedVertex(c.wallIDs[i], c.wallIDs[(i + 1) % 4]) else { return nil }; corners.append(s) }
            guard Set(corners).count == 4 else { return nil }
            let lc = (0..<4).map { dist(topo.positions[corners[$0]], topo.positions[corners[($0 + 1) % 4]]) }.reduce(0, +) / 4
            return (0..<3).map { i in
                let a = corners[i], b = corners[(i + 1) % 4], d = corners[(i + 2) % 4]
                return SolverRow(vertices: [a, b, d], label: "rectangle", sourceID: id) { p in
                    let u = (Double(p[1].x - p[0].x), Double(p[1].y - p[0].y)), w = (Double(p[2].x - p[1].x), Double(p[2].y - p[1].y))
                    return (u.0 * w.0 + u.1 * w.1) / max(hypot(u.0, u.1) * hypot(w.0, w.1), 1e-12) * lc
                }
            }
        case "openingOffset":
            return []
        default:
            return nil
        }
    }

    /// Anchor rows plus rows that keep the edited wall on its original line.
    private static func temporaryRows(for c: GeometryConstraint, anchor: Anchor, topo: WallTopology, persisted: [GeometryConstraint]) -> [SolverRow] {
        var out: [SolverRow] = []
        func pin(_ vertex: Int) {
            let p = topo.positions[vertex]
            out.append(SolverRow(vertices: [vertex], label: "anchorX", sourceID: nil) { q in Double(q[0].x - p.x) })
            out.append(SolverRow(vertices: [vertex], label: "anchorY", sourceID: nil) { q in Double(q[0].y - p.y) })
        }
        var ends: (Int, Int)?
        if c.kind == "wallLength", let w = c.wallIDs.first { ends = topo.vertices(of: w) }
        if c.kind == "distance", c.refs.count == 2, let a = topo.vertex(c.refs[0]), let b = topo.vertex(c.refs[1]) { ends = (a, b) }
        guard let (s, e) = ends else { return out }

        // Keep the two points on the line they were on, so a length change never rotates the wall.
        let ps = topo.positions[s], pe = topo.positions[e]
        let len = dist(ps, pe)
        if len > 1e-9 {
            let nx = -Double(pe.y - ps.y) / len, ny = Double(pe.x - ps.x) / len
            out.append(SolverRow(vertices: [s, e], label: "direction", sourceID: nil) { q in
                Double(q[1].x - q[0].x) * nx + Double(q[1].y - q[0].y) * ny
            })
        }
        func pinned(_ vertex: Int) -> Int {
            persisted.reduce(0) { $0 + (rows(for: $1, topo: topo)?.contains(where: { $0.vertices.contains(vertex) && $0.label != "wallLength" }) == true ? 1 : 0) }
        }
        switch anchor {
        case .start: pin(s)
        case .end: pin(e)
        case .center: break
        case .auto:
            // Hold the end that is more tied down; otherwise move the end with fewer walls on it.
            let ps_ = pinned(s), pe_ = pinned(e)
            if ps_ != pe_ { pin(ps_ > pe_ ? s : e) }
            else if topo.incident[s].count != topo.incident[e].count { pin(topo.incident[s].count > topo.incident[e].count ? s : e) }
            else { pin(s) }
        }
        return out
    }

    /// The rows of `pool` reachable from `seed` through shared vertices, plus the attachment rows
    /// that keep T-junction vertices on their host walls.
    private static func connectedRows(seed: [SolverRow], pool: [SolverRow], topo: WallTopology) -> (rows: [SolverRow], vertices: Set<Int>) {
        var vertices = Set(seed.flatMap(\.vertices))
        var chosen = seed
        var remaining = pool
        var extraAttachment = Set<Int>()
        var progress = true
        while progress {
            progress = false
            var i = 0
            while i < remaining.count {
                if !vertices.isDisjoint(with: remaining[i].vertices) {
                    chosen.append(remaining[i]); vertices.formUnion(remaining[i].vertices); remaining.remove(at: i); progress = true
                } else { i += 1 }
            }
            // A T-junction slides along its host when either end of the host moves.
            for at in topo.attachments where !extraAttachment.contains(at.vertex) {
                guard let (hs, he) = topo.vertices(of: at.host), vertices.contains(hs) || vertices.contains(he) else { continue }
                extraAttachment.insert(at.vertex)
                let len = max(dist(topo.positions[hs], topo.positions[he]), 1e-9)
                chosen.append(SolverRow(vertices: [at.vertex, hs, he], label: "attachment", sourceID: nil) { p in
                    let dx = Double(p[2].x - p[1].x), dy = Double(p[2].y - p[1].y)
                    let l = max(hypot(dx, dy), 1e-9)
                    return (Double(p[0].x - p[1].x) * dy - Double(p[0].y - p[1].y) * dx) / l
                })
                vertices.formUnion([at.vertex, hs, he]); progress = true
            }
        }
        return (chosen, vertices)
    }

    /// Rank of the shape constraints only (anchors and direction rows describe placement, not shape).
    private static func shapeRank(rows: [SolverRow], positions: [CGPoint]) -> Int {
        ConstraintSolver.rank(positions: positions, rows: rows.filter { !["anchorX", "anchorY", "fixedX", "fixedY"].contains($0.label) })
    }

    // MARK: Validation

    private static func validate(before: ProjectModel, after: ProjectModel, floorID: UUID?, changed: Set<UUID>, topoBefore: WallTopology, unit: MeasurementParser.Unit) -> Diagnosis? {
        let walls = after.walls.filter { $0.floorID == floorID }
        for w in walls where changed.contains(w.id) {
            guard [w.start.x, w.start.y, w.end.x, w.end.y].allSatisfy({ $0.isFinite }) else {
                return Diagnosis(reason: .invalidValue, message: "The result isn't a valid shape.", affectedWallIDs: [w.id])
            }
            if w.lengthMeters < minimumWallLength {
                return Diagnosis(reason: .degenerateWall, message: "That would collapse a wall to almost nothing.", affectedWallIDs: [w.id], resolutions: [.chooseAnchor, .remeasure])
            }
        }
        let topoAfter = WallTopology(walls: walls)
        // Corners that were joined must still be joined.
        for refs in topoBefore.incident where refs.count > 1 {
            let vs = Set(refs.compactMap { topoAfter.vertex($0) })
            if vs.count > 1 { return Diagnosis(reason: .connectivityLost, message: "That would pull connected walls apart.", affectedWallIDs: refs.map(\.wallID), resolutions: [.chooseAnchor]) }
        }
        // No new crossings.
        let beforeWalls = Dictionary(uniqueKeysWithValues: before.walls.map { ($0.id, $0) })
        for w in walls where changed.contains(w.id) {
            for o in walls where o.id != w.id {
                if properCrossing(w, o) && !(beforeWalls[w.id].map { b in beforeWalls[o.id].map { properCrossing(b, $0) } ?? false } ?? false) {
                    return Diagnosis(reason: .selfIntersection, message: "That would make walls cross each other.", affectedWallIDs: [w.id, o.id], resolutions: [.chooseAnchor, .remeasure])
                }
            }
        }
        // A room must not turn inside out or disappear.
        let roomsBefore = Dictionary(topoBefore.rooms().map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        let roomsAfter = Dictionary(topoAfter.rooms().map { ($0.key, $0) }, uniquingKeysWith: { a, _ in a })
        for (key, _) in roomsBefore where !key.isDisjoint(with: changed) && roomsAfter[key] == nil {
            return Diagnosis(reason: .roomInverted, message: "That would turn a room inside out or break it open.", affectedWallIDs: Array(key), resolutions: [.chooseAnchor, .remeasure])
        }
        // Openings must fit their wall and not overlap, if they did before.
        for id in changed {
            guard let w = after.walls.first(where: { $0.id == id }), let wb = before.walls.first(where: { $0.id == id }) else { continue }
            if let issue = openingIssue(in: after, wall: w, unit: unit), openingIssue(in: before, wall: wb, unit: unit) == nil {
                return Diagnosis(reason: .openingInvalid, message: issue, affectedWallIDs: [id], resolutions: [.resizeOpening, .chooseAnchor, .remeasure])
            }
        }
        return nil
    }

    static func openingIssue(in p: ProjectModel, wall: WallSegment, unit: MeasurementParser.Unit) -> String? {
        let len = wall.lengthMeters
        var spans: [(Double, Double)] = []
        for d in p.doors where d.wallID == wall.id { spans.append((d.centerOffsetMeters - d.widthMeters / 2, d.centerOffsetMeters + d.widthMeters / 2)) }
        for w in p.windows where w.wallID == wall.id { spans.append((w.centerOffsetMeters - w.widthMeters / 2, w.centerOffsetMeters + w.widthMeters / 2)) }
        for s in spans where s.0 < -1e-6 || s.1 > len + 1e-6 {
            return "A door or window would no longer fit on its wall, which would be \(MeasurementParser.format(micrometers: Int64(len * 1e6), unit: unit)) long."
        }
        let sorted = spans.sorted { $0.0 < $1.0 }
        for i in 1..<max(sorted.count, 1) where sorted[i].0 < sorted[i - 1].1 - 1e-6 { return "Two openings on a wall would overlap." }
        return nil
    }

    private static func properCrossing(_ a: WallSegment, _ b: WallSegment) -> Bool {
        func cross(_ o: CGPoint, _ p: CGPoint, _ q: CGPoint) -> Double { Double((p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x)) }
        let eps = 1e-9
        let d1 = cross(a.start, a.end, b.start), d2 = cross(a.start, a.end, b.end)
        let d3 = cross(b.start, b.end, a.start), d4 = cross(b.start, b.end, a.end)
        return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
    }

    // MARK: Diagnosis

    private static func diagnoseFailure(request: PrecisionRequest, constraint: GeometryConstraint, topo: WallTopology, system: [SolverRow], persisted: [GeometryConstraint]) -> Diagnosis {
        // Find which stored constraint, if removed, lets the system solve.
        let ids = Array(Set(system.compactMap(\.sourceID)))
        var culprits: [UUID] = []
        for id in ids {
            let without = system.filter { $0.sourceID != id }
            if ConstraintSolver.solve(positions: topo.positions, rows: without).converged { culprits.append(id) }
        }
        let unit = request.displayUnit
        var message = "\(describe(constraint, topo, unit).capitalizedFirst) can't be \(format(constraint.value ?? 0, constraint, unit)): it conflicts with \(listCulprits(culprits, persisted: persisted, topo: topo, unit: unit))."
        if culprits.isEmpty {
            message = "These dimensions can't form a valid shape. Check that each measurement was taken between the points it was assigned to."
        }
        return Diagnosis(reason: culprits.isEmpty ? .cannotSolve : .conflict, message: message,
                         affectedWallIDs: constraint.wallIDs, conflictingConstraintIDs: culprits,
                         resolutions: [.remeasure, .keepPending, .reviewPrevious, .unlockConstraint, .captureDiagonal])
    }

    /// Names the rules that stand in the way, in plain language.
    private static func listCulprits(_ ids: [UUID], persisted: [GeometryConstraint], topo: WallTopology, unit: MeasurementParser.Unit) -> String {
        let parts: [String] = ids.compactMap { id in
            guard let c = persisted.first(where: { $0.id == id }) else { return nil }
            let state = c.locked ? "locked " : ""
            switch c.kind.rawValue {
            case "wallLength": return "the \(state)\(format(c.value ?? 0, c, unit)) wall"
            case "distance": return "the \(state)\(format(c.value ?? 0, c, unit)) diagonal"
            case "angle": return "the \(state)\(format(c.value ?? 0, c, unit)) corner"
            case "rectangle": return "this room's rectangular shape"
            case "fixedPoint": return "a fixed corner"
            default: return "a \(c.kind.rawValue) rule"
            }
        }
        switch parts.count {
        case 0: return "the existing rules"
        case 1: return parts[0]
        default: return parts.dropLast().joined(separator: ", ") + " and " + parts.last!
        }
    }

    private static func invalid(_ message: String) -> Diagnosis { Diagnosis(reason: .invalidValue, message: message, resolutions: [.remeasure]) }

    private static func sameTarget(_ a: GeometryConstraint, _ b: GeometryConstraint) -> Bool {
        guard a.kind == b.kind else { return false }
        switch a.kind.rawValue {
        case "wallLength": return a.wallIDs.first == b.wallIDs.first
        case "distance": return Set(a.refs) == Set(b.refs)
        case "angle", "parallel", "perpendicular": return Set(a.wallIDs) == Set(b.wallIDs)
        case "rectangle": return Set(a.wallIDs) == Set(b.wallIDs)
        case "openingOffset": return a.openingID == b.openingID
        default: return false
        }
    }

    private static func isVerified(_ c: GeometryConstraint, _ p: ProjectModel) -> Bool {
        guard let id = c.measurementID, let m = p.measurements.first(where: { $0.id == id }) else { return false }
        return m.status == MeasurementStatus.verified
    }

    private static func target(of c: GeometryConstraint) -> MeasurementTarget {
        switch c.kind.rawValue {
        case "wallLength": return MeasurementTarget(kind: "wallLength", ids: c.wallIDs)
        case "distance": return MeasurementTarget(kind: "diagonal", points: c.refs)
        default: return MeasurementTarget(kind: c.kind, ids: c.wallIDs)
        }
    }

    private static func format(_ value: Double, _ c: GeometryConstraint, _ unit: MeasurementParser.Unit) -> String {
        if c.kind == "angle" { return String(format: "%.1f°", value * 180 / .pi) }
        return MeasurementParser.format(micrometers: Int64((value * 1e6).rounded()), unit: unit)
    }

    private static func describe(_ c: GeometryConstraint, _ topo: WallTopology, _ unit: MeasurementParser.Unit) -> String {
        switch c.kind.rawValue {
        case "wallLength":
            if let w = c.wallIDs.first.flatMap({ topo.wall($0) }) {
                return "the \(MeasurementParser.format(micrometers: Int64((w.lengthMeters * 1e6).rounded()), unit: unit)) wall"
            }
            return "this wall"
        case "distance": return "the distance between these corners"
        case "angle": return "this corner"
        default: return "this dimension"
        }
    }
}

extension String {
    nonisolated var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}
