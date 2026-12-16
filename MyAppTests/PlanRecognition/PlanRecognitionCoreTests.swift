import Testing
import Foundation
import CoreGraphics
@testable import Site_Planning

/// Draws a test image: black filled shapes on white, top-left origin.
private func drawn(width: Int, height: Int, _ draw: (CGContext) -> Void) -> RGBAImage {
    let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                        space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    ctx.translateBy(x: 0, y: CGFloat(height))
    ctx.scaleBy(x: 1, y: -1)
    ctx.setFillColor(red: 0, green: 0, blue: 0, alpha: 1)
    ctx.setStrokeColor(red: 0, green: 0, blue: 0, alpha: 1)
    ctx.setShouldAntialias(false)
    draw(ctx)
    let raw = ctx.data!.bindMemory(to: UInt8.self, capacity: width * height * 4)
    return RGBAImage(width: width, height: height, data: Array(UnsafeBufferPointer(start: raw, count: width * height * 4)))
}

/// A 10 × 6 m building at 20 px/m: 8 px exterior walls, one 4 px interior wall, no openings.
private func closedBuilding() -> RGBAImage {
    drawn(width: 300, height: 220) { ctx in
        let x0 = 50.0, y0 = 50.0, w = 200.0, h = 120.0, t = 8.0
        for r in [CGRect(x: x0 - t / 2, y: y0 - t / 2, width: w + t, height: t),
                  CGRect(x: x0 - t / 2, y: y0 + h - t / 2, width: w + t, height: t),
                  CGRect(x: x0 - t / 2, y: y0 - t / 2, width: t, height: h + t),
                  CGRect(x: x0 + w - t / 2, y: y0 - t / 2, width: t, height: h + t),
                  CGRect(x: x0 + 120 - 2, y: y0, width: 4, height: h)] {
            ctx.fill(r)
        }
        // Thin furniture and a hairline that must not become walls.
        ctx.setLineWidth(1)
        ctx.stroke(CGRect(x: 70, y: 70, width: 40, height: 25))
        ctx.stroke(CGRect(x: 190, y: 120, width: 30, height: 30))
    }
}

@Suite("Plan recognition: core", .serialized)
struct PlanRecognitionCoreTests {
    @Test("Distance transform is exact")
    func distanceTransform() {
        var rng = SeededRandom(seed: 7)
        var image = BinaryImage(width: 23, height: 17)
        for i in 0..<image.count where rng.chance(0.04) { image.bits[i] = 1 }
        let fast = DistanceTransform.squaredDistance(to: image)
        for y in 0..<image.height {
            for x in 0..<image.width {
                var best = Float.infinity
                for sy in 0..<image.height { for sx in 0..<image.width where image[sx, sy] {
                    best = min(best, Float((sx - x) * (sx - x) + (sy - y) * (sy - y)))
                } }
                #expect(fast[y * image.width + x] == best)
            }
        }
    }

    @Test("Opening removes thin lines in any direction but keeps thick bands")
    func opening() {
        let image = drawn(width: 120, height: 120) { ctx in
            ctx.fill(CGRect(x: 10, y: 10, width: 100, height: 10))
            ctx.setLineWidth(2)
            ctx.move(to: CGPoint(x: 10, y: 110)); ctx.addLine(to: CGPoint(x: 110, y: 40)); ctx.strokePath()
            ctx.move(to: CGPoint(x: 60, y: 30)); ctx.addLine(to: CGPoint(x: 60, y: 110)); ctx.strokePath()
        }
        let binary = Threshold.binarize(InkNormalization.normalize(image).ink, above: 127)
        let opened = Morphology.opened(binary, radius: 2.5)
        #expect(opened.inkCount >= 950)
        #expect(opened.inkCount <= 1000)
        #expect(!opened[60, 80])
        #expect(opened[50, 15])
    }

    @Test("Ink comes out the same for dark-on-light and light-on-dark drawings")
    func inkPolarity() {
        var light = RGBAImage(width: 4, height: 4, data: [UInt8](repeating: 255, count: 64))
        var dark = RGBAImage(width: 4, height: 4, data: [UInt8](repeating: 0, count: 64))
        for i in 0..<16 { light.data[i * 4 + 3] = 255; dark.data[i * 4] = 20; dark.data[i * 4 + 1] = 60; dark.data[i * 4 + 2] = 160; dark.data[i * 4 + 3] = 255 }
        for i in [5, 6] {
            light.data[i * 4] = 0; light.data[i * 4 + 1] = 0; light.data[i * 4 + 2] = 0
            dark.data[i * 4] = 250; dark.data[i * 4 + 1] = 250; dark.data[i * 4 + 2] = 255
        }
        let a = InkNormalization.normalize(light).ink, b = InkNormalization.normalize(dark).ink
        #expect(a.pixels.map { $0 > 127 } == b.pixels.map { $0 > 127 })
        #expect(a[1, 1] == 255 && a[0, 0] == 0)
    }

