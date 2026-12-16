import Foundation
import CoreGraphics

/// Turns a recognition result into ordinary model walls and doors, the same objects the drawing
/// tools make, so they can be selected, moved, edited and deleted like any other. Only walls and
/// doors are built: a window's wall simply carries on through it. Pure, so it can be tested.
nonisolated enum PlanBuild {
    struct Options: Sendable {
        /// Raster pixels per floor-plan pixel (from `PlanRasterizer`).
        var rasterScale: Double
        var pixelsPerMeter: Double
        var floorID: UUID?
        var wallHeightMeters: Double
        var minimumConfidence: Double = 0.5
    }

    static func walls(from result: RecognitionResult, options o: Options) -> [WallSegment] {
        build(result, options: o).walls
    }

    static func build(_ result: RecognitionResult, options o: Options) -> (walls: [WallSegment], doors: [Door]) {
        let toMeters = 1 / (o.rasterScale * o.pixelsPerMeter)
        var walls: [WallSegment] = []
        var ids: [Int: UUID] = [:]
        for w in result.walls where w.confidence >= o.minimumConfidence {
            let wall = WallSegment(start: CGPoint(x: w.start.x * toMeters, y: w.start.y * toMeters),
                                   end: CGPoint(x: w.end.x * toMeters, y: w.end.y * toMeters),
                                   kind: .fullWall, heightMeters: o.wallHeightMeters,
                                   thicknessMeters: min(0.6, max(0.05, w.thickness * toMeters)),
                                   floorID: o.floorID)
            ids[w.id] = wall.id
            walls.append(wall)
        }
        let doors: [Door] = result.openings.compactMap { opening in
            guard let wallID = ids[opening.wallID] else { return nil }
            let kind: DoorKind
            switch opening.kind {
            case .door: kind = .single
            case .doubleDoor: kind = .double
            case .opening: kind = .opening
            case .window: return nil
            }
            let width = (opening.to - opening.from) * toMeters
            return Door(wallID: wallID, kind: kind, widthMeters: width,
                        centerOffsetMeters: (opening.from + opening.to) / 2 * toMeters,
                        hingeAtStart: opening.hingeAtStart, opensLeft: opening.opensLeft)
        }
        return (walls, doors)
    }

    /// What scale a build uses, and a sentence saying why.
    struct ScaleChoice: Equatable, Sendable {
        /// Floor-plan pixels per metre to switch the project to, or nil to keep its scale.
        var apply: Double?
        var note: String
    }

    /// Uses the plan's own dimensions when they agree and nobody has calibrated the plan yet;
    /// otherwise keeps the user's scale and says what the dimensions suggest.
    static func scaleChoice(_ estimate: ScaleEstimate?, rasterScale: Double, current: Double,
                            calibrated: Bool) -> ScaleChoice {
        func px(_ v: Double) -> String { String(format: "%.1f", v) }
        guard let estimate else {
            return ScaleChoice(apply: nil, note: "No dimensions could be measured on this plan, so sizes use the current scale (1 m = \(px(current)) px). Use Draw Reference Line to set it.")
        }
        let detected = estimate.pixelsPerMeter / rasterScale
        if estimate.notToScale {
            return ScaleChoice(apply: nil, note: "This plan's dimensions disagree with each other, so it may not be drawn to scale. Sizes use the current scale (1 m = \(px(current)) px); check it with Draw Reference Line.")
        }
        guard estimate.confidence != .low else {
            let basis = estimate.source == .doorWidths ? "the width of its doors" : "a single dimension"
            return ScaleChoice(apply: nil, note: "The scale couldn't be confirmed: from \(basis) it looks like about 1 m = \(px(detected)) px. Sizes use the current scale (1 m = \(px(current)) px); set it with Draw Reference Line.")
        }
        let evidence = "\(estimate.agreeing) of \(estimate.measured) dimensions agree, in \(estimate.unit)"
        if !calibrated {
            return ScaleChoice(apply: detected, note: "Scale set from the plan's dimensions: 1 m = \(px(detected)) px (\(evidence)).")
        }
        if abs(detected / current - 1) <= 0.03 {
            return ScaleChoice(apply: nil, note: "The plan's dimensions confirm your scale (1 m = \(px(current)) px; \(evidence)).")
        }
        return ScaleChoice(apply: nil, note: "Your scale (1 m = \(px(current)) px) was kept. The plan's dimensions suggest 1 m = \(px(detected)) px (\(evidence)); use Draw Reference Line if yours is off.")
    }
}
