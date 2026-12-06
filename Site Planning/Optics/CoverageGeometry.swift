import Foundation
import CoreGraphics

/// One DORI ring of a camera's coverage, as horizontal distances from the camera in meters.
nonisolated struct DORIBand: Hashable, Sendable {
    var level: DORILevel
    var innerRadius: Double
    var outerRadius: Double
}

/// A band's coverage polygon (meters), already clipped against occluding walls.
nonisolated struct CoveragePolygon: Hashable, Sendable {
    var band: DORIBand
    var points: [CGPoint]
}

/// Pure 2D coverage geometry: DORI bands, the blind zone under the camera, and wall occlusion.
///
/// Angles follow the plan convention: 0 rad along +x, increasing toward +y.
nonisolated enum CoverageGeometry {
    /// Base angular sampling step for cone outlines (radians).
    static let angularStep = 1.0 * .pi / 180
    /// Offset used to sample just either side of a wall endpoint so occlusion edges stay crisp.
    private static let edgeEpsilon = 1e-4

    // MARK: Bands

    /// Horizontal distance from the camera's base to where the bottom edge of the view meets the
    /// ground. Nothing on the ground is visible closer than this.
    static func nearBlindRadius(mountHeightMeters: Double, tiltDegrees: Double, verticalFOVDegrees: Double) -> Double {
        let bottomEdgeDegrees = tiltDegrees + verticalFOVDegrees / 2
        guard mountHeightMeters > 0, bottomEdgeDegrees > 0, bottomEdgeDegrees < 90 else { return 0 }
        return mountHeightMeters / tan(bottomEdgeDegrees * .pi / 180)
    }

    /// DORI bands from the near blind radius out to the detection distance, capped at the
    /// camera's maximum (IR) range. DORI distances are treated as horizontal distances.
    static func bands(for camera: CameraNode) -> [DORIBand] {
        let dori = camera.doriDistances
        let maxRange = camera.maxIRRangeMeters > 0 ? camera.maxIRRangeMeters : .infinity
        var inner = nearBlindRadius(
            mountHeightMeters: camera.mountingHeightMeters,
            tiltDegrees: camera.tiltDegrees,
            verticalFOVDegrees: camera.fieldOfView.verticalDegrees
        )
        var bands: [DORIBand] = []
        for level in [DORILevel.identification, .recognition, .observation, .detection] {
            let outer = min(dori.distance(for: level), maxRange)
            guard outer > inner else { continue }
            bands.append(DORIBand(level: level, innerRadius: inner, outerRadius: outer))
            inner = outer
        }
        return bands
    }

    // MARK: Occlusion

    /// Distance along a ray to the nearest occluding wall, or `nil` if the ray is unobstructed.
    static func rayHitDistance(origin: CGPoint, angle: Double, walls: [WallSegment]) -> Double? {
        let direction = CGVector(dx: cos(angle), dy: sin(angle))
        var nearest: Double?
        for wall in walls where wall.kind.occludesView {
            guard let t = intersect(origin: origin, direction: direction, a: wall.start, b: wall.end) else { continue }
            if t < (nearest ?? .infinity) { nearest = t }
        }
        return nearest
    }

    /// Ray–segment intersection; returns the ray parameter (distance, for a unit direction).
    static func intersect(origin: CGPoint, direction: CGVector, a: CGPoint, b: CGPoint) -> Double? {
        let segment = CGVector(dx: b.x - a.x, dy: b.y - a.y)
        let denominator = Double(direction.dx * segment.dy - direction.dy * segment.dx)
        guard abs(denominator) > 1e-12 else { return nil }  // Parallel.
        let toA = CGVector(dx: a.x - origin.x, dy: a.y - origin.y)
        let t = Double(toA.dx * segment.dy - toA.dy * segment.dx) / denominator
        let u = Double(toA.dx * direction.dy - toA.dy * direction.dx) / denominator
        guard t > 1e-9, u >= 0, u <= 1 else { return nil }
        return t
    }

    /// Sample angles across the field of view: an even sweep plus angles just either side of each
    /// occluding wall endpoint in range, so shadow edges land exactly on wall corners.
    static func sampleAngles(origin: CGPoint, panRadians: Double, halfFOVRadians: Double,
                             walls: [WallSegment], maxRange: Double) -> [Double] {
        let steps = max(2, Int((2 * halfFOVRadians / angularStep).rounded(.up)))
        var angles = (0...steps).map { panRadians - halfFOVRadians + 2 * halfFOVRadians * Double($0) / Double(steps) }

        for wall in walls where wall.kind.occludesView {
            for endpoint in [wall.start, wall.end] {
                let dx = Double(endpoint.x - origin.x), dy = Double(endpoint.y - origin.y)
                guard hypot(dx, dy) <= maxRange else { continue }
                let delta = normalized(atan2(dy, dx) - panRadians)
                for candidate in [delta - edgeEpsilon, delta + edgeEpsilon] where abs(candidate) < halfFOVRadians {
                    angles.append(panRadians + candidate)
                }
            }
        }
        return angles.sorted()
    }

    /// Coverage polygons for each DORI band, clipped against full-height walls.
    static func coverage(for camera: CameraNode, walls: [WallSegment]) -> [CoveragePolygon] {
        let bands = bands(for: camera)
        guard let outermost = bands.last?.outerRadius,
              let visibility = visibility(for: camera, walls: walls, maxRange: outermost) else { return [] }
        return bands.map { band in
            CoveragePolygon(band: band, points: visibility.annularSector(inner: band.innerRadius, outer: band.outerRadius))
        }
    }

    /// Wall-clipped visibility rays across a camera's horizontal FOV.
    static func visibility(for camera: CameraNode, walls: [WallSegment], maxRange: Double) -> SectorVisibility? {
        let pan = camera.panDegrees * .pi / 180
        let halfFOV = camera.fieldOfView.horizontalDegrees / 2 * .pi / 180
        guard halfFOV > 0, maxRange > 0 else { return nil }
        let angles = sampleAngles(origin: camera.position, panRadians: pan, halfFOVRadians: halfFOV, walls: walls, maxRange: maxRange)
        let reach = angles.map { rayHitDistance(origin: camera.position, angle: $0, walls: walls) ?? .infinity }
        return SectorVisibility(origin: camera.position, angles: angles, reach: reach)
    }

    /// The unoccluded outline of the whole cone, used to show what walls are hiding.
    static func unoccludedOutline(for camera: CameraNode) -> [CGPoint] {
        guard let outermost = bands(for: camera).last?.outerRadius else { return [] }
        let pan = camera.panDegrees * .pi / 180
        let halfFOV = camera.fieldOfView.horizontalDegrees / 2 * .pi / 180
        let angles = sampleAngles(origin: camera.position, panRadians: pan, halfFOVRadians: halfFOV, walls: [], maxRange: outermost)
        return [camera.position] + angles.map { point(from: camera.position, angle: $0, distance: outermost) }
    }

    static func point(from origin: CGPoint, angle: Double, distance: Double) -> CGPoint {
        CGPoint(x: origin.x + CGFloat(cos(angle) * distance), y: origin.y + CGFloat(sin(angle) * distance))
    }

    /// Wraps an angle into (-π, π].
    static func normalized(_ angle: Double) -> Double {
        var result = angle.truncatingRemainder(dividingBy: 2 * .pi)
        if result > .pi { result -= 2 * .pi }
        if result <= -.pi { result += 2 * .pi }
        return result
    }
}

