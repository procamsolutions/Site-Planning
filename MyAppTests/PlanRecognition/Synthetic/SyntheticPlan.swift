import Foundation
// In the test target the recognizer comes from the app; tools/plan-eval compiles it in directly.
#if canImport(Site_Planning)
@testable import Site_Planning
#endif
import CoreGraphics
import CoreText
import ImageIO

// Seeded synthetic floor plans with exact ground truth, for measuring the recognizer.
// Shared by the test target and tools/plan-eval (compiled there with swiftc -O).

/// Deterministic random numbers (SplitMix64).
nonisolated struct SeededRandom {
    private var state: UInt64
    init(seed: UInt64) { state = seed &+ 0x9E37_79B9_7F4A_7C15 }
    mutating func next() -> UInt64 {
        state &+= 0x9E37_79B9_7F4A_7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
        z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
        return z ^ (z >> 31)
    }
    mutating func unit() -> Double { Double(next() >> 11) / Double(1 << 53) }
    mutating func range(_ a: Double, _ b: Double) -> Double { a + (b - a) * unit() }
    mutating func int(_ r: ClosedRange<Int>) -> Int { r.lowerBound + Int(next() % UInt64(r.count)) }
    mutating func chance(_ p: Double) -> Bool { unit() < p }
    mutating func pick<T>(_ items: [T]) -> T { items[int(0...(items.count - 1))] }
    /// Standard normal (Box–Muller).
    mutating func normal() -> Double {
        let u = max(1e-12, unit()), v = unit()
        return (-2 * log(u)).squareRoot() * cos(2 * .pi * v)
    }
}

/// Ground truth for one synthetic plan, in raster pixels of the rendered image.
nonisolated struct PlanTruth: Codable, Sendable {
    nonisolated struct Wall: Codable, Sendable {
        var start: PixelPoint
        var end: PixelPoint
        var thickness: Double
        var exterior: Bool
    }

    nonisolated enum OpeningKind: String, Codable, Sendable { case door, window, opening }

    nonisolated struct Opening: Codable, Sendable {
        var wall: Int
        var kind: OpeningKind
        /// Positions along the wall, in pixels from its start.
        var from: Double
        var to: Double
        var hingeAtStart: Bool
        var opensLeft: Bool
    }

    var seed: UInt64
    var width: Int
    var height: Int
    var pixelsPerMeter: Double
    var walls: [Wall]
    var openings: [Opening]
    var text: [TextObservation]
    /// Style and degradation labels, for reporting results per stratum.
    var strata: [String: String]
}

nonisolated struct SyntheticPlan {
    var image: RGBAImage
    var truth: PlanTruth
}

