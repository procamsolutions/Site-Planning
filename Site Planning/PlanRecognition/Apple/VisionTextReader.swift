import Foundation
import CoreGraphics
import Vision

/// Reads the text on a plan with Apple Vision. Large sheets are read in overlapping tiles so
/// small labels stay legible, and a second pass on the image turned 90° picks up vertical
/// dimensions. Results are in the image's pixels, top-left origin.
nonisolated enum VisionTextReader {
    static let tileSize = 1600
    static let overlap = 0.2

    static func read(_ image: CGImage, shouldCancel: (() -> Bool)? = nil) throws -> [TextObservation] {
        var found: [TextObservation] = []
        found += try readTiles(image, shouldCancel: shouldCancel)
        if shouldCancel?() == true { throw RecognitionError.cancelled }
        if let turned = rotatedClockwise(image) {
            // A point (u, v) in the turned image is (v, H − u) in the original... for a clockwise
            // turn, original (x, y) → turned (H − 1 − y, x); so x = v, y = H − u.
            let H = Double(image.height)
            found += try readTiles(turned, shouldCancel: shouldCancel).map { t in
                var o = t
                o.box = PixelRect(minX: t.box.minY, minY: H - t.box.maxX, maxX: t.box.maxY, maxY: H - t.box.minX)
                o.vertical = true
                return o
            }
        }
        return deduplicated(found)
    }

    private static func readTiles(_ image: CGImage, shouldCancel: (() -> Bool)?) throws -> [TextObservation] {
        let w = image.width, h = image.height
        let step = Int(Double(tileSize) * (1 - overlap))
        func starts(_ length: Int) -> [Int] {
            guard length > tileSize else { return [0] }
            var s = Array(stride(from: 0, to: length - tileSize, by: step))
            s.append(length - tileSize)
            return s
        }
        var result: [TextObservation] = []
        for y0 in starts(h) {
            for x0 in starts(w) {
                if shouldCancel?() == true { throw RecognitionError.cancelled }
                let rect = CGRect(x: x0, y: y0, width: min(tileSize, w - x0), height: min(tileSize, h - y0))
                guard let tile = image.cropping(to: rect) else { continue }
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .accurate
                request.usesLanguageCorrection = false
                let handler = VNImageRequestHandler(cgImage: tile, options: [:])
                try handler.perform([request])
                for observation in request.results ?? [] {
                    guard let candidate = observation.topCandidates(1).first else { continue }
                    // Vision's boxes are normalised with a bottom-left origin.
                    let b = observation.boundingBox
                    let tw = Double(tile.width), th = Double(tile.height)
                    let box = PixelRect(minX: Double(x0) + b.minX * tw, minY: Double(y0) + (1 - b.maxY) * th,
                                        maxX: Double(x0) + b.maxX * tw, maxY: Double(y0) + (1 - b.minY) * th)
                    result.append(TextObservation(text: candidate.string, box: box, confidence: Double(candidate.confidence)))
                }
            }
        }
        return result
    }

    static func rotatedClockwise(_ image: CGImage) -> CGImage? {
        let w = image.width, h = image.height
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(data: nil, width: h, height: w, bitsPerComponent: 8, bytesPerRow: h * 4, space: space,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: h, height: w))
        // CoreGraphics has a bottom-left origin: rotating by −90° about the origin then shifting up
        // by the new height turns the picture clockwise.
        ctx.translateBy(x: 0, y: CGFloat(w))
        ctx.rotate(by: -.pi / 2)
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
        return ctx.makeImage()
    }

    /// Overlapping tiles and the two passes read some text twice: keep the more confident reading
    /// of boxes that mostly overlap.
    static func deduplicated(_ items: [TextObservation]) -> [TextObservation] {
        let sorted = items.sorted { ($0.confidence, $0.text.count) > ($1.confidence, $1.text.count) }
        var kept: [TextObservation] = []
        for t in sorted {
            let area = max(1, t.box.width * t.box.height)
            let duplicate = kept.contains { k in
                let overlap = k.box.intersectionArea(t.box)
                return overlap / min(area, max(1, k.box.width * k.box.height)) > 0.6
            }
            if !duplicate { kept.append(t) }
        }
        return kept.sorted { ($0.box.minY, $0.box.minX) < ($1.box.minY, $1.box.minX) }
    }
}