/// Sorted sample rays across a camera's FOV, each with the distance it can see before a wall.
nonisolated struct SectorVisibility: Hashable, Sendable {
    var origin: CGPoint
    var angles: [Double]
    /// Distance to the first occluding wall per ray (`.infinity` when unobstructed).
    var reach: [Double]

    /// Ring-sector boundary arcs between `inner` and `outer`, each ray cut short at its wall hit.
    /// Both arcs share `angles` order, so (inner[i], outer[i]) pairs can be stitched into a mesh.
    func arcs(inner: Double, outer: Double) -> (inner: [CGPoint], outer: [CGPoint]) {
        let outerArc = zip(angles, reach).map { CoverageGeometry.point(from: origin, angle: $0, distance: min(outer, $1)) }
        let innerArc = zip(angles, reach).map { CoverageGeometry.point(from: origin, angle: $0, distance: min(inner, $1)) }
        return (innerArc, outerArc)
    }

    /// Closed polygon of the ring sector (outer arc, then inner arc reversed).
    func annularSector(inner: Double, outer: Double) -> [CGPoint] {
        let arcs = arcs(inner: inner, outer: outer)
        return arcs.outer + (inner <= 0 ? [origin] : arcs.inner.reversed())
    }

    /// Visible pieces of a range ring at `radius`; the ring breaks where a wall blocks it.
    func ringSegments(radius: Double) -> [[CGPoint]] {
        var segments: [[CGPoint]] = []
        var current: [CGPoint] = []
        for (angle, limit) in zip(angles, reach) {
            if limit >= radius {
                current.append(CoverageGeometry.point(from: origin, angle: angle, distance: radius))
            } else if !current.isEmpty {
                segments.append(current)
                current = []
            }
        }
        if current.count > 1 { segments.append(current) }
        return segments.filter { $0.count > 1 }
    }

    /// How far a single ray at `angle` can see (nearest sampled ray).
    func reach(atAngle angle: Double) -> Double {
        guard let index = angles.indices.min(by: { abs(angles[$0] - angle) < abs(angles[$1] - angle) }) else { return 0 }
        return reach[index]
    }
}

/// Helpers for drawing clean cable and wall routes.
nonisolated enum RouteGeometry {
    /// Projects `point` onto the nearest ray from `anchor` at a multiple of `incrementDegrees`,
    /// producing clean horizontal, vertical and diagonal bends.
    static func snap(_ point: CGPoint, from anchor: CGPoint, incrementDegrees: Double = 45) -> CGPoint {
        let dx = Double(point.x - anchor.x), dy = Double(point.y - anchor.y)
        guard dx != 0 || dy != 0, incrementDegrees > 0 else { return point }
        let increment = incrementDegrees * .pi / 180
        let snappedAngle = (atan2(dy, dx) / increment).rounded() * increment
        let length = dx * cos(snappedAngle) + dy * sin(snappedAngle)
        return CoverageGeometry.point(from: anchor, angle: snappedAngle, distance: length)
    }

    static func length(of points: [CGPoint]) -> Double {
        zip(points, points.dropFirst()).reduce(0) { $0 + Double(hypot($1.1.x - $1.0.x, $1.1.y - $1.0.y)) }
    }

    /// The point halfway along a polyline, measured by length.
    static func midpoint(of points: [CGPoint]) -> CGPoint? {
        guard let first = points.first else { return nil }
        var remaining = length(of: points) / 2
        for (a, b) in zip(points, points.dropFirst()) {
            let segment = Double(hypot(b.x - a.x, b.y - a.y))
            if remaining <= segment, segment > 0 {
                let t = CGFloat(remaining / segment)
                return CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
            }
            remaining -= segment
        }
        return points.last ?? first
    }
}
