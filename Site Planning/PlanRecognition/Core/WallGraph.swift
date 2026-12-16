import Foundation

/// A wall in the cleaned-up graph, in raster pixels.
nonisolated struct GraphWall: Hashable, Sendable {
    var start: PixelPoint
    var end: PixelPoint
    var thickness: Double
    var support: Int
    var residual: Double

    init(_ p: WallPiece) {
        start = p.start; end = p.end; thickness = p.thickness; support = p.support; residual = p.residual
    }

    init(start: PixelPoint, end: PixelPoint, thickness: Double, support: Int = 0, residual: Double = 0) {
        self.start = start; self.end = end; self.thickness = thickness; self.support = support; self.residual = residual
    }

    var length: Double { start.distance(to: end) }
    var direction: PixelPoint {
        let l = length
        return l > 0 ? PixelPoint((end.x - start.x) / l, (end.y - start.y) / l) : PixelPoint(1, 0)
    }
    var normal: PixelPoint { let d = direction; return PixelPoint(-d.y, d.x) }
    var angle: Double {
        var a = atan2(end.y - start.y, end.x - start.x) * 180 / .pi
        if a < 0 { a += 180 }
        return a >= 180 ? a - 180 : a
    }
    var midpoint: PixelPoint { PixelPoint((start.x + end.x) / 2, (start.y + end.y) / 2) }

    /// Perpendicular distance from `p` to the infinite centreline.
    func lineDistance(_ p: PixelPoint) -> Double { abs((p - start).dot(normal)) }
    /// Position of `p` along the wall, 0 at `start`.
    func projection(_ p: PixelPoint) -> Double { (p - start).dot(direction) }
    func point(at t: Double) -> PixelPoint { start + direction * t }
}

/// A gap between two collinear wall pieces that is too wide to be a junction: a door, window or
/// opening candidate for the openings stage.
nonisolated struct WallGap: Hashable, Sendable {
    var wall: Int
    /// Positions along the wall, in pixels from its start.
    var from: Double
    var to: Double
}

