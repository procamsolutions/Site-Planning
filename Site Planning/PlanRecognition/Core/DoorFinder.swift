import Foundation

/// Finds doors at the free end of a wall: the doorway between a wall's end and the wall or jamb
/// the door closes against. These gaps have no wall on the far side to bridge to (a door next
/// to a cross wall, a door at the end of a corridor), so the graph doesn't see them as gaps.
///
/// A doorway is accepted when a door swing is drawn there: a quarter arc and its leaf line from
/// one jamb (or two half arcs from both jambs), the doorway itself is empty of wall, and
/// something closes it on the far side. The wall is then extended across the doorway and the
/// doorway returned as a gap, for `Openings` to classify like any other.
nonisolated enum DoorFinder {
    struct Limits: Sendable {
        var lineWidth: Double
        var maxOpening: Double
    }

    static func extend(walls: [GraphWall], gaps: [WallGap], ink: BinaryImage, evidence: BinaryImage,
                       limits: Limits) -> (walls: [GraphWall], gaps: [WallGap]) {
        guard !walls.isEmpty else { return (walls, gaps) }
        let inkDistance = DistanceTransform.squaredDistance(to: ink)
        let wallDistance = DistanceTransform.squaredDistance(to: evidence)
        func distance(_ field: [Float], _ p: PixelPoint) -> Double {
            let x = Int(p.x.rounded(.down)), y = Int(p.y.rounded(.down))
            guard x >= 0, y >= 0, x < ink.width, y < ink.height else { return .infinity }
            return Double(field[y * ink.width + x]).squareRoot()
        }
        func coverage(_ points: [PixelPoint], _ tolerance: Double) -> Double {
            points.isEmpty ? 0 : Double(points.filter { distance(inkDistance, $0) <= tolerance }.count) / Double(points.count)
        }
        func arc(hinge: PixelPoint, free: PixelPoint, side: PixelPoint, radius: Double) -> [PixelPoint] {
            (3...29).map { k in
                let a = Double(k) / 32 * .pi / 2
                return hinge + side * (radius * cos(a)) + free * (radius * sin(a))
            }
        }

        // A drawn swing: the arc is thin linework, not a wall it happens to run along, and the
        // space it sweeps is open floor, not a cluster of furniture lines.
        func isSwing(_ swing: [PixelPoint], hinge: PixelPoint, free: PixelPoint, side: PixelPoint, radius: Double) -> Bool {
            let onWall = Double(swing.filter { distance(wallDistance, $0) < 1 }.count) / Double(swing.count)
            guard onWall < 0.3 else { return false }
            var inside: [PixelPoint] = []
            for r in [0.35, 0.6] {
                for k in 2...7 {
                    let a = Double(k) / 9 * .pi / 2
                    inside.append(hinge + side * (radius * r * cos(a)) + free * (radius * r * sin(a)))
                }
            }
            return Double(inside.filter { distance(inkDistance, $0) <= 1 }.count) / Double(inside.count) < 0.3
        }

        var walls = walls
        var gaps = gaps
        var found: [(center: PixelPoint, width: Double)] = []
        let lw = max(1, limits.lineWidth)
        // A door is small beside the building: one leaf at most a fifth of its shorter side,
        // a pair at most three tenths (a 0.9 m door in a building 4.5 m across or more).
        let xs = walls.flatMap { [$0.start.x, $0.end.x] }, ys = walls.flatMap { [$0.start.y, $0.end.y] }
        let building = min(xs.max()! - xs.min()!, ys.max()! - ys.min()!)
        let maxLeaf = 0.2 * building, maxPair = 0.3 * building

        for index in walls.indices {
            for atEnd in [true, false] {
                let wall = walls[index]
                let e = atEnd ? wall.end : wall.start
                let d = wall.direction, n = wall.normal, t = wall.thickness
                let u = atEnd ? d : d * -1
                guard isOpenAhead(e, toward: u, thickness: t, of: index, in: walls) else { continue }
                let minWidth = max(1.5 * t, 6 * lw), maxWidth = min(limits.maxOpening, maxPair)
                guard maxWidth > minWidth else { continue }

                var best: (score: Double, width: Double) = (0, 0)
                var width = minWidth
                while width <= maxWidth {
                    defer { width += max(1, 0.02 * width) }
                    let tolerance = max(2, 1.5 * lw, 0.02 * width)
                    let far = e + u * width
                    // Something closes the doorway: a wall, or at least drawn ink, at the far jamb.
                    guard distance(wallDistance, far) <= t + tolerance || distance(inkDistance, far) <= tolerance else { continue }
                    // The doorway is empty of wall along its middle.
                    let middle = stride(from: 0.15, through: 0.85, by: 0.05).map { e + u * (width * $0) }
                    let walled = Double(middle.filter { distance(wallDistance, $0) < 0.5 }.count) / Double(middle.count)
                    guard walled < 0.2 else { continue }

                    var score = 0.0
                    for side in [1.0, -1.0] {
                        for offset in [0, t / 2] {
                            let s = n * side
                            // One leaf, hinged at this wall's end or at the far jamb.
                            for (hinge, free) in [(e + s * offset, u), (far + s * offset, u * -1)] {
                                let swing = arc(hinge: hinge, free: free, side: s, radius: width)
                                guard width <= maxLeaf else { continue }
                                let arcShare = coverage(swing, tolerance)
                                guard arcShare >= 0.75, isSwing(swing, hinge: hinge, free: free, side: s, radius: width) else { continue }
                                let leaf = coverage(stride(from: 0.2, through: 0.9, by: 0.05).map { hinge + s * (width * $0) }, tolerance)
                                if leaf >= 0.75 { score = max(score, arcShare + 0.25 * leaf) }
                            }
                            // Two leaves meeting in the middle.
                            let a = e + s * offset, b = far + s * offset
                            let leftSwing = arc(hinge: a, free: u, side: s, radius: width / 2)
                            let rightSwing = arc(hinge: b, free: u * -1, side: s, radius: width / 2)
                            let left = coverage(leftSwing, tolerance), right = coverage(rightSwing, tolerance)
                            if left >= 0.75, right >= 0.75,
                               isSwing(leftSwing, hinge: a, free: u, side: s, radius: width / 2),
                               isSwing(rightSwing, hinge: b, free: u * -1, side: s, radius: width / 2) {
                                score = max(score, (left + right) / 2 + 0.25)
                            }
                        }
                    }
                    if score > best.score { best = (score, width) }
                }
                guard best.score > 0 else { continue }
                let center = e + u * (best.width / 2)
                // The same doorway seen from the wall on its other side.
                if found.contains(where: { $0.center.distance(to: center) < 0.5 * max($0.width, best.width) }) { continue }
                found.append((center, best.width))

                let length = wall.length
                if atEnd {
                    walls[index].end = e + u * best.width
                    gaps.append(WallGap(wall: index, from: length, to: length + best.width))
                } else {
                    walls[index].start = e + u * best.width
                    for g in gaps.indices where gaps[g].wall == index {
                        gaps[g].from += best.width
                        gaps[g].to += best.width
                    }
                    gaps.append(WallGap(wall: index, from: 0, to: best.width))
                }
            }
        }
        gaps.sort { ($0.wall, $0.from) < ($1.wall, $1.from) }
        return (walls, gaps)
    }

    /// Nothing carries on beyond this end: no wall just ahead of it. A wall ending at a corner
    /// (the other wall turns away) is open ahead; one ending against a wall's side, or carrying
    /// on into another wall, isn't.
    static func isOpenAhead(_ p: PixelPoint, toward u: PixelPoint, thickness t: Double, of index: Int, in walls: [GraphWall]) -> Bool {
        let probes = [p + u * (t / 2 + 3), p + u * (t + 6)]
        for (j, other) in walls.enumerated() where j != index {
            for q in probes {
                let along = min(max(0, (q - other.start).dot(other.direction)), other.length)
                if q.distance(to: other.start + other.direction * along) <= other.thickness / 2 + 1 { return false }
            }
        }
        return true
    }
}
