import Foundation
import CoreGraphics
import ImageIO

// plan-eval: measures the floor-plan recognizer. Built with -O by build.sh (Debug test builds are
// too slow for full-size images).
//
//   plan-eval generate --seeds 1-50 --out DIR [--small]
//   plan-eval eval --synthetic 1-200 [--small] [--styles solid,outline,hatched,pale-hatched] [--ocr truth|none] [--report FILE] [--verbose]
//   plan-eval eval --corpus DIR [--ocr truth|none|vision] [--report FILE] [--verbose]
//   plan-eval run IMAGE [--debug DIR] [--ocr vision|none] [--native]  (--native: no 2x for small images)

setvbuf(stdout, nil, _IOLBF, 0)
var arguments = Array(CommandLine.arguments.dropFirst())
func option(_ name: String) -> String? {
    guard let i = arguments.firstIndex(of: name), i + 1 < arguments.count else { return nil }
    return arguments[i + 1]
}
func flag(_ name: String) -> Bool { arguments.contains(name) }
func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}
func seeds(_ spec: String) -> [UInt64] {
    spec.split(separator: ",").flatMap { part -> [UInt64] in
        let bounds = part.split(separator: "-").compactMap { UInt64($0) }
        if bounds.count == 2 { return Array(bounds[0]...bounds[1]) }
        return bounds
    }
}

// MARK: Images

func loadImage(_ url: URL) -> CGImage? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    return CGImageSourceCreateImageAtIndex(source, 0, nil)
}

func writePNG(_ image: CGImage, to url: URL) {
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else { return }
    CGImageDestinationAddImage(dest, image, nil)
    CGImageDestinationFinalize(dest)
}

/// The plan with the recognised walls drawn over it (red, at their thickness; blue centrelines).
func overlay(_ image: RGBAImage, result: RecognitionResult, truth: PlanTruth?) -> CGImage? {
    guard let base = image.cgImage(), let space = CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4,
                              space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    ctx.draw(base, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 0.55)
    ctx.fill(CGRect(x: 0, y: 0, width: image.width, height: image.height))
    ctx.translateBy(x: 0, y: CGFloat(image.height))
    ctx.scaleBy(x: 1, y: -1)
    ctx.setLineCap(.butt)
    if let truth {
        ctx.setStrokeColor(red: 0, green: 0.7, blue: 0, alpha: 0.5)
        for w in truth.walls {
            ctx.setLineWidth(CGFloat(w.thickness))
            ctx.beginPath(); ctx.move(to: CGPoint(x: w.start.x, y: w.start.y)); ctx.addLine(to: CGPoint(x: w.end.x, y: w.end.y)); ctx.strokePath()
        }
    }
    for w in result.walls {
        ctx.setStrokeColor(red: 0.9, green: 0.1, blue: 0.1, alpha: 0.6)
        ctx.setLineWidth(CGFloat(w.thickness))
        ctx.beginPath(); ctx.move(to: CGPoint(x: w.start.x, y: w.start.y)); ctx.addLine(to: CGPoint(x: w.end.x, y: w.end.y)); ctx.strokePath()
        ctx.setStrokeColor(red: 0, green: 0.2, blue: 1, alpha: 1)
        ctx.setLineWidth(1)
        ctx.beginPath(); ctx.move(to: CGPoint(x: w.start.x, y: w.start.y)); ctx.addLine(to: CGPoint(x: w.end.x, y: w.end.y)); ctx.strokePath()
        ctx.setFillColor(red: 0, green: 0.2, blue: 1, alpha: 1)
        for p in [w.start, w.end] { ctx.fillEllipse(in: CGRect(x: p.x - 2.5, y: p.y - 2.5, width: 5, height: 5)) }
    }
    for o in result.openings {
        let w = result.walls[o.wallID]
        let d = (w.end - w.start) * (1 / max(1e-9, w.length))
        let left = PixelPoint(d.y, -d.x)
        let a = w.start + d * o.from, b = w.start + d * o.to
        switch o.kind {
        case .door:
            let hinge = o.hingeAtStart ? a : b, free = o.hingeAtStart ? b : a
            let side = o.opensLeft ? left : left * -1
            let tip = hinge + side * (o.to - o.from)
            ctx.setStrokeColor(red: 0, green: 0.65, blue: 0.2, alpha: 1)
            ctx.setLineWidth(3)
            ctx.beginPath(); ctx.move(to: CGPoint(x: hinge.x, y: hinge.y)); ctx.addLine(to: CGPoint(x: tip.x, y: tip.y))
            ctx.addLine(to: CGPoint(x: free.x, y: free.y)); ctx.strokePath()
        case .doubleDoor, .opening, .window:
            ctx.setStrokeColor(red: o.kind == .window ? 0 : 0, green: o.kind == .window ? 0.6 : 0.65, blue: o.kind == .window ? 1 : 0.2, alpha: 1)
            ctx.setLineWidth(CGFloat(max(3, w.thickness)))
            ctx.beginPath(); ctx.move(to: CGPoint(x: a.x, y: a.y)); ctx.addLine(to: CGPoint(x: b.x, y: b.y)); ctx.strokePath()
        }
    }
    for g in result.gaps where false {
        let w = result.walls[g.wallID]
        let d = (w.end - w.start) * (1 / max(1e-9, w.length))
        let a = w.start + d * g.from, b = w.start + d * g.to
        ctx.setStrokeColor(red: 1, green: 0.6, blue: 0, alpha: 0.9)
        ctx.setLineWidth(CGFloat(max(3, w.thickness * 0.6)))
        ctx.beginPath(); ctx.move(to: CGPoint(x: a.x, y: a.y)); ctx.addLine(to: CGPoint(x: b.x, y: b.y)); ctx.strokePath()
    }
    return ctx.makeImage()
}

