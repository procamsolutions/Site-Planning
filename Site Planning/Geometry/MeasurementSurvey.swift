import Foundation

/// One step of a guided survey.
nonisolated struct SurveyItem: Identifiable, Hashable, Sendable {
    nonisolated enum State: String, Sendable { case pending, done, skipped }
    var key: String
    var label: String
    var target: MeasurementTarget
    var state: State
    var id: String { key }
}

/// Builds the checklist for a room from its walls, openings and the advisor, and marks items done
/// from the measurements already stored. Because progress is derived, an interrupted survey resumes
/// exactly where it stopped, and the list follows the plan if walls or openings change.
nonisolated enum MeasurementSurvey {
    static func items(for survey: Survey, in project: ProjectModel) -> [SurveyItem] {
        let walls = project.walls.filter { survey.wallIDs.contains($0.id) }
        let topo = WallTopology(walls: project.walls.filter { $0.floorID == survey.floorID })
        let skipped = Set(survey.skippedKeys)
        // Pending and conflicting readings are kept but do not count as done.
        let measured = project.measurements.filter { $0.target != nil && $0.status != MeasurementStatus.pending && $0.status != MeasurementStatus.conflicting }
        var items: [SurveyItem] = []

        func add(_ key: String, _ label: String, _ target: MeasurementTarget) {
            let done = measured.contains { m in
                guard let t = m.target, t.kind == target.kind, t.ids == target.ids, t.points == target.points else { return false }
                return !measured.contains { $0.supersedesID == m.id }
            }
            items.append(SurveyItem(key: key, label: label, target: target, state: done ? .done : skipped.contains(key) ? .skipped : .pending))
        }

        let ordered = orderedWalls(survey.wallIDs, walls: walls)
        let labels = names(for: ordered)
        for (i, w) in ordered.enumerated() {
            add("wallLength:\(w.id.uuidString)", "\(labels[i]) wall length", MeasurementTarget(kind: "wallLength", ids: [w.id]))
        }
        add("ceilingHeight", "Ceiling height", MeasurementTarget(kind: "ceilingHeight", ids: survey.wallIDs))
        for (i, w) in ordered.enumerated() {
            for d in project.doors where d.wallID == w.id {
                add("doorWidth:\(d.id)", "Door width (\(labels[i]))", MeasurementTarget(kind: "openingWidth", ids: [d.id]))
                add("doorHeight:\(d.id)", "Door height (\(labels[i]))", MeasurementTarget(kind: "openingHeight", ids: [d.id]))
                add("doorOffset:\(d.id)", "Door position (\(labels[i]))", MeasurementTarget(kind: "openingOffset", ids: [d.id]))
            }
            for win in project.windows where win.wallID == w.id {
                add("windowWidth:\(win.id)", "Window width (\(labels[i]))", MeasurementTarget(kind: "openingWidth", ids: [win.id]))
                add("windowHeight:\(win.id)", "Window height (\(labels[i]))", MeasurementTarget(kind: "openingHeight", ids: [win.id]))
                add("windowSill:\(win.id)", "Window sill height (\(labels[i]))", MeasurementTarget(kind: "sillHeight", ids: [win.id]))
                add("windowOffset:\(win.id)", "Window position (\(labels[i]))", MeasurementTarget(kind: "openingOffset", ids: [win.id]))
            }
        }
        // Items the user added, then the order they chose.
        for c in survey.customItems { add(c.key, c.label, c.target) }
        // Diagonals the advisor says are still needed once every wall length is known.
        if let room = topo.rooms().first(where: { Set($0.wallIDs) == Set(survey.wallIDs) }) {
            var assumed = project.constraints.filter { $0.floorID == survey.floorID }
            for w in room.wallIDs where !assumed.contains(where: { $0.kind == "wallLength" && $0.wallIDs.first == w }) {
                assumed.append(GeometryConstraint(kind: "wallLength", wallIDs: [w], value: 1))
            }
            // The advisor is told about wall lengths via placeholder rows only to find what else is missing.
            let rest = MeasurementAdvisor.analyze(room: room, topo: topo, constraints: assumed, skipped: skipped)
            for s in rest.suggestions where s.kind != .wallLength {
                add(s.key, s.kind == .diagonal ? "Diagonal between highlighted corners" : "Corner angle", MeasurementTarget(kind: s.kind == .diagonal ? "diagonal" : "angle", ids: s.wallID.map { [$0] } ?? [], points: s.points))
            }
        }
        return MeasurementSurvey.ordered(items, by: survey.order)
    }

    /// Items in the user's order; anything they have not placed follows in the generated order.
    static func ordered(_ items: [SurveyItem], by order: [String]) -> [SurveyItem] {
        guard !order.isEmpty else { return items }
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        return items.enumerated().sorted { a, b in
            let ra = rank[a.element.key] ?? Int.max, rb = rank[b.element.key] ?? Int.max
            return ra == rb ? a.offset < b.offset : ra < rb
        }.map(\.element)
    }

    static func nextPending(_ items: [SurveyItem]) -> SurveyItem? { items.first { $0.state == .pending } }

    /// Compass names by which side of the room's center each wall lies on (plan +y points south);
    /// two walls on one side are numbered.
    static func names(for walls: [WallSegment]) -> [String] {
        guard !walls.isEmpty else { return [] }
        let mids = walls.map { (Double($0.start.x + $0.end.x) / 2, Double($0.start.y + $0.end.y) / 2) }
        let cx = mids.map(\.0).reduce(0, +) / Double(mids.count), cy = mids.map(\.1).reduce(0, +) / Double(mids.count)
        let base: [String] = mids.map { m in
            let dx = m.0 - cx, dy = m.1 - cy
            return abs(dx) > abs(dy) ? (dx > 0 ? "East" : "West") : (dy > 0 ? "South" : "North")
        }
        var seen: [String: Int] = [:]
        return base.map { name in
            let total = base.filter { $0 == name }.count
            seen[name, default: 0] += 1
            return total > 1 ? "\(name) \(seen[name]!)" : name
        }
    }

    /// Walls ordered around the room, starting from the first one given.
    static func orderedWalls(_ ids: [UUID], walls: [WallSegment]) -> [WallSegment] {
        ids.compactMap { id in walls.first { $0.id == id } }
    }
}
