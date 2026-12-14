import Foundation
import CoreGraphics

/// What an office device is. Raw values are saved in project files, so never change them.
nonisolated enum OfficeDeviceKind: String, Codable, CaseIterable, Sendable {
    // Core office
    case printer
    case ipPhone
    case workstation
    case accessPoint
    // Network
    case networkSwitch
    case router
    case modem
    // Security & AV
    case accessControl
    case intercom
    case display
    case speaker
    // Misc
    case server
    case ups
    case kiosk
    case posTerminal
    /// Anything else; `OfficeDevice.customKindName` names it.
    case other

    var title: String {
        switch self {
        case .printer: "Printer"
        case .ipPhone: "IP Phone"
        case .workstation: "Workstation / PC"
        case .accessPoint: "Wireless Access Point"
        case .networkSwitch: "Network Switch"
        case .router: "Router / Firewall"
        case .modem: "Modem"
        case .accessControl: "Access Control Reader"
        case .intercom: "Intercom"
        case .display: "TV / Display"
        case .speaker: "Speaker"
        case .server: "Server"
        case .ups: "UPS"
        case .kiosk: "Smart TV / Kiosk"
        case .posTerminal: "POS Terminal"
        case .other: "Other"
        }
    }

    /// SF Symbol for markers, lists and pickers (all available on macOS 14 / iOS 17).
    var systemImage: String {
        switch self {
        case .printer: "printer.fill"
        case .ipPhone: "phone.fill"
        case .workstation: "desktopcomputer"
        case .accessPoint: "wifi"
        case .networkSwitch: "point.3.connected.trianglepath.dotted"
        case .router: "firewall"
        case .modem: "antenna.radiowaves.left.and.right"
        case .accessControl: "person.badge.key.fill"
        case .intercom: "bell.and.waves.left.and.right.fill"
        case .display: "tv"
        case .speaker: "hifispeaker.fill"
        case .server: "xserve"
        case .ups: "battery.100.bolt"
        case .kiosk: "rectangle.and.hand.point.up.left.fill"
        case .posTerminal: "creditcard.fill"
        case .other: "shippingbox.fill"
        }
    }

    /// Typical install height, used for new devices and the cable's vertical rise.
    var defaultMountingHeightMeters: Double {
        switch self {
        case .accessPoint, .speaker: 2.7
        case .display, .kiosk: 1.8
        case .accessControl, .intercom: 1.2
        case .printer, .ipPhone, .workstation, .posTerminal: 0.75
        case .networkSwitch, .router, .modem, .server: 1.0
        case .ups: 0.3
        case .other: 1.0
        }
    }

    /// Default name prefix for new devices, e.g. "Printer 2".
    var shortName: String {
        switch self {
        case .workstation: "Workstation"
        case .accessPoint: "Access Point"
        case .router: "Router"
        case .accessControl: "Door Reader"
        case .display: "Display"
        case .kiosk: "Kiosk"
        case .other: "Device"
        default: title
        }
    }

    /// Groups for the picker, in the order they're listed.
    static let groups: [(title: String, kinds: [OfficeDeviceKind])] = [
        ("Office", [.printer, .ipPhone, .workstation, .accessPoint]),
        ("Network", [.networkSwitch, .router, .modem]),
        ("Security & AV", [.accessControl, .intercom, .display, .speaker]),
        ("Other", [.server, .ups, .kiosk, .posTerminal, .other]),
    ]
}

/// A printer, IP phone, access point or other networked device placed in the project.
/// Like a camera, it can be wired to a recorder's rack with Route Cable.
nonisolated struct OfficeDevice: Identifiable, Codable, Hashable, Sendable {
    var id: UUID = UUID()
    var name: String
    var kind: OfficeDeviceKind = .printer
    /// Names the device when `kind` is `.other`, e.g. "Time Clock".
    var customKindName: String = ""
    /// Where it is, e.g. "Front Desk".
    var locationLabel: String = ""
    var position: CGPoint
    var mountingHeightMeters: Double = OfficeDeviceKind.printer.defaultMountingHeightMeters

    // MARK: Network & hardware metadata
    var ipAddress: String = ""
    var macAddress: String = ""
    var serialNumber: String = ""
    var modelNumber: String = ""
    /// Wall jack or drop label, e.g. "D-104".
    var jackLabel: String = ""
    var notes: String = ""

    /// Floor this belongs to; `nil` only in files from before floors existed.
    var floorID: UUID?
    /// User accounts on the device.
    var logins: [DeviceLogin] = []

    init(name: String, kind: OfficeDeviceKind = .printer, position: CGPoint) {
        self.name = name
        self.kind = kind
        self.position = position
        self.mountingHeightMeters = kind.defaultMountingHeightMeters
    }

    /// The kind's name, or the custom name for "Other".
    var kindTitle: String {
        kind == .other && !customKindName.isEmpty ? customKindName : kind.title
    }

    var isIPAddressValid: Bool { NetworkAddressValidator.isValidIPv4(ipAddress) }
}

extension OfficeDevice {
    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(.kind, default: OfficeDeviceKind.other)
        self.init(name: try c.decode(.name, default: kind.shortName), kind: kind, position: try c.decode(.position, default: .zero))
        id = try c.decode(.id, default: UUID())
        customKindName = try c.decode(.customKindName, default: "")
        locationLabel = try c.decode(.locationLabel, default: "")
        mountingHeightMeters = try c.decode(.mountingHeightMeters, default: kind.defaultMountingHeightMeters)
        ipAddress = try c.decode(.ipAddress, default: "")
        macAddress = try c.decode(.macAddress, default: "")
        serialNumber = try c.decode(.serialNumber, default: "")
        modelNumber = try c.decode(.modelNumber, default: "")
        jackLabel = try c.decode(.jackLabel, default: "")
        notes = try c.decode(.notes, default: "")
        floorID = try c.decodeIfPresent(UUID.self, forKey: .floorID)
        logins = try c.decode(.logins, default: [])
    }
}