nonisolated enum SyntheticPlanGenerator {
    struct Options: Sendable {
        /// Pixels per metre range to draw from.
        var scale: ClosedRange<Double> = 40...120
        /// Allow rotated sheets and angled drawings.
        var allowRotation = true
        var allowDegradation = true
        /// Wall drawing styles to pick from: "solid" (filled bands), "outline" (two thin lines),
        /// "hatched" (outlines with diagonal hatching) and "pale-hatched" (hatching in light grey).
        /// Picked with a separate random stream, so solid-only plans are the same as ever.
        var wallStyles: [String] = ["solid"]
        static let standard = Options()
        /// Small, quick plans for unit tests.
        static let small = Options(scale: 30...45, allowRotation: false, allowDegradation: false)
    }

    // MARK: Layout (metres)

    private struct MWall {
        var a: PixelPoint
        var b: PixelPoint
        var thickness: Double
        var exterior: Bool
    }

    private struct MOpening {
        var wall: Int
        var kind: PlanTruth.OpeningKind
        var from: Double, to: Double  // metres along the wall
        var hingeAtStart: Bool
        var opensLeft: Bool
    }

    private struct Room { var minX, minY, maxX, maxY: Double }

    static func make(seed: UInt64, options: Options = .standard) -> SyntheticPlan {
        var rng = SeededRandom(seed: seed)
        var styleRng = SeededRandom(seed: seed &* 0x2545_F491_4F6C_DD1D &+ 0x51)
        let style = options.wallStyles.count > 1 ? styleRng.pick(options.wallStyles) : (options.wallStyles.first ?? "solid")
        var strata: [String: String] = ["style": style]

        // Footprint: a rectangle or an L.
        let W = rng.range(8, 18).rounded(), H = rng.range(6, 13).rounded()
        let exteriorT = rng.pick([0.2, 0.25, 0.3])
        let interiorT = rng.pick([0.1, 0.12, 0.15])
        let shapeL = rng.chance(0.4)
        strata["footprint"] = shapeL ? "L" : "rectangle"
        var walls: [MWall] = []
        var cells: [Room] = []
        func ext(_ a: (Double, Double), _ b: (Double, Double)) {
            walls.append(MWall(a: PixelPoint(a.0, a.1), b: PixelPoint(b.0, b.1), thickness: exteriorT, exterior: true))
        }
        func int(_ a: (Double, Double), _ b: (Double, Double)) {
            walls.append(MWall(a: PixelPoint(a.0, a.1), b: PixelPoint(b.0, b.1), thickness: interiorT, exterior: false))
        }
        if shapeL {
            let nw = (W * rng.range(0.3, 0.45)).rounded(), nh = (H * rng.range(0.3, 0.45)).rounded()
            ext((0, 0), (W - nw, 0)); ext((W - nw, 0), (W - nw, nh)); ext((W - nw, nh), (W, nh))
            ext((W, nh), (W, H)); ext((W, H), (0, H)); ext((0, H), (0, 0))
            int((W - nw, nh), (W - nw, H))
            cells = [Room(minX: 0, minY: 0, maxX: W - nw, maxY: H), Room(minX: W - nw, minY: nh, maxX: W, maxY: H)]
        } else {
            ext((0, 0), (W, 0)); ext((W, 0), (W, H)); ext((W, H), (0, H)); ext((0, H), (0, 0))
            cells = [Room(minX: 0, minY: 0, maxX: W, maxY: H)]
        }

        // Rooms by binary space partition.
        var rooms: [Room] = []
        func split(_ r: Room, depth: Int) {
            let w = r.maxX - r.minX, h = r.maxY - r.minY
            let canX = w >= 5.0, canY = h >= 5.0
            guard depth < 4, canX || canY, depth == 0 || rng.chance(0.75) else { rooms.append(r); return }
            let vertical = canX && (!canY || (w >= h ? rng.chance(0.75) : rng.chance(0.25)))
            if vertical {
                let xs = (r.minX + w * rng.range(0.35, 0.65)).rounded(toPlaces: 1)
                int((xs, r.minY), (xs, r.maxY))
                split(Room(minX: r.minX, minY: r.minY, maxX: xs, maxY: r.maxY), depth: depth + 1)
                split(Room(minX: xs, minY: r.minY, maxX: r.maxX, maxY: r.maxY), depth: depth + 1)
            } else {
                let ys = (r.minY + h * rng.range(0.35, 0.65)).rounded(toPlaces: 1)
                int((r.minX, ys), (r.maxX, ys))
                split(Room(minX: r.minX, minY: r.minY, maxX: r.maxX, maxY: ys), depth: depth + 1)
                split(Room(minX: r.minX, minY: ys, maxX: r.maxX, maxY: r.maxY), depth: depth + 1)
            }
        }
        for c in cells { split(c, depth: 0) }

        // Openings, kept clear of junctions.
        var openings: [MOpening] = []
        for (index, wall) in walls.enumerated() {
            let length = wall.a.distance(to: wall.b)
            let dir = (wall.b - wall.a) * (1 / length)
            // Places along this wall that other walls meet.
            var blocked: [ClosedRange<Double>] = [(-1)...(0.35 + wall.thickness), (length - 0.35 - wall.thickness)...(length + 1)]
            for (j, other) in walls.enumerated() where j != index {
                for p in [other.a, other.b] {
                    let t = (p - wall.a).dot(dir)
                    let off = abs((p - wall.a).dot(PixelPoint(-dir.y, dir.x)))
                    if off < 0.01, t > 0, t < length {
                        blocked.append((t - other.thickness / 2 - 0.3)...(t + other.thickness / 2 + 0.3))
                    }
                }
            }
            func place(_ width: Double, kind: PlanTruth.OpeningKind) {
                for _ in 0..<12 {
                    let from = rng.range(0, max(0, length - width))
                    let r = (from - 0.25)...(from + width + 0.25)
                    guard !blocked.contains(where: { $0.overlaps(r) }) else { continue }
                    blocked.append(r)
                    openings.append(MOpening(wall: index, kind: kind, from: from, to: from + width,
                                             hingeAtStart: rng.chance(0.5), opensLeft: rng.chance(0.5)))
                    return
                }
            }
            if wall.exterior {
                let count = Int(length / 4)
                for _ in 0..<count where rng.chance(0.8) { place(rng.pick([0.9, 1.2, 1.5, 1.8]), kind: .window) }
            } else if rng.chance(0.85) {
                place(rng.pick([0.8, 0.85, 0.9]), kind: rng.chance(0.85) ? .door : .opening)
            }
        }
        // One entrance.
        if let front = walls.indices.filter({ walls[$0].exterior }).max(by: { walls[$0].a.distance(to: walls[$0].b) < walls[$1].a.distance(to: walls[$1].b) }) {
            let length = walls[front].a.distance(to: walls[front].b)
            let width = 1.0
            let taken = openings.filter { $0.wall == front }.map { ($0.from - 0.3)...($0.to + 0.3) }
            for _ in 0..<12 {
                let from = rng.range(0.6 + exteriorT, max(0.6 + exteriorT, length - width - 0.6 - exteriorT))
                guard !taken.contains(where: { $0.overlaps(from...(from + width)) }) else { continue }
                openings.append(MOpening(wall: front, kind: .door, from: from, to: from + width,
                                         hingeAtStart: rng.chance(0.5), opensLeft: rng.chance(0.5)))
                break
            }
        }

        // MARK: Raster set-up
        let ppm = options.scale.lowerBound == options.scale.upperBound ? options.scale.lowerBound : rng.range(options.scale.lowerBound, options.scale.upperBound).rounded()
        strata["scale"] = ppm < 60 ? "low-res" : ppm < 90 ? "mid-res" : "high-res"
        let margin = 2.5 * ppm
        let rotation: Double
        if options.allowRotation {
            let r = rng.unit()
            rotation = r < 0.6 ? 0 : r < 0.85 ? rng.range(-2, 2) : rng.pick([-1.0, 1.0]) * rng.range(10, 35)
        } else { rotation = 0 }
        strata["rotation"] = rotation == 0 ? "none" : abs(rotation) < 3 ? "skew" : "rotated"
        let baseW = W * ppm + 2 * margin, baseH = H * ppm + 2 * margin
        let rad = rotation * .pi / 180
        let width = Int((abs(baseW * cos(rad)) + abs(baseH * sin(rad))).rounded(.up))
        let height = Int((abs(baseW * sin(rad)) + abs(baseH * cos(rad))).rounded(.up)) + Int(0.8 * ppm)  // room for a title
        let centre = PixelPoint(Double(width) / 2, Double(height) / 2)
        let baseCentre = PixelPoint(baseW / 2, baseH / 2)
        func px(_ m: PixelPoint) -> PixelPoint {
            let p = PixelPoint(margin + m.x * ppm, margin + m.y * ppm) - baseCentre
            return PixelPoint(p.x * cos(rad) - p.y * sin(rad), p.x * sin(rad) + p.y * cos(rad)) + centre
        }

        let lineWidth = max(1, (rng.range(0.012, 0.03) * ppm).rounded(toPlaces: 1))
        let degradation: String
        if options.allowDegradation {
            degradation = rng.pick(["clean", "clean", "noise", "jpeg", "blueprint", "tinted"])
        } else { degradation = "clean" }
        strata["degradation"] = degradation
        let paper: (CGFloat, CGFloat, CGFloat), ink: (CGFloat, CGFloat, CGFloat)
        switch degradation {
        case "blueprint": paper = (0.12, 0.27, 0.62); ink = (0.95, 0.97, 1.0)
        case "tinted": paper = (0.97, 0.95, 0.88); ink = (0.15, 0.2, 0.35)
        default: paper = (1, 1, 1); ink = (0, 0, 0)
        }

        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                            space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(red: paper.0, green: paper.1, blue: paper.2, alpha: 1)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        // Top-left origin, +y down, like the plan canvas.
        ctx.translateBy(x: 0, y: CGFloat(height))
        ctx.scaleBy(x: 1, y: -1)
        ctx.setFillColor(red: ink.0, green: ink.1, blue: ink.2, alpha: 1)
        ctx.setStrokeColor(red: ink.0, green: ink.1, blue: ink.2, alpha: 1)
        ctx.setLineWidth(CGFloat(lineWidth))
        ctx.setLineCap(.butt)
        func cg(_ p: PixelPoint) -> CGPoint { CGPoint(x: p.x, y: p.y) }
        func polygon(_ pts: [PixelPoint]) {
            ctx.beginPath(); ctx.move(to: cg(pts[0])); for p in pts.dropFirst() { ctx.addLine(to: cg(p)) }; ctx.closePath(); ctx.fillPath()
        }
        func line(_ a: PixelPoint, _ b: PixelPoint) { ctx.beginPath(); ctx.move(to: cg(a)); ctx.addLine(to: cg(b)); ctx.strokePath() }

        // Walls: filled bands extended by half their thickness so corners close.
        for wall in walls {
            let d = (wall.b - wall.a) * (1 / wall.a.distance(to: wall.b)), n = PixelPoint(-d.y, d.x)
            let a = wall.a - d * (wall.thickness / 2), b = wall.b + d * (wall.thickness / 2)
            let h = wall.thickness / 2
            polygon([px(a + n * h), px(b + n * h), px(b - n * h), px(a - n * h)])
        }
        if style != "solid" {
            // Outlined walls: clear each band's inside, inset by one line width. The insides of
            // walls meeting at a junction overlap, so only the outline of the whole union stays.
            let inset = lineWidth / ppm
            func inner(_ wall: MWall) -> [PixelPoint] {
                let d = (wall.b - wall.a) * (1 / wall.a.distance(to: wall.b)), n = PixelPoint(-d.y, d.x)
                let h = wall.thickness / 2 - inset
                let a = wall.a - d * h, b = wall.b + d * h
                return [px(a + n * h), px(b + n * h), px(b - n * h), px(a - n * h)]
            }
            ctx.setFillColor(red: paper.0, green: paper.1, blue: paper.2, alpha: 1)
            for wall in walls where wall.thickness / 2 > inset { polygon(inner(wall)) }
            if style == "hatched" || style == "pale-hatched" {
                ctx.saveGState()
                ctx.beginPath()
                for wall in walls where wall.thickness / 2 > inset {
                    let pts = inner(wall)
                    ctx.move(to: cg(pts[0])); for p in pts.dropFirst() { ctx.addLine(to: cg(p)) }; ctx.closePath()
                }
                ctx.clip()
                // Pale hatching is a light grey a little off the paper, as scanned or exported hatching is.
                let mix = style == "pale-hatched" ? styleRng.range(0.72, 0.85) : 0.0
                ctx.setStrokeColor(red: ink.0 + (paper.0 - ink.0) * mix, green: ink.1 + (paper.1 - ink.1) * mix,
                                   blue: ink.2 + (paper.2 - ink.2) * mix, alpha: 1)
                ctx.setLineWidth(CGFloat(max(1, lineWidth * styleRng.range(0.5, 1))))
                let spacing = lineWidth * styleRng.range(4, 8)
                let slope = styleRng.chance(0.5) ? 1.0 : -1.0
                let span = Double(width + height)
                var k = -span
                while k < span {
                    ctx.beginPath()
                    ctx.move(to: CGPoint(x: k, y: slope > 0 ? 0 : Double(height)))
                    ctx.addLine(to: CGPoint(x: k + Double(height), y: slope > 0 ? Double(height) : 0))
                    ctx.strokePath()
                    k += spacing * 2.squareRoot()
                }
                ctx.restoreGState()
                ctx.setLineWidth(CGFloat(lineWidth))
            }
            ctx.setFillColor(red: ink.0, green: ink.1, blue: ink.2, alpha: 1)
        }
        // Openings: clear the band, then draw the symbol in thin line.
        for o in openings {
            let wall = walls[o.wall]
            let d = (wall.b - wall.a) * (1 / wall.a.distance(to: wall.b)), n = PixelPoint(-d.y, d.x)
            let h = wall.thickness / 2 + 0.6 / ppm + 0.01
            let a = wall.a + d * o.from, b = wall.a + d * o.to
            ctx.setFillColor(red: paper.0, green: paper.1, blue: paper.2, alpha: 1)
            polygon([px(a + n * h), px(b + n * h), px(b - n * h), px(a - n * h)])
            ctx.setFillColor(red: ink.0, green: ink.1, blue: ink.2, alpha: 1)
            let t = wall.thickness / 2
            switch o.kind {
            case .window:
                line(px(a + n * t), px(a - n * t)); line(px(b + n * t), px(b - n * t))
                let panes = rng.int(1...3)
                for k in 0..<panes {
                    let off = panes == 1 ? 0 : -t * 0.5 + t * Double(k) / Double(panes - 1)
                    line(px(a + n * off), px(b + n * off))
                }
            case .door:
                let hinge = o.hingeAtStart ? a : b, free = o.hingeAtStart ? b : a
                // Left of start → end with +y down is (dy, −dx), as in DoorGeometry.
                let left = PixelPoint(d.y, -d.x)
                let side = o.opensLeft ? left : left * -1
                let w = o.to - o.from
                let tip = hinge + side * w
                line(px(hinge), px(tip))
                // Quarter arc from the leaf tip to the free jamb.
                ctx.beginPath()
                let steps = 24
                for k in 0...steps {
                    let ang = Double(k) / Double(steps) * .pi / 2
                    let along = (free - hinge) * (1 / w)
                    let p = hinge + side * (w * cos(ang)) + along * (w * sin(ang))
                    if k == 0 { ctx.move(to: cg(px(p))) } else { ctx.addLine(to: cg(px(p))) }
                }
                ctx.strokePath()
            case .opening:
                break
            }
            // Outlined walls are closed at a doorway by a line across each jamb.
            if style != "solid", o.kind != .window {
                line(px(a + n * t), px(a - n * t)); line(px(b + n * t), px(b - n * t))
            }
        }

        // Furniture and fixtures: thin outlines inside rooms, clear of the walls.
        for room in rooms where rng.chance(0.7) {
            let inset = 0.45
            let rw = room.maxX - room.minX - 2 * inset, rh = room.maxY - room.minY - 2 * inset
            guard rw > 1.2, rh > 1.2 else { continue }
            let fw = rng.range(0.6, min(2.0, rw)), fh = rng.range(0.5, min(1.8, rh))
            let fx = room.minX + inset + rng.range(0, rw - fw), fy = room.minY + inset + rng.range(0, rh - fh)
            if rng.chance(0.3) {
                let c = px(PixelPoint(fx + fw / 2, fy + fh / 2)), r = min(fw, fh) / 2 * ppm
                ctx.strokeEllipse(in: CGRect(x: c.x - r, y: c.y - r, width: 2 * r, height: 2 * r))
            } else {
                ctx.beginPath()
                let pts = [PixelPoint(fx, fy), PixelPoint(fx + fw, fy), PixelPoint(fx + fw, fy + fh), PixelPoint(fx, fy + fh)].map(px)
                ctx.move(to: cg(pts[0])); for p in pts.dropFirst() { ctx.addLine(to: cg(p)) }; ctx.closePath(); ctx.strokePath()
            }
        }

        // Text: room names and areas, dimensions, a title.
        var texts: [TextObservation] = []
        let names = ["LIVING", "KITCHEN", "BEDROOM", "BATH", "OFFICE", "STORAGE", "Hall", "Dining", "Bedroom 2", "WC", "Garage", "Laundry"]
        let textHeight = max(9, 0.22 * ppm)
        func text(_ s: String, at centreM: PixelPoint, size: Double, vertical: Bool = false) {
            let font = CTFontCreateWithName("Helvetica" as CFString, CGFloat(size), nil)
            let attributes: [NSAttributedString.Key: Any] = [NSAttributedString.Key(kCTFontAttributeName as String): font,
                                                             NSAttributedString.Key(kCTForegroundColorFromContextAttributeName as String): true]
            let ctLine = CTLineCreateWithAttributedString(NSAttributedString(string: s, attributes: attributes))
            var ascent: CGFloat = 0, descent: CGFloat = 0, leading: CGFloat = 0
            let advance = Double(CTLineGetTypographicBounds(ctLine, &ascent, &descent, &leading))
            let c = px(centreM)
            ctx.saveGState()
            ctx.translateBy(x: CGFloat(c.x), y: CGFloat(c.y))
            ctx.rotate(by: CGFloat(rad + (vertical ? -.pi / 2 : 0)))
            ctx.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
            ctx.textPosition = CGPoint(x: -advance / 2, y: Double(ascent - descent) / 2)
            CTLineDraw(ctLine, ctx)
            ctx.restoreGState()
            // Enclosing box of the rotated text rectangle.
            let hw = advance / 2, hh = Double(ascent + descent) / 2
            let ang = rad + (vertical ? -.pi / 2 : 0)
            let corners = [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)].map { (x, y) in
                PixelPoint(c.x + x * cos(ang) - y * sin(ang), c.y + x * sin(ang) + y * cos(ang))
            }
            texts.append(TextObservation(text: s, box: PixelRect(minX: corners.map(\.x).min()!, minY: corners.map(\.y).min()!,
                                                                 maxX: corners.map(\.x).max()!, maxY: corners.map(\.y).max()!),
                                         confidence: 1, vertical: vertical != (abs(rotation) > 45)))
        }
        for room in rooms where rng.chance(0.8) {
            let c = PixelPoint((room.minX + room.maxX) / 2, (room.minY + room.maxY) / 2)
            guard room.maxX - room.minX > 1.6, room.maxY - room.minY > 1.2 else { continue }
            text(rng.pick(names), at: c, size: textHeight)
            if rng.chance(0.6) {
                let area = (room.maxX - room.minX) * (room.maxY - room.minY)
                text(String(format: "%.2f m²", area).replacingOccurrences(of: ".", with: rng.chance(0.5) ? "," : "."),
                     at: c + PixelPoint(0, 0.35), size: textHeight * 0.8)
            }
        }
        // Dimension lines above and left of the building.
        let dimOffset = 1.0
        if rng.chance(0.85) {
            let y = -dimOffset
            line(px(PixelPoint(0, y)), px(PixelPoint(W, y)))
            for x in [0.0, W] { line(px(PixelPoint(x, y - 0.15)), px(PixelPoint(x, y + 0.15))) }
            text(rng.chance(0.5) ? String(format: "%.0f", W * 1000) : String(format: "%.2f", W), at: PixelPoint(W / 2, y - 0.25), size: textHeight)
            let x = -dimOffset
            line(px(PixelPoint(x, 0)), px(PixelPoint(x, H)))
            for yy in [0.0, H] { line(px(PixelPoint(x - 0.15, yy)), px(PixelPoint(x + 0.15, yy))) }
            text(String(format: "%.0f", H * 1000), at: PixelPoint(x - 0.25, H / 2), size: textHeight, vertical: true)
        }
        text(rng.pick(["GROUND FLOOR PLAN", "FLOOR PLAN", "Level 1", "PLAN 1:100"]), at: PixelPoint(W / 2, H + 1.6), size: textHeight * 1.4)
        if rng.chance(0.4) {
            // A thin sheet border.
            ctx.stroke(CGRect(x: 4, y: 4, width: Double(width) - 8, height: Double(height) - 8))
        }

        // Pixels out.
        var data = [UInt8](repeating: 0, count: width * height * 4)
        let raw = ctx.data!.bindMemory(to: UInt8.self, capacity: data.count)
        for i in 0..<data.count { data[i] = raw[i] }
        var image = RGBAImage(width: width, height: height, data: data)
        switch degradation {
        case "noise":
            for i in 0..<(width * height) {
                let n = rng.normal() * 14
                for c in 0..<3 { image.data[i * 4 + c] = UInt8(clamping: Int((Double(image.data[i * 4 + c]) + n).rounded())) }
            }
        case "jpeg":
            if let degraded = jpegRoundTrip(image, quality: rng.range(0.35, 0.7)) { image = degraded }
        default:
            break
        }

        // Truth in pixels.
        let truthWalls = walls.map { PlanTruth.Wall(start: px($0.a), end: px($0.b), thickness: $0.thickness * ppm, exterior: $0.exterior) }
        let truthOpenings = openings.map {
            PlanTruth.Opening(wall: $0.wall, kind: $0.kind, from: $0.from * ppm, to: $0.to * ppm,
                              hingeAtStart: $0.hingeAtStart, opensLeft: $0.opensLeft)
        }
        return SyntheticPlan(image: image, truth: PlanTruth(seed: seed, width: width, height: height, pixelsPerMeter: ppm,
                                                            walls: truthWalls, openings: truthOpenings, text: texts, strata: strata))
    }

    static func jpegRoundTrip(_ image: RGBAImage, quality: Double) -> RGBAImage? {
        guard let cg = image.cgImage() else { return nil }
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, cg, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(dest),
              let source = CGImageSourceCreateWithData(data, nil),
              let decoded = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
        return RGBAImage(cgImage: decoded)
    }
}

private extension Double {
    func rounded(toPlaces places: Int) -> Double {
        let f = pow(10, Double(places))
        return (self * f).rounded() / f
    }
}
