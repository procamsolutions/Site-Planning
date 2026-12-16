import Foundation

/// 8-connected components of ink.
nonisolated struct Components: Sendable {
    struct Component: Sendable, Equatable {
        var area: Int
        var minX: Int, minY: Int, maxX: Int, maxY: Int
        var width: Int { maxX - minX + 1 }
        var height: Int { maxY - minY + 1 }
    }

    let width: Int
    let height: Int
    /// 0 for background, otherwise 1 + an index into `components`, numbered in scan order.
    let labels: [Int32]
    let components: [Component]

    init(_ image: BinaryImage) {
        width = image.width
        height = image.height
        let n = image.count
        var labels = [Int32](repeating: 0, count: n)
        var parent: [Int32] = [0]  // parent[0] unused
        func find(_ a: Int32) -> Int32 {
            var a = a
            while parent[Int(a)] != a {
                parent[Int(a)] = parent[Int(parent[Int(a)])]
                a = parent[Int(a)]
            }
            return a
        }
        func union(_ a: Int32, _ b: Int32) {
            let ra = find(a), rb = find(b)
            if ra != rb { if ra < rb { parent[Int(rb)] = ra } else { parent[Int(ra)] = rb } }
        }
        let w = width
        for y in 0..<height {
            for x in 0..<w where image.bits[y * w + x] != 0 {
                var label: Int32 = 0
                // Already-visited neighbours: W, NW, N, NE (no array per pixel: Debug builds are slow).
                var k = 0
                while k < 4 {
                    let nx = k == 0 || k == 1 ? x - 1 : (k == 2 ? x : x + 1)
                    let ny = k == 0 ? y : y - 1
                    k += 1
                    guard nx >= 0, ny >= 0, nx < w else { continue }
                    let l = labels[ny * w + nx]
                    guard l != 0 else { continue }
                    if label == 0 { label = l } else if l != label { union(label, l) }
                }
                if label == 0 {
                    label = Int32(parent.count)
                    parent.append(label)
                }
                labels[y * w + x] = label
            }
        }
        // Resolve to dense, scan-ordered ids.
        var dense = [Int32](repeating: 0, count: parent.count)
        var components: [Component] = []
        for i in 0..<n where labels[i] != 0 {
            let root = Int(find(labels[i]))
            if dense[root] == 0 {
                components.append(Component(area: 0, minX: Int.max, minY: Int.max, maxX: -1, maxY: -1))
                dense[root] = Int32(components.count)
            }
            let id = dense[root]
            labels[i] = id
            let x = i % w, y = i / w
            let c = Int(id) - 1
            components[c].area += 1
            components[c].minX = min(components[c].minX, x)
            components[c].maxX = max(components[c].maxX, x)
            components[c].minY = min(components[c].minY, y)
            components[c].maxY = max(components[c].maxY, y)
        }
        self.labels = labels
        self.components = components
    }

    /// A copy of `image` without the components `remove` returns true for.
    func filtered(_ image: BinaryImage, remove: (Component) -> Bool) -> BinaryImage {
        let drop = components.map(remove)
        var result = image
        for i in 0..<labels.count where labels[i] != 0 && drop[Int(labels[i]) - 1] { result.bits[i] = 0 }
        return result
    }
}

extension BinaryImage {
    /// Drops specks: components with at most `maxArea` pixels.
    nonisolated func removingSpecks(maxArea: Int) -> BinaryImage {
        guard maxArea > 0 else { return self }
        return Components(self).filtered(self) { $0.area <= maxArea }
    }
}
