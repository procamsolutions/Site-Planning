import Foundation
import CoreGraphics

/// Zoom and pan state for a 2D document drawn into a view.
///
/// Content points (floor-plan pixels) map to view points as `view = offset + R(content × zoom)`,
/// where R rotates by `rotation`. All conversions go through this one affine transform, so they
/// stay exact at any zoom, pan or rotation.
nonisolated struct CanvasViewport: Hashable, Sendable {
    static let zoomRange: ClosedRange<CGFloat> = 0.1...8

    var zoom: CGFloat = 1
    /// View-space position of the content's top-left corner.
    var offset: CGPoint = .zero
    /// Clockwise rotation of the content on screen, in radians.
    var rotation: CGFloat = 0

    // MARK: Conversions

    func toView(_ content: CGPoint) -> CGPoint {
        let scaled = CGPoint(x: content.x * zoom, y: content.y * zoom)
        let c = cos(rotation), s = sin(rotation)
        return CGPoint(x: offset.x + scaled.x * c - scaled.y * s, y: offset.y + scaled.x * s + scaled.y * c)
    }

    func toContent(_ view: CGPoint) -> CGPoint {
        let dx = view.x - offset.x, dy = view.y - offset.y
        let c = cos(rotation), s = sin(rotation)
        return CGPoint(x: (dx * c + dy * s) / zoom, y: (-dx * s + dy * c) / zoom)
    }

    /// View-space rectangle of the content when it isn't rotated.
    func viewRect(forContentSize size: CGSize) -> CGRect {
        CGRect(origin: offset, size: CGSize(width: size.width * zoom, height: size.height * zoom))
    }

    /// The transform that draws content (in content points) into the view.
    var transform: CGAffineTransform {
        CGAffineTransform(translationX: offset.x, y: offset.y).rotated(by: rotation).scaledBy(x: zoom, y: zoom)
    }

    /// View-space bounding box of the (possibly rotated) content.
    func viewBounds(forContentSize size: CGSize) -> CGRect {
        let corners = [CGPoint.zero, CGPoint(x: size.width, y: 0), CGPoint(x: 0, y: size.height), CGPoint(x: size.width, y: size.height)]
            .map(toView)
        let xs = corners.map(\.x), ys = corners.map(\.y)
        return CGRect(x: xs.min()!, y: ys.min()!, width: xs.max()! - xs.min()!, height: ys.max()! - ys.min()!)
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
        pin(anchoredContent, at: anchor)
    }

    /// Sets the rotation (radians) while keeping the content under `pivot` fixed on screen.
    mutating func setRotation(_ newRotation: CGFloat, pivot: CGPoint) {
        guard newRotation.isFinite else { return }
        let pivotContent = toContent(pivot)
        rotation = newRotation
        pin(pivotContent, at: pivot)
    }

    /// Moves the offset so `content` lands on `viewPoint`.
    private mutating func pin(_ content: CGPoint, at viewPoint: CGPoint) {
        offset = .zero
        let placed = toView(content)
        offset = CGPoint(x: viewPoint.x - placed.x, y: viewPoint.y - placed.y)
    }

    mutating func pan(by delta: CGSize) {
        offset.x += delta.width
        offset.y += delta.height
    }

    /// Fits the whole content inside `viewSize`, centered, with a small margin.
    mutating func fit(contentSize: CGSize, in viewSize: CGSize, fillFraction: CGFloat = 0.95) {
        guard contentSize.width > 0, contentSize.height > 0, viewSize.width > 0, viewSize.height > 0 else { return }
        // Fit the rotated content's bounding box, then center the content.
        let c = abs(cos(rotation)), s = abs(sin(rotation))
        let boxWidth = contentSize.width * c + contentSize.height * s
        let boxHeight = contentSize.width * s + contentSize.height * c
        let fitted = min(viewSize.width / boxWidth, viewSize.height / boxHeight) * fillFraction
        zoom = min(max(fitted, Self.zoomRange.lowerBound), Self.zoomRange.upperBound)
        pin(CGPoint(x: contentSize.width / 2, y: contentSize.height / 2), at: CGPoint(x: viewSize.width / 2, y: viewSize.height / 2))
    }

    /// Fits a content rectangle that needn't start at the origin (the blank grid has no edges).
    mutating func fit(contentRect: CGRect, in viewSize: CGSize, fillFraction: CGFloat = 0.95) {
        guard !contentRect.isNull, contentRect.width > 0, contentRect.height > 0 else { return }
        fit(contentSize: contentRect.size, in: viewSize, fillFraction: fillFraction)
        pin(CGPoint(x: contentRect.midX, y: contentRect.midY), at: CGPoint(x: viewSize.width / 2, y: viewSize.height / 2))
    }

    /// Keeps at least `margin` points of the content visible so it can't be panned out of reach.
    mutating func constrain(contentSize: CGSize, viewSize: CGSize, margin: CGFloat = 64) {
        let bounds = viewBounds(forContentSize: contentSize)
        let marginX = min(margin, bounds.width)
        let marginY = min(margin, bounds.height)
        // Shift so the content's bounding box keeps a margin on screen on each axis.
        let minX = min(max(bounds.minX, marginX - bounds.width), viewSize.width - marginX)
        let minY = min(max(bounds.minY, marginY - bounds.height), viewSize.height - marginY)
        offset.x += minX - bounds.minX
        offset.y += minY - bounds.minY
    }
}
