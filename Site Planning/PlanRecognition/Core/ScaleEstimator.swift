import Foundation

/// The plan's scale, read from its own dimensions.
nonisolated struct ScaleEstimate: Codable, Hashable, Sendable {
    nonisolated enum Confidence: String, Codable, Hashable, Sendable { case high, medium, low }
    nonisolated enum Source: String, Codable, Hashable, Sendable { case dimensions, doorWidths }

    /// Raster pixels per metre.
    var pixelsPerMeter: Double
    var confidence: Confidence
    var source: Source
    /// The unit the dimensions are written in ("mm", "cm", "m", "ft-in").
    var unit: String
    /// Dimensions that agree with this scale, and all the dimensions that could be measured.
    var agreeing: Int
    var measured: Int
    /// The dimensions disagree with each other too much for the drawing to be to scale.
    var notToScale: Bool
}

/// Reads a dimension label as a length. Integers have no unit of their own: the unit is chosen
/// for the whole sheet, since every dimension on a drawing uses the same one.
nonisolated enum DimensionParser {
    nonisolated enum Value: Hashable, Sendable {
        /// A bare integer: millimetres, centimetres or metres.
        case integer(Double)
        /// A length with its unit written or implied (decimal metres, feet and inches).
        case meters(Double, unit: String)
    }

    static func parse(_ raw: String) -> Value? {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        // Areas, scale notes and labels are not lengths.
        let lowered = s.lowercased()
        if lowered.contains("m2") || lowered.contains("m²") || lowered.contains("sq") || lowered.contains(":") { return nil }
        s = s.replacingOccurrences(of: "\u{2032}", with: "'").replacingOccurrences(of: "\u{2033}", with: "\"")
            .replacingOccurrences(of: "\u{2019}", with: "'").replacingOccurrences(of: "\u{201D}", with: "\"")
        // Feet and inches: 12'-6", 12' 6", 12'6", 12', 6".
        if s.contains("'") || s.contains("\"") {
            let feetPart = s.split(separator: "'", maxSplits: 1, omittingEmptySubsequences: false)
            var feet = 0.0, inches = 0.0
            if s.contains("'") {
                guard let f = Double(feetPart[0].trimmingCharacters(in: .whitespaces)) else { return nil }
                feet = f
            }
            let rest = (s.contains("'") ? String(feetPart.count > 1 ? feetPart[1] : "") : s)
                .replacingOccurrences(of: "\"", with: "").replacingOccurrences(of: "-", with: " ")
                .trimmingCharacters(in: .whitespaces)
            if !rest.isEmpty {
                // Whole inches with an optional fraction: 6, 6 1/2, 1/2.
                var total = 0.0
                for part in rest.split(separator: " ") {
                    if part.contains("/") {
                        let f = part.split(separator: "/")
                        guard f.count == 2, let a = Double(f[0]), let b = Double(f[1]), b > 0 else { return nil }
                        total += a / b
                    } else {
                        guard let v = Double(part) else { return nil }
                        total += v
                    }
                }
                inches = total
            }
            let meters = feet * 0.3048 + inches * 0.0254
            return meters > 0 ? .meters(meters, unit: "ft-in") : nil
        }
        // Digits with thousands spaces: "14 810".
        let groups = s.split(separator: " ")
        if groups.count > 1, groups.allSatisfy({ $0.allSatisfy(\.isNumber) }), groups.dropFirst().allSatisfy({ $0.count == 3 }),
           groups[0].count <= 3, let v = Double(groups.joined()) {
            return .integer(v)
        }
        guard s.allSatisfy({ $0.isNumber || $0 == "." || $0 == "," }), s.contains(where: \.isNumber) else { return nil }
        let separators = s.filter { $0 == "." || $0 == "," }
        if separators.isEmpty { return Double(s).flatMap { $0 > 0 ? .integer($0) : nil } }
        guard separators.count == 1, let index = s.firstIndex(where: { $0 == "." || $0 == "," }) else { return nil }
        let decimals = s.distance(from: index, to: s.endIndex) - 1
        let normalized = s.replacingOccurrences(of: ",", with: ".")
        guard let v = Double(normalized), v > 0 else { return nil }
        // "14.810" is fourteen thousand eight hundred and ten millimetres, or 14.81 m: the same.
        return decimals == 3 ? .meters(v, unit: "m") : (v < 100 ? .meters(v, unit: "m") : nil)
    }
}

