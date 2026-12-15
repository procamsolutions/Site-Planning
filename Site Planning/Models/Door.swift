import Foundation
import CoreGraphics

nonisolated enum DoorKind: String, Codable, CaseIterable, Sendable {
    case single = "Door"
    case double = "Double Door"
    case garage = "Garage Door"
    /// A doorless opening (cased opening, archway).
    case opening = "Opening"
    /// A window: glass set into the wall above a sill.
    case window = "Window"
    /// Two window units side by side, split by a center mullion.
    case doubleWindow = "Double Window"

    var defaultWidthMeters: Double {
        switch self {
        case .single, .window: 0.9
        case .double, .doubleWindow: 1.8
        case .garage: 2.7
        case .opening: 1.0
        }
    }

    /// Standard opening height: floor to head for doors, sill to head for windows.
    var heightMeters: Double {
        switch self {
        case .garage: 2.4
        case .window, .doubleWindow: 1.2
        default: 2.1
        }
    }

    var isWindow: Bool { self == .window || self == .doubleWindow }

    /// Standard height of a window's sill above the floor; doors start at the floor.
    var defaultSillHeightMeters: Double { isWindow ? 0.9 : 0 }

    /// Hinged doors swing; garage doors roll up, openings have no leaf, windows are fixed glass.
    var swings: Bool { self == .single || self == .double }

    /// Cameras see through doorways, openings and window glass; a garage door is drawn closed.
    var occludesView: Bool { self == .garage }
}

/// A door or opening in a wall. It belongs to the wall and sits `centerOffsetMeters` along it,
/// measured from the wall's start point.
nonisolated struct Door: Identifiable, Codable, Hashable, Sendable {
    var id: UUID = UUID()
    var wallID: UUID
    var kind: DoorKind = .single
    var widthMeters: Double = DoorKind.single.defaultWidthMeters
    var centerOffsetMeters: Double
    /// Hinge on the jamb nearer the wall's start point (otherwise the end).
    var hingeAtStart: Bool = true
    /// Swings to the left of the wall's start → end direction (otherwise to the right).
    var opensLeft: Bool = true
    /// Opening height; `nil` uses the standard height for the kind.
    var heightMeters: Double?
    /// Windows: height of the sill above the floor; `nil` uses the standard 0.9 m.
    var sillHeightMeters: Double?

    var effectiveHeightMeters: Double { heightMeters ?? kind.heightMeters }

    /// Where the opening starts above the floor: 0 for doors, the sill for windows.
    var effectiveSillHeightMeters: Double { kind.isWindow ? (sillHeightMeters ?? kind.defaultSillHeightMeters) : 0 }
}

extension Door {
    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(.kind, default: DoorKind.single)
        self.init(
            id: try c.decode(.id, default: UUID()),
            wallID: try c.decode(UUID.self, forKey: .wallID),
            kind: kind,
            widthMeters: try c.decode(.widthMeters, default: kind.defaultWidthMeters),
            centerOffsetMeters: try c.decode(.centerOffsetMeters, default: 0),
            hingeAtStart: try c.decode(.hingeAtStart, default: true),
            opensLeft: try c.decode(.opensLeft, default: true),
            heightMeters: try c.decodeIfPresent(Double.self, forKey: .heightMeters),
            sillHeightMeters: try c.decodeIfPresent(Double.self, forKey: .sillHeightMeters)
        )
    }
}

