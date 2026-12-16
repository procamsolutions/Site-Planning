import Foundation

/// Architecture exports for Smart Measure: a room schedule, a door and window schedule, and a
/// measurement report with every reading's raw text, exact value, source and status. Pure functions
/// of the project, in the same CSV format as the other schedules (BOM, CRLF); text a person typed
/// is made spreadsheet-safe. Mirrors windows-app/src/shared/export/architecture.ts.
nonisolated enum DimensionStatus: String, Sendable { case locked, verified, measured, pending, conflicting, estimated }

nonisolated enum ArchitectureExports {
    private static let sqftPerSqm = 10.763910416709722

    // MARK: Formatting

    private static func length(_ meters: Double, _ unit: MeasurementParser.Unit) -> String {
        MeasurementParser.format(micrometers: Int64((meters * 1e6).rounded()), unit: unit)
    }

    private static func area(_ sqm: Double, _ unit: MeasurementParser.Unit) -> String {
        unit == .feet ? String(format: "%.1f sq ft", sqm * sqftPerSqm) : String(format: "%.2f m²", sqm)
    }

    /// Spreadsheets run cells starting with = + - @ as formulas, so those get a leading apostrophe.
    private static func safe(_ value: String) -> String {
        guard let first = value.first, "=+-@\t\r".contains(first) else { return value }
        let isNumber = value.range(of: #"^[+-]?\d+(\.\d+)?$"#, options: .regularExpression) != nil
        return isNumber ? value : "'" + value
    }

    private static func document(_ lines: [[String]]) -> String {
        "\u{FEFF}" + lines.map { $0.map(InstallationSchedule.csvField).joined(separator: ",") }.joined(separator: "\r\n") + "\r\n"
    }

    // MARK: Status

    /// How well known a dimension is, from the readings and rules stored for it.
    static func dimensionStatus(in project: ProjectModel, wall id: UUID) -> DimensionStatus {
        if project.constraints.contains(where: { $0.locked && $0.kind == "wallLength" && $0.wallIDs.first == id }) { return .locked }
        return status(of: project.measurements.filter { $0.target?.kind == "wallLength" && $0.target?.ids.first == id })
    }

    static func dimensionStatus(in project: ProjectModel, opening id: UUID) -> DimensionStatus {
        let kinds: Set<String> = ["openingWidth", "openingHeight", "openingOffset", "sillHeight"]
        return status(of: project.measurements.filter { m in m.target.map { kinds.contains($0.kind.rawValue) && $0.ids.first == id } ?? false })
    }

    private static func status(of readings: [Reading]) -> DimensionStatus {
        if readings.contains(where: { $0.status == MeasurementStatus.conflicting }) { return .conflicting }
        if readings.contains(where: { $0.status == MeasurementStatus.pending }) { return .pending }
        guard let latest = readings.last else { return .estimated }
        return latest.status == MeasurementStatus.verified ? .verified : .measured
    }

    // MARK: Rooms

    private struct RoomInfo {
        var floorID: UUID
        var floorName: String
        var number: Int
        var room: WallTopology.Room
        var names: [UUID: String]
    }

    /// Every room of every floor, numbered per floor in the order the plan finds them.
    private static func rooms(of project: ProjectModel) -> [RoomInfo] {
        var out: [RoomInfo] = []
        for floor in project.floors {
            let walls = project.walls.filter { $0.floorID == floor.id }
            let topo = WallTopology(walls: walls)
            for (i, room) in topo.rooms().enumerated() {
                let ordered = room.wallIDs.compactMap { id in walls.first { $0.id == id } }
                let labels = MeasurementSurvey.names(for: ordered)
                var names: [UUID: String] = [:]
                for (w, label) in zip(ordered, labels) { names[w.id] = label }
                out.append(RoomInfo(floorID: floor.id, floorName: floor.name, number: i + 1, room: room, names: names))
            }
        }
        return out
    }

    static let roomCSVHeader = ["Floor", "Room", "Area", "Perimeter", "Ceiling Height", "Walls", "Walls Measured", "Shape"]

    static func roomScheduleCSV(_ project: ProjectModel, unit: MeasurementParser.Unit = .feet) -> String {
        let rows: [[String]] = rooms(of: project).map { info in
            let walls = info.room.wallIDs.compactMap { id in project.walls.first { $0.id == id } }
            let statuses = walls.map { dimensionStatus(in: project, wall: $0.id) }
            let measured = statuses.filter { $0 == .locked || $0 == .verified || $0 == .measured }.count
            let heights = walls.map(\.heightMeters)
            let ceiling: String = {
                guard let lo = heights.min(), let hi = heights.max() else { return "" }
                return lo == hi ? length(lo, unit) : "\(length(lo, unit)) to \(length(hi, unit))"
            }()
            let topo = WallTopology(walls: project.walls.filter { $0.floorID == info.floorID })
            let shape = MeasurementAdvisor.analyze(room: info.room, topo: topo, constraints: project.constraints.filter { $0.floorID == info.floorID })
            let wallText = zip(walls, statuses).map { "\(info.names[$0.id] ?? "Wall") \(length($0.lengthMeters, unit)) (\($1.rawValue))" }.joined(separator: "; ")
            return [
                safe(info.floorName), "Room \(info.number)", area(info.room.area, unit), length(info.room.perimeter, unit), ceiling,
                wallText, "\(measured) of \(walls.count)",
                shape.isFullyDetermined ? "Fully determined" : "\(shape.remainingShapeDOF) more measurement\(shape.remainingShapeDOF == 1 ? "" : "s") needed",
            ]
        }
        return document([roomCSVHeader] + rows)
    }

    // MARK: Doors and windows

    static let openingCSVHeader = ["Type", "Floor", "Wall", "Width", "Height", "Sill Height", "Center From Wall Start", "Status"]

    static func openingScheduleCSV(_ project: ProjectModel, unit: MeasurementParser.Unit = .feet) -> String {
        let all = rooms(of: project)
        func wallLabel(_ wall: WallSegment?) -> String {
            guard let wall else { return "" }
            if let home = all.first(where: { $0.names[wall.id] != nil }) { return "Room \(home.number) \(home.names[wall.id] ?? "")" }
            return "Wall \(length(wall.lengthMeters, unit))"
        }
        func floorName(_ wall: WallSegment?) -> String { safe(project.floor(id: wall?.floorID)?.name ?? "") }
        let doors: [[String]] = project.doors.map { d in
            let wall = project.walls.first { $0.id == d.wallID }
            return [d.kind.rawValue, floorName(wall), wallLabel(wall), length(d.widthMeters, unit), length(d.effectiveHeightMeters, unit), "",
                    length(d.centerOffsetMeters, unit), dimensionStatus(in: project, opening: d.id).rawValue]
        }
        let windows: [[String]] = project.windows.map { w in
            let wall = project.walls.first { $0.id == w.wallID }
            return ["Window", floorName(wall), wallLabel(wall), length(w.widthMeters, unit), length(w.heightMeters, unit), length(w.sillHeightMeters, unit),
                    length(w.centerOffsetMeters, unit), dimensionStatus(in: project, opening: w.id).rawValue]
        }
        return document([openingCSVHeader] + doors + windows)
    }

    // MARK: Measurement report

    static let measurementCSVHeader = [
        "Captured", "Floor", "Target", "Raw Text", "Value", "Value (m)", "Source", "Method", "Device", "Status", "Reference",
        "Uncertainty (mm)", "Replaces Earlier Reading", "Notes",
    ]

    private static let targetTitles: [String: String] = [
        "wallLength": "Wall length", "wallThickness": "Wall thickness", "wallHeight": "Wall height", "ceilingHeight": "Ceiling height",
        "diagonal": "Diagonal", "openingWidth": "Opening width", "openingHeight": "Opening height", "openingOffset": "Opening position",
        "sillHeight": "Sill height",
    ]

    private static func describe(_ target: MeasurementTarget?, in project: ProjectModel, rooms all: [RoomInfo]) -> String {
        guard let target else { return "Unassigned (inbox)" }
        let title = targetTitles[target.kind.rawValue] ?? target.kind.rawValue
        let home = all.first { info in target.ids.contains { info.names[$0] != nil } }
        if target.kind == "ceilingHeight" || target.kind == "diagonal" { return home.map { "\(title), Room \($0.number)" } ?? title }
        if let id = target.ids.first, let home, let name = home.names[id] { return "\(title), Room \(home.number) \(name)" }
        if let id = target.ids.first {
            let isDoor = project.doors.contains { $0.id == id }
            let wallID = project.doors.first { $0.id == id }?.wallID ?? project.windows.first { $0.id == id }?.wallID
            if let wallID {
                let what = isDoor ? "door" : "window"
                if let wallHome = all.first(where: { $0.names[wallID] != nil }), let name = wallHome.names[wallID] {
                    return "\(title) (\(what), Room \(wallHome.number) \(name))"
                }
                return "\(title) (\(what))"
            }
        }
        return title
    }

    /// Every reading, oldest first: what was typed or captured, the exact value, and where it went.
    static func measurementReportCSV(_ project: ProjectModel, unit: MeasurementParser.Unit = .feet) -> String {
        let all = rooms(of: project)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let rows: [[String]] = project.measurements.sorted { $0.capturedAt < $1.capturedAt }.map { m in
            [
                formatter.string(from: Date(timeIntervalSince1970: m.capturedAt)), safe(project.floor(id: m.floorID)?.name ?? ""),
                safe(describe(m.target, in: project, rooms: all)), safe(m.rawText),
                MeasurementParser.format(micrometers: m.valueMicrometers, unit: unit), String(format: "%.6f", Double(m.valueMicrometers) / 1e6),
                m.source.rawValue, m.method.rawValue, safe(m.deviceName ?? ""), m.status.rawValue, m.reference.rawValue,
                m.uncertaintyMicrometers.map { String(format: "%.3f", Double($0) / 1000) } ?? "",
                m.supersedesID == nil ? "" : "Yes", safe(m.notes),
            ]
        }
        return document([measurementCSVHeader] + rows)
    }
}
