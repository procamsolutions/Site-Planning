import Foundation
import CoreGraphics

/// Zoom and pan state for a 2D document drawn into a view.
///
/// Content points (floor-plan pixels) map to view points as `view = offset + content × zoom`.
/// All conversions go through this one affine transform, so they stay exact at any zoom or pan.
nonisolated struct CanvasViewport: Hashable, Sendable {
    static let zoomRange: ClosedRange<CGFloat> = 0.1...8

    var zoom: CGFloat = 1
    /// View-space position of the content's top-left corner.
    var offset: CGPoint = .zero

    // MARK: Conversions

    func toView(_ content: CGPoint) -> CGPoint {
        CGPoint(x: offset.x + content.x * zoom, y: offset.y + content.y * zoom)
    }

    func toContent(_ view: CGPoint) -> CGPoint {
        CGPoint(x: (view.x - offset.x) / zoom, y: (view.y - offset.y) / zoom)
    }

    func viewRect(forContentSize size: CGSize) -> CGRect {
        CGRect(origin: offset, size: CGSize(width: size.width * zoom, height: size.height * zoom))
    }

    // MARK: Zoom & pan

    /// Multiplies the zoom by `factor` while keeping the content under `anchor` fixed on screen.
    mutating func zoom(by factor: CGFloat, anchor: CGPoint) {
        setZoom(zoom * factor, anchor: anchor)
    }

    /// Sets an absolute zoom (clamped to `zoomRange`) while keeping the content under `anchor` fixed.
    mutating func setZoom(_ newZoom: CGFloat, anchor: CGPoint) {
        guard newZoom.isFinite, newZoom > 0 else { return }
        let anchoredContent = toContent(anchor)
        zoom = min(max(newZoom, Self.zoomRange.lowerBound), Self.zoomRange.upperBound)
        offset = CGPoint(x: anchor.x - anchoredContent.x * zoom, y: anchor.y - anchoredContent.y * zoom)
    }

    mutating func pan(by delta: CGSize) {
        offset.x += delta.width
        offset.y += delta.height
    }

    /// Fits the whole content inside `viewSize`, centered, with a small margin.
    mutating func fit(contentSize: CGSize, in viewSize: CGSize, fillFraction: CGFloat = 0.95) {
        guard contentSize.width > 0, contentSize.height > 0, viewSize.width > 0, viewSize.height > 0 else { return }
        let fitted = min(viewSize.width / contentSize.width, viewSize.height / contentSize.height) * fillFraction
        zoom = min(max(fitted, Self.zoomRange.lowerBound), Self.zoomRange.upperBound)
        offset = CGPoint(
            x: (viewSize.width - contentSize.width * zoom) / 2,
            y: (viewSize.height - contentSize.height * zoom) / 2
        )
    }

    /// Keeps at least `margin` points of the content visible so it can't be panned out of reach.
    mutating func constrain(contentSize: CGSize, viewSize: CGSize, margin: CGFloat = 64) {
        let width = contentSize.width * zoom
        let height = contentSize.height * zoom
        let marginX = min(margin, width)
        let marginY = min(margin, height)
        offset.x = min(max(offset.x, marginX - width), viewSize.width - marginX)
        offset.y = min(max(offset.y, marginY - height), viewSize.height - marginY)
    }
}
