import Foundation
import CoreGraphics

/// A window in a wall. Like a door it belongs to the wall and sits `centerOffsetMeters` along it,
/// measured from the wall's start point; unlike a door it starts above the floor, at the sill.
/// (Named `WallWindow` so it doesn't clash with SwiftUI's `Window` scene.)
nonisolated struct WallWindow: Identifiable, Codable, Hashable, Sendable {
    static let defaultWidthMeters = 1.2
    static let defaultSillHeightMeters = 0.9
    static let defaultHeightMeters = 1.2

    var id: UUID = UUID()
    var wallID: UUID
    var widthMeters: Double = WallWindow.defaultWidthMeters
    var centerOffsetMeters: Double
    /// Height of the bottom of the glass above the floor.
    var sillHeightMeters: Double = WallWindow.defaultSillHeightMeters
    /// Height of the opening itself, from the sill to the head.
    var heightMeters: Double = WallWindow.defaultHeightMeters
    /// Two units side by side with a center mullion.
    var isDouble: Bool = false

    enum CodingKeys: String, CodingKey {
        case id, wallID, widthMeters, centerOffsetMeters, sillHeightMeters, heightMeters, isDouble
    }

    /// Height of the top of the opening above the floor.
    var headHeightMeters: Double { sillHeightMeters + heightMeters }
}

extension WallWindow {
    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            id: try c.decode(.id, default: UUID()),
            wallID: try c.decode(UUID.self, forKey: .wallID),
            widthMeters: try c.decode(.widthMeters, default: WallWindow.defaultWidthMeters),
            centerOffsetMeters: try c.decode(.centerOffsetMeters, default: 0),
            sillHeightMeters: try c.decode(.sillHeightMeters, default: WallWindow.defaultSillHeightMeters),
            heightMeters: try c.decode(.heightMeters, default: WallWindow.defaultHeightMeters),
            isDouble: try c.decode(.isDouble, default: false)
        )
    }

    /// Encodes `isDouble` only when set, so single windows are written exactly as before (and
    /// stay identical for the Windows app).
    nonisolated func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(wallID, forKey: .wallID)
        try c.encode(widthMeters, forKey: .widthMeters)
        try c.encode(centerOffsetMeters, forKey: .centerOffsetMeters)
        try c.encode(sillHeightMeters, forKey: .sillHeightMeters)
        try c.encode(heightMeters, forKey: .heightMeters)
        if isDouble { try c.encode(isDouble, forKey: .isDouble) }
    }
}

/// One entry of a file's `doors` array. Builds from an earlier version stored windows as doors
/// of kind "Window" / "Double Window"; those come back as real windows.
nonisolated enum DoorOrLegacyWindow: Decodable {
    case door(Door)
    case window(WallWindow)

    private enum Keys: String, CodingKey {
        case id, wallID, kind, widthMeters, centerOffsetMeters, heightMeters, sillHeightMeters
    }

    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        let kind = try c.decodeIfPresent(String.self, forKey: .kind)
        guard kind == "Window" || kind == "Double Window" else {
            self = .door(try Door(from: decoder))
            return
        }
        self = .window(WallWindow(
            id: try c.decodeIfPresent(UUID.self, forKey: .id) ?? UUID(),
            wallID: try c.decode(UUID.self, forKey: .wallID),
            widthMeters: try c.decodeIfPresent(Double.self, forKey: .widthMeters) ?? (kind == "Double Window" ? 1.8 : 0.9),
            centerOffsetMeters: try c.decodeIfPresent(Double.self, forKey: .centerOffsetMeters) ?? 0,
            sillHeightMeters: try c.decodeIfPresent(Double.self, forKey: .sillHeightMeters) ?? WallWindow.defaultSillHeightMeters,
            heightMeters: try c.decodeIfPresent(Double.self, forKey: .heightMeters) ?? WallWindow.defaultHeightMeters,
            isDouble: kind == "Double Window"
        ))
    }
}

/// Where an opening of `width` centred `centerOffset` along a wall of `length` actually sits:
/// kept inside the wall, as a range of distances from the wall's start. `nil` on walls too short
/// to hold anything.
nonisolated func openingRange(width: Double, centerOffset: Double, wallLength length: Double) -> ClosedRange<Double>? {
    guard length > 0.05 else { return nil }
    let width = min(max(width, 0.1), length)
    let center = min(max(centerOffset, width / 2), length - width / 2)
    return (center - width / 2)...(center + width / 2)
}

/// Plan geometry of a window on its wall, in meters.
nonisolated struct WindowGeometry {
    /// Ends of the opening on the wall's center line, in wall start → end order.
    let jambStart: CGPoint
    let jambEnd: CGPoint
    /// Distances along the wall of the opening's two ends.
    let range: ClosedRange<Double>

    init?(window: WallWindow, wall: WallSegment) {
        let length = wall.lengthMeters
        guard let range = openingRange(width: window.widthMeters, centerOffset: window.centerOffsetMeters, wallLength: length) else {
            return nil
        }
        self.range = range
        func point(at distance: Double) -> CGPoint {
            let t = CGFloat(distance / length)
            return CGPoint(x: wall.start.x + (wall.end.x - wall.start.x) * t, y: wall.start.y + (wall.end.y - wall.start.y) * t)
        }
        jambStart = point(at: range.lowerBound)
        jambEnd = point(at: range.upperBound)
    }

    var width: Double { range.upperBound - range.lowerBound }
}

extension ProjectModel {
    func windows(onWall wallID: UUID) -> [WallWindow] { windows.filter { $0.wallID == wallID } }
}
