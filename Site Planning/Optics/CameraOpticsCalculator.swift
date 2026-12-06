import Foundation

/// Angular field of view in degrees.
nonisolated struct FieldOfView: Hashable, Sendable {
    var horizontalDegrees: Double
    var verticalDegrees: Double
    var diagonalDegrees: Double
}

/// DORI levels with minimum pixel-density thresholds from IEC EN 62676-4.
nonisolated enum DORILevel: String, CaseIterable, Sendable {
    case detection = "Detection"
    case observation = "Observation"
    case recognition = "Recognition"
    case identification = "Identification"

    /// Minimum pixels per meter on target.
    var pixelsPerMeter: Double {
        switch self {
        case .detection: 25
        case .observation: 62.5
        case .recognition: 125
        case .identification: 250
        }
    }

    /// Minimum pixels per foot on target.
    var pixelsPerFoot: Double { CameraOpticsCalculator.ppfFromPPM(pixelsPerMeter) }
}

/// Maximum distance (meters) at which each DORI level is still achieved.
nonisolated struct DORIDistances: Hashable, Sendable {
    var detection: Double
    var observation: Double
    var recognition: Double
    var identification: Double

    func distance(for level: DORILevel) -> Double {
        switch level {
        case .detection: detection
        case .observation: observation
        case .recognition: recognition
        case .identification: identification
        }
    }
}

/// Pure functions for rectilinear (pinhole) camera geometry.
///
/// Assumes the full sensor area maps to the full output resolution and ignores lens distortion,
/// which is a reasonable approximation for fixed rectilinear CCTV lenses.
nonisolated enum CameraOpticsCalculator {
    static let feetPerMeter = 3.280_84

    // MARK: Field of view

    /// Angle of view in radians for one sensor dimension: `2 · atan(d / 2f)`.
    static func angleOfViewRadians(sensorDimensionMM: Double, focalLengthMM: Double) -> Double {
        guard sensorDimensionMM > 0, focalLengthMM > 0 else { return 0 }
        return 2 * atan(sensorDimensionMM / (2 * focalLengthMM))
    }

    static func angleOfViewDegrees(sensorDimensionMM: Double, focalLengthMM: Double) -> Double {
        angleOfViewRadians(sensorDimensionMM: sensorDimensionMM, focalLengthMM: focalLengthMM) * 180 / .pi
    }

    static func horizontalFOVDegrees(sensorWidthMM: Double, focalLengthMM: Double) -> Double {
        angleOfViewDegrees(sensorDimensionMM: sensorWidthMM, focalLengthMM: focalLengthMM)
    }

    static func verticalFOVDegrees(sensorHeightMM: Double, focalLengthMM: Double) -> Double {
        angleOfViewDegrees(sensorDimensionMM: sensorHeightMM, focalLengthMM: focalLengthMM)
    }

    static func diagonalFOVDegrees(sensorWidthMM: Double, sensorHeightMM: Double, focalLengthMM: Double) -> Double {
        let diagonal = (sensorWidthMM * sensorWidthMM + sensorHeightMM * sensorHeightMM).squareRoot()
        return angleOfViewDegrees(sensorDimensionMM: diagonal, focalLengthMM: focalLengthMM)
    }

    static func fieldOfView(sensor: SensorFormat, focalLengthMM: Double) -> FieldOfView {
        FieldOfView(
            horizontalDegrees: horizontalFOVDegrees(sensorWidthMM: sensor.widthMM, focalLengthMM: focalLengthMM),
            verticalDegrees: verticalFOVDegrees(sensorHeightMM: sensor.heightMM, focalLengthMM: focalLengthMM),
            diagonalDegrees: diagonalFOVDegrees(
                sensorWidthMM: sensor.widthMM, sensorHeightMM: sensor.heightMM, focalLengthMM: focalLengthMM
            )
        )
    }

    // MARK: Pixel density

    /// Width of the scene (meters) covered horizontally at `distanceMeters`: `d · sensorWidth / f`.
    static func sceneWidthMeters(atDistance distanceMeters: Double, sensorWidthMM: Double, focalLengthMM: Double) -> Double {
        guard focalLengthMM > 0 else { return 0 }
        return distanceMeters * sensorWidthMM / focalLengthMM
    }

    /// Horizontal pixels per meter on a target at `distanceMeters`.
    static func pixelsPerMeter(
        atDistance distanceMeters: Double,
        horizontalPixels: Int,
        sensorWidthMM: Double,
        focalLengthMM: Double
    ) -> Double {
        let width = sceneWidthMeters(atDistance: distanceMeters, sensorWidthMM: sensorWidthMM, focalLengthMM: focalLengthMM)
        guard width > 0 else { return .infinity }
        return Double(horizontalPixels) / width
    }

    /// Distance (meters) at which pixel density falls to `requiredPPM`: `Hpx · f / (sensorWidth · PPM)`.
    static func maxDistanceMeters(
        forPixelsPerMeter requiredPPM: Double,
        horizontalPixels: Int,
        sensorWidthMM: Double,
        focalLengthMM: Double
    ) -> Double {
        guard requiredPPM > 0, sensorWidthMM > 0, focalLengthMM > 0 else { return 0 }
        return Double(horizontalPixels) * focalLengthMM / (sensorWidthMM * requiredPPM)
    }

    static func ppfFromPPM(_ ppm: Double) -> Double { ppm / feetPerMeter }
    static func ppmFromPPF(_ ppf: Double) -> Double { ppf * feetPerMeter }

    // MARK: DORI

    static func doriDistances(sensor: SensorFormat, focalLengthMM: Double, resolution: CameraResolution) -> DORIDistances {
        func distance(_ level: DORILevel) -> Double {
            maxDistanceMeters(
                forPixelsPerMeter: level.pixelsPerMeter,
                horizontalPixels: resolution.horizontalPixels,
                sensorWidthMM: sensor.widthMM,
                focalLengthMM: focalLengthMM
            )
        }
        return DORIDistances(
            detection: distance(.detection),
            observation: distance(.observation),
            recognition: distance(.recognition),
            identification: distance(.identification)
        )
    }
}
