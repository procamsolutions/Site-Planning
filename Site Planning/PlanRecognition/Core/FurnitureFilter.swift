import Foundation

/// Drops furniture that is drawn as heavily as the walls (beds, sofas, cabinets, bathtubs).
///
/// The walls are drawn into a coarse mask and every enclosed space ("face") found. A face is
/// furniture when it is small and most of its edge faces a single, much larger face: the room
/// it stands in. A wall goes when most of it separates furniture from its room; the room wall a
/// bed stands against separates two rooms, so it stays.
nonisolated enum FurnitureFilter {
    static func filtered(_ walls: [GraphWall], text: [TextObservation], width: Int, height: Int) -> [GraphWall] {
        guard walls.count >= 4 else { return walls }
        let s = min(1, 900 / Double(max(width, height)))
        let w = max(1, Int(Double(width) * s)), h = max(1, Int(Double(height) * s))
        var mask = BinaryImage(width: w, height: h)
        for wall in walls {
            let a = wall.start * s, b = wall.end * s
            let r = max(1, wall.thickness * s / 2 + 0.5)
            let x0 = max(0, Int(min(a.x, b.x) - r - 1)), x1 = min(w - 1, Int(max(a.x, b.x) + r + 1))
            let y0 = max(0, Int(min(a.y, b.y) - r - 1)), y1 = min(h - 1, Int(max(a.y, b.y) + r + 1))
            guard x0 <= x1, y0 <= y1 else { continue }
            let d = b - a, l2 = max(1e-9, d.dot(d))
            for y in y0...y1 {
                for x in x0...x1 {
                    let p = PixelPoint(Double(x) + 0.5, Double(y) + 0.5)
                    let t = min(1, max(0, (p - a).dot(d) / l2))
                    if p.distance(to: a + d * t) <= r { mask.bits[y * w + x] = 1 }
                }
            }
        }
        // Faces: 4-connected background regions that don't reach the edge.
        var label = [Int32](repeating: -1, count: mask.count)
        var areas: [Int] = [], inside: [Bool] = []
        var stack: [Int] = []
        for seed in 0..<mask.count where mask.bits[seed] == 0 && label[seed] < 0 {
            let id = Int32(areas.count)
            var area = 0, border = false
            label[seed] = id
            stack.append(seed)
            while let i = stack.popLast() {
                area += 1
                let x = i % w, y = i / w
                if x == 0 || y == 0 || x == w - 1 || y == h - 1 { border = true }
                for j in [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]
                    where j >= 0 && mask.bits[j] == 0 && label[j] < 0 {
                    label[j] = id
                    stack.append(j)
                }
            }
            areas.append(area)
            inside.append(!border)
        }

        // Which faces each wall separates, sampled along both sides.
        let step = max(1, 2 / s)
        var between: [[Int: Int]] = Array(repeating: [:], count: areas.count)  // face → neighbour → samples
        var sidesOf: [[(Int32, Int32)]] = []
        for wall in walls {
            let n = wall.normal, offset = (wall.thickness / 2) * s + 2
            var pairs: [(Int32, Int32)] = []
            var t = 0.0
            while t <= wall.length {
                let p = wall.point(at: t) * s
                func face(_ q: PixelPoint) -> Int32 {
                    let x = Int(q.x), y = Int(q.y)
                    return x >= 0 && y >= 0 && x < w && y < h ? label[y * w + x] : -1
                }
                let a = face(p + n * offset), b = face(p - n * offset)
                pairs.append((a, b))
                if a >= 0, b >= 0, a != b {
                    between[Int(a)][Int(b), default: 0] += 1
                    between[Int(b)][Int(a), default: 0] += 1
                }
                t += step
            }
            sidesOf.append(pairs)
        }
        // Furniture: a small enclosed face most of whose edge faces one much larger face, the room
        // it stands in. Rooms border several rooms (or the outside) instead.
        var container = [Int](repeating: -1, count: areas.count)
        // Size relative to the whole building (its bounding box), since rooms with open doorways
        // aren't enclosed faces.
        let xs = walls.flatMap { [$0.start.x, $0.end.x] }, ys = walls.flatMap { [$0.start.y, $0.end.y] }
        let building = (xs.max()! - xs.min()!) * (ys.max()! - ys.min()!) * s * s
        for f in areas.indices where inside[f] && Double(areas[f]) < 0.05 * building {
            let total = between[f].values.reduce(0, +)
            guard total > 0, let (g, shared) = between[f].max(by: { $0.value < $1.value }) else { continue }
            // The container is normally a room, an enclosed face. When it is the outside (a room
            // whose doorway or window gap leaks out), only something much smaller than a room
            // counts: a small room on the edge of the building mostly faces the outside too.
            if inside[g] || Double(areas[f]) < 0.02 * building, Double(shared) >= 0.65 * Double(total), Double(areas[g]) >= 3 * Double(areas[f]) { container[f] = g }
        }
        guard container.contains(where: { $0 >= 0 }) else { return walls }

        // A wall goes when most of it separates a piece of furniture from its room.
        return walls.indices.filter { i in
            let pairs = sidesOf[i]
            guard !pairs.isEmpty else { return true }
            let furnitureSide = pairs.filter { a, b in
                (a >= 0 && container[Int(a)] >= 0 && (b < 0 || container[Int(a)] == Int(b) || a == b))
                    || (b >= 0 && container[Int(b)] >= 0 && (a < 0 || container[Int(b)] == Int(a) || a == b))
            }.count
            return Double(furnitureSide) < 0.75 * Double(pairs.count)
        }.map { walls[$0] }
    }
}
