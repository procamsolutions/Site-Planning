import Foundation

/// A straight piece of wall found by the tracker, in raster pixels.
nonisolated struct WallPiece: Hashable, Sendable {
    var start: PixelPoint
    var end: PixelPoint
    var thickness: Double
    /// How many cross-sections supported it.
    var support: Int
    /// RMS distance of the cross-section centres from the fitted centreline, in pixels.
    var residual: Double

    var length: Double { start.distance(to: end) }
    var direction: PixelPoint {
        let l = length
        return l > 0 ? PixelPoint((end.x - start.x) / l, (end.y - start.y) / l) : PixelPoint(1, 0)
    }
    /// Undirected angle in degrees, [0, 180).
    var angle: Double {
        var a = atan2(end.y - start.y, end.x - start.x) * 180 / .pi
        if a < 0 { a += 180 }
        return a >= 180 ? a - 180 : a
    }
}

/// Vectorises wall evidence by cross-section tracking: for one wall direction, walk along it,
/// collect the ink runs across it whose length is a plausible wall thickness, link runs that
/// overlap from one step to the next, and fit a straight centreline to each linked chain.
nonisolated enum WallTracker {
    struct Limits: Sendable {
        /// Accepted cross-section lengths, in pixels.
        var minRun: Int
        var maxRun: Int
        /// The steepest a chain may run relative to the scan direction (tan of the angle).
        var maxSlope: Double = tan(15 * .pi / 180)
    }

    /// Walls in every direction family. Families within a few degrees of horizontal or vertical
    /// are covered by the exact (unresampled) horizontal and vertical passes.
    static func track(_ mask: BinaryImage, families: [Double], limits: Limits) -> [WallPiece] {
        var pieces: [WallPiece] = []
        // Horizontal walls: cross-sections are vertical runs, i.e. rows of the transposed mask.
        let transposed = mask.transposed()
        pieces += trackRows(transposed, limits: limits).map { p in
            WallPiece(start: PixelPoint(p.start.x, p.start.y), end: PixelPoint(p.end.x, p.end.y),
                      thickness: p.thickness, support: p.support, residual: p.residual)
        }
        // Vertical walls: cross-sections are horizontal runs, the rows of the mask itself;
        // "along" is y and "across" is x.
        pieces += trackRows(mask, limits: limits).map { p in
            WallPiece(start: PixelPoint(p.start.y, p.start.x), end: PixelPoint(p.end.y, p.end.x),
                      thickness: p.thickness, support: p.support, residual: p.residual)
        }
        for family in families where OrientationFamilies.angularDistance(family, 0) > 6 && OrientationFamilies.angularDistance(family, 90) > 6 {
            pieces += trackRotated(mask, angle: family, limits: limits)
        }
        return pieces
    }

    /// Resamples the mask so walls at `angle` (degrees) run horizontally, tracks them, and maps
    /// the result back.
    static func trackRotated(_ mask: BinaryImage, angle: Double, limits: Limits) -> [WallPiece] {
        let r = angle * .pi / 180
        let d = PixelPoint(cos(r), sin(r)), nrm = PixelPoint(-sin(r), cos(r))
        let w = Double(mask.width), h = Double(mask.height)
        let rw = Int((abs(w * d.x) + abs(h * d.y)).rounded(.up)) + 2
        let rh = Int((abs(w * d.y) + abs(h * d.x)).rounded(.up)) + 2
        let c = PixelPoint(w / 2, h / 2), rc = PixelPoint(Double(rw) / 2, Double(rh) / 2)
        func source(_ u: Double, _ v: Double) -> PixelPoint { c + d * (u - rc.x) + nrm * (v - rc.y) }
        var rotated = BinaryImage(width: rw, height: rh)
        for v in 0..<rh {
            for u in 0..<rw {
                let p = source(Double(u) + 0.5, Double(v) + 0.5)
                let x = Int(p.x.rounded(.down)), y = Int(p.y.rounded(.down))
                if mask.isInk(x, y) { rotated.bits[v * rw + u] = 1 }
            }
        }
        let tight = Limits(minRun: limits.minRun, maxRun: limits.maxRun, maxSlope: tan(5 * .pi / 180))
        return trackRows(rotated.transposed(), limits: tight).map { p in
            // In the transposed frame "along" = u and "across" = v.
            WallPiece(start: source(p.start.x, p.start.y), end: source(p.end.x, p.end.y),
                      thickness: p.thickness, support: p.support, residual: p.residual)
        }
    }

    private struct Section { var along: Int; var lo: Int; var hi: Int; var length: Int { hi - lo } }
    private struct Track { var sections: [Section]; var last: Section }

    /// Tracks chains along the rows of `image`: row index = position along the wall, and each run
    /// of ink in a row is one cross-section. Results use x = along, y = across.
    static func trackRows(_ image: BinaryImage, limits: Limits) -> [WallPiece] {
        let w = image.width
        var active: [Track] = []
        var finished: [[Section]] = []
        for row in 0..<image.height {
            // Cross-sections in this row.
            var runs: [Section] = []
            var x = 0
            let base = row * w
            while x < w {
                guard image.bits[base + x] != 0 else { x += 1; continue }
                let start = x
                while x < w && image.bits[base + x] != 0 { x += 1 }
                let length = x - start
                if length >= limits.minRun && length <= limits.maxRun { runs.append(Section(along: row, lo: start, hi: x)) }
            }
            // Link each run to the active track it overlaps most.
            var used = [Bool](repeating: false, count: active.count)
            var continued: [Track] = []
            var startedNew: [Track] = []
            for run in runs {
                var best = -1, bestOverlap = 0
                for (i, t) in active.enumerated() where !used[i] {
                    let overlap = min(run.hi, t.last.hi) - max(run.lo, t.last.lo)
                    let shorter = min(run.length, t.last.length), longer = max(run.length, t.last.length)
                    guard Double(overlap) >= 0.5 * Double(shorter), Double(longer) <= 1.6 * Double(shorter) + 2 else { continue }
                    if overlap > bestOverlap { best = i; bestOverlap = overlap }
                }
                if best >= 0 {
                    used[best] = true
                    var t = active[best]
                    t.sections.append(run)
                    t.last = run
                    continued.append(t)
                } else {
                    startedNew.append(Track(sections: [run], last: run))
                }
            }
            // Tracks may skip one row (a speck or a hairline crossing), then they end.
            for (i, t) in active.enumerated() where !used[i] {
                if row - t.last.along <= 1 { continued.append(t) } else { finished.append(t.sections) }
            }
            active = continued + startedNew
        }
        finished += active.map(\.sections)
        return finished.flatMap { fit($0, limits: limits, depth: 0) }
    }

    /// A least-squares centreline through the sections; splits a chain that bends.
    private static func fit(_ sections: [Section], limits: Limits, depth: Int) -> [WallPiece] {
        guard sections.count >= 2 else { return [] }
        let lengths = sections.map(\.length).sorted()
        let median = Double(lengths[lengths.count / 2])
        // Too short for its thickness: a blob or a cut across another wall.
        guard Double(sections.count) >= max(3, 0.8 * median) else { return [] }

        let n = Double(sections.count)
        var sa: Double = 0, sc: Double = 0, saa: Double = 0, sac: Double = 0
        for s in sections {
            let a = Double(s.along) + 0.5, c = Double(s.lo + s.hi) / 2
            sa += a; sc += c; saa += a * a; sac += a * c
        }
        let denominator = n * saa - sa * sa
        let slope = denominator != 0 ? (n * sac - sa * sc) / denominator : 0
        let intercept = (sc - slope * sa) / n
        var worst = 0, worstDeviation: Double = 0, squares: Double = 0
        for (i, s) in sections.enumerated() {
            let deviation = abs(Double(s.lo + s.hi) / 2 - (intercept + slope * (Double(s.along) + 0.5)))
            squares += deviation * deviation
            if deviation > worstDeviation { worstDeviation = deviation; worst = i }
        }
        let rms = (squares / n).squareRoot()
        if rms > max(1.0, 0.2 * median) || worstDeviation > max(2.5, 0.5 * median) {
            guard depth < 6, worst > 0, worst < sections.count - 1 else { return [] }
            return fit(Array(sections[..<worst]), limits: limits, depth: depth + 1)
                + fit(Array(sections[worst...]), limits: limits, depth: depth + 1)
        }
        guard abs(slope) <= limits.maxSlope else { return [] }
        let a0 = Double(sections.first!.along), a1 = Double(sections.last!.along + 1)
        let thickness = median / (1 + slope * slope).squareRoot()
        return [WallPiece(start: PixelPoint(a0, intercept + slope * a0), end: PixelPoint(a1, intercept + slope * a1),
                          thickness: thickness, support: sections.count, residual: rms)]
    }
}