    @Test("Components are counted with their bounds")
    func components() {
        var image = BinaryImage(width: 10, height: 6)
        for (x, y) in [(1, 1), (2, 2), (3, 3), (7, 1), (7, 2), (8, 4)] { image[x, y] = true }
        let c = Components(image)
        #expect(c.components.count == 3)  // the diagonal joins; (8,4) is separate from (7,2)
        #expect(c.components[0] == Components.Component(area: 3, minX: 1, minY: 1, maxX: 3, maxY: 3))
        #expect(image.removingSpecks(maxArea: 1).inkCount == 5)
    }

    @Test("Stroke analysis finds the thin line width and the wall classes")
    func strokes() {
        let binary = Threshold.binarize(InkNormalization.normalize(closedBuilding()).ink, above: 127)
        let s = StrokeAnalysis(binary)
        #expect(s.lineWidth < 2)
        #expect(s.wallThicknesses.count == 2)
        #expect(abs((s.wallThicknesses.first ?? 0) - 4) <= 1)
        #expect(abs((s.wallThicknesses.last ?? 0) - 8) <= 1)
    }

    @Test("Text labels are removed but a wall through a label's box is kept")
    func textRemoval() {
        var image = BinaryImage(width: 80, height: 40)
        for x in 0..<80 { for y in 18..<24 { image[x, y] = true } }   // a wall
        for x in 30..<34 { for y in 5..<14 { image[x, y] = true } }   // a glyph
        let box = PixelRect(minX: 28, minY: 4, maxX: 50, maxY: 22)
        let cleaned = TextMasking.removeText(from: image, text: [TextObservation(text: "A", box: box)])
        #expect(!cleaned[31, 8])
        #expect(cleaned[40, 20])
        #expect(cleaned.inkCount == 80 * 6)
    }

    @Test("A closed building comes out as a closed wall graph")
    @MainActor func closedGraph() throws {
        let output = try PlanRecognizer.run(image: closedBuilding())
        let walls = output.result.walls
        // Four exterior walls (no openings) plus the interior wall.
        #expect(walls.count == 5)
        #expect(walls.filter { $0.thickness > 6 }.count == 4)
        // Shared corners are the exact same point.
        let ends = walls.flatMap { [$0.start, $0.end] }
        for p in ends {
            let others = ends.filter { $0 != p && $0.distance(to: p) < 2 }
            #expect(others.isEmpty, "endpoint \(p) is near another endpoint without being equal to it")
        }
        // The building outline traces, in metres at 20 px/m.
        let segments = walls.map { WallSegment(start: CGPoint(x: $0.start.x / 20, y: $0.start.y / 20),
                                               end: CGPoint(x: $0.end.x / 20, y: $0.end.y / 20)) }
        let outline = try #require(FloorOutline.polygons(walls: segments).first)
        #expect(abs(abs(FloorOutline.area(of: outline)) - 60) < 1.5)
    }

    @Test("Recognition is deterministic")
    func deterministic() throws {
        let plan = SyntheticPlanGenerator.make(seed: 11, options: .small)
        let a = try PlanRecognizer.run(image: plan.image, text: plan.truth.text).result
        let b = try PlanRecognizer.run(image: plan.image, text: plan.truth.text).result
        #expect(a == b)
    }

