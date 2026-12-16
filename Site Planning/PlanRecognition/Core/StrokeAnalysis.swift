import Foundation

/// Measures the drawing's own line weights so every later threshold can be relative to them:
/// the thin-line width `w` and the wall-thickness classes `T`.
nonisolated struct StrokeAnalysis: Sendable {
    /// Width of the thinnest common stroke, in pixels.
    var lineWidth: Double
    /// Thickness classes of the strokes that are clearly heavier than `lineWidth` (walls), thinnest first.
    var wallThicknesses: [Double]
    /// Histogram of stroke widths (index = width in whole pixels), weighted by length.
    var histogram: [Double]

    var thinnestWall: Double? { wallThicknesses.first }
    var thickestWall: Double? { wallThicknesses.last }

    init(_ ink: BinaryImage) {
        let depth = DistanceTransform.squaredDepth(of: ink)
        let w = ink.width, h = ink.height
        // Run lengths across the stroke are exact for horizontal and vertical strokes, where the
        // depth alone can't tell a 1 px line from a 2 px one.
        let horizontal = TextMasking.runLengths(ink), vertical = TextMasking.runLengths(ink.transposed())
        var histogram = [Double](repeating: 0, count: 2)
        // Ridge pixels: a local maximum of depth across the stroke. One side is strict so a band
        // of even width counts once along its length, not twice.
        for y in 1..<max(1, h - 1) {
            for x in 1..<max(1, w - 1) {
                let i = y * w + x
                let d = depth[i]
                guard d > 0 else { continue }
                let up = depth[i - w], down = depth[i + w], left = depth[i - 1], right = depth[i + 1]
                let weakV = d >= up && d >= down, weakH = d >= left && d >= right
                let strictV = d > up && d >= down, strictH = d > left && d >= right
                guard (strictV && weakH) || (strictH && weakV) else { continue }
                let width = min(Int((2 * d.squareRoot() - 0.5).rounded()), Int(horizontal[i]), Int(vertical[x * h + y]))
                if width >= histogram.count { histogram += [Double](repeating: 0, count: width - histogram.count + 1) }
                histogram[width] += 1
            }
        }
        self.histogram = histogram
        (lineWidth, wallThicknesses) = Self.classes(from: histogram)
    }

    /// When the walls are drawn as outlines (a class that exists mostly because outlines were
    /// filled), a thinner class that was already drawn as plain strokes of under three hairlines
    /// is a bolder pen for outlines, furniture and symbols, not a wall weight, provided the
    /// outlined walls hold most of the heavy ink.
    static func droppingPenWeights(_ classes: [Double], filled: [Double], drawn: [Double], lineWidth: Double) -> [Double] {
        func mass(_ h: [Double], _ c: Double) -> Double {
            let i = Int(c.rounded()), r = max(1, Int((0.1 * c).rounded()))
            return (max(0, i - r)...max(0, i + r)).reduce(0) { $0 + ($1 < h.count ? h[$1] : 0) }
        }
        let fromFilling = classes.filter { mass(drawn, $0) < 0.5 * mass(filled, $0) }
        guard let outlined = fromFilling.min() else { return classes }
        // Only when outlined walls carry the drawing: a few filled cupboards in a plan of solid
        // walls also make a filled class, and there the bold strokes are the walls.
        let outlinedInk = fromFilling.reduce(0) { $0 + $1 * mass(filled, $1) }
        return classes.filter { c in
            !(c < outlined && c < 3 * lineWidth && mass(drawn, c) >= 0.5 * mass(filled, c) && outlinedInk >= 3 * c * mass(filled, c))
        }
    }

    init(lineWidth: Double, wallThicknesses: [Double]) {
        self.lineWidth = lineWidth
        self.wallThicknesses = wallThicknesses
        histogram = []
    }

    /// Peaks of the smoothed histogram.
    /// `knownLineWidth` fixes the thin-line width (measured before a step that thickens thin
    /// lines, such as a closing) instead of reading it from this histogram.
    static func classes(from histogram: [Double], knownLineWidth: Double? = nil) -> (Double, [Double]) {
        let total = histogram.reduce(0, +)
        guard total > 0 else { return (1, []) }
        let n = histogram.count
        func peaks(_ h: [Double]) -> [Int] {
            var smooth = [Double](repeating: 0, count: n)
            for i in 0..<n {
                var s: Double = 0
                for j in max(0, i - 1)...min(n - 1, i + 1) { s += h[j] * (j == i ? 2 : 1) }
                smooth[i] = s / 4
            }
            return (1..<n).filter { i in smooth[i] > 0 && smooth[i] >= smooth[i - 1] && (i == n - 1 || smooth[i] > smooth[i + 1]) }
        }
        // Mass of a peak: its bin and its neighbours.
        func mass(_ h: [Double], _ i: Int) -> Double { (max(0, i - 1)...min(n - 1, i + 1)).reduce(0) { $0 + h[$1] } / total }
        // Mean width around a peak, so the estimate isn't stuck to whole pixels.
        func centroid(_ h: [Double], _ i: Int) -> Double {
            let range = max(0, i - 1)...min(n - 1, i + 1)
            let m = range.reduce(0) { $0 + h[$1] }
            return m > 0 ? range.reduce(0) { $0 + Double($1) * h[$1] } / m : Double(i)
        }

        var line: Double = 1
        if let known = knownLineWidth {
            line = max(1, known)
        } else if let first = peaks(histogram).first(where: { mass(histogram, $0) >= 0.05 }) {
            line = max(1, centroid(histogram, first))
        }
        // Thin linework (text, furniture, symbols) usually outweighs the walls by far, so wall
        // classes are found among the heavy strokes alone, judged against their own total, with
        // a small floor against noise.
        let heavyStart = Int((2.2 * line).rounded(.up))
        var heavy = histogram
        for i in 0..<min(n, heavyStart) { heavy[i] = 0 }
        // Among the heavy strokes, a class's weight is its ink (width × length), and its peak
        // is gathered over a window that grows with the width: a thick wall drawn by hand or
        // filled from outlines varies by several pixels.
        var area = heavy
        for i in 0..<n { area[i] *= Double(i) }
        let areaTotal = area.reduce(0, +)
        func window(_ i: Int) -> ClosedRange<Int> {
            let r = max(1, Int((0.1 * Double(i)).rounded()))
            return max(0, i - r)...min(n - 1, i + r)
        }
        var smoothArea = [Double](repeating: 0, count: n)
        // The centre counts twice so a flat top (two equal neighbouring bins) still has a peak.
        for i in 0..<n { smoothArea[i] = window(i).reduce(0) { $0 + area[$1] } + area[i] }
        let smoothPeaks = (1..<n).filter { i in
            smoothArea[i] > 0 && smoothArea[i] >= smoothArea[i - 1] && (i == n - 1 || smoothArea[i] > smoothArea[i + 1])
        }
        // Also the raw peaks: at low resolution two classes a few pixels apart (or a class cut
        // by the heavy threshold) blur into one smoothed peak, but each is still a whole-pixel peak.
        let rawPeaks = (1..<n).filter { i in
            heavy[i] > 0 && heavy[i] >= heavy[i - 1] && (i == n - 1 || heavy[i] > heavy[i + 1])
        }
        let areaPeaks = Array(Set(smoothPeaks + rawPeaks)).sorted()
        var walls: [Double] = []
        // A class is a real share of the heavy strokes, by ink or by length (a thin interior
        // wall class is short on ink beside thick exterior walls), and not a speck.
        let heavyLength = heavy.reduce(0, +)
        for i in areaPeaks where areaTotal > 0 && heavyLength > 0
            && (window(i).reduce(0, { $0 + area[$1] }) / areaTotal >= 0.1 || mass(heavy, i) * total / heavyLength >= 0.1)
            && window(i).reduce(0, { $0 + heavy[$1] }) / total >= 0.01 {
            let range = window(i)
            let m = range.reduce(0) { $0 + heavy[$1] }
            let c = m > 0 ? range.reduce(0) { $0 + Double($1) * heavy[$1] } / m : Double(i)
            if let last = walls.last, c - last < max(1.5, 0.25 * last) { continue }
            walls.append(c)
        }
        // Everything is heavy (a drawing of walls alone): the first peak is itself a wall class.
        if walls.isEmpty, line >= 4, mass(histogram, Int(line.rounded())) >= 0.3 { walls = [line] }
        return (line, walls)
    }
}

