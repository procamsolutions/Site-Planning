import Foundation
import CoreGraphics

nonisolated enum RecorderType: String, Codable, CaseIterable, Sendable {
    case nvr = "NVR"
    case dvr = "DVR"
}

nonisolated enum RackDeviceKind: String, Codable, CaseIterable, Sendable {
    case networkSwitch = "Network Switch"
    case patchPanel = "Patch Panel"
}

/// What one port of a switch or patch panel is connected to.
nonisolated struct RackPort: Codable, Hashable, Sendable {
    /// Patch panel ports: the device plugged in, e.g. "Cam 3 – Loading Bay".
    /// Switch ports: a note for anything that isn't patched, e.g. "Uplink to NVR".
    var connection: String = ""
    /// Patch panel ports: the camera on this port, if it's one of the project's cameras.
    var cameraID: UUID?
    /// Patch panel ports: the office device on this port, if it's one of the project's devices.
    var deviceID: UUID?
    /// Switch ports: the patch panel (in the same rack) this port is patched to.
    var patchPanelID: UUID?
    /// Switch ports: the 1-based port on `patchPanelID`.
    var patchPanelPort: Int?
    /// Patch panel ports: the connected device's IP address.
    var deviceAddress: String = ""
    /// Patch panel ports: the connected device's MAC address.
    var macAddress: String = ""
    /// Patch panel ports: where the device is in the facility, e.g. "Warehouse NE corner".
    var location: String = ""

    var isPatched: Bool { patchPanelID != nil && patchPanelPort != nil }

    var isEmpty: Bool {
        connection.isEmpty && cameraID == nil && deviceID == nil && !isPatched && deviceAddress.isEmpty && macAddress.isEmpty && location.isEmpty
    }
}

extension RackPort {
    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        connection = try c.decode(.connection, default: "")
        cameraID = try c.decodeIfPresent(UUID.self, forKey: .cameraID)
        deviceID = try c.decodeIfPresent(UUID.self, forKey: .deviceID)
        patchPanelID = try c.decodeIfPresent(UUID.self, forKey: .patchPanelID)
        patchPanelPort = try c.decodeIfPresent(Int.self, forKey: .patchPanelPort)
        deviceAddress = try c.decode(.deviceAddress, default: "")
        macAddress = try c.decode(.macAddress, default: "")
        location = try c.decode(.location, default: "")
    }
}

/// A network switch or patch panel in the recorder's rack, documented port by port.
nonisolated struct RackDevice: Identifiable, Codable, Hashable, Sendable {
    static let portCountRange = 1...96

    var id: UUID = UUID()
    var kind: RackDeviceKind
    var name: String
    var model: String = ""
    /// Power over Ethernet (switches only).
    var isPoE: Bool = false
    var ports: [RackPort]

    init(kind: RackDeviceKind, name: String, portCount: Int) {
        self.kind = kind
        self.name = name
        self.isPoE = kind == .networkSwitch
        self.ports = Array(repeating: RackPort(), count: min(max(portCount, Self.portCountRange.lowerBound), Self.portCountRange.upperBound))
    }

    /// Changing the count keeps existing ports' documentation and adds or drops ports at the end.
    var portCount: Int {
        get { ports.count }
        set {
            let count = min(max(newValue, Self.portCountRange.lowerBound), Self.portCountRange.upperBound)
            if count < ports.count {
                ports.removeLast(ports.count - count)
            } else {
                ports += Array(repeating: RackPort(), count: count - ports.count)
            }
        }
    }

    var usedPortCount: Int { ports.count { !$0.isEmpty } }
}

extension [RackDevice] {
    /// The switch port patched to port `number` (1-based) of patch panel `panelID`.
    func switchPort(patchedTo panelID: UUID, port number: Int) -> (device: RackDevice, port: Int)? {
        for device in self where device.kind == .networkSwitch {
            if let index = device.ports.firstIndex(where: { $0.patchPanelID == panelID && $0.patchPanelPort == number }) {
                return (device, index + 1)
            }
        }
        return nil
    }

    /// Patches switch port `switchPort` (1-based) of `switchID` to a patch panel port, first
    /// freeing that panel port from any other switch port.
    mutating func patch(switchID: UUID, switchPort: Int, toPanel panelID: UUID, port panelPort: Int) {
        unpatch(panel: panelID, port: panelPort)
        guard let deviceIndex = firstIndex(where: { $0.id == switchID }),
              self[deviceIndex].ports.indices.contains(switchPort - 1) else { return }
        self[deviceIndex].ports[switchPort - 1].patchPanelID = panelID
        self[deviceIndex].ports[switchPort - 1].patchPanelPort = panelPort
    }

    /// Unpatches whichever switch port feeds port `panelPort` of patch panel `panelID`.
    mutating func unpatch(panel panelID: UUID, port panelPort: Int) {
        for deviceIndex in indices where self[deviceIndex].kind == .networkSwitch {
            for portIndex in self[deviceIndex].ports.indices
            where self[deviceIndex].ports[portIndex].patchPanelID == panelID && self[deviceIndex].ports[portIndex].patchPanelPort == panelPort {
                self[deviceIndex].ports[portIndex].patchPanelID = nil
                self[deviceIndex].ports[portIndex].patchPanelPort = nil
            }
        }
    }

    /// "Patch Panel 1 · 12" for a switch port's patch, or `nil` when unpatched.
    func patchLabel(for port: RackPort) -> String? {
        guard let id = port.patchPanelID, let number = port.patchPanelPort,
              let panel = first(where: { $0.id == id }) else { return nil }
        return "\(panel.name) · \(number)"
    }
}

extension RackDevice {
    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try c.decode(.kind, default: .networkSwitch)
        id = try c.decode(.id, default: UUID())
        name = try c.decode(.name, default: kind.rawValue)
        model = try c.decode(.model, default: "")
        isPoE = try c.decode(.isPoE, default: false)
        ports = try c.decode(.ports, default: [])
    }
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
    /// Network switches and patch panels in this recorder's rack.
    var rackDevices: [RackDevice] = []
    /// Turns the rack clockwise on the plan, in degrees; at 0° its front faces down the plan.
    var rotationDegrees: Double = 0
    /// Rack size in the 3D view.
    var rackWidthMeters: Double = 0.6
    var rackHeightMeters: Double = 1.2
    /// User accounts on the recorder.
    var logins: [DeviceLogin] = []

    static let rackWidthRange: ClosedRange<Double> = 0.3...2.0
    static let rackHeightRange: ClosedRange<Double> = 0.2...2.5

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
            floorID: try c.decodeIfPresent(UUID.self, forKey: .floorID),
            rackDevices: try c.decode(.rackDevices, default: []),
            rotationDegrees: try c.decode(.rotationDegrees, default: 0),
            rackWidthMeters: try c.decode(.rackWidthMeters, default: 0.6),
            rackHeightMeters: try c.decode(.rackHeightMeters, default: 1.2),
            logins: try c.decode(.logins, default: [])
        )
    }
}