/// Plan geometry of a door on its wall, in meters.
nonisolated struct DoorGeometry {
    /// Jamb points on the wall's center line, in wall start → end order.
    let jambStart: CGPoint
    let jambEnd: CGPoint
    /// Unit vector along the wall (start → end) and the unit normal on the swing side.
    let along: CGPoint
    let swingNormal: CGPoint
    /// Distances along the wall of the opening's two ends.
    let range: ClosedRange<Double>

    init?(door: Door, wall: WallSegment) {
        let length = wall.lengthMeters
        guard length > 0.05 else { return nil }
        let width = min(max(door.widthMeters, 0.1), length)
        let center = min(max(door.centerOffsetMeters, width / 2), length - width / 2)
        let ux = (wall.end.x - wall.start.x) / CGFloat(length), uy = (wall.end.y - wall.start.y) / CGFloat(length)
        along = CGPoint(x: ux, y: uy)
        // Left of start → end in plan coordinates (+y is south, so this is the screen-left side too).
        let left = CGPoint(x: uy, y: -ux)
        swingNormal = door.opensLeft ? left : CGPoint(x: -left.x, y: -left.y)
        range = (center - width / 2)...(center + width / 2)
        func point(at distance: Double) -> CGPoint {
            CGPoint(x: wall.start.x + ux * CGFloat(distance), y: wall.start.y + uy * CGFloat(distance))
        }
        jambStart = point(at: range.lowerBound)
        jambEnd = point(at: range.upperBound)
    }

    var width: Double { range.upperBound - range.lowerBound }

    /// Door leaves drawn fully open (90°): each is a hinge point and the leaf's free end.
    /// A double door has a leaf on each jamb.
    func leaves(for door: Door) -> [(hinge: CGPoint, tip: CGPoint, closedTip: CGPoint)] {
        func leaf(hinge: CGPoint, closedTip: CGPoint, length: Double) -> (CGPoint, CGPoint, CGPoint) {
            let tip = CGPoint(x: hinge.x + swingNormal.x * CGFloat(length), y: hinge.y + swingNormal.y * CGFloat(length))
            return (hinge, tip, closedTip)
        }
        switch door.kind {
        case .single:
            let (hinge, free) = door.hingeAtStart ? (jambStart, jambEnd) : (jambEnd, jambStart)
            return [leaf(hinge: hinge, closedTip: free, length: width)]
        case .double:
            let middle = CGPoint(x: (jambStart.x + jambEnd.x) / 2, y: (jambStart.y + jambEnd.y) / 2)
            return [leaf(hinge: jambStart, closedTip: middle, length: width / 2),
                    leaf(hinge: jambEnd, closedTip: middle, length: width / 2)]
        case .garage, .opening, .window, .doubleWindow:
            return []
        }
    }

    /// The quarter-circle swing path from an open leaf's tip back to its closed position.
    static func swingArc(hinge: CGPoint, tip: CGPoint, closedTip: CGPoint, steps: Int = 16) -> [CGPoint] {
        let radius = hypot(tip.x - hinge.x, tip.y - hinge.y)
        guard radius > 0 else { return [] }
        let start = atan2(tip.y - hinge.y, tip.x - hinge.x)
        var end = atan2(closedTip.y - hinge.y, closedTip.x - hinge.x)
        // Take the short (90°) way round.
        var delta = end - start
        if delta > .pi { delta -= 2 * .pi } else if delta < -.pi { delta += 2 * .pi }
        end = start + delta
        return (0...steps).map { step in
            let angle = start + (end - start) * CGFloat(step) / CGFloat(steps)
            return CGPoint(x: hinge.x + cos(angle) * radius, y: hinge.y + sin(angle) * radius)
        }
    }
}

extension WallSegment {
    /// The parts of this wall left standing around `doors`' openings (in start → end order).
    func pieces(cutBy doors: [Door]) -> [WallSegment] {
        let length = lengthMeters
        let openings = doors.compactMap { DoorGeometry(door: $0, wall: self)?.range }.sorted { $0.lowerBound < $1.lowerBound }
        guard !openings.isEmpty, length > 0 else { return [self] }
        var pieces: [WallSegment] = []
        var cursor = 0.0
        func point(at distance: Double) -> CGPoint {
            let t = CGFloat(distance / length)
            return CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t)
        }
        for opening in openings {
            if opening.lowerBound > cursor + 0.001 {
                var piece = self
                piece.start = point(at: cursor)
                piece.end = point(at: opening.lowerBound)
                pieces.append(piece)
            }
            cursor = max(cursor, opening.upperBound)
        }
        if cursor < length - 0.001 {
            var piece = self
            piece.start = point(at: cursor)
            piece.end = end
            pieces.append(piece)
        }
        return pieces
    }
}

extension ProjectModel {
    func doors(onWall wallID: UUID) -> [Door] { doors.filter { $0.wallID == wallID } }

    /// Walls as cameras see them: cut open at doorways and openings (garage doors stay closed).
    var wallsForCoverage: [WallSegment] {
        walls.flatMap { wall in wall.pieces(cutBy: doors(onWall: wall.id).filter { !$0.kind.occludesView }) }
    }
}
