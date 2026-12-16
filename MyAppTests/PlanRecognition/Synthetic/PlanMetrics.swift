import Foundation
// In the test target the recognizer comes from the app; tools/plan-eval compiles it in directly.
#if canImport(Site_Planning)
@testable import Site_Planning
#endif

/// Scores a recognition result against ground truth. Shared by the tests and tools/plan-eval.
nonisolated enum PlanMetrics {
    struct WallScore: Codable, Sendable {
        /// Truth wall length (pixels, openings excluded) that a recognised wall covers.
        var truthMatched: Double = 0
        var truthTotal: Double = 0
        /// Recognised wall length that lies on a truth wall.
        var predictedMatched: Double = 0
        var predictedTotal: Double = 0
        /// Relative thickness errors of matched samples, for the median.
        var thicknessErrors: [Double] = []

        var recall: Double { truthTotal > 0 ? truthMatched / truthTotal : 1 }
        var precision: Double { predictedTotal > 0 ? predictedMatched / predictedTotal : (truthTotal > 0 ? 0 : 1) }
        var f1: Double { let p = precision, r = recall; return p + r > 0 ? 2 * p * r / (p + r) : 0 }
        var medianThicknessError: Double {
            guard !thicknessErrors.isEmpty else { return 0 }
            let s = thicknessErrors.sorted()
            return s[s.count / 2]
        }

        mutating func add(_ o: WallScore) {
            truthMatched += o.truthMatched; truthTotal += o.truthTotal
            predictedMatched += o.predictedMatched; predictedTotal += o.predictedTotal
            thicknessErrors += o.thicknessErrors
        }
    }

    private struct Line {
        var start: PixelPoint, end: PixelPoint, thickness: Double
        var length: Double { start.distance(to: end) }
        var direction: PixelPoint { let l = max(length, 1e-9); return (end - start) * (1 / l) }
        var angle: Double { var a = atan2(end.y - start.y, end.x - start.x) * 180 / .pi; if a < 0 { a += 180 }; return a >= 180 ? a - 180 : a }
        func distance(_ p: PixelPoint) -> Double { let d = direction; return abs((p - start).dot(PixelPoint(-d.y, d.x))) }
        func projection(_ p: PixelPoint) -> Double { (p - start).dot(direction) }
    }

    struct OpeningScore: Codable, Sendable {
        var truth = 0, predicted = 0, matched = 0
        /// Matched doors whose hinge jamb and swing side both agree.
        var swingCorrect = 0
        var recall: Double { truth > 0 ? Double(matched) / Double(truth) : 1 }
        var precision: Double { predicted > 0 ? Double(matched) / Double(predicted) : (truth > 0 ? 0 : 1) }
        var f1: Double { let p = precision, r = recall; return p + r > 0 ? 2 * p * r / (p + r) : 0 }
        var swingAccuracy: Double { matched > 0 ? Double(swingCorrect) / Double(matched) : 1 }
        mutating func add(_ o: OpeningScore) {
            truth += o.truth; predicted += o.predicted; matched += o.matched; swingCorrect += o.swingCorrect
        }
    }

    /// Doors (single and double) found where the truth has a door: centres within a third of
    /// the door's width (or the wall thickness) of each other.
    static func doors(_ result: RecognitionResult, truth: PlanTruth) -> OpeningScore {
        struct Placed { var centre: PixelPoint; var width: Double; var hinge: PixelPoint; var swing: PixelPoint; var tolerance: Double }
        func unit(_ a: PixelPoint, _ b: PixelPoint) -> PixelPoint { let d = b - a; let l = max(d.length, 1e-9); return d * (1 / l) }
        let truthDoors: [Placed] = truth.openings.filter { $0.kind == .door }.map { o in
            let w = truth.walls[o.wall], d = unit(w.start, w.end)
            let left = PixelPoint(d.y, -d.x)
            return Placed(centre: w.start + d * ((o.from + o.to) / 2), width: o.to - o.from,
                          hinge: w.start + d * (o.hingeAtStart ? o.from : o.to), swing: o.opensLeft ? left : left * -1,
                          tolerance: max((o.to - o.from) / 3, w.thickness))
        }
        let predicted: [Placed] = result.openings.filter { $0.kind == .door || $0.kind == .doubleDoor }.map { o in
            let w = result.walls[o.wallID], d = unit(w.start, w.end)
            let left = PixelPoint(d.y, -d.x)
            return Placed(centre: w.start + d * ((o.from + o.to) / 2), width: o.to - o.from,
                          hinge: w.start + d * (o.hingeAtStart ? o.from : o.to), swing: o.opensLeft ? left : left * -1, tolerance: 0)
        }
        var score = OpeningScore(truth: truthDoors.count, predicted: predicted.count)
        var used = Set<Int>()
        for t in truthDoors {
            guard let (index, p) = predicted.enumerated().filter({ !used.contains($0.offset) && $0.element.centre.distance(to: t.centre) <= t.tolerance })
                .min(by: { $0.element.centre.distance(to: t.centre) < $1.element.centre.distance(to: t.centre) }) else { continue }
            used.insert(index)
            score.matched += 1
            if p.hinge.distance(to: t.hinge) < t.width / 2, p.swing.dot(t.swing) > 0 { score.swingCorrect += 1 }
        }
        return score
    }

    /// Length-based precision and recall. A sample matches when a wall of the other set runs
    /// within max(half the truth thickness, 3 px) of it, at most 10° off.
    static func walls(_ result: RecognitionResult, truth: PlanTruth) -> WallScore {
        let truthLines = truth.walls.map { Line(start: $0.start, end: $0.end, thickness: $0.thickness) }
        let predicted = result.walls.map { Line(start: $0.start, end: $0.end, thickness: $0.thickness) }
        var score = WallScore()

        func match(_ p: PixelPoint, angle: Double, in lines: [Line], tolerance: (Line) -> Double) -> Int? {
            var best: (Int, Double)?
            for (i, l) in lines.enumerated() {
                guard OrientationFamilies.angularDistance(l.angle, angle) <= 10 else { continue }
                let tol = tolerance(l)
                let t = l.projection(p)
                guard t >= -tol, t <= l.length + tol else { continue }
                let d = l.distance(p)
                if d <= tol, best == nil || d < best!.1 { best = (i, d) }
            }
            return best?.0
        }

        for (index, t) in truthLines.enumerated() {
            let tol = max(0.5 * t.thickness, 3)
            let spans = truth.openings.filter { $0.wall == index }.map { $0.from...$0.to }
            var s: Double = 0.5
            while s < t.length {
                defer { s += 1 }
                if spans.contains(where: { $0.contains(s) }) { continue }
                score.truthTotal += 1
                let p = t.start + t.direction * s
                if let m = match(p, angle: t.angle, in: predicted, tolerance: { _ in tol }) {
                    score.truthMatched += 1
                    score.thicknessErrors.append(abs(predicted[m].thickness - t.thickness) / max(1, t.thickness))
                }
            }
        }
        for w in predicted {
            var s: Double = 0.5
            while s < w.length {
                defer { s += 1 }
                score.predictedTotal += 1
                let p = w.start + w.direction * s
                if match(p, angle: w.angle, in: truthLines, tolerance: { max(0.5 * $0.thickness, 3) }) != nil { score.predictedMatched += 1 }
            }
        }
        return score
    }
}
