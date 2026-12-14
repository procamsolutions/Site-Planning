import Foundation
import CoreGraphics

nonisolated enum CableType: String, Codable, CaseIterable, Sendable {
    case cat6 = "Cat6"
    case cat5e = "Cat5e"
    case coaxRG59 = "Coax RG59"
    case fiber = "Fiber"
}

/// A cable on the plan, usually from a recorder to a camera or office device.
///
/// `waypoints` is the full 2D route in meters. When a recorder is attached it's the first
/// point and an attached camera or office device is the last; either end can also be left open
/// (a cable drawn freehand). Use `ProjectModel.snapCableEndpoints()` after moving nodes.
nonisolated struct CableRun: Identifiable, Codable, Hashable, Sendable {
    static let metersToFeet = 3.280_84

    var id: UUID = UUID()
    /// Recorder at the start of the route, if one is attached.
    var recorderID: UUID?
    /// Camera at the end of the route, if one is attached.
    var cameraID: UUID?
    /// Office device (printer, phone…) at the end of the route, if one is attached instead of a camera.
    var deviceID: UUID?
    var waypoints: [CGPoint] = []
    var cableType: CableType = .cat6
    /// Total vertical rise/drop along the route (e.g. up a wall to a 3 m camera mount).
    var verticalRunMeters: Double = 0
    /// Extra length added for service loops and terminations, as a percentage.
    var slackPercentage: Double = 10
    /// Drawing color; `nil` uses the cable type's standard color.
    var color: PlanColor?
    /// Floor this belongs to; `nil` only in files from before floors existed.
    var floorID: UUID?

    /// Horizontal polyline length plus vertical runs, without slack.
    var routedLengthMeters: Double {
        let horizontal = zip(waypoints, waypoints.dropFirst()).reduce(0.0) { sum, segment in
            sum + Double(hypot(segment.1.x - segment.0.x, segment.1.y - segment.0.y))
        }
        return horizontal + max(0, verticalRunMeters)
    }

    /// Routed length including the service-loop slack.
    var totalLengthMeters: Double {
        routedLengthMeters * (1 + max(0, slackPercentage) / 100)
    }

    var totalLengthFeet: Double { totalLengthMeters * Self.metersToFeet }
}

extension CableRun {
    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            id: try c.decode(.id, default: UUID()),
            recorderID: try c.decodeIfPresent(UUID.self, forKey: .recorderID),
            cameraID: try c.decodeIfPresent(UUID.self, forKey: .cameraID),
            deviceID: try c.decodeIfPresent(UUID.self, forKey: .deviceID),
            waypoints: try c.decode(.waypoints, default: []),
            cableType: try c.decode(.cableType, default: .cat6),
            verticalRunMeters: try c.decode(.verticalRunMeters, default: 0),
            slackPercentage: try c.decode(.slackPercentage, default: 10),
            color: try c.decodeIfPresent(PlanColor.self, forKey: .color),
            floorID: try c.decodeIfPresent(UUID.self, forKey: .floorID)
        )
    }
}
