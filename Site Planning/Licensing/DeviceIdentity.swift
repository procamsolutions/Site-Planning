import Foundation
import CryptoKit
#if os(macOS)
import IOKit
#else
import UIKit
#endif

/// This computer's ID for licensing: a SHA-256 hash of a hardware identifier, so the raw ID
/// never leaves the machine. It stays the same across reinstalls (the Mac's platform UUID), so
/// deleting the app doesn't restart the free trial.
nonisolated enum DeviceIdentity {
    static let current: String = {
        let hash = SHA256.hash(data: Data("auvren-device-v1:\(hardwareID())".utf8))
        return hash.map { String(format: "%02x", $0) }.joined()
    }()

    /// A readable name for the account page ("Cris's MacBook Pro").
    static var name: String {
        #if os(macOS)
        return Host.current().localizedName ?? "Mac"
        #else
        return UIDevice.current.name
        #endif
    }

    private static func hardwareID() -> String {
        #if os(macOS)
        let service = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPlatformExpertDevice"))
        defer { IOObjectRelease(service) }
        if service != 0,
           let uuid = IORegistryEntryCreateCFProperty(service, "IOPlatformUUID" as CFString, kCFAllocatorDefault, 0)?
               .takeRetainedValue() as? String {
            return uuid
        }
        #endif
        // iPad (or a Mac without a platform UUID): a random ID kept in the keychain, which
        // survives reinstalling the app.
        if let saved = Keychain.read("device-id") { return saved }
        let made = UUID().uuidString
        Keychain.write("device-id", made)
        return made
    }
}