    @Test("Cancelling stops the run")
    func cancel() {
        #expect(throws: RecognitionError.cancelled) {
            try PlanRecognizer.run(image: closedBuilding(), shouldCancel: { true })
        }
    }

    @Test("Synthetic smoke test: solid walls are found", arguments: [3, 4, 16, 34, 36] as [UInt64])
    func smoke(seed: UInt64) throws {
        let plan = SyntheticPlanGenerator.make(seed: seed, options: .small)
        let result = try PlanRecognizer.run(image: plan.image, text: plan.truth.text).result
        let score = PlanMetrics.walls(result, truth: plan.truth)
        #expect(score.f1 >= 0.95, "seed \(seed): F1 \(score.f1), P \(score.precision), R \(score.recall)")
    }

    @Test("Outlined and hatched walls (including pale hatching) are found at their full thickness",
          arguments: ["outline", "hatched", "pale-hatched"], [3, 4] as [UInt64])
    func styledWalls(style: String, seed: UInt64) throws {
        var options = SyntheticPlanGenerator.Options.small
        options.wallStyles = [style]
        let plan = SyntheticPlanGenerator.make(seed: seed, options: options)
        let result = try PlanRecognizer.run(image: plan.image, text: plan.truth.text).result
        let score = PlanMetrics.walls(result, truth: plan.truth)
        #expect(score.f1 >= 0.95, "\(style) seed \(seed): F1 \(score.f1), P \(score.precision), R \(score.recall)")
        // Thickness is the band's, outlines included, not one outline's.
        let exterior = plan.truth.walls.filter(\.exterior).map(\.thickness)
        let thickest = result.walls.map(\.thickness).max() ?? 0
        #expect(abs(thickest - (exterior.max() ?? 0)) <= 0.25 * (exterior.max() ?? 1), "\(style) seed \(seed): thickest \(thickest)")
    }

    @Test("A bold pen weight beside outlined walls is not taken for a wall class")
    func penWeight() {
        // Outlined walls make a 16 px class only after filling; 6 px strokes were drawn as such.
        var drawn = [Double](repeating: 0, count: 20), filled = drawn
        drawn[2] = 500; drawn[6] = 60
        filled[2] = 400; filled[6] = 60; filled[16] = 120
        #expect(StrokeAnalysis.droppingPenWeights([6, 16], filled: filled, drawn: drawn, lineWidth: 2.1) == [16])
        // But in a drawing of solid walls with a few filled cupboards, the bold strokes are walls.
        var cupboards = filled
        cupboards[16] = 5
        #expect(StrokeAnalysis.droppingPenWeights([6, 16], filled: cupboards, drawn: drawn, lineWidth: 2.1) == [6, 16])
    }

    @Test("Walls a degree or two off the drawing's directions are squared, and a slightly rotated plan keeps its angle")
    func squaring() {
        let tilted = GraphWall(start: PixelPoint(0, 0), end: PixelPoint(200, 5), thickness: 10)   // 1.4°
        // Beside the long straight walls that set the drawing's directions.
        let square = WallGraph.squared([tilted, GraphWall(start: PixelPoint(0, 100), end: PixelPoint(2000, 100), thickness: 10),
                                        GraphWall(start: PixelPoint(0, 0), end: PixelPoint(0, 300), thickness: 10)], to: [0, 90])
        // Turned onto the length-weighted direction, about 0.13° here, from 1.4°.
        #expect(OrientationFamilies.angularDistance(square[0].angle, 0) < 0.2)
        #expect(abs(square[0].length - tilted.length) < 1e-9)
        // Every wall turned by 2°: the directions are refined from the walls, not forced to 0°/90°.
        let r = 2 * Double.pi / 180
        let rotated = [GraphWall(start: PixelPoint(0, 0), end: PixelPoint(400 * cos(r), 400 * sin(r)), thickness: 10),
                       GraphWall(start: PixelPoint(0, 0), end: PixelPoint(-300 * sin(r), 300 * cos(r)), thickness: 10)]
        let kept = WallGraph.squared(rotated, to: [0, 90])
        #expect(abs(kept[0].angle - 2) < 0.01)
        #expect(abs(kept[1].angle - 92) < 0.01)
    }

    @Test("The text reader's quarter turn maps boxes back to the original")
    func rotation() throws {
        let image = drawn(width: 40, height: 30) { $0.fill(CGRect(x: 5, y: 7, width: 1, height: 1)) }
        let original = try #require(image.cgImage())
        let turned = try #require(VisionTextReader.rotatedClockwise(original))
        let back = try #require(RGBAImage(cgImage: turned))
        #expect(back.width == 30 && back.height == 40)
        // Clockwise: original (x, y) → (H − 1 − y, x).
        let x = 30 - 1 - 7, y = 5
        #expect(back.data[(y * back.width + x) * 4] < 128)
    }

    @Test("Rasterizer scale: small bitmaps doubled, PDFs drawn large, all within budget")
    func rasterScale() {
        #expect(PlanRasterizer.scale(pixelSize: CGSize(width: 1980, height: 1232), isPDF: false) == 1)
        #expect(PlanRasterizer.scale(pixelSize: CGSize(width: 1049, height: 999), isPDF: false) == 2)
        #expect(abs(PlanRasterizer.scale(pixelSize: CGSize(width: 842, height: 595), isPDF: true) - 5000.0 / 842) < 1e-9)
        let k = PlanRasterizer.scale(pixelSize: CGSize(width: 8000, height: 6000), isPDF: false, budget: 16_000_000)
        #expect(8000 * 6000 * k * k <= 16_000_001)
    }
}
