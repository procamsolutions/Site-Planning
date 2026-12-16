import Foundation
import CoreGraphics
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// Draws the floor-plan image exactly as the canvas does (same orientation, same PDF crop), at
/// `floorPlanPixelSize × scale`, so recognised geometry divided by `scale` lands on the plan's
/// own pixel coordinates.
nonisolated enum PlanRasterizer {
    struct Raster: Sendable {
        var image: RGBAImage
        /// Raster pixels per floor-plan pixel.
        var scale: Double
    }

    /// The most raster pixels to analyse: memory on iPad is the tighter limit.
    static var pixelBudget: Int {
        #if os(macOS)
        return 30_000_000
        #else
        return 16_000_000
        #endif
    }

    /// Bitmaps are analysed at their own size (doubled when small); PDFs are drawn so the long
    /// edge is about 5000 px. Both are kept within the pixel budget.
    static func scale(pixelSize: CGSize, isPDF: Bool, budget: Int = pixelBudget) -> Double {
        let long = max(pixelSize.width, pixelSize.height)
        guard long > 0 else { return 1 }
        var k: Double = isPDF ? min(8, max(1, 5000 / long)) : (long < 1200 ? 2 : 1)
        let pixels = pixelSize.width * pixelSize.height * k * k
        if pixels > Double(budget) { k *= (Double(budget) / pixels).squareRoot() }
        return k
    }

    static func isPDF(_ data: Data) -> Bool { data.prefix(5) == Data("%PDF-".utf8) }

    static func rasterize(_ image: PlatformImage, pixelSize: CGSize, isPDF: Bool) -> Raster? {
        let k = scale(pixelSize: pixelSize, isPDF: isPDF)
        let width = Int((pixelSize.width * k).rounded()), height = Int((pixelSize.height * k).rounded())
        guard width > 2, height > 2, let space = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                  space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.interpolationQuality = .high
        // Top-left origin, in floor-plan pixels.
        ctx.translateBy(x: 0, y: CGFloat(height))
        ctx.scaleBy(x: CGFloat(k), y: CGFloat(-k))
        let rect = CGRect(origin: .zero, size: pixelSize)
        #if os(macOS)
        let graphics = NSGraphicsContext(cgContext: ctx, flipped: true)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = graphics
        image.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: [.interpolation: NSImageInterpolation.high.rawValue])
        NSGraphicsContext.restoreGraphicsState()
        #else
        UIGraphicsPushContext(ctx)
        image.draw(in: rect)
        UIGraphicsPopContext()
        #endif
        guard let raw = ctx.data else { return nil }
        let count = width * height * 4
        let bytes = raw.bindMemory(to: UInt8.self, capacity: count)
        return Raster(image: RGBAImage(width: width, height: height, data: Array(UnsafeBufferPointer(start: bytes, count: count))), scale: k)
    }
}
