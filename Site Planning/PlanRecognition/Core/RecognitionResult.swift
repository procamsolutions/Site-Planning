import Foundation

/// What the recognizer found on one floor-plan image, in raster pixels of the analysed image.
/// Codable so the evaluation tool can store results and the Windows port can compare against them.
nonisolated struct RecognitionResult: Codable, Hashable, Sendable {
    nonisolated struct Wall: Codable, Hashable, Sendable, Identifiable {
        /// Stable within one result: walls are numbered in a fixed geometric order.
        var id: Int
        var start: PixelPoint
        var end: PixelPoint
        var thickness: Double
        /// 0…1, how sure the recognizer is that this is a real wall.
        var confidence: Double

        var length: Double { start.distance(to: end) }
    }

    /// An empty stretch of one wall between two wall pieces, wide enough to be a door or window.
    nonisolated struct Gap: Codable, Hashable, Sendable {
        var wallID: Int
        var from: Double
        var to: Double
    }

    nonisolated enum OpeningKind: String, Codable, Hashable, Sendable { case door, doubleDoor, window, opening }

    /// What fills a gap in a wall. Positions are pixels along the wall from its start.
    nonisolated struct Opening: Codable, Hashable, Sendable {
        var wallID: Int
        var kind: OpeningKind
        var from: Double
        var to: Double
        /// Same conventions as `Door`: hinge on the jamb nearer the wall's start; swings to the
        /// left of start → end.
        var hingeAtStart: Bool
        var opensLeft: Bool
        var confidence: Double
    }

    var imageWidth: Int
    var imageHeight: Int
    /// The drawing's thin-line width and wall-thickness classes, in pixels.
    var lineWidth: Double
    var wallThicknesses: [Double]
    /// Wall directions found, in degrees.
    var orientations: [Double]
    var walls: [Wall]
    var gaps: [Gap]
    var openings: [Opening]
    /// How the image was split into ink and paper ("otsu" or "sauvola").
    var thresholdMethod: String
    /// Human-readable problems worth showing, e.g. "No walls found".
    var warnings: [String]
    /// The scale read from the plan's dimensions (or guessed from its doors), if any.
    var scale: ScaleEstimate? = nil
}

nonisolated enum RecognitionStage: String, Sendable, CaseIterable {
    case readingInk = "Reading the drawing…"
    case findingWalls = "Finding walls…"
    case connectingWalls = "Connecting walls…"
}

nonisolated enum RecognitionError: Error, Equatable {
    case cancelled
    case emptyImage
}
