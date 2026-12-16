import Foundation

// Pixel buffers for floor-plan recognition. Foundation only (no UIKit/AppKit), deterministic,
// and simple enough to port to TypeScript: the Windows app will run the same pipeline.
//
// Coordinates: pixel (x, y) covers [x, x+1) × [y, y+1) with the origin at the image's top-left
// and +y down, matching the floor-plan canvas. A pixel's centre is (x + 0.5, y + 0.5).

/// 8-bit RGBA pixels, row by row from the top-left (premultiplied or not; alpha is ignored).
nonisolated struct RGBAImage: Sendable {
    let width: Int
    let height: Int
    var data: [UInt8]

    init(width: Int, height: Int, data: [UInt8]) {
        precondition(data.count == width * height * 4, "RGBA data must be width × height × 4 bytes")
        self.width = width
        self.height = height
        self.data = data
    }
}

/// One 8-bit value per pixel.
nonisolated struct GrayImage: Sendable, Equatable {
    let width: Int
    let height: Int
    var pixels: [UInt8]

    init(width: Int, height: Int, pixels: [UInt8]? = nil) {
        self.width = width
        self.height = height
        self.pixels = pixels ?? [UInt8](repeating: 0, count: width * height)
    }

    subscript(x: Int, y: Int) -> UInt8 {
        get { pixels[y * width + x] }
        set { pixels[y * width + x] = newValue }
    }
}

/// Ink (1) or background (0) per pixel.
nonisolated struct BinaryImage: Sendable, Equatable {
    let width: Int
    let height: Int
    var bits: [UInt8]

    init(width: Int, height: Int, bits: [UInt8]? = nil) {
        self.width = width
        self.height = height
        self.bits = bits ?? [UInt8](repeating: 0, count: width * height)
    }

    var count: Int { width * height }

    subscript(x: Int, y: Int) -> Bool {
        get { bits[y * width + x] != 0 }
        set { bits[y * width + x] = newValue ? 1 : 0 }
    }

    /// Out-of-bounds pixels read as background.
    func isInk(_ x: Int, _ y: Int) -> Bool {
        x >= 0 && y >= 0 && x < width && y < height && bits[y * width + x] != 0
    }

    var inkCount: Int { bits.reduce(0) { $0 + Int($1) } }

    /// Pixels set in both.
    func intersection(_ other: BinaryImage) -> BinaryImage {
        precondition(width == other.width && height == other.height)
        var result = self
        for i in 0..<count { result.bits[i] = bits[i] & other.bits[i] }
        return result
    }

    /// Pixels set here but not in `other`.
    func subtracting(_ other: BinaryImage) -> BinaryImage {
        precondition(width == other.width && height == other.height)
        var result = self
        for i in 0..<count where other.bits[i] != 0 { result.bits[i] = 0 }
        return result
    }

    func union(_ other: BinaryImage) -> BinaryImage {
        precondition(width == other.width && height == other.height)
        var result = self
        for i in 0..<count { result.bits[i] = bits[i] | other.bits[i] }
        return result
    }

    /// Swaps rows and columns, so vertical structures can be scanned as horizontal ones.
    func transposed() -> BinaryImage {
        var result = BinaryImage(width: height, height: width)
        for y in 0..<height {
            let row = y * width
            for x in 0..<width where bits[row + x] != 0 { result.bits[x * height + y] = 1 }
        }
        return result
    }
}

/// A point in raster pixel coordinates (Double, so the core doesn't depend on CoreGraphics).
nonisolated struct PixelPoint: Codable, Hashable, Sendable {
    var x: Double
    var y: Double

    init(_ x: Double, _ y: Double) {
        self.x = x
        self.y = y
    }

    static func + (a: Self, b: Self) -> Self { Self(a.x + b.x, a.y + b.y) }
    static func - (a: Self, b: Self) -> Self { Self(a.x - b.x, a.y - b.y) }
    static func * (a: Self, s: Double) -> Self { Self(a.x * s, a.y * s) }
    func dot(_ b: Self) -> Double { x * b.x + y * b.y }
    var length: Double { (x * x + y * y).squareRoot() }
    func distance(to b: Self) -> Double { (self - b).length }
}

/// An axis-aligned rectangle in raster pixels.
nonisolated struct PixelRect: Codable, Hashable, Sendable {
    var minX: Double
    var minY: Double
    var maxX: Double
    var maxY: Double

    var width: Double { maxX - minX }
    var height: Double { maxY - minY }
    var center: PixelPoint { PixelPoint((minX + maxX) / 2, (minY + maxY) / 2) }

    func insetBy(_ d: Double) -> PixelRect { PixelRect(minX: minX + d, minY: minY + d, maxX: maxX - d, maxY: maxY - d) }

    func contains(_ p: PixelPoint) -> Bool { p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY }

    func intersectionArea(_ o: PixelRect) -> Double {
        max(0, min(maxX, o.maxX) - max(minX, o.minX)) * max(0, min(maxY, o.maxY) - max(minY, o.minY))
    }
}