/// Turns tracked wall pieces into a clean wall graph: duplicates removed, collinear pieces
/// merged, junctions made exact, crossings split and stray bits dropped.
nonisolated enum WallGraph {
    struct Parameters: Sendable {
        /// The thickest wall class, in pixels.
        var maxThickness: Double
        /// The widest gap that may still be an opening in one wall (pixels).
        var maxOpening: Double
        /// Image size, to recognise a sheet border.
        var imageWidth: Int
        var imageHeight: Int
        /// Text found on the plan, to tell labelled rooms from furniture.
        var text: [TextObservation] = []
        /// The drawing's main wall directions (degrees); walls within a few degrees are squared to them.
        var families: [Double] = []
    }

    struct Output: Sendable {
        var walls: [GraphWall]
        var gaps: [WallGap]
    }

    static func build(_ pieces: [WallPiece], evidence: BinaryImage, parameters: Parameters) -> Output {
        var walls = deduplicated(pieces.map(GraphWall.init))
        var gaps: [(PixelPoint, PixelPoint)] = []
        walls = mergedCollinear(walls, evidence: evidence, parameters: parameters, gaps: &gaps)
        walls = squared(walls, to: parameters.families)
        walls = snappedJunctions(walls, parameters: parameters)
        walls = unifiedEndpoints(walls, tolerance: 1.0)
        walls = removedStrays(walls, parameters: parameters)
        walls = mainNetwork(walls)
        walls = FurnitureFilter.filtered(walls, text: parameters.text, width: parameters.imageWidth, height: parameters.imageHeight)
        walls = removedStrays(walls, parameters: parameters)
        walls = mainNetwork(walls)
        walls = splitCrossings(walls)
        walls = walls.filter { $0.length > 0.5 }

        // Stable order: by angle bucket, then position, so ids don't depend on tracking order.
        walls.sort { a, b in
            let ka = (Int((a.angle / 5).rounded()) % 36, (a.midpoint.y * 1000).rounded(), (a.midpoint.x * 1000).rounded())
            let kb = (Int((b.angle / 5).rounded()) % 36, (b.midpoint.y * 1000).rounded(), (b.midpoint.x * 1000).rounded())
            return ka < kb
        }
        // Re-attach gaps to the final walls they lie on.
        var located: [WallGap] = []
        for (a, b) in gaps {
            if let index = walls.firstIndex(where: { w in
                w.lineDistance(a) <= max(2, w.thickness / 2) && w.lineDistance(b) <= max(2, w.thickness / 2)
                    && w.projection(a) >= -1 && w.projection(b) <= w.length + 1 && w.projection(a) <= w.length + 1 && w.projection(b) >= -1
            }) {
                let pa = walls[index].projection(a), pb = walls[index].projection(b)
                located.append(WallGap(wall: index, from: min(pa, pb), to: max(pa, pb)))
            }
        }
        return Output(walls: walls, gaps: located)
    }

    // MARK: - Stages

    /// Drops a piece lying inside the band of a longer, near-parallel one (the same wall seen by
    /// two direction passes, or a sliver beside it).
    static func deduplicated(_ walls: [GraphWall]) -> [GraphWall] {
        let sorted = walls.sorted { $0.length != $1.length ? $0.length > $1.length : ($0.start.x, $0.start.y) < ($1.start.x, $1.start.y) }
        var kept: [GraphWall] = []
        for w in sorted {
            let inside = kept.contains { k in
                guard OrientationFamilies.angularDistance(k.angle, w.angle) <= 10 else { return false }
                let band = max(k.thickness / 2, 2) + 1
                let margin = max(k.thickness, w.thickness)
                return [w.start, w.end, w.midpoint].allSatisfy { p in
                    k.lineDistance(p) <= band && k.projection(p) >= -margin && k.projection(p) <= k.length + margin
                }
            }
            if !inside { kept.append(w) }
        }
        return kept
    }

    /// Joins pieces of one straight wall. First the pieces a junction (or a speck) cut apart,
    /// where the gap is short and covered by ink; then pieces either side of an empty gap up to
    /// the widest opening, which becomes one continuous wall with the gap recorded on it, the
    /// way a wall runs through a door or window.
    static func mergedCollinear(_ input: [GraphWall], evidence: BinaryImage, parameters: Parameters,
                                gaps: inout [(PixelPoint, PixelPoint)]) -> [GraphWall] {
        var walls = input
        struct Pair { var i: Int; var j: Int; var gap: Double; var from: Double; var to: Double }
        func pair(_ i: Int, _ j: Int) -> Pair? {
            let a = walls[i], b = walls[j]
            guard OrientationFamilies.angularDistance(a.angle, b.angle) <= 4 else { return nil }
            let thick = max(a.thickness, b.thickness), thin = min(a.thickness, b.thickness)
            let offset = max(a.lineDistance(b.midpoint), b.lineDistance(a.midpoint))
            guard offset <= max(0.5 * thick, 2) else { return nil }
            // Much thinner is still the same wall when it lies within the other's band: a window
            // drawn inside an exterior wall, or a stretch without the wall's outer facing line.
            guard thick <= 1.6 * thin + 2 || offset + thin / 2 <= thick / 2 + 2 else { return nil }
            let p0 = a.projection(b.start), p1 = a.projection(b.end)
            let b0 = min(p0, p1), b1 = max(p0, p1)
            let gap = max(b0 - a.length, -b1)
            let from = b0 > a.length ? a.length : b1, to = b0 > a.length ? b0 : 0
            return Pair(i: i, j: j, gap: gap, from: from, to: to)
        }
        // 1. Junctions and overlaps.
        var changed = true
        while changed {
            changed = false
            outer: for i in walls.indices {
                for j in walls.indices where j > i {
                    guard let p = pair(i, j) else { continue }
                    var join = p.gap <= 0
                    if !join, p.gap <= 1.3 * parameters.maxThickness + 2 {
                        join = inkShare(evidence, along: walls[i], from: p.from, to: p.to) >= 0.6
                    }
                    if join {
                        walls[i] = merged(walls[i], walls[j])
                        walls.remove(at: j)
                        changed = true
                        break outer
                    }
                }
            }
        }
        // 2. Empty gaps, nearest first, when nothing else lies in the gap.
        changed = true
        while changed {
            changed = false
            var best: Pair?
            for i in walls.indices {
                for j in walls.indices where j > i {
                    guard let p = pair(i, j), p.gap > 0, p.gap <= parameters.maxOpening else { continue }
                    let a = walls[i]
                    // Both sides must be real wall, not a stub such as a grid-axis label.
                    let shorter = min(a.length, walls[j].length), t = max(a.thickness, walls[j].thickness)
                    guard shorter >= max(2 * t, 0.3 * p.gap) else { continue }
                    // An empty gap: no wall evidence across it.
                    guard inkShare(evidence, along: a, from: p.from, to: p.to) < 0.3 else { continue }
                    let blocked = walls.indices.contains { k in
                        guard k != i, k != j, OrientationFamilies.angularDistance(walls[k].angle, a.angle) <= 4 else { return false }
                        let q0 = a.projection(walls[k].start), q1 = a.projection(walls[k].end)
                        return a.lineDistance(walls[k].midpoint) <= max(a.thickness, 2) && max(q0, q1) > p.from && min(q0, q1) < p.to
                    }
                    guard !blocked else { continue }
                    if best == nil || p.gap < best!.gap { best = p }
                }
            }
            if let p = best {
                let a = walls[p.i]
                gaps.append((a.point(at: p.from), a.point(at: p.to)))
                walls[p.i] = merged(a, walls[p.j])
                walls.remove(at: p.j)
                changed = true
            }
        }
        return walls
    }

    /// Turns each wall lying within 3° of a main direction onto it exactly, about its midpoint:
    /// pieces merged across small offsets, or traced along furniture beside them, come out a
    /// degree or two off, and a plan's walls are drawn square.
    static func squared(_ walls: [GraphWall], to estimate: [Double]) -> [GraphWall] {
        guard !estimate.isEmpty else { return walls }
        // The estimate is rough (near-square drawings are tracked as exactly square), so each
        // direction is refined from the fitted walls near it, the long ones counting most:
        // a slightly rotated plan keeps its true angle.
        let families: [Double] = estimate.map { f in
            var sx = 0.0, sy = 0.0
            for w in walls where OrientationFamilies.angularDistance(w.angle, f) <= 4 {
                // Doubled angles, so 179° and 1° average to 0°, not 90°.
                let a = 2 * w.angle * .pi / 180
                sx += w.length * cos(a); sy += w.length * sin(a)
            }
            guard sx != 0 || sy != 0 else { return f }
            var mean = atan2(sy, sx) * 90 / .pi
            if mean < 0 { mean += 180 }
            return mean
        }
        return walls.map { w in
            guard let family = families.min(by: { OrientationFamilies.angularDistance($0, w.angle) < OrientationFamilies.angularDistance($1, w.angle) }),
                  case let off = OrientationFamilies.angularDistance(family, w.angle), off > 0, off <= 3 else { return w }
            let radians = family * .pi / 180
            var d = PixelPoint(cos(radians), sin(radians))
            if d.dot(w.direction) < 0 { d = d * -1 }
            let half = w.length / 2, m = w.midpoint
            var out = w
            out.start = m - d * half
            out.end = m + d * half
            return out
        }
    }

    static func merged(_ a: GraphWall, _ b: GraphWall) -> GraphWall {
        let la = max(a.length, 0.001), lb = max(b.length, 0.001)
        var db = b.direction
        if db.dot(a.direction) < 0 { db = db * -1 }
        var d = a.direction * la + db * lb
        let dl = d.length
        d = dl > 0 ? d * (1 / dl) : a.direction
        let centre = (a.midpoint * la + b.midpoint * lb) * (1 / (la + lb))
        let ts = [a.start, a.end, b.start, b.end].map { ($0 - centre).dot(d) }
        let t0 = ts.min()!, t1 = ts.max()!
        return GraphWall(start: centre + d * t0, end: centre + d * t1,
                         thickness: (a.thickness * la + b.thickness * lb) / (la + lb),
                         support: a.support + b.support, residual: max(a.residual, b.residual))
    }

    /// Share of the centreline samples in [from, to] (positions along `wall`) that are ink.
    static func inkShare(_ image: BinaryImage, along wall: GraphWall, from: Double, to: Double) -> Double {
        let steps = max(1, Int((to - from).rounded(.up)))
        var hits = 0
        for k in 0...steps {
            let p = wall.point(at: from + (to - from) * Double(k) / Double(steps))
            if image.isInk(Int(p.x.rounded(.down)), Int(p.y.rounded(.down))) { hits += 1 }
        }
        return Double(hits) / Double(steps + 1)
    }

    /// Moves each wall end that stops short of (or runs past) another wall's centreline onto the
    /// exact intersection, making L, T and X junctions share one point.
    static func snappedJunctions(_ input: [GraphWall], parameters: Parameters) -> [GraphWall] {
        var walls = input
        for _ in 0..<2 {
            for i in walls.indices {
                for endIndex in 0..<2 {
                    let a = walls[i]
                    let e = endIndex == 0 ? a.start : a.end
                    var best: (j: Int, x: PixelPoint, cost: Double)?
                    for j in walls.indices where j != i {
                        let b = walls[j]
                        guard OrientationFamilies.angularDistance(a.angle, b.angle) >= 20 else { continue }
                        guard let x = intersection(a, b) else { continue }
                        let reach = max(a.thickness, b.thickness) + 3
                        let move = e.distance(to: x)
                        guard move <= reach else { continue }
                        // The meeting point must be on b, or just past one of its ends.
                        let t = b.projection(x)
                        guard t >= -reach, t <= b.length + reach else { continue }
                        // Moving must not swallow most of a.
                        guard move < 0.5 * a.length + 1 else { continue }
                        if best == nil || move < best!.cost { best = (j, x, move) }
                    }
                    guard let found = best else { continue }
                    if endIndex == 0 { walls[i].start = found.x } else { walls[i].end = found.x }
                    // An L corner: extend b to the same point if it stops short of or past it.
                    // An L corner: b also stops short of the meeting point, or runs a little past it.
                    let b = walls[found.j]
                    let t = b.projection(found.x)
                    let reach = max(a.thickness, b.thickness) + 3
                    if b.length > 2 * reach || t < 0 || t > b.length {
                        if t <= 0 ? -t <= reach : t <= min(reach, 0.25 * b.length) { walls[found.j].start = found.x }
                        else if t >= b.length ? t - b.length <= reach : b.length - t <= min(reach, 0.25 * b.length) { walls[found.j].end = found.x }
                    }
                }
            }
        }
        return walls
    }

    static func intersection(_ a: GraphWall, _ b: GraphWall) -> PixelPoint? {
        let d1 = a.end - a.start, d2 = b.end - b.start
        let cross = d1.x * d2.y - d1.y * d2.x
        guard abs(cross) > 1e-9 else { return nil }
        let w = b.start - a.start
        let t = (w.x * d2.y - w.y * d2.x) / cross
        return a.start + d1 * t
    }

    /// Makes endpoints that are meant to be one point exactly equal.
    static func unifiedEndpoints(_ input: [GraphWall], tolerance: Double) -> [GraphWall] {
        var walls = input
        var points: [PixelPoint] = []
        var owners: [[(Int, Int)]] = []
        for (i, w) in walls.enumerated() {
            for (k, p) in [w.start, w.end].enumerated() {
                if let index = points.firstIndex(where: { $0.distance(to: p) <= tolerance }) {
                    owners[index].append((i, k))
                } else {
                    points.append(p)
                    owners.append([(i, k)])
                }
            }
        }
        for (index, group) in owners.enumerated() where group.count > 1 {
            let mean = group.reduce(PixelPoint(0, 0)) { $0 + ($1.1 == 0 ? walls[$1.0].start : walls[$1.0].end) } * (1 / Double(group.count))
            _ = index
            for (i, k) in group { if k == 0 { walls[i].start = mean } else { walls[i].end = mean } }
        }
        return walls
    }

    /// Drops short bits that hang free (leftover slivers and leaf stubs) and a sheet border frame.
    static func removedStrays(_ input: [GraphWall], parameters: Parameters) -> [GraphWall] {
        var walls = input
        func connected(_ p: PixelPoint, except i: Int) -> Bool {
            walls.indices.contains { j in
                j != i && (walls[j].start.distance(to: p) <= 1.5 || walls[j].end.distance(to: p) <= 1.5
                    || (walls[j].lineDistance(p) <= walls[j].thickness / 2 + 1.5 && walls[j].projection(p) >= -1 && walls[j].projection(p) <= walls[j].length + 1))
            }
        }
        var changed = true
        while changed {
            changed = false
            for i in walls.indices {
                let w = walls[i]
                let free = [w.start, w.end].filter { !connected($0, except: i) }.count
                if (free == 2 && w.length < 2.5 * w.thickness) || (free >= 1 && w.length < 1.0 * w.thickness) {
                    walls.remove(at: i)
                    changed = true
                    break
                }
            }
        }
        // A frame hugging the sheet edges.
        let W = Double(parameters.imageWidth), H = Double(parameters.imageHeight)
        let margin = 0.03 * max(W, H)
        walls.removeAll { w in
            let horizontal = OrientationFamilies.angularDistance(w.angle, 0) < 2, vertical = OrientationFamilies.angularDistance(w.angle, 90) < 2
            if horizontal, w.length > 0.6 * W, min(w.midpoint.y, H - w.midpoint.y) < margin { return true }
            if vertical, w.length > 0.6 * H, min(w.midpoint.x, W - w.midpoint.x) < margin { return true }
            return false
        }
        return walls
    }

    /// Keeps the building: walls that connect into a large network. Furniture, legends, title
    /// blocks and stray marks drawn as heavily as walls form small separate groups and are dropped.
    static func mainNetwork(_ walls: [GraphWall]) -> [GraphWall] {
        guard walls.count > 1 else { return walls }
        var parent = Array(walls.indices)
        func find(_ i: Int) -> Int { var i = i; while parent[i] != i { parent[i] = parent[parent[i]]; i = parent[i] }; return i }
        for i in walls.indices {
            for j in walls.indices where j > i {
                // As far as junctions snap: a wall end may stop up to a thickness short of the wall it meets.
                let reach = max(walls[i].thickness, walls[j].thickness) + 3
                if segmentDistance(walls[i], walls[j]) <= reach { parent[find(i)] = find(j) }
            }
        }
        var length: [Int: Double] = [:]
        for i in walls.indices { length[find(i), default: 0] += walls[i].length }
        let largest = length.values.max() ?? 0
        guard let main = length.max(by: { $0.value < $1.value })?.key else { return walls }
        // Another group is a building only if its walls turn a corner: a stack of parallel bars
        // (a title block, a legend, a dimension chain) never does.
        var directions: [Int: [Double]] = [:]
        for i in walls.indices { directions[find(i), default: []].append(walls[i].angle) }
        func turns(_ root: Int) -> Bool {
            let angles = directions[root] ?? []
            return angles.contains { a in angles.contains { OrientationFamilies.angularDistance(a, $0) >= 30 } }
        }
        return walls.indices.filter { i in
            let root = find(i)
            return root == main || (length[root]! >= 0.25 * largest && turns(root))
        }.map { walls[$0] }
    }

    static func segmentDistance(_ a: GraphWall, _ b: GraphWall) -> Double {
        func pointDistance(_ p: PixelPoint, _ w: GraphWall) -> Double {
            let t = min(max(0, w.projection(p)), w.length)
            return p.distance(to: w.point(at: t))
        }
        if let x = intersection(a, b) {
            let ta = a.projection(x), tb = b.projection(x)
            if ta >= 0, ta <= a.length, tb >= 0, tb <= b.length { return 0 }
        }
        return min(pointDistance(a.start, b), pointDistance(a.end, b), pointDistance(b.start, a), pointDistance(b.end, a))
    }

    /// Splits two walls that cross in both their interiors, so the outline tracer sees a node.
    static func splitCrossings(_ input: [GraphWall]) -> [GraphWall] {
        var walls = input
        var i = 0
        while i < walls.count {
            var j = i + 1
            var split = false
            while j < walls.count {
                let a = walls[i], b = walls[j]
                if OrientationFamilies.angularDistance(a.angle, b.angle) >= 20, let x = intersection(a, b) {
                    let ta = a.projection(x), tb = b.projection(x)
                    let inA = ta > 1.5 && ta < a.length - 1.5, inB = tb > 1.5 && tb < b.length - 1.5
                    if inA && inB {
                        walls[i] = GraphWall(start: a.start, end: x, thickness: a.thickness, support: a.support, residual: a.residual)
                        walls.append(GraphWall(start: x, end: a.end, thickness: a.thickness, support: a.support, residual: a.residual))
                        walls[j] = GraphWall(start: b.start, end: x, thickness: b.thickness, support: b.support, residual: b.residual)
                        walls.append(GraphWall(start: x, end: b.end, thickness: b.thickness, support: b.support, residual: b.residual))
                        split = true
                        break
                    }
                }
                j += 1
            }
            if !split { i += 1 }
        }
        return walls
    }
}
