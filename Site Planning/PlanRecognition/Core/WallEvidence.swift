import Foundation

nonisolated enum WallEvidence {
    /// Fills the narrow enclosed spaces of outlined and hatched walls, so a wall drawn as two
    /// outlines (with or without hatching between them) becomes a solid band like a filled one.
    ///
    /// A background region is filled when it is enclosed (doesn't reach the sheet edge), narrow
    /// (no point in it is more than `maxRadius` from ink) and long: at least `minElongation`
    /// times as long as it is wide, as the inside of a wall is. Rooms and corridors are far
    /// wider; chairs, beds and other furniture are about as wide as they are long.
    ///
    /// With `thick` (the heavy strokes alone), only spaces bounded mostly by thin lines are
    /// filled: the inside of an outlined wall, not a closet between two solid walls.
    ///
    /// With `beside` (the area just around walls already found), a space that runs alongside one
    /// for more than a fifth of its edge is left alone: a counter or wardrobe against a wall,
    /// not the wall's own inside (a wall meets another only at its ends).
    static func fillingNarrowEnclosures(_ ink: BinaryImage, maxRadius: Double, minElongation: Double = 0,
                                        thick: BinaryImage? = nil, beside: BinaryImage? = nil) -> BinaryImage {
        let w = ink.width, h = ink.height
        let distance = DistanceTransform.squaredDistance(to: ink)
        let limit = Float(maxRadius * maxRadius)
        var label = [Int32](repeating: -1, count: ink.count)
        var result = ink
        var stack: [Int] = []
        var members: [Int] = []
        for seed in 0..<ink.count where ink.bits[seed] == 0 && label[seed] < 0 {
            // 4-connected flood fill of one background region.
            members.removeAll(keepingCapacity: true)
            var border = false, widest: Float = 0, edge = 0, heavyEdge = 0, rim = 0, rimBeside = 0
            label[seed] = 1
            stack.append(seed)
            while let i = stack.popLast() {
                members.append(i)
                let x = i % w, y = i / w
                let edgeBefore = edge
                if x == 0 || y == 0 || x == w - 1 || y == h - 1 { border = true }
                widest = max(widest, distance[i])
                // The four neighbours, without building an array per pixel (Debug builds are slow).
                var k = 0
                while k < 4 {
                    let j: Int
                    switch k {
                    case 0: j = x > 0 ? i - 1 : -1
                    case 1: j = x < w - 1 ? i + 1 : -1
                    case 2: j = y > 0 ? i - w : -1
                    default: j = y < h - 1 ? i + w : -1
                    }
                    k += 1
                    guard j >= 0 else { continue }
                    if ink.bits[j] != 0 {
                        edge += 1
                        if let thick, thick.bits[j] != 0 { heavyEdge += 1 }
                    } else if label[j] < 0 {
                        label[j] = 1
                        stack.append(j)
                    }
                }
                if edge > edgeBefore {
                    rim += 1
                    if let beside, beside.bits[i] != 0 { rimBeside += 1 }
                }
            }
            // A band of width 2r and length L has area 2rL, so L / 2r = area / 4r².
            let r = max(0.5, Double(widest).squareRoot())
            let elongation = Double(members.count) / (4 * r * r)
            let thinEdged = thick == nil || Double(heavyEdge) < 0.5 * Double(max(1, edge))
            let alongWall = Double(rimBeside) > 0.2 * Double(max(1, rim))
            if !border && widest <= limit && elongation >= minElongation && thinEdged && !alongWall { for i in members { result.bits[i] = 1 } }
        }
        return result
    }
}