/// Measures each dimension label against the dimension line drawn with it, and finds the scale
/// most of them agree on.
///
/// A dimension's number sits beside its line, centred on the span it measures; the span ends
/// at the ticks, arrows or extension lines crossing the line. So for each label: find the thin
/// line running past it, follow it both ways, and take the stretch between the nearest crossing
/// marks on either side. Each label then gives one length in pixels for one length on paper.
nonisolated enum ScaleEstimator {
    struct Span: Hashable, Sendable {
        var pixels: Double
        var value: DimensionParser.Value
    }

    static func estimate(text: [TextObservation], ink: BinaryImage, lineWidth: Double,
                         walls: [RecognitionResult.Wall], doorWidths: [Double]) -> ScaleEstimate? {
        let transposed = ink.transposed()
        var spans: [Span] = []
        for observation in text {
            guard let value = DimensionParser.parse(observation.text) else { continue }
            let box = observation.box
            // Vertical labels are measured in the transposed image, where they run across.
            let measured = observation.vertical
                ? measure(PixelRect(minX: box.minY, minY: box.minX, maxX: box.maxY, maxY: box.maxX), in: transposed, lineWidth: lineWidth)
                : measure(box, in: ink, lineWidth: lineWidth)
            if let pixels = measured { spans.append(Span(pixels: pixels, value: value)) }
        }
        return choose(spans: spans, walls: walls, doorWidths: doorWidths)
    }

    /// The length of the dimension line segment a label sits on, or nil if there's no line.
    static func measure(_ box: PixelRect, in ink: BinaryImage, lineWidth: Double) -> Double? {
        let w = ink.width, h = ink.height
        let textHeight = max(3, box.height)
        func isInk(_ x: Int, _ y: Int) -> Bool { x >= 0 && y >= 0 && x < w && y < h && ink.bits[y * w + x] != 0 }
        let cx = Int(box.center.x.rounded())
        let reach = Int((1.5 * textHeight).rounded(.up))
        // The line: the longest run of ink through the label's centre column, just above or
        // below the label. It is followed as it drifts a row up or down (a skewed scan).
        let gapAllowed = max(2, Int((1.5 * lineWidth).rounded()))
        func follow(from start: Int, _ step: Int, row: Int) -> [Int: Int] {
            var path: [Int: Int] = [:]
            var x = start, y = row, gap = 0
            while x >= 0 && x < w {
                if let dy = [0, -1, 1].first(where: { isInk(x, y + $0) }) {
                    y += dy; path[x] = y; gap = 0
                } else {
                    gap += 1
                    if gap > gapAllowed { break }
                }
                x += step
            }
            return path
        }
        var best: (from: Int, to: Int, path: [Int: Int]) = (0, -1, [:])
        let rows = Array((Int(box.maxY) + 1)...(Int(box.maxY) + reach)) + Array(max(0, Int(box.minY) - reach)...max(0, Int(box.minY) - 1)).reversed()
        for y in rows where y >= 0 && y < h && isInk(cx, y) {
            let path = follow(from: cx, -1, row: y).merging(follow(from: cx, 1, row: y)) { a, _ in a }
            guard let from = path.keys.min(), let to = path.keys.max() else { continue }
            if to - from > best.to - best.from { best = (from, to, path) }
        }
        let length = best.to - best.from
        guard length >= Int(1.2 * box.width), length >= 8 else { return nil }
        // The line's own half-thickness, so marks are looked for beyond it.
        func halfThickness(_ x: Int, _ y: Int) -> (up: Int, down: Int) {
            var u = 0; while u < 6, isInk(x, y - u - 1) { u += 1 }
            var d = 0; while d < 6, isInk(x, y + d + 1) { d += 1 }
            return (u, d)
        }
        let typical = halfThickness(cx, best.path[cx] ?? best.path.values.first ?? 0)
        let pad = max(typical.up, typical.down) + 2
        // Crossing marks: ink reaching away from the line on either side (extension lines,
        // slash ticks, arrows, dots).
        let markHeight = max(3, Int((0.5 * textHeight).rounded()))
        func isMark(_ x: Int) -> Bool {
            guard let y = best.path[x] ?? best.path[x - 1] ?? best.path[x + 1] else { return false }
            var up = 0, down = 0
            for dx in -1...1 {
                var u = 0
                while u < 3 * markHeight, isInk(x + dx, y - u - pad) { u += 1 }
                var d = 0
                while d < 3 * markHeight, isInk(x + dx, y + d + pad) { d += 1 }
                up = max(up, u); down = max(down, d)
            }
            return up + down >= markHeight
        }
        // Nearest mark on each side of the label, outside the label itself.
        var left = best.from, right = best.to
        var x = Int(box.minX) - 1
        while x > best.from { if isMark(x) { left = x; break }; x -= 1 }
        x = Int(box.maxX) + 1
        while x < best.to { if isMark(x) { right = x; break }; x += 1 }
        let span = Double(right - left)
        // The label is centred on what it measures.
        guard span >= box.width, abs(Double(left + right) / 2 - box.center.x) <= max(0.15 * span, box.width / 2) else { return nil }
        return span
    }

    /// The scale most spans agree on, with the unit that makes the building and its doors a
    /// believable size.
    static func choose(spans: [Span], walls: [RecognitionResult.Wall], doorWidths: [Double]) -> ScaleEstimate? {
        let xs = walls.flatMap { [$0.start.x, $0.end.x] }, ys = walls.flatMap { [$0.start.y, $0.end.y] }
        let extent = walls.isEmpty ? 0 : max(xs.max()! - xs.min()!, ys.max()! - ys.min()!)
        let medianDoor = doorWidths.isEmpty ? nil : doorWidths.sorted()[doorWidths.count / 2]
        func plausible(_ ppm: Double) -> Double {
            // Building between 3 and 200 m across; doors 0.55–1.3 m wide.
            var score = 1.0
            if extent > 0 {
                let meters = extent / ppm
                if meters < 3 || meters > 200 { return 0 }
            }
            if let door = medianDoor {
                let meters = door / ppm
                score = meters >= 0.55 && meters <= 1.3 ? 2 : 0.5
            }
            return score
        }

        var best: (ppm: Double, agreeing: Int, unit: String, plausibility: Double)?
        let hasIntegers = spans.contains { if case .integer = $0.value { return true }; return false }
        // Units tried for bare integers, in order of preference when two fit equally well.
        let units: [(String, Double)] = hasIntegers ? [("mm", 0.001), ("cm", 0.01), ("m", 1.0)] : [("m", 1.0)]
        for (unit, factor) in units where !spans.isEmpty {
            let logs: [Double] = spans.map { span in
                switch span.value {
                case .integer(let v): return log(span.pixels / (v * factor))
                case .meters(let m, _): return log(span.pixels / m)
                }
            }
            // The tightest cluster: most labels within 3% of each other.
            for centre in logs {
                let members = logs.filter { abs($0 - centre) <= 0.03 }
                let ppm = exp(members.reduce(0, +) / Double(members.count))
                let p = plausible(ppm)
                guard p > 0 else { continue }
                if let b = best, (members.count, p) <= (b.agreeing, b.plausibility) { continue }
                let written = spans.lazy.compactMap { span -> String? in
                    if case .meters(_, let u) = span.value { return u }; return nil
                }.first ?? "m"
                best = (ppm, members.count, hasIntegers ? unit : written, p)
            }
        }
        if let b = best, b.agreeing >= 2 || spans.count == 1 {
            let share = Double(b.agreeing) / Double(spans.count)
            let notToScale = spans.count >= 4 && share < 0.5
            // One label alone, unconfirmed by another, is only a guess.
            let confidence: ScaleEstimate.Confidence = notToScale || b.agreeing < 2 ? .low
                : (b.agreeing >= 3 && share >= 0.6 ? .high : .medium)
            return ScaleEstimate(pixelsPerMeter: b.ppm, confidence: confidence, source: .dimensions, unit: b.unit,
                                 agreeing: b.agreeing, measured: spans.count, notToScale: notToScale)
        }
        // No dimensions to go on: an ordinary door is about 0.85 m wide.
        if let door = medianDoor, doorWidths.count >= 2 {
            return ScaleEstimate(pixelsPerMeter: door / 0.85, confidence: .low, source: .doorWidths, unit: "",
                                 agreeing: 0, measured: spans.count, notToScale: spans.count >= 4)
        }
        return nil
    }
}
