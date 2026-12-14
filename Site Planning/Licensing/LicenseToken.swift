import Foundation
import CryptoKit

/// A token from the licensing server: `<base64url payload>.<base64url Ed25519 signature>`.
nonisolated struct LicenseToken: Equatable, Sendable {
    struct Payload: Codable, Equatable, Sendable {
        var v: Int
        /// "trial", "monthly" or "yearly".
        var plan: String
        /// The device it was issued to (`DeviceIdentity.current`).
        var dev: String
        var lic: String?
        /// Issued and expiry times, Unix seconds (server clock).
        var iat: Double
        var exp: Double
    }

    let raw: String
    let payload: Payload

    var expiresAt: Date { Date(timeIntervalSince1970: payload.exp) }
    var issuedAt: Date { Date(timeIntervalSince1970: payload.iat) }
    var isTrial: Bool { payload.plan == "trial" }

    /// Parses `raw` and checks its signature with `publicKey`. Returns nil for anything not
    /// signed by the server: an edited expiry, a different plan, a made-up token.
    init?(_ raw: String, publicKey: Curve25519.Signing.PublicKey) {
        let parts = raw.split(separator: ".", omittingEmptySubsequences: false)
        guard raw.count <= 2000, parts.count == 2,
              let body = parts[0].data(using: .ascii),
              let signature = Data(base64URL: String(parts[1])),
              publicKey.isValidSignature(signature, for: body),
              let json = Data(base64URL: String(parts[0])),
              let payload = try? JSONDecoder().decode(Payload.self, from: json),
              payload.v == 1, ["trial", "monthly", "yearly"].contains(payload.plan)
        else { return nil }
        self.raw = raw
        self.payload = payload
    }

    /// The configured server key, or nil if this build has none (release before setup).
    static var serverKey: Curve25519.Signing.PublicKey? {
        Data(base64Encoded: LicenseConfig.publicKeyBase64).flatMap { try? Curve25519.Signing.PublicKey(rawRepresentation: $0) }
    }

    /// Whether this token lets the app run here, now: our device, not expired, and the clock
    /// not set back before a time we've already seen.
    func permits(device: String, now: Date, latestSeen: Date) -> Bool {
        payload.dev == device && now < expiresAt && now.addingTimeInterval(LicenseConfig.clockTolerance) >= latestSeen
    }
}

extension Data {
    nonisolated init?(base64URL: String) {
        var text = base64URL.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        text += String(repeating: "=", count: (4 - text.count % 4) % 4)
        self.init(base64Encoded: text)
    }
}