// MARK: Evaluation

struct CaseReport: Codable {
    var name: String
    var strata: [String: String]
    var walls: PlanMetrics.WallScore
    var doors: PlanMetrics.OpeningScore
    var seconds: Double
    var megapixels: Double
    /// Relative error of the detected scale (nil: no scale found).
    var scaleError: Double?
    var scaleConfidence: String?
}

func evaluate(name: String, image: RGBAImage, truth: PlanTruth, text: [TextObservation]) -> (CaseReport, RecognitionResult) {
    let started = Date()
    let output = try! PlanRecognizer.run(image: image, text: text)
    let seconds = Date().timeIntervalSince(started)
    let score = PlanMetrics.walls(output.result, truth: truth)
    let doors = PlanMetrics.doors(output.result, truth: truth)
    let scale = output.result.scale
    return (CaseReport(name: name, strata: truth.strata, walls: score, doors: doors, seconds: seconds,
                       megapixels: Double(image.width * image.height) / 1e6,
                       scaleError: scale.map { $0.pixelsPerMeter / truth.pixelsPerMeter - 1 },
                       scaleConfidence: scale?.confidence.rawValue), output.result)
}

func summarize(_ reports: [CaseReport], verbose: Bool) {
    if verbose {
        for r in reports {
            print(String(format: "%@  doors %d/%d (+%d)  F1 %.3f  P %.3f  R %.3f  thick %.0f%%  %.2fs %.1fMP  %@", r.name, r.doors.matched, r.doors.truth, r.doors.predicted - r.doors.matched, r.walls.f1, r.walls.precision,
                         r.walls.recall, 100 * r.walls.medianThicknessError, r.seconds, r.megapixels,
                         r.strata.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")))
        }
    }
    var total = PlanMetrics.WallScore()
    for r in reports { total.add(r.walls) }
    var doorTotal = PlanMetrics.OpeningScore()
    for r in reports { doorTotal.add(r.doors) }
    var strata: [String: PlanMetrics.WallScore] = [:]
    var counts: [String: Int] = [:]
    for r in reports {
        for (k, v) in r.strata {
            strata["\(k)=\(v)", default: PlanMetrics.WallScore()].add(r.walls)
            counts["\(k)=\(v)", default: 0] += 1
        }
    }
    print("\nstratum                     plans   wall F1   precision  recall")
    for (key, s) in strata.sorted(by: { $0.key < $1.key }) {
        print(key.padding(toLength: 28, withPad: " ", startingAt: 0)
              + String(format: "%5d   %.3f     %.3f      %.3f", counts[key]!, s.f1, s.precision, s.recall))
    }
    let worst = strata.min { $0.value.f1 < $1.value.f1 }
    let perPlanWorst = reports.min { $0.walls.f1 < $1.walls.f1 }
    let seconds = reports.map(\.seconds), mp = reports.map(\.megapixels)
    print(String(format: "\nall %d plans: wall F1 %.3f (P %.3f R %.3f), median thickness error %.1f%%",
                 reports.count, total.f1, total.precision, total.recall, 100 * total.medianThicknessError))
    print(String(format: "doors: F1 %.3f (P %.3f R %.3f), hinge and swing right on %.1f%% of matched doors",
                 doorTotal.f1, doorTotal.precision, doorTotal.recall, 100 * doorTotal.swingAccuracy))
    let scaled = reports.compactMap(\.scaleError)
    let within = scaled.filter { abs($0) <= 0.02 }.count
    let confidentWrong = reports.filter { ($0.scaleConfidence == "high" || $0.scaleConfidence == "medium") && abs($0.scaleError ?? 0) > 0.02 }.count
    print(String(format: "scale: within 2%% on %d of %d plans, none found on %d, wrong but confident on %d",
                 within, reports.count, reports.count - scaled.count, confidentWrong))
    if let worst { print(String(format: "worst stratum: %@ F1 %.3f", worst.key, worst.value.f1)) }
    if let perPlanWorst { print(String(format: "worst plan: %@ F1 %.3f", perPlanWorst.name, perPlanWorst.walls.f1)) }
    if !seconds.isEmpty {
        let perMP = zip(seconds, mp).map { $0 / max(0.01, $1) }.sorted()
        print(String(format: "time: mean %.2fs, max %.2fs, median %.2fs per megapixel", seconds.reduce(0, +) / Double(seconds.count),
                     seconds.max()!, perMP[perMP.count / 2]))
    }
}

func readText(_ mode: String, truth: PlanTruth?, image: CGImage?) -> [TextObservation] {
    switch mode {
    case "none": return []
    case "vision": return image.flatMap { try? VisionTextReader.read($0) } ?? []
    default: return truth?.text ?? []
    }
}

// MARK: Commands

guard let command = arguments.first else {
    fail("usage: plan-eval generate|eval|run …")
}
let ocrMode = option("--ocr") ?? "truth"
let verbose = flag("--verbose")
var generatorOptions: SyntheticPlanGenerator.Options = flag("--small") ? .small : .standard
if let styles = option("--styles") { generatorOptions.wallStyles = styles.split(separator: ",").map(String.init) }

switch command {
case "generate":
    guard let spec = option("--seeds"), let out = option("--out") else { fail("generate --seeds 1-50 --out DIR") }
    let root = URL(fileURLWithPath: out)
    for seed in seeds(spec) {
        let plan = SyntheticPlanGenerator.make(seed: seed, options: generatorOptions)
        let dir = root.appendingPathComponent(String(format: "%05d", seed))
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if let cg = plan.image.cgImage() { writePNG(cg, to: dir.appendingPathComponent("plan.png")) }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(plan.truth).write(to: dir.appendingPathComponent("truth.json"))
    }
    print("wrote \(seeds(spec).count) plans to \(root.path)")

case "eval":
    var reports: [CaseReport] = []
    let debugDir = option("--debug").map { URL(fileURLWithPath: $0) }
    if let debugDir { try FileManager.default.createDirectory(at: debugDir, withIntermediateDirectories: true) }
    if let spec = option("--synthetic") {
        for seed in seeds(spec) {
            let plan = SyntheticPlanGenerator.make(seed: seed, options: generatorOptions)
            let name = String(format: "seed-%05d", seed)
            let text = ocrMode == "vision" ? readText("vision", truth: nil, image: plan.image.cgImage()) : readText(ocrMode, truth: plan.truth, image: nil)
            let (report, result) = evaluate(name: name, image: plan.image, truth: plan.truth, text: text)
            reports.append(report)
            if let debugDir, report.walls.f1 < 0.95, let cg = overlay(plan.image, result: result, truth: plan.truth) {
                writePNG(cg, to: debugDir.appendingPathComponent("\(name).png"))
            }
        }
    } else if let corpus = option("--corpus") {
        let root = URL(fileURLWithPath: corpus)
        let entries = try FileManager.default.contentsOfDirectory(atPath: root.path).sorted()
        for entry in entries {
            let dir = root.appendingPathComponent(entry)
            guard let data = try? Data(contentsOf: dir.appendingPathComponent("truth.json")),
                  let truth = try? JSONDecoder().decode(PlanTruth.self, from: data) else { continue }
            let imageURL = ["plan.png", "plan.jpg", "plan.jpeg"].map { dir.appendingPathComponent($0) }
                .first { FileManager.default.fileExists(atPath: $0.path) }
            guard let imageURL, let cg = loadImage(imageURL), let image = RGBAImage(cgImage: cg) else { continue }
            let (report, result) = evaluate(name: entry, image: image, truth: truth, text: readText(ocrMode, truth: truth, image: cg))
            reports.append(report)
            if let debugDir, let png = overlay(image, result: result, truth: truth) {
                writePNG(png, to: debugDir.appendingPathComponent("\(entry).png"))
            }
        }
    } else {
        fail("eval --synthetic 1-100 | --corpus DIR")
    }
    summarize(reports, verbose: verbose)
    if let path = option("--report") {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(reports).write(to: URL(fileURLWithPath: path))
    }

case "run":
    guard arguments.count >= 2, let source = loadImage(URL(fileURLWithPath: arguments[1])) else {
        fail("run IMAGE: can't read the image")
    }
    // Same rule as the app's PlanRasterizer: bitmaps under 1200 px on the long edge are doubled.
    let k = !flag("--native") && max(source.width, source.height) < 1200 ? 2 : 1
    guard let image = RGBAImage(cgImage: source, size: (source.width * k, source.height * k)), let cg = image.cgImage() else {
        fail("run IMAGE: can't read the image")
    }
    let text = readText(option("--ocr") ?? "vision", truth: nil, image: cg)
    let started = Date()
    let output = try PlanRecognizer.run(image: image, text: text, parameters: .init(keepStages: option("--debug") != nil))
    let r = output.result
    print(String(format: "%dx%d  %.2fs  threshold %@  line %.1fpx  walls %@px  directions %@", r.imageWidth, r.imageHeight,
                 Date().timeIntervalSince(started), r.thresholdMethod, r.lineWidth,
                 r.wallThicknesses.map { String(format: "%.1f", $0) }.joined(separator: "/"),
                 r.orientations.map { String(format: "%.1f°", $0) }.joined(separator: ", ")))
    print("\(r.walls.count) walls, \(r.openings.filter { $0.kind == .door || $0.kind == .doubleDoor }.count) doors, \(r.openings.filter { $0.kind == .window }.count) windows, \(r.openings.filter { $0.kind == .opening }.count) openings, \(text.count) text items")
    for w in r.warnings { print("warning: \(w)") }
    if let sc = r.scale {
        print(String(format: "scale: %.2f px/m (%@, %@ confidence, %d of %d dimensions agree, unit %@)%@", sc.pixelsPerMeter / Double(k),
                     sc.source.rawValue, sc.confidence.rawValue, sc.agreeing, sc.measured, sc.unit, sc.notToScale ? ", not to scale" : ""))
    } else { print("scale: none found") }
    if verbose {
        for (name, stage) in output.stages where name == "text-removed" || name == "filled" {
            let h = StrokeAnalysis(stage).histogram
            let total = h.reduce(0, +)
            print("stroke widths (\(name)): " + h.enumerated().filter { $0.element / total >= 0.002 }
                .map { String(format: "%d:%.1f%%", $0.offset, 100 * $0.element / total) }.joined(separator: " "))
        }
    }
    if let dir = option("--debug") {
        let url = URL(fileURLWithPath: dir)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        for (name, stage) in output.stages { if let cg = stage.rgba().cgImage() { writePNG(cg, to: url.appendingPathComponent("\(name).png")) } }
        if let o = overlay(image, result: r, truth: nil) { writePNG(o, to: url.appendingPathComponent("overlay.png")) }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        try encoder.encode(r).write(to: url.appendingPathComponent("result.json"))
        try encoder.encode(text).write(to: url.appendingPathComponent("ocr.json"))
        print("debug images in \(url.path)")
    }

default:
    fail("unknown command \(command)")
}
