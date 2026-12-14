import Foundation

/// Traces the outside of a floor's walls so a solid floor slab can follow the building's shape.
enum FloorOutline {
    /// Corners closer than this are treated as the same point.
    static let tolerance: CGFloat = 0.05

    /// One closed polygon per separate building outline, in plan coordinates. Interior walls are
    /// ignored; walls that don't close a shape contribute nothing.
    static func polygons(walls: [WallSegment]) -> [[CGPoint]] {
        let segments = splitAtJunctions(walls.map { ($0.start, $0.end) })
        var nodes: [CGPoint] = []
        func node(for point: CGPoint) -> Int {
            if let index = nodes.firstIndex(where: { hypot($0.x - point.x, $0.y - point.y) <= tolerance }) { return index }
            nodes.append(point)
            return nodes.count - 1
        }
        var neighbors: [Set<Int>] = []
        for (a, b) in segments {
            let i = node(for: a), j = node(for: b)
            guard i != j else { continue }
            while neighbors.count < nodes.count { neighbors.append([]) }
            neighbors[i].insert(j)
            neighbors[j].insert(i)
        }
        while neighbors.count < nodes.count { neighbors.append([]) }

        var visited = Set<Int>()
        var result: [[CGPoint]] = []
        for seed in nodes.indices where !visited.contains(seed) && !neighbors[seed].isEmpty {
            // Collect this connected piece of the wall graph.
            var component: [Int] = [], stack = [seed]
            visited.insert(seed)
            while let current = stack.popLast() {
                component.append(current)
                for next in neighbors[current] where visited.insert(next).inserted { stack.append(next) }
            }
            if let outline = outerBoundary(of: component, nodes: nodes, neighbors: neighbors),
               abs(area(of: outline)) > 0.5 {
                result.append(outline)
            }
        }
        return result
    }

    /// Signed shoelace area.
    static func area(of polygon: [CGPoint]) -> CGFloat {
        guard polygon.count > 2 else { return 0 }
        var sum: CGFloat = 0
        for (index, point) in polygon.enumerated() {
            let next = polygon[(index + 1) % polygon.count]
            sum += point.x * next.y - next.x * point.y
        }
        return sum / 2
    }

    /// Walks around the outside of a connected wall graph, always taking the outermost turn.
    private static func outerBoundary(of component: [Int], nodes: [CGPoint], neighbors: [Set<Int>]) -> [CGPoint]? {
        guard let start = component.min(by: { nodes[$0].x != nodes[$1].x ? nodes[$0].x < nodes[$1].x : nodes[$0].y < nodes[$1].y }) else { return nil }
        func angle(_ from: Int, _ to: Int) -> CGFloat { atan2(nodes[to].y - nodes[from].y, nodes[to].x - nodes[from].x) }
        // Picks the edge out of `node` that's the smallest turn one way from the direction back to `previous`.
        func nextNode(at node: Int, backAngle: CGFloat, excluding previous: Int?) -> Int? {
            var best: (node: Int, turn: CGFloat)?
            for candidate in neighbors[node] {
                var turn = backAngle - angle(node, candidate)
                while turn <= 1e-9 { turn += 2 * .pi }
                if candidate == previous { turn = 2 * .pi + 1 }  // Only go back at a dead end.
                if best == nil || turn < best!.turn { best = (candidate, turn) }
            }
            return best?.node
        }
        // Arrive at the leftmost corner as if from further left.
        guard let first = nextNode(at: start, backAngle: .pi, excluding: nil) else { return nil }
        var path = [start]
        var previous = start, current = first
        let edgeCount = component.reduce(0) { $0 + neighbors[$1].count }
        for _ in 0...edgeCount {
            // Done once the walk would repeat its first edge.
            if current == start, nextNode(at: current, backAngle: angle(current, previous), excluding: previous) == first {
                return simplified(path.map { nodes[$0] })
            }
            path.append(current)
            guard let next = nextNode(at: current, backAngle: angle(current, previous), excluding: previous) else { return nil }
            previous = current
            current = next
        }
        return nil
    }

    /// Splits segments wherever another segment's end lands partway along them (T-junctions).
    private static func splitAtJunctions(_ segments: [(CGPoint, CGPoint)]) -> [(CGPoint, CGPoint)] {
        let ends = segments.flatMap { [$0.0, $0.1] }
        return segments.flatMap { a, b -> [(CGPoint, CGPoint)] in
            let dx = b.x - a.x, dy = b.y - a.y
            let lengthSquared = dx * dx + dy * dy
            guard lengthSquared > tolerance * tolerance else { return [] }
            let cuts = ends.compactMap { p -> CGFloat? in
                let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSquared
                let length = sqrt(lengthSquared)
                guard t * length > tolerance, (1 - t) * length > tolerance else { return nil }
                let distance = abs((p.x - a.x) * dy - (p.y - a.y) * dx) / length
                return distance <= tolerance ? t : nil
            }.sorted()
            let points = [a] + cuts.map { CGPoint(x: a.x + dx * $0, y: a.y + dy * $0) } + [b]
            return zip(points, points.dropFirst()).map { ($0, $1) }
        }
    }

    /// Drops dead-end spikes (out-and-back runs) so the polygon fills cleanly.
    private static func simplified(_ polygon: [CGPoint]) -> [CGPoint] {
        var points = polygon
        var changed = true
        while changed && points.count > 3 {
            changed = false
            for index in points.indices {
                let before = points[(index + points.count - 1) % points.count]
                let after = points[(index + 1) % points.count]
                if hypot(before.x - after.x, before.y - after.y) <= tolerance {
                    // A spike tip: remove it and its duplicate base.
                    points.remove(at: index)
                    points.remove(at: index % points.count)
                    changed = true
                    break
                }
            }
        }
        return points
    }
}
