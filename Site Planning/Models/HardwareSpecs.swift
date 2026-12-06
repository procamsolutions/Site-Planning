import Foundation

/// Physical dimensions of an image sensor's active area.
///
/// Optical format names such as 1/2.8" are legacy vidicon-tube designations and do not
/// equal the real diagonal, so each preset stores the actual active-area width and height.
nonisolated struct SensorFormat: Codable, Hashable, Sendable {
    var name: String
    var widthMM: Double
    var heightMM: Double

    var diagonalMM: Double { (widthMM * widthMM + heightMM * heightMM).squareRoot() }

    static let oneThird = SensorFormat(name: "1/3\"", widthMM: 4.8, heightMM: 3.6)
    static let oneOverTwoPointEight = SensorFormat(name: "1/2.8\"", widthMM: 5.6, heightMM: 3.15)
    static let oneOverTwoPointSeven = SensorFormat(name: "1/2.7\"", widthMM: 5.37, heightMM: 4.04)
    static let oneOverTwoPointFive = SensorFormat(name: "1/2.5\"", widthMM: 5.76, heightMM: 4.29)
    static let oneOverOnePointEight = SensorFormat(name: "1/1.8\"", widthMM: 7.18, heightMM: 5.32)

    static let presets: [SensorFormat] = [
        .oneThird, .oneOverTwoPointEight, .oneOverTwoPointSeven, .oneOverTwoPointFive, .oneOverOnePointEight,
    ]

    static func custom(widthMM: Double, heightMM: Double) -> SensorFormat {
        SensorFormat(name: "Custom", widthMM: widthMM, heightMM: heightMM)
    }
}

/// Output resolution of a camera stream.
nonisolated struct CameraResolution: Codable, Hashable, Sendable {
    var name: String
    var horizontalPixels: Int
    var verticalPixels: Int

    var megapixels: Double { Double(horizontalPixels * verticalPixels) / 1_000_000 }

    static let p1080 = CameraResolution(name: "1080p (2MP)", horizontalPixels: 1920, verticalPixels: 1080)
    static let mp4 = CameraResolution(name: "4MP", horizontalPixels: 2560, verticalPixels: 1440)
    static let mp5 = CameraResolution(name: "5MP", horizontalPixels: 2592, verticalPixels: 1944)
    static let uhd4K = CameraResolution(name: "4K (8MP)", horizontalPixels: 3840, verticalPixels: 2160)

    static let presets: [CameraResolution] = [.p1080, .mp4, .mp5, .uhd4K]
}

/// Focal-length range of a varifocal (zoom) lens, in millimeters.
nonisolated struct LensRange: Codable, Hashable, Sendable {
    var minMM: Double
    var maxMM: Double

    func clamped(_ focal: Double) -> Double { min(max(focal, minMM), maxMM) }
    var label: String { "\(minMM.formatted())–\(maxMM.formatted()) mm" }
}

extension KeyedDecodingContainer {
    /// Decodes `key` if present, otherwise returns `defaultValue`. Used so older project files
    /// keep opening as new fields are added.
    nonisolated func decode<T: Decodable>(_ key: Key, default defaultValue: @autoclosure () -> T) throws -> T {
        try decodeIfPresent(T.self, forKey: key) ?? defaultValue()
    }
}

/// Common fixed-lens focal lengths in millimeters. Any positive value is allowed on a camera.
nonisolated enum FocalLengthPresets {
    static let millimeters: [Double] = [2.8, 4.0, 6.0, 8.0, 12.0]
}

/// Lightweight validation helpers for network metadata entered by the user.
nonisolated enum NetworkAddressValidator {
    /// Returns `true` for dotted-quad IPv4 addresses like `192.168.1.64`.
    /// Rejects leading zeros (e.g. `192.168.01.1`) because they are ambiguous (octal) in many tools.
    static func isValidIPv4(_ string: String) -> Bool {
        let octets = string.split(separator: ".", omittingEmptySubsequences: false)
        guard octets.count == 4 else { return false }
        return octets.allSatisfy { octet in
            guard (1...3).contains(octet.count),
                  octet.allSatisfy({ $0.isASCII && $0.isNumber }),
                  !(octet.count > 1 && octet.first == "0"),
                  let value = Int(octet) else { return false }
            return value <= 255
        }
    }
}
