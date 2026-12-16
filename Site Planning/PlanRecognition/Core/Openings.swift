import Foundation

/// Decides what fills each gap in a wall, from the thin linework drawn in and around it:
/// - a quarter arc from one jamb (the swing) → a door, with its hinge and swing side;
/// - two half-width arcs from both jambs on the same side → a double door;
/// - thin lines spanning the gap along the wall → a window (the wall carries on through it);
/// - nothing → a doorless opening.
nonisolated enum Openings {
    static func classify(gaps: [WallGap], walls: [GraphWall], ink: BinaryImage, lineWidth: Double) -> [RecognitionResult.Opening] {
        guard !gaps.isEmpty else { return [] }
        let distance = DistanceTransform.squaredDistance(to: ink)
        func near(_ p: PixelPoint, _ tolerance: Double) -> Bool {
            let x = Int(p.x.rounded(.down)), y = Int(p.y.rounded(.down))
            guard x >= 0, y >= 0, x < ink.width, y < ink.height else { return false }
            return Double(distance[y * ink.width + x]) <= tolerance * tolerance
        }
        func coverage(_ points: [PixelPoint], _ tolerance: Double) -> Double {
            points.isEmpty ? 0 : Double(points.filter { near($0, tolerance) }.count) / Double(points.count)
        }

        return gaps.map { gap in
            let wall = walls[gap.wall]
            let d = wall.direction, n = wall.normal
            let width = gap.to - gap.from, t = wall.thickness
            let tolerance = max(2, 1.5 * lineWidth, 0.04 * width)

            func arc(hinge: PixelPoint, toward free: PixelPoint, side: PixelPoint, radius: Double) -> [PixelPoint] {
                // Skip the ends, which touch the wall and are ink anyway.
                (3...29).map { k in
                    let a = Double(k) / 32 * .pi / 2
                    return hinge + side * (radius * cos(a)) + free * (radius * sin(a))
                }
            }

            // Single door: every hinge jamb, swing side and hinge offset (centreline or face).
            var best: (score: Double, hingeAtStart: Bool, side: Double) = (0, true, 1)
            for hingeAtStart in [true, false] {
                let jamb = wall.point(at: hingeAtStart ? gap.from : gap.to)
                let free = hingeAtStart ? d : d * -1
                for side in [1.0, -1.0] {
                    for offset in [0, t / 2] {
                        let hinge = jamb + n * (side * offset)
                        let arcShare = coverage(arc(hinge: hinge, toward: free, side: n * side, radius: width), tolerance)
                        let leaf = coverage(stride(from: 0.2, through: 0.9, by: 0.05).map { hinge + n * (side * width * $0) }, tolerance)
                        let score = arcShare >= 0.45 && leaf >= 0.5 ? arcShare + 0.25 * leaf : 0
                        if score > best.score { best = (score, hingeAtStart, side) }
                    }
                }
            }
            // Double door: two half arcs meeting in the middle, on one side.
            var double: Double = 0
            for side in [1.0, -1.0] {
                for offset in [0, t / 2] {
                    let a = wall.point(at: gap.from) + n * (side * offset), b = wall.point(at: gap.to) + n * (side * offset)
                    let left = coverage(arc(hinge: a, toward: d, side: n * side, radius: width / 2), tolerance)
                    let right = coverage(arc(hinge: b, toward: d * -1, side: n * side, radius: width / 2), tolerance)
                    if left >= 0.45, right >= 0.45 { double = max(double, (left + right) / 2) }
                }
            }
            // Window: a thin line running the length of the gap, inside the wall's band.
            var panes = 0
            var lastOffset = -Double.infinity
            for o in stride(from: -t / 2, through: t / 2, by: 1) {
                let points = stride(from: gap.from + 1, through: gap.to - 1, by: 1).map { wall.point(at: $0) + n * o }
                if coverage(points, 1.0) >= 0.85, o - lastOffset >= 2 { panes += 1; lastOffset = o }
            }

            var opening = RecognitionResult.Opening(wallID: gap.wall, kind: .opening, from: gap.from, to: gap.to,
                                                    hingeAtStart: true, opensLeft: true, confidence: 0.5)
            if double > 0, double >= best.score - 0.1 {
                opening.kind = .doubleDoor
                opening.confidence = min(1, double)
            } else if best.score > 0 {
                opening.kind = .door
                opening.hingeAtStart = best.hingeAtStart
                // "Left" of start → end with +y down is (dy, −dx), as in DoorGeometry.
                let left = PixelPoint(d.y, -d.x)
                opening.opensLeft = (n * best.side).dot(left) > 0
                opening.confidence = min(1, best.score)
            } else if panes > 0 {
                opening.kind = .window
                opening.confidence = min(1, 0.5 + 0.2 * Double(panes))
            }
            return opening
        }
    }
}
