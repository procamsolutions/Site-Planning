import Foundation

/// Where the licensing server is and the key its tokens are signed with.
///
/// The public key is safe to ship: it can only *check* signatures. The matching private key is
/// only on the server, so nobody can make a token this app accepts. Debug builds talk to the
/// local development server and trust its key; release builds trust only the production key.
nonisolated enum LicenseConfig {
    #if DEBUG
    static let serverURL = URL(string: ProcessInfo.processInfo.environment["AUVREN_SERVER"] ?? "http://localhost:5180")!
    /// The development server's key (`npm run keys:generate` in website/).
    static let publicKeyBase64 = "uegmLi58RTbVScZT3oZpxx4DWRQEdmAAjMtBJS1LWU4="
    #else
    static let serverURL = URL(string: "https://auvren.com")!
    /// The production server's key. Set before release (see the setup guide); while it's empty
    /// release builds can't be activated (they fail closed).
    static let publicKeyBase64 = ""
    #endif

    /// The website pages the app links to.
    static var accountPage: URL { serverURL.appending(path: "account.html") }
    static var purchasePage: URL { serverURL.appending(path: "purchase.html") }

    /// How long the app tolerates the clock being set back before treating it as tampering.
    static let clockTolerance: TimeInterval = 24 * 3600
    /// How often a running app re-checks its license with the server.
    static let refreshInterval: TimeInterval = 6 * 3600
    /// How long before a license stops working the window starts warning.
    static let warningInterval: TimeInterval = 3 * 24 * 3600
}
