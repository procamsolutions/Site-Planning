import Foundation
import CoreGraphics
import simd

/// Display options for the 3D blueprint.
nonisolated struct BlueprintOptions: Hashable, Sendable {
    var showLabels = true
    var showWiring = true
    /// Route cables up to ceiling height and along it, instead of along the floor.
    var elevatedCableRouting = true
    var showFrustums = false
    var showRangeRings = true
    /// Opacity of the floor plan image or satellite snapshot under the grid (0…1).
    var underlayOpacity: Double = 0.45
    var isometric = false
    /// Draw an opaque slab under every floor, separating the levels, instead of seeing through them.
    var solidFloors = false
}

/// Pure 3D math for the blueprint scene.
///
/// Plan → scene mapping: plan x → scene x, plan y → scene z, height → scene y (Y-up).
/// Seen from above this keeps the plan's orientation (x right, y down), so nothing is mirrored.
nonisolated enum BlueprintGeometry {
    static let worldUp = SIMD3<Float>(0, 1, 0)
    static let rackHeight: Double = 1.2
    static let defaultCeilingHeight: Double = 2.6

    static func scenePoint(_ plan: CGPoint, height: Double = 0) -> SIMD3<Float> {
        SIMD3(Float(plan.x), Float(height), Float(plan.y))
    }

    // MARK: Camera orientation

    struct Basis: Equatable {
        var forward: SIMD3<Float>
        var right: SIMD3<Float>
        var up: SIMD3<Float>
    }

    /// Viewing basis for a camera with plan yaw `panDegrees` and downward `tiltDegrees`.
    static func cameraBasis(panDegrees: Double, tiltDegrees: Double) -> Basis {
        // Keep just shy of straight down so the basis never degenerates.
        let tilt = min(max(tiltDegrees, -89.5), 89.5) * .pi / 180
        let pan = panDegrees * .pi / 180
        let forward = simd_normalize(SIMD3<Float>(
            Float(cos(tilt) * cos(pan)),
            Float(-sin(tilt)),
            Float(cos(tilt) * sin(pan))
        ))
        let right = simd_normalize(simd_cross(forward, worldUp))
        let up = simd_cross(right, forward)
        return Basis(forward: forward, right: right, up: up)
    }

    /// Lens position of a camera in scene space.
    static func lensPosition(of camera: CameraNode) -> SIMD3<Float> {
        scenePoint(camera.position, height: camera.mountingHeightMeters)
    }

    /// Far corners of a camera's view frustum, in order top-left, top-right, bottom-right,
    /// bottom-left. Each corner ray ends where it meets the ground, or at `maxDistance`.
    static func frustumCorners(for camera: CameraNode, maxDistance: Double) -> [SIMD3<Float>] {
        let basis = cameraBasis(panDegrees: camera.panDegrees, tiltDegrees: camera.tiltDegrees)
        let fov = camera.fieldOfView
        let tanH = Float(tan(fov.horizontalDegrees / 2 * .pi / 180))
        let tanV = Float(tan(fov.verticalDegrees / 2 * .pi / 180))
        let origin = lensPosition(of: camera)
        let maxDistance = Float(maxDistance)

        let cornerSigns: [(Float, Float)] = [(-1, 1), (1, 1), (1, -1), (-1, -1)]
        return cornerSigns.map { a, b in
            let direction = basis.forward + basis.right * (a * tanH) + basis.up * (b * tanV)
            let unit = simd_normalize(direction)
            if unit.y < 0 {
                let groundDistance = origin.y / -unit.y
                if groundDistance <= maxDistance { return origin + unit * groundDistance }
            }
            return origin + unit * maxDistance
        }
    }

    // MARK: Cables

    /// A cable's 3D path. Elevated routing rises from the rack to ceiling height, follows the
    /// waypoints overhead, then drops (or rises) to the camera mount; floor routing runs along
    /// the floor and up the camera's pole.
    static func cablePath(for run: CableRun, cameraHeight: Double, ceilingHeight: Double, elevated: Bool, rackHeight: Double = BlueprintGeometry.rackHeight) -> [SIMD3<Float>] {
        guard let first = run.waypoints.first, let last = run.waypoints.last, run.waypoints.count >= 2 else { return [] }
        let routeHeight = elevated ? ceilingHeight : 0.05
        var path = [scenePoint(first, height: rackHeight)]
        path += run.waypoints.map { scenePoint($0, height: routeHeight) }
        path.append(scenePoint(last, height: cameraHeight))
        // Drop zero-length legs (e.g. when the camera sits exactly at route height).
        return path.reduce(into: []) { result, point in
            if result.last.map({ simd_distance($0, point) > 1e-4 }) ?? true { result.append(point) }
        }
    }

    // MARK: Scene extent

    /// Plan-space bounds of everything in the project, padded by `margin` meters.
    static func planBounds(of project: ProjectModel, including extra: CGRect? = nil, margin: CGFloat = 6) -> CGRect {
        var points: [CGPoint] = project.cameras.map(\.position) + project.recorders.map(\.position)
            + project.devices.map(\.position)
        points += project.walls.flatMap { [$0.start, $0.end] }
        points += project.cableRuns.flatMap(\.waypoints)
        if let extra, !extra.isNull {
            points += [extra.origin, CGPoint(x: extra.maxX, y: extra.maxY)]
        }
        guard let first = points.first else { return CGRect(x: -15, y: -15, width: 30, height: 30) }
        var rect = CGRect(origin: first, size: .zero)
        for point in points.dropFirst() { rect = rect.union(CGRect(origin: point, size: .zero)) }
        rect = rect.insetBy(dx: -margin, dy: -margin)
        // At least 20 m square so a near-empty plan still shows a useful grid.
        let width = max(rect.width, 20), height = max(rect.height, 20)
        return CGRect(x: rect.midX - width / 2, y: rect.midY - height / 2, width: width, height: height)
    }
}

