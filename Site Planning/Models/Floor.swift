import Foundation

/// A level of the building. Walls, cameras, recorders and cables each belong to one floor.
nonisolated struct Floor: Identifiable, Codable, Hashable, Sendable {
    var id: UUID = UUID()
    var name: String
    /// Vertical order: 0 is the ground floor, positive levels are above it, negative are basements.
    var level: Int
    /// Floor-to-floor height, used to stack the floors in the 3D view.
    var heightMeters: Double = Floor.defaultHeightMeters

    static let defaultHeightMeters = 3.5

    /// Default label for a level, e.g. "Ground Floor", "Floor 3", "Basement", "Basement 2".
    static func defaultName(forLevel level: Int) -> String {
        switch level {
        case 0: "Ground Floor"
        case 1...: "Floor \(level + 1)"
        case -1: "Basement"
        default: "Basement \(-level)"
        }
    }

    static func ground() -> Floor { Floor(name: defaultName(forLevel: 0), level: 0) }
}

extension Floor {
    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let level = try c.decode(.level, default: 0)
        self.init(
            id: try c.decode(.id, default: UUID()),
            name: try c.decode(.name, default: Floor.defaultName(forLevel: level)),
            level: level,
            heightMeters: try c.decode(.heightMeters, default: Floor.defaultHeightMeters)
        )
    }
}
