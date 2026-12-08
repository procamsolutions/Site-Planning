import SwiftUI

/// Converts between plan coordinates (meters) and points in the canvas coordinate space.
///
/// Each background supplies its own projection: the floor plan uses a linear scale, while the
/// map projects through MapKit. The overlay draws everything through this single abstraction.
nonisolated struct CanvasProjection {
    static let coordinateSpaceName = "PlanCanvas"
    static var coordinateSpace: NamedCoordinateSpace { .named(coordinateSpaceName) }

    var toView: (CGPoint) -> CGPoint?
    var toMeters: (CGPoint) -> CGPoint?

    static let unavailable = CanvasProjection(toView: { _ in nil }, toMeters: { _ in nil })

    /// Floor plan: meters → image pixels (× pixelsPerMeter) → view points (viewport zoom + pan).
    static func floorPlan(pixelsPerMeter: Double, viewport: CanvasViewport) -> CanvasProjection {
        let ppm = CGFloat(pixelsPerMeter)
        guard ppm > 0, viewport.zoom > 0 else { return .unavailable }
        return CanvasProjection(
            toView: { meters in viewport.toView(CGPoint(x: meters.x * ppm, y: meters.y * ppm)) },
            toMeters: { viewPoint in
                let pixels = viewport.toContent(viewPoint)
                return CGPoint(x: pixels.x / ppm, y: pixels.y / ppm)
            }
        )
    }

    /// Plan meters spanned by `distance` view points at the current zoom, so snap targets feel the
    /// same size on screen at any zoom level.
    func meters(forViewDistance distance: CGFloat) -> Double? {
        guard let a = toMeters(.zero), let b = toMeters(CGPoint(x: distance, y: 0)) else { return nil }
        return Double(hypot(b.x - a.x, b.y - a.y))
    }

    func toView(_ points: [CGPoint]) -> [CGPoint]? {
        let projected = points.compactMap(toView)
        return projected.count == points.count ? projected : nil
    }
}
