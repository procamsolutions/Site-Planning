import Foundation
import CoreGraphics

extension RGBAImage {
    /// Draws `cgImage` into straight 8-bit sRGB RGBA at its own pixel size (or `size`).
    /// Transparent areas become white paper.
    nonisolated init?(cgImage: CGImage, size: (width: Int, height: Int)? = nil) {
        let width = size?.width ?? cgImage.width, height = size?.height ?? cgImage.height
        guard width > 0, height > 0, let space = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                  space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.interpolationQuality = .high
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let raw = ctx.data else { return nil }
        let count = width * height * 4
        let bytes = raw.bindMemory(to: UInt8.self, capacity: count)
        self.init(width: width, height: height, data: Array(UnsafeBufferPointer(start: bytes, count: count)))
    }

    nonisolated func cgImage() -> CGImage? {
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let provider = CGDataProvider(data: Data(data) as CFData) else { return nil }
        return CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
                       space: space, bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
                       provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }
}

extension BinaryImage {
    /// Black ink on white, for debugging.
    nonisolated func rgba() -> RGBAImage {
        var data = [UInt8](repeating: 255, count: count * 4)
        for i in 0..<count where bits[i] != 0 { data[i * 4] = 0; data[i * 4 + 1] = 0; data[i * 4 + 2] = 0 }
        return RGBAImage(width: width, height: height, data: data)
    }
}
