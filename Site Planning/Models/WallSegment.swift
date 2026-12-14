import Foundation
import CoreGraphics

nonisolated enum WallKind: String, Codable, CaseIterable, Sendable {
    case fullWall = "Full Wall"
    case doorway = "Doorway"
    case lowFence = "Low Fence"

    /// Only full-height walls block a camera's view; cameras see through doorways and over low fences.
    var occludesView: Bool { self == .fullWall }
}

/// A wall or obstruction used for cable routing and to occlude camera coverage.
nonisolated struct WallSegment: Identifiable, Codable, Hashable, Sendable {
    var id: UUID = UUID()
    var start: CGPoint
    var end: CGPoint
    var kind: WallKind = .fullWall
    var heightMeters: Double = 2.8
    var thicknessMeters: Double = WallSegment.defaultThicknessMeters
    /// Drawing color on the 2D plan; `nil` picks automatically (dark on floor plans, white on satellite).
    var color: PlanColor?
    /// Floor this belongs to; `nil` only in files from before floors existed.
    var floorID: UUID?

    static let defaultThicknessMeters = 0.03

    var lengthMeters: Double { Double(hypot(end.x - start.x, end.y - start.y)) }
}

extension WallSegment {
    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            id: try c.decode(.id, default: UUID()),
            start: try c.decode(CGPoint.self, forKey: .start),
            end: try c.decode(CGPoint.self, forKey: .end),
            kind: try c.decode(.kind, default: .fullWall),
            heightMeters: try c.decode(.heightMeters, default: 2.8),
            thicknessMeters: try c.decode(.thicknessMeters, default: WallSegment.defaultThicknessMeters),
            color: try c.decodeIfPresent(PlanColor.self, forKey: .color),
            floorID: try c.decodeIfPresent(UUID.self, forKey: .floorID)
        )
    }
}
