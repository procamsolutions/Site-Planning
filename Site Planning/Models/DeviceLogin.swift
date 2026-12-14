import Foundation

/// A user account on a camera or recorder, noted for handover and service visits.
nonisolated struct DeviceLogin: Identifiable, Codable, Hashable, Sendable {
    static let countRange = 0...50

    var id: UUID = UUID()
    /// What the account is for, e.g. "Admin", "Owner", "Installer".
    var role: String = ""
    var username: String = ""
    var password: String = ""

    var isEmpty: Bool { role.isEmpty && username.isEmpty && password.isEmpty }
}

extension DeviceLogin {
    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(.id, default: UUID())
        role = try c.decode(.role, default: "")
        username = try c.decode(.username, default: "")
        password = try c.decode(.password, default: "")
    }
}

extension [DeviceLogin] {
    /// The number of logins. Setting it keeps existing logins and adds or drops ones at the end.
    var loginCount: Int {
        get { count }
        set {
            let target = Swift.min(Swift.max(newValue, DeviceLogin.countRange.lowerBound), DeviceLogin.countRange.upperBound)
            if target < count {
                removeLast(count - target)
            } else {
                for _ in count..<target { append(DeviceLogin()) }
            }
        }
    }
}
