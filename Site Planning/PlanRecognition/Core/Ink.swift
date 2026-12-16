import Foundation

/// Turns any colour drawing into an "ink" image (0 = paper, 255 = strongest line) without a
/// polarity flag: ink is simply the colour distance from the paper. Black-on-white plans,
/// white-on-blue blueprints and coloured linework all come out the same way.
nonisolated enum InkNormalization {
    struct Result: Sendable {
        var ink: GrayImage
        /// The paper colour that was found (r, g, b).
        var background: (UInt8, UInt8, UInt8)
        /// Share of pixels in the paper's colour bin.
        var backgroundShare: Double
    }

    static func normalize(_ image: RGBAImage) -> Result {
        let n = image.width * image.height
        guard n > 0 else { return Result(ink: GrayImage(width: 0, height: 0), background: (255, 255, 255), backgroundShare: 1) }
        let data = image.data

        // 4 bits per channel: 4096 colour bins.
        func bin(_ i: Int) -> Int { Int(data[i * 4] >> 4) << 8 | Int(data[i * 4 + 1] >> 4) << 4 | Int(data[i * 4 + 2] >> 4) }
        var counts = [Int](repeating: 0, count: 4096)
        for i in 0..<n { counts[bin(i)] += 1 }
        var paperBin = counts.indices.max { counts[$0] < counts[$1] || (counts[$0] == counts[$1] && $0 > $1) }!
        var share = Double(counts[paperBin]) / Double(n)

        if share < 0.25 {
            // A busy drawing: the paper is more reliably whatever fills the border ring.
            var ring = [Int](repeating: 0, count: 4096)
            let band = max(1, min(image.width, image.height) / 50)
            for y in 0..<image.height {
                for x in 0..<image.width where x < band || y < band || x >= image.width - band || y >= image.height - band {
                    ring[bin(y * image.width + x)] += 1
                }
            }
            paperBin = ring.indices.max { ring[$0] < ring[$1] || (ring[$0] == ring[$1] && $0 > $1) }!
            share = Double(counts[paperBin]) / Double(n)
        }

        // The paper colour is the mean of its bin.
        var sum = (0, 0, 0), members = 0
        for i in 0..<n where bin(i) == paperBin {
            sum.0 += Int(data[i * 4]); sum.1 += Int(data[i * 4 + 1]); sum.2 += Int(data[i * 4 + 2])
            members += 1
        }
        let bg = (Double(sum.0) / Double(members), Double(sum.1) / Double(members), Double(sum.2) / Double(members))

        var distance = [Float](repeating: 0, count: n)
        var histogram = [Int](repeating: 0, count: 444)  // max distance is 255·√3 ≈ 441.7
        for i in 0..<n {
            let dr = Double(data[i * 4]) - bg.0, dg = Double(data[i * 4 + 1]) - bg.1, db = Double(data[i * 4 + 2]) - bg.2
            let d = (dr * dr + dg * dg + db * db).squareRoot()
            distance[i] = Float(d)
            histogram[min(443, Int(d))] += 1
        }

        // Stretch so the strongest lines reach 255: the 99.5th percentile of the non-paper pixels.
        let nonPaper = n - histogram[0] - histogram[1] - histogram[2]
        var full: Double = 255
        if nonPaper > 0 {
            var seen = 0
            let target = Int(Double(nonPaper) * 0.995)
            for d in stride(from: 3, to: histogram.count, by: 1) {
                seen += histogram[d]
                if seen >= target { full = Double(max(d, 24)); break }
            }
        }
        var ink = GrayImage(width: image.width, height: image.height)
        let scale = Float(255 / full)
        for i in 0..<n { ink.pixels[i] = UInt8(min(255, max(0, (distance[i] * scale).rounded()))) }
        return Result(ink: ink, background: (UInt8(bg.0.rounded()), UInt8(bg.1.rounded()), UInt8(bg.2.rounded())), backgroundShare: share)
    }
}

