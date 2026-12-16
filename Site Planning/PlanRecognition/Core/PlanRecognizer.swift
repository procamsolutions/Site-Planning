import Foundation

/// The on-device floor-plan recognizer: image (plus any text already read from it) in, walls out.
/// Deterministic and Foundation-only. Every threshold is relative to the drawing's own line
/// weights, never a fixed number of pixels, so it doesn't depend on resolution.
nonisolated enum PlanRecognizer {
    struct Parameters: Sendable {
        /// Keep intermediate images for debugging (the evaluation tool's `--debug`).
        var keepStages = false
        static let `default` = Parameters()
    }

    struct Output: Sendable {
        var result: RecognitionResult
        /// Intermediate masks by name, when `keepStages` is set.
        var stages: [(String, BinaryImage)] = []
    }

    static func run(image: RGBAImage, text: [TextObservation] = [], parameters: Parameters = .default,
                    progress: ((RecognitionStage) -> Void)? = nil,
                    shouldCancel: (() -> Bool)? = nil) throws -> Output {
        guard image.width > 2, image.height > 2 else { throw RecognitionError.emptyImage }
        func check() throws { if shouldCancel?() == true { throw RecognitionError.cancelled } }
        var stages: [(String, BinaryImage)] = []
        func keep(_ name: String, _ b: BinaryImage) { if parameters.keepStages { stages.append((name, b)) } }
        var warnings: [String] = []

        // 1–2. Ink, then ink/paper.
        progress?(.readingInk)
        let ink = InkNormalization.normalize(image)
        try check()
        let threshold = Threshold.automatic(ink.ink)
        var binary = threshold.image.removingSpecks(maxArea: 3)
        keep("binary", binary)
        try check()

        // 3. Text out, so labels don't turn into walls.
        binary = TextMasking.removeText(from: binary, text: text)
        keep("text-removed", binary)
        try check()

        // 4. Outlined and hatched walls filled solid, then the line weights. Faint lines (hatching,
        // grey outer faces) count here: a band of hatching or two close outlines closes into one
        // solid band, the way a filled wall is drawn.
        let drawn = StrokeAnalysis(binary)
        let lineWidth = drawn.lineWidth
        let grey = TextMasking.removeText(from: Threshold.binarize(ink.ink, above: max(25, threshold.level / 2)), text: text)
            .removingSpecks(maxArea: 3)
        // Hatching is often fainter still. The palest strokes count only as short separate marks,
        // as hatch lines are: a background grid of pale lines (a blueprint sheet) joins into one
        // mesh across the sheet and is left out, or it would cut rooms into narrow cells.
        let palest = TextMasking.removeText(from: Threshold.binarize(ink.ink, above: max(25, threshold.level / 4)), text: text)
            .subtracting(Morphology.dilated(grey, radius: 1.5))
        let longestMark = Int(0.03 * Double(min(image.width, image.height)))
        let hatching = Components(palest).filtered(palest) { $0.area <= 3 || max($0.width, $0.height) > longestMark }
        let faint = grey.union(hatching).union(binary)
        keep("faint", faint)
        // Walls drawn as two outlines (hatched or plain) whose inside the closing didn't fill.
        // First the tiny cells between hatch lines, of any shape; then long, narrow enclosed
        // spaces, which are wall interiors. Corridors and rooms open into each other through
        // their doorways, so they are rarely enclosed, and they are wider.
        // Hatch cells are a few line widths across: about half the hatch spacing.
        let closedFaint = Morphology.closed(faint, radius: max(2, 2 * lineWidth))
        let cells = WallEvidence.fillingNarrowEnclosures(closedFaint, maxRadius: 4 * lineWidth)
        // Only spaces edged by thin lines: between solid walls a narrow space is a closet. And not
        // a counter or wardrobe drawn against a hatched wall: just outside the hatching, past the
        // wall's outline and the furniture's own, its long side runs along the band.
        let heavyStrokes = Morphology.opened(cells, radius: max(1, lineWidth))
        let hatched = Morphology.opened(cells.subtracting(closedFaint), radius: max(1, 0.5 * lineWidth))
        let besideHatching = Morphology.dilated(hatched, radius: 4 * lineWidth + 2)
        let filledAll = WallEvidence.fillingNarrowEnclosures(cells, maxRadius: 12 * lineWidth, minElongation: 5,
                                                             thick: heavyStrokes, beside: besideHatching)
        // Keep only what the closing and filling added between lines, plus the faint hatch lines
        // inside those bands; every other line keeps its own width. The faint layer's grey edges
        // would otherwise thicken every line, and furniture would weigh like a wall.
        let added = Morphology.closed(filledAll.subtracting(faint), radius: max(1.5, lineWidth))
        let banded = binary.union(added.intersection(filledAll))
        // Pinholes left where a band meets its outline (the outline's grey edge) are filled again.
        let solid = banded.union(WallEvidence.fillingNarrowEnclosures(banded, maxRadius: max(1, lineWidth))
            .subtracting(banded).intersection(filledAll))
        keep("filled", solid)
        // The closing thickens thin lines that run close together, so the line width comes from
        // before it; otherwise walls only about twice the line width would read as thin lines.
        var strokes = StrokeAnalysis(solid)
        (strokes.lineWidth, strokes.wallThicknesses) = StrokeAnalysis.classes(from: strokes.histogram, knownLineWidth: lineWidth)
        // No wall is a sizeable part of the whole drawing across: bands that wide are filled
        // areas (a tinted room, a solid legend box), not walls.
        let widest = 0.08 * Double(min(image.width, image.height))
        strokes.wallThicknesses = strokes.wallThicknesses.filter { $0 <= widest }
        strokes.wallThicknesses = StrokeAnalysis.droppingPenWeights(strokes.wallThicknesses, filled: strokes.histogram,
                                                                    drawn: drawn.histogram, lineWidth: lineWidth)

        try check()
        guard let thinnest = strokes.thinnestWall, let thickest = strokes.thickestWall else {
            warnings.append("No walls found: the drawing has no lines clearly heavier than the rest.")
            return Output(result: RecognitionResult(imageWidth: image.width, imageHeight: image.height,
                                                    lineWidth: strokes.lineWidth, wallThicknesses: [], orientations: [],
                                                    walls: [], gaps: [], openings: [], thresholdMethod: threshold.method, warnings: warnings),
                          stages: stages)
        }

        // 5. Solid-wall evidence: an opening by a disk wider than the thin lines but narrower
        // than the thinnest wall removes every thin line, in any direction.
        progress?(.findingWalls)
        let radius = max(0.5, (strokes.lineWidth + thinnest) / 4)
        let evidence = Morphology.opened(solid, radius: radius)
        keep("wall-evidence", evidence)
        try check()

        // 6. Vectorise.
        let families = OrientationFamilies.estimate(evidence)
        let limits = WallTracker.Limits(minRun: max(1, Int(max(0.6 * thinnest, (strokes.lineWidth + thinnest) / 2).rounded(.down))),
                                        maxRun: Int((1.6 * thickest).rounded(.up)) + 1)
        let pieces = WallTracker.track(evidence, families: families, limits: limits)
        try check()

        // 7. Graph.
        progress?(.connectingWalls)
        let graph = WallGraph.build(pieces, evidence: evidence, parameters: WallGraph.Parameters(
            maxThickness: thickest, maxOpening: 8 * thickest, imageWidth: image.width, imageHeight: image.height, text: text, families: families))
        try check()

        // 8. Doors at the free ends of walls, whose doorways have no wall beyond to bridge to.
        let withDoors = DoorFinder.extend(walls: graph.walls, gaps: graph.gaps, ink: binary, evidence: evidence,
                                          limits: .init(lineWidth: strokes.lineWidth, maxOpening: 8 * thickest))
        try check()

        let walls = withDoors.walls.enumerated().map { index, w in
            RecognitionResult.Wall(id: index, start: w.start, end: w.end, thickness: w.thickness,
                                   confidence: confidence(of: w))
        }
        if walls.isEmpty { warnings.append("No walls found.") }
        let gaps = withDoors.gaps.map { RecognitionResult.Gap(wallID: $0.wall, from: $0.from, to: $0.to) }
        // 9. What fills each gap, from the thin linework (the ink before thin lines were removed).
        let openings = Openings.classify(gaps: withDoors.gaps, walls: withDoors.walls, ink: binary, lineWidth: strokes.lineWidth)
        // 10. Scale, from the dimension labels and their lines (doors as a last resort).
        let doorWidths = openings.filter { $0.kind == .door }.map { $0.to - $0.from }
        let scale = ScaleEstimator.estimate(text: text, ink: binary, lineWidth: strokes.lineWidth, walls: walls, doorWidths: doorWidths)
        if let scale, scale.notToScale {
            warnings.append("The dimensions on this plan disagree with each other, so it may not be drawn to scale. Check the scale with a reference line.")
        }
        return Output(result: RecognitionResult(imageWidth: image.width, imageHeight: image.height,
                                                lineWidth: strokes.lineWidth, wallThicknesses: strokes.wallThicknesses,
                                                orientations: families, walls: walls, gaps: gaps, openings: openings,
                                                thresholdMethod: threshold.method, warnings: warnings, scale: scale),
                      stages: stages)
    }

    /// A fixed, explainable score: long, straight, well-supported walls score highest.
    static func confidence(of w: GraphWall) -> Double {
        let slenderness = min(1, w.length / max(1, 4 * w.thickness))
        let straightness = max(0, 1 - w.residual / max(1, 0.25 * w.thickness))
        return (0.4 + 0.4 * slenderness + 0.2 * straightness).clamped(to: 0...1)
    }
}

extension Double {
    nonisolated func clamped(to range: ClosedRange<Double>) -> Double { Swift.min(range.upperBound, Swift.max(range.lowerBound, self)) }
}