/// The main directions of the walls, from the boundary gradients of the wall evidence.
nonisolated enum OrientationFamilies {
    /// Wall directions in degrees, in [0, 180), strongest first. Always includes perpendiculars.
    static func estimate(_ mask: BinaryImage, minShare: Double = 0.08) -> [Double] {
        let w = mask.width, h = mask.height
        var bins = [Double](repeating: 0, count: 180)
        guard w > 8, h > 8 else { return [0, 90] }
        // Smooth first: on a raw 0/1 mask a slanted edge is a staircase whose gradients cluster
        // at 0°, 45° and 90°. Two box blurs (≈ Gaussian) recover the true edge direction.
        let blurred = boxBlur(boxBlur(mask.bits.map { Float($0) }, w, h, radius: 3), w, h, radius: 3)
        for y in 1..<(h - 1) {
            for x in 1..<(w - 1) {
                func v(_ dx: Int, _ dy: Int) -> Double { Double(blurred[(y + dy) * w + x + dx]) }
                let centre = v(0, 0)
                // Only the edge zone, where the blurred value is in between.
                guard centre > 0.2, centre < 0.8 else { continue }
                let gx = (v(1, -1) + 2 * v(1, 0) + v(1, 1)) - (v(-1, -1) + 2 * v(-1, 0) + v(-1, 1))
                let gy = (v(-1, 1) + 2 * v(0, 1) + v(1, 1)) - (v(-1, -1) + 2 * v(0, -1) + v(1, -1))
                let magnitude = (gx * gx + gy * gy).squareRoot()
                guard magnitude > 0.05 else { continue }
                // The wall runs perpendicular to its boundary's gradient.
                var angle = atan2(gy, gx) * 180 / .pi + 90
                angle = angle.truncatingRemainder(dividingBy: 180)
                if angle < 0 { angle += 180 }
                bins[Int(angle) % 180] += magnitude
            }
        }
        let total = bins.reduce(0, +)
        guard total > 0 else { return [0, 90] }
        var smooth = [Double](repeating: 0, count: 180)
        for i in 0..<180 { for d in -2...2 { smooth[i] += bins[(i + d + 180) % 180] } }
        var peaks: [(angle: Double, weight: Double)] = []
        for i in 0..<180 {
            let s = smooth[i]
            guard s >= smooth[(i + 179) % 180], s > smooth[(i + 1) % 180] else { continue }
            let weight = (-4...4).reduce(0) { $0 + bins[(i + $1 + 180) % 180] } / total
            guard weight >= minShare else { continue }
            // Sub-degree refinement by the centroid.
            var sum: Double = 0, m: Double = 0
            for d in -3...3 { let b = bins[(i + d + 180) % 180]; sum += Double(d) * b; m += b }
            var angle = Double(i) + 0.5 + (m > 0 ? sum / m : 0)
            angle = (angle + 180).truncatingRemainder(dividingBy: 180)
            peaks.append((angle, weight))
        }
        peaks.sort { $0.weight > $1.weight }
        var result: [Double] = []
        func add(_ a: Double) {
            let a = (a + 180).truncatingRemainder(dividingBy: 180)
            if !result.contains(where: { angularDistance($0, a) < 6 }) { result.append(a) }
        }
        for p in peaks { add(p.angle); add(p.angle + 90) }
        if result.isEmpty { result = [0, 90] }
        return result
    }

    /// Separable box blur with clamped edges.
    static func boxBlur(_ input: [Float], _ w: Int, _ h: Int, radius r: Int) -> [Float] {
        var horizontal = [Float](repeating: 0, count: input.count)
        let norm = 1 / Float(2 * r + 1)
        for y in 0..<h {
            let row = y * w
            var sum: Float = 0
            for k in -r...r { sum += input[row + min(w - 1, max(0, k))] }
            for x in 0..<w {
                horizontal[row + x] = sum * norm
                sum += input[row + min(w - 1, x + r + 1)] - input[row + max(0, x - r)]
            }
        }
        var output = [Float](repeating: 0, count: input.count)
        for x in 0..<w {
            var sum: Float = 0
            for k in -r...r { sum += horizontal[min(h - 1, max(0, k)) * w + x] }
            for y in 0..<h {
                output[y * w + x] = sum * norm
                sum += horizontal[min(h - 1, y + r + 1) * w + x] - horizontal[max(0, y - r) * w + x]
            }
        }
        return output
    }

    /// Distance between two undirected line angles in degrees (0…90).
    static func angularDistance(_ a: Double, _ b: Double) -> Double {
        let d = abs(a - b).truncatingRemainder(dividingBy: 180)
        return min(d, 180 - d)
    }
}