nonisolated enum Threshold {
    struct Otsu: Sendable {
        /// Pixels above this are ink.
        var level: Int
        /// Between-class variance ÷ total variance: near 1 for a clean two-tone drawing.
        var separability: Double
    }

    static func otsu(_ image: GrayImage) -> Otsu {
        var histogram = [Double](repeating: 0, count: 256)
        for p in image.pixels { histogram[Int(p)] += 1 }
        let total = Double(image.pixels.count)
        guard total > 0 else { return Otsu(level: 127, separability: 0) }
        var mean: Double = 0
        for v in 0..<256 { mean += Double(v) * histogram[v] }
        mean /= total
        var variance: Double = 0
        for v in 0..<256 { variance += (Double(v) - mean) * (Double(v) - mean) * histogram[v] }
        variance /= total

        var bestLevel = 127, best: Double = -1
        var w0: Double = 0, sum0: Double = 0
        for t in 0..<255 {
            w0 += histogram[t]
            sum0 += Double(t) * histogram[t]
            let w1 = total - w0
            guard w0 > 0, w1 > 0 else { continue }
            let m0 = sum0 / w0, m1 = (mean * total - sum0) / w1
            let between = w0 * w1 * (m0 - m1) * (m0 - m1) / (total * total)
            if between > best { best = between; bestLevel = t }
        }
        return Otsu(level: bestLevel, separability: variance > 0 ? max(0, best) / variance : 0)
    }

    /// Ink where the ink image is above `level`.
    static func binarize(_ image: GrayImage, above level: Int) -> BinaryImage {
        var result = BinaryImage(width: image.width, height: image.height)
        let l = UInt8(clamping: level)
        for i in 0..<image.pixels.count where image.pixels[i] > l { result.bits[i] = 1 }
        return result
    }

    /// Sauvola's local threshold on the ink image (high = ink), for uneven scans and photos.
    static func sauvola(_ image: GrayImage, window: Int, k: Double = 0.25) -> BinaryImage {
        let w = image.width, h = image.height
        // Integral images of the paper-brightness (255 − ink) and its square.
        let stride = w + 1
        var sum = [Double](repeating: 0, count: stride * (h + 1))
        var squares = [Double](repeating: 0, count: stride * (h + 1))
        for y in 0..<h {
            var rowSum: Double = 0, rowSquares: Double = 0
            for x in 0..<w {
                let v = 255 - Double(image.pixels[y * w + x])
                rowSum += v
                rowSquares += v * v
                sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1] + rowSum
                squares[(y + 1) * stride + x + 1] = squares[y * stride + x + 1] + rowSquares
            }
        }
        let half = max(1, window / 2)
        var result = BinaryImage(width: w, height: h)
        for y in 0..<h {
            let y0 = max(0, y - half), y1 = min(h, y + half + 1)
            for x in 0..<w {
                let x0 = max(0, x - half), x1 = min(w, x + half + 1)
                let area = Double((x1 - x0) * (y1 - y0))
                let s = sum[y1 * stride + x1] - sum[y0 * stride + x1] - sum[y1 * stride + x0] + sum[y0 * stride + x0]
                let q = squares[y1 * stride + x1] - squares[y0 * stride + x1] - squares[y1 * stride + x0] + squares[y0 * stride + x0]
                let m = s / area
                let sd = max(0, q / area - m * m).squareRoot()
                let t = m * (1 + k * (sd / 128 - 1))
                let v = 255 - Double(image.pixels[y * w + x])
                // Also require a minimum contrast so flat paper never turns into speckle.
                if v < t && v < 255 - 40 { result.bits[y * w + x] = 1 }
            }
        }
        return result
    }

    /// Global Otsu for clean two-tone drawings, Sauvola otherwise.
    static func automatic(_ ink: GrayImage) -> (image: BinaryImage, method: String, level: Int) {
        let o = otsu(ink)
        if o.separability >= 0.55 {
            return (binarize(ink, above: max(o.level, 40)), "otsu", max(o.level, 40))
        }
        let window = max(15, min(ink.width, ink.height) / 50)
        return (sauvola(ink, window: window | 1), "sauvola", max(o.level, 40))
    }
}
