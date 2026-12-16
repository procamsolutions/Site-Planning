import Foundation

/// One piece of text found on the plan. OCR comes in as data so tests, the evaluation tool and
/// the Windows port can supply recorded or ground-truth text instead of running Vision.
nonisolated struct TextObservation: Codable, Hashable, Sendable {
    var text: String
    /// Bounding box in raster pixels (axis-aligned; rotated text gets its enclosing box).
    var box: PixelRect
    var confidence: Double = 1
    /// True when the text runs top-to-bottom or bottom-to-top.
    var vertical: Bool = false
}

nonisolated enum TextMasking {
    /// Removes the ink of text labels while keeping walls that pass through a label's box.
    ///
    /// - A component that lies mostly inside a padded text box is erased whole.
    /// - Otherwise only the in-box pixels that are not part of a long straight run are erased.
    static func removeText(from ink: BinaryImage, text: [TextObservation]) -> BinaryImage {
        guard !text.isEmpty else { return ink }
        let w = ink.width, h = ink.height
        let components = Components(ink)
        var inBox = [Int](repeating: 0, count: components.components.count)
        var boxMask = BinaryImage(width: w, height: h)
        var minTextHeight = Double.infinity
        for t in text {
            let textHeight = t.vertical ? t.box.width : t.box.height
            minTextHeight = min(minTextHeight, textHeight)
            let pad = max(1, 0.15 * textHeight)
            let x0 = max(0, Int((t.box.minX - pad).rounded(.down))), x1 = min(w, Int((t.box.maxX + pad).rounded(.up)))
            let y0 = max(0, Int((t.box.minY - pad).rounded(.down))), y1 = min(h, Int((t.box.maxY + pad).rounded(.up)))
            guard x0 < x1, y0 < y1 else { continue }
            for y in y0..<y1 { for x in x0..<x1 { boxMask.bits[y * w + x] = 1 } }
        }
        for i in 0..<ink.count where ink.bits[i] != 0 && boxMask.bits[i] != 0 {
            inBox[Int(components.labels[i]) - 1] += 1
        }

        // Long straight runs, horizontal or vertical, measured on the full ink.
        let longRun = max(8, Int((2 * (minTextHeight.isFinite ? minTextHeight : 10)).rounded()))
        let horizontal = runLengths(ink), vertical = runLengths(ink.transposed())

        var result = ink
        for i in 0..<ink.count where ink.bits[i] != 0 && boxMask.bits[i] != 0 {
            let c = components.components[Int(components.labels[i]) - 1]
            let share = Double(inBox[Int(components.labels[i]) - 1]) / Double(c.area)
            if share >= 0.8 {
                result.bits[i] = 0
                continue
            }
            let x = i % w, y = i / w
            if Int(horizontal[i]) < longRun && Int(vertical[x * h + y]) < longRun { result.bits[i] = 0 }
        }
        // Whole components that were mostly in a box (including their pixels just outside it).
        for i in 0..<ink.count where ink.bits[i] != 0 {
            let id = Int(components.labels[i]) - 1
            if Double(inBox[id]) / Double(components.components[id].area) >= 0.8 { result.bits[i] = 0 }
        }
        return result
    }

    /// For every pixel, the length of the horizontal run of ink it belongs to (0 on background).
    static func runLengths(_ image: BinaryImage) -> [UInt16] {
        let w = image.width
        var result = [UInt16](repeating: 0, count: image.count)
        for y in 0..<image.height {
            var x = 0
            while x < w {
                guard image.bits[y * w + x] != 0 else { x += 1; continue }
                let start = x
                while x < w && image.bits[y * w + x] != 0 { x += 1 }
                let length = UInt16(min(Int(UInt16.max), x - start))
                for i in start..<x { result[y * w + i] = length }
            }
        }
        return result
    }
}
