import Foundation

/// Exact Euclidean distance transform (Felzenszwalb & Huttenlocher), and the round-disk
/// morphology built on it: erosion, dilation, opening and closing by any radius in one pass each.
nonisolated enum DistanceTransform {
    static let infinity: Float = 1e20

    /// Squared distance, in pixels, from each pixel's centre to the nearest pixel where `source`
    /// is set (0 on source pixels; `infinity` if there are none).
    static func squaredDistance(to source: BinaryImage) -> [Float] {
        squaredDistance(width: source.width, height: source.height, bits: source.bits, sourceIsSet: true)
    }

    /// Squared distance to the nearest pixel that is *not* set: how deep inside the ink each
    /// pixel is (1 on an ink pixel next to background, 0 on background).
    static func squaredDepth(of ink: BinaryImage) -> [Float] {
        squaredDistance(width: ink.width, height: ink.height, bits: ink.bits, sourceIsSet: false)
    }

    /// The exact Felzenszwalb–Huttenlocher transform: columns, then rows.
    ///
    /// Written with plain buffers and `while` loops, no closures or range iteration, because
    /// this is the recognizer's hottest code and Debug builds don't optimise: there, generic
    /// loops run some 50 times slower and would keep a build waiting for a minute.
    static func squaredDistance(width: Int, height: Int, bits: [UInt8], sourceIsSet: Bool) -> [Float] {
        let n = width * height
        guard n > 0, bits.count >= n else { return [Float](repeating: infinity, count: max(0, n)) }
        let f = UnsafeMutablePointer<Float>.allocate(capacity: n)
        defer { f.deallocate() }
        let longest = max(width, height)
        let line = UnsafeMutablePointer<Float>.allocate(capacity: longest)
        let out = UnsafeMutablePointer<Float>.allocate(capacity: longest)
        let v = UnsafeMutablePointer<Int>.allocate(capacity: longest)
        let z = UnsafeMutablePointer<Float>.allocate(capacity: longest + 1)
        defer { line.deallocate(); out.deallocate(); v.deallocate(); z.deallocate() }
        bits.withUnsafeBufferPointer { b in
            let src = b.baseAddress!
            var i = 0
            while i < n { f[i] = (src[i] != 0) == sourceIsSet ? 0 : infinity; i += 1 }
        }
        var x = 0
        while x < width {
            var y = 0
            while y < height { line[y] = f[y * width + x]; y += 1 }
            transform1D(line, out, height, v, z)
            y = 0
            while y < height { f[y * width + x] = out[y]; y += 1 }
            x += 1
        }
        var y = 0
        while y < height {
            let row = f + y * width
            transform1D(row, out, width, v, z)
            row.update(from: out, count: width)
            y += 1
        }
        return Array(UnsafeBufferPointer(start: f, count: n))
    }

    /// The lower envelope of parabolas rooted at each sample.
    private static func transform1D(_ f: UnsafeMutablePointer<Float>, _ d: UnsafeMutablePointer<Float>, _ n: Int,
                                    _ v: UnsafeMutablePointer<Int>, _ z: UnsafeMutablePointer<Float>) {
        guard n > 0 else { return }
        var k = 0
        v[0] = 0
        z[0] = -infinity
        z[1] = infinity
        var q = 1
        while q < n {
            let fq = f[q] + Float(q * q)
            var p = v[k]
            var s = (fq - (f[p] + Float(p * p))) / Float(2 * (q - p))
            while s <= z[k] {
                k -= 1
                p = v[k]
                s = (fq - (f[p] + Float(p * p))) / Float(2 * (q - p))
            }
            k += 1
            v[k] = q
            z[k] = s
            z[k + 1] = infinity
            q += 1
        }
        k = 0
        q = 0
        while q < n {
            while z[k + 1] < Float(q) { k += 1 }
            let p = v[k]
            d[q] = Float((q - p) * (q - p)) + f[p]
            q += 1
        }
    }
}

nonisolated enum Morphology {
    /// Ink pixels more than `radius` from any background pixel.
    static func eroded(_ image: BinaryImage, radius: Double) -> BinaryImage {
        let depth = DistanceTransform.squaredDepth(of: image)
        let r2 = Float(radius * radius)
        var result = BinaryImage(width: image.width, height: image.height)
        var i = 0
        while i < image.count { if depth[i] > r2 { result.bits[i] = 1 }; i += 1 }
        return result
    }

    /// Pixels within `radius` of any ink pixel.
    static func dilated(_ image: BinaryImage, radius: Double) -> BinaryImage {
        let distance = DistanceTransform.squaredDistance(to: image)
        let r2 = Float(radius * radius)
        var result = BinaryImage(width: image.width, height: image.height)
        var i = 0
        while i < image.count { if distance[i] <= r2 { result.bits[i] = 1 }; i += 1 }
        return result
    }

    /// Removes every stroke thinner than about `2 × radius`, in any direction, keeping the rest
    /// at its own shape.
    static func opened(_ image: BinaryImage, radius: Double) -> BinaryImage {
        dilated(eroded(image, radius: radius), radius: radius).intersection(image)
    }

    /// Fills gaps narrower than about `2 × radius`.
    static func closed(_ image: BinaryImage, radius: Double) -> BinaryImage {
        let grown = dilated(image, radius: radius)
        // Erode the grown shape back: keep pixels farther than `radius` from its background.
        let depth = DistanceTransform.squaredDepth(of: grown)
        let r2 = Float(radius * radius)
        var result = image
        var i = 0
        while i < image.count { if depth[i] > r2 { result.bits[i] = 1 }; i += 1 }
        return result
    }
}
