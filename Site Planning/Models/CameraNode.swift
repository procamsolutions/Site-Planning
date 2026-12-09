import Foundation
import CoreGraphics

/// Housing shape, used for the 3D model.
nonisolated enum CameraBodyStyle: String, Codable, CaseIterable, Sendable {
    case dome = "Dome"
    case turret = "Turret"
    case bullet = "Bullet"
}

/// How the camera is mounted, which decides its support in the 3D model.
nonisolated enum CameraMount: String, Codable, CaseIterable, Sendable {
    case wall = "Wall"
    case ceiling = "Ceiling"
    case pole = "Pole"
}

/// A security camera placed in the project.
///
/// Coordinate conventions (shared by all spatial models):
/// - `position` is in meters on the 2D canvas plane.
/// - `panDegrees` is 0° along +x, increasing toward +y.
/// - `tiltDegrees` is the downward pitch below horizontal (positive = looking down).
nonisolated struct CameraNode: Identifiable, Codable, Hashable, Sendable {
    // MARK: Spatial & optical
    var id: UUID = UUID()
    var name: String
    var coverageAreaLabel: String = ""
    var position: CGPoint
    var mountingHeightMeters: Double = 3.0
    var panDegrees: Double = 0
    var tiltDegrees: Double = 15
    var focalLengthMM: Double = 2.8
    var sensorFormat: SensorFormat = .oneOverTwoPointEight
    var resolution: CameraResolution = .p1080
    var maxIRRangeMeters: Double = 30
    var bodyStyle: CameraBodyStyle = .bullet
    var mount: CameraMount = .pole
    /// Housing color in the 3D model; `nil` uses the standard light gray.
    var color: PlanColor?

    // MARK: Network & hardware metadata
    var ipAddress: String = ""
    var macAddress: String = ""
    var serialNumber: String = ""
    var modelNumber: String = ""
    var assignedRecorderID: UUID?
    var channelNumber: Int?

    /// Zoom range for varifocal lenses; `nil` for fixed lenses.
    var lensRangeMM: LensRange?
    /// Floor this belongs to; `nil` only in files from before floors existed.
    var floorID: UUID?
    /// User accounts on the camera.
    var logins: [DeviceLogin] = []

    /// `true` when `ipAddress` is a well-formed IPv4 address. Empty means "not yet assigned".
    var isIPAddressValid: Bool { NetworkAddressValidator.isValidIPv4(ipAddress) }

    var fieldOfView: FieldOfView {
        CameraOpticsCalculator.fieldOfView(sensor: sensorFormat, focalLengthMM: focalLengthMM)
    }

    var doriDistances: DORIDistances {
        CameraOpticsCalculator.doriDistances(sensor: sensorFormat, focalLengthMM: focalLengthMM, resolution: resolution)
    }
}

extension CameraNode {
    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let defaults = CameraNode(name: "", position: .zero)
        self.init(
            id: try c.decode(.id, default: UUID()),
            name: try c.decode(.name, default: "Camera"),
            coverageAreaLabel: try c.decode(.coverageAreaLabel, default: defaults.coverageAreaLabel),
            position: try c.decode(.position, default: .zero),
            mountingHeightMeters: try c.decode(.mountingHeightMeters, default: defaults.mountingHeightMeters),
            panDegrees: try c.decode(.panDegrees, default: defaults.panDegrees),
            tiltDegrees: try c.decode(.tiltDegrees, default: defaults.tiltDegrees),
            focalLengthMM: try c.decode(.focalLengthMM, default: defaults.focalLengthMM),
            sensorFormat: try c.decode(.sensorFormat, default: defaults.sensorFormat),
            resolution: try c.decode(.resolution, default: defaults.resolution),
            maxIRRangeMeters: try c.decode(.maxIRRangeMeters, default: defaults.maxIRRangeMeters),
            bodyStyle: try c.decode(.bodyStyle, default: defaults.bodyStyle),
            mount: try c.decode(.mount, default: defaults.mount),
            color: try c.decodeIfPresent(PlanColor.self, forKey: .color),
            ipAddress: try c.decode(.ipAddress, default: ""),
            macAddress: try c.decode(.macAddress, default: ""),
            serialNumber: try c.decode(.serialNumber, default: ""),
            modelNumber: try c.decode(.modelNumber, default: ""),
            assignedRecorderID: try c.decodeIfPresent(UUID.self, forKey: .assignedRecorderID),
            channelNumber: try c.decodeIfPresent(Int.self, forKey: .channelNumber),
            lensRangeMM: try c.decodeIfPresent(LensRange.self, forKey: .lensRangeMM),
            floorID: try c.decodeIfPresent(UUID.self, forKey: .floorID),
            logins: try c.decode(.logins, default: [])
        )
    }
}
