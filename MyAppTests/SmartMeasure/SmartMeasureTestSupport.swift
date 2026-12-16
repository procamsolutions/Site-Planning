import Foundation
import CoreGraphics
@testable import Site_Planning

/// Shared builders for the Smart Measure tests.
enum SM {
    static let floor = UUID()
    static let ft = 0.3048

    static func wall(_ a: (Double, Double), _ b: (Double, Double), floor: UUID? = SM.floor) -> WallSegment {
        WallSegment(start: CGPoint(x: a.0, y: a.1), end: CGPoint(x: b.0, y: b.1), floorID: floor)
    }

    /// A closed polygon of walls, in order.
    static func polygon(_ pts: [(Double, Double)]) -> [WallSegment] {
        pts.indices.map { wall(pts[$0], pts[($0 + 1) % pts.count]) }
    }

    static func project(_ walls: [WallSegment]) -> ProjectModel {
        var p = ProjectModel(); p.walls = walls; return p
    }

    /// 10' x 8' rectangle with its four walls (north, east, south, west).
    static func rectangle(_ w: Double = 10 * ft, _ h: Double = 8 * ft) -> (ProjectModel, [WallSegment]) {
        let walls = polygon([(0, 0), (w, 0), (w, h), (0, h)])
        var p = project(walls)
        var r = GeometryConstraint(kind: "rectangle", wallIDs: walls.map(\.id), locked: true)
        r.floorID = floor
        p.constraints = [r]
        return (p, walls)
    }

    static func lengthRequest(_ wall: WallSegment, _ meters: Double, _ anchor: Anchor = .auto, lock: Bool = false, replace: Bool = false) -> PrecisionRequest {
        var c = GeometryConstraint(kind: "wallLength", wallIDs: [wall.id], value: meters, locked: lock)
        c.floorID = floor
        return PrecisionRequest(floorID: floor, constraint: c, anchor: anchor, persist: lock, replaceExisting: replace)
    }

    static func proposal(_ o: GeometryOutcome) -> GeometryProposal? { if case .proposed(let p) = o { return p }; return nil }
    static func failure(_ o: GeometryOutcome) -> Diagnosis? { if case .failed(let d) = o { return d }; return nil }

    static func length(_ id: UUID, _ p: ProjectModel) -> Double { p.walls.first { $0.id == id }!.lengthMeters }
}
