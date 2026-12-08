import Foundation
import CoreGraphics

nonisolated enum RecorderType: String, Codable, CaseIterable, Sendable {
    case nvr = "NVR"
    case dvr = "DVR"
}

/// A network (NVR) or digital (DVR) video recorder.
nonisolated struct RecorderNode: Identifiable, Codable, Hashable, Sendable {
    var id: UUID = UUID()
    var name: String
    var recorderType: RecorderType = .nvr
    var position: CGPoint
    var ipAddress: String = ""
    var serialNumber: String = ""
    var modelNumber: String = ""
    var totalChannels: Int = 8
    var storageCapacityTB: Double = 4
    /// Floor this belongs to; `nil` only in files from before floors existed.
    var floorID: UUID?

    static let channelPresets = [4, 8, 16, 32, 64, 128]

    var isIPAddressValid: Bool { NetworkAddressValidator.isValidIPv4(ipAddress) }

    // A value-type recorder has no back-reference to the project, so linked-camera
    // counts are derived from the camera collection that owns the assignments.

    func activeCameraCount(in cameras: [CameraNode]) -> Int {
        cameras.count { $0.assignedRecorderID == id }
    }

    /// `true` when more cameras are assigned than the recorder has channels.
    func isOverCapacity(in cameras: [CameraNode]) -> Bool {
        activeCameraCount(in: cameras) > totalChannels
    }
}

extension RecorderNode {
    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            id: try c.decode(.id, default: UUID()),
            name: try c.decode(.name, default: "Recorder"),
            recorderType: try c.decode(.recorderType, default: .nvr),
            position: try c.decode(.position, default: .zero),
            ipAddress: try c.decode(.ipAddress, default: ""),
            serialNumber: try c.decode(.serialNumber, default: ""),
            modelNumber: try c.decode(.modelNumber, default: ""),
            totalChannels: try c.decode(.totalChannels, default: 8),
            storageCapacityTB: try c.decode(.storageCapacityTB, default: 4),
            floorID: try c.decodeIfPresent(UUID.self, forKey: .floorID)
        )
    }
}