/// An orbit camera around a target point: drag to orbit, scroll/pinch to zoom, pan the target.
nonisolated struct OrbitCamera: Hashable, Sendable {
    static let distanceRange: ClosedRange<Double> = 1.5...600
    static let pitchRange: ClosedRange<Double> = 5...89

    var target = SIMD3<Float>(0, 0, 0)
    /// Rotation around the vertical axis, in degrees. 90° puts the eye on the plan's +y side,
    /// so plan "up" points away from the viewer like the 2D view; 120° adds a 3/4 angle.
    var yawDegrees: Double = 120
    /// Elevation above the horizon, in degrees.
    var pitchDegrees: Double = 38
    var distance: Double = 40

    var eye: SIMD3<Float> {
        let yaw = yawDegrees * .pi / 180, pitch = pitchDegrees * .pi / 180
        let offset = SIMD3<Float>(Float(cos(pitch) * cos(yaw)), Float(sin(pitch)), Float(cos(pitch) * sin(yaw)))
        return target + offset * Float(distance)
    }

    mutating func orbit(deltaYawDegrees: Double, deltaPitchDegrees: Double) {
        yawDegrees = (yawDegrees + deltaYawDegrees).truncatingRemainder(dividingBy: 360)
        pitchDegrees = min(max(pitchDegrees + deltaPitchDegrees, Self.pitchRange.lowerBound), Self.pitchRange.upperBound)
    }

    mutating func zoom(by factor: Double) {
        guard factor.isFinite, factor > 0 else { return }
        distance = min(max(distance / factor, Self.distanceRange.lowerBound), Self.distanceRange.upperBound)
    }

    /// Pans the target in the ground plane by a screen-space drag (points), scaled so content
    /// tracks the pointer at the target's depth.
    mutating func pan(screenDelta: CGSize, viewHeight: CGFloat, verticalFOVDegrees: Double) {
        guard viewHeight > 0 else { return }
        let metersPerPoint = 2 * distance * tan(verticalFOVDegrees / 2 * .pi / 180) / Double(viewHeight)
        let yaw = yawDegrees * .pi / 180
        // Ground-plane directions for screen right and screen up as seen from the eye.
        let right = SIMD3<Float>(Float(sin(yaw)), 0, Float(-cos(yaw)))
        let forward = SIMD3<Float>(Float(-cos(yaw)), 0, Float(-sin(yaw)))
        target += (right * Float(-screenDelta.width) + forward * Float(screenDelta.height)) * Float(metersPerPoint)
    }

    /// Frames a plan-space rectangle.
    mutating func frame(_ rect: CGRect, verticalFOVDegrees: Double) {
        target = BlueprintGeometry.scenePoint(CGPoint(x: rect.midX, y: rect.midY))
        // Fit the rect's half-diagonal, slightly tight since the oblique view foreshortens depth.
        let radius = Double(hypot(rect.width, rect.height)) / 2
        let fitted = radius / tan(verticalFOVDegrees / 2 * .pi / 180) * 0.75
        distance = min(max(fitted, Self.distanceRange.lowerBound), Self.distanceRange.upperBound)
    }
}
