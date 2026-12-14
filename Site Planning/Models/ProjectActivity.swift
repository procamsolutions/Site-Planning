import Foundation
import CoreGraphics

/// One entry in a project's history: who changed it, when, and a summary of what changed
/// ("Added 2 cameras; deleted 1 wall"). Consecutive edits by the same person within a short
/// while share an entry. Saved in the project file, so everyone who opens it sees the history.
///
/// This is an audit aid, not a security record: anyone who can edit the file could edit it.
nonisolated struct ProjectActivity: Identifiable, Codable, Hashable, Sendable {
    var id: UUID = UUID()
    /// When the change was last made.
    var at: Date
    /// The account's employee ID, e.g. E-7K3QX9.
    var employeeID: String
    var name: String
    var summary: String
}

extension ProjectActivity {
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(.id, default: UUID())
        at = try c.decode(.at, default: Date(timeIntervalSince1970: 0))
        employeeID = try c.decode(.employeeID, default: "")
        name = try c.decode(.name, default: "")
        summary = try c.decode(.summary, default: "")
    }
}

/// Describes what changed between two versions of a project, in plain words.
nonisolated enum ProjectChangeSummary {
    private struct Tally { var added = 0, changed = 0, deleted = 0 }

    private static func tally<Item: Identifiable & Equatable>(_ old: [Item], _ new: [Item]) -> Tally {
        let before = Dictionary(old.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let after = Dictionary(new.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var t = Tally()
        for (id, item) in after {
            if let previous = before[id] { if previous != item { t.changed += 1 } } else { t.added += 1 }
        }
        t.deleted = before.keys.filter { after[$0] == nil }.count
        return t
    }

    private static func phrase(_ n: Int, _ singular: String, _ plural: String) -> String { "\(n) \(n == 1 ? singular : plural)" }

    /// Nil when nothing a person would notice changed.
    static func describe(from old: ProjectModel, to new: ProjectModel) -> String? {
        let kinds: [(Tally, String, String)] = [
            (tally(old.cameras, new.cameras), "camera", "cameras"),
            (tally(old.recorders, new.recorders), "recorder", "recorders"),
            (tally(old.devices, new.devices), "office device", "office devices"),
            (tally(old.walls, new.walls), "wall", "walls"),
            (tally(old.doors, new.doors), "door", "doors"),
            (tally(old.cableRuns, new.cableRuns), "cable", "cables"),
            (tally(old.photos, new.photos), "photo", "photos"),
            (tally(old.floors, new.floors), "floor", "floors"),
        ]
        var parts: [String] = []
        for (verb, keyPath) in [("Added", \Tally.added), ("changed", \Tally.changed), ("deleted", \Tally.deleted)] {
            let items = kinds.filter { $0.0[keyPath: keyPath] > 0 }.map { phrase($0.0[keyPath: keyPath], $0.1, $0.2) }
            if !items.isEmpty { parts.append("\(parts.isEmpty ? verb.capitalized : verb.lowercased()) \(items.joined(separator: ", "))") }
        }
        if old.floorPlanImageData != new.floorPlanImageData { parts.append(new.floorPlanImageData == nil ? "removed the floor plan" : "replaced the floor plan") }
        if old.pixelsPerMeter != new.pixelsPerMeter { parts.append("recalibrated the scale") }
        if old.name != new.name { parts.append("renamed the project") }
        if old.mapRegion != new.mapRegion || old.mapOrigin != new.mapOrigin || old.canvasMode != new.canvasMode {
            parts.append("changed the map")
        }
        guard !parts.isEmpty else { return nil }
        var text = parts.joined(separator: "; ")
        text = text.prefix(1).uppercased() + text.dropFirst()
        return text
    }
}

extension ProjectActivity {
    /// The entry still being written: who, and the project as it was when they started.
    nonisolated struct Pending: Sendable {
        var id: UUID
        var employeeID: String
        var name: String
        var baseline: ProjectModel
        var isFirst: Bool
    }

    /// `history` with the pending entry written in (added, updated, or removed if its changes
    /// were undone), summarising the changes from its baseline to `current`.
    nonisolated static func merging(_ pending: Pending?, into history: [ProjectActivity],
                                    current: ProjectModel, at date: Date = .now) -> [ProjectActivity] {
        guard let pending else { return history }
        var summary = ProjectChangeSummary.describe(from: pending.baseline, to: current)
        if pending.isFirst, let text = summary { summary = "Created the project. \(text)" }
        var result = history
        if let index = result.firstIndex(where: { $0.id == pending.id }) {
            if let summary {
                result[index].summary = summary
                result[index].at = date
                result[index].name = pending.name
            } else {
                result.remove(at: index)
            }
        } else if let summary {
            result.append(ProjectActivity(id: pending.id, at: date, employeeID: pending.employeeID, name: pending.name, summary: summary))
        }
        return result
    }
}
