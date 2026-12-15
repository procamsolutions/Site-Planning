import Foundation
import Observation

/// Decides whether the app may be used, and walks the person through signing in, verifying
/// their email, and starting the free week or entering a license key.
///
/// The app is unlocked only by a token the server signed for this computer, checked here with
/// the server's public key. Tokens last at most two weeks and are refreshed in the background;
/// without the server's private key nobody can make or extend one.
@Observable
final class LicenseManager {
    static let shared = LicenseManager()

    enum Phase: Equatable {
        case signedOut
        /// Signed in; the email still needs its code.
        case verifying(LicenseAccount)
        /// Signed in, but no trial or key is running here. `reason` says why (trial over, key
        /// belongs to another email…).
        case needsLicense(LicenseAccount, reason: String?)
        /// Licensed on this computer before, but not now: projects open, show and export, but
        /// can't be changed. People are never locked out of their own projects.
        case readOnly(LicenseAccount, reason: String)
        case licensed(LicenseAccount, LicenseToken)
    }

    private(set) var phase: Phase = .signedOut
    /// Set while a request is running, for spinners and disabled buttons.
    private(set) var isWorking = false
    var lastError: String?

    var account: LicenseAccount? {
        switch phase {
        case .signedOut: nil
        case .verifying(let a), .needsLicense(let a, _), .readOnly(let a, _), .licensed(let a, _): a
        }
    }

    var isUnlocked: Bool { if case .licensed = phase { true } else { false } }
    var isReadOnly: Bool { if case .readOnly = phase { true } else { false } }
    /// The last check couldn't reach the server.
    private(set) var isOffline = false

    /// Three days or less until the license stops working, so the window warns.
    var endsSoon: Bool {
        guard case .licensed(_, let token) = phase else { return false }
        return token.expiresAt.timeIntervalSinceNow <= LicenseConfig.warningInterval
    }
    /// The license key in use on this computer, if any (the free week has none).
    var licenseKey: String? { Keychain.read(Keys.licenseKey) }

    private let service: LicenseService
    private let publicKey = LicenseToken.serverKey
    private var refreshTask: Task<Void, Never>?

    private enum Keys {
        static let session = "session", account = "account", licenseKey = "license-key", token = "token", latestSeen = "latest-seen"
        /// Set once a trial or key has worked here: losing it then means read-only, not locked out.
        static let everLicensed = "ever-licensed"
    }

    /// What follows when the license stops working: read-only if it ever worked here, otherwise
    /// the choice of free week or key.
    private func lapsed(_ account: LicenseAccount, reason: String?) -> Phase {
        guard Keychain.read(Keys.everLicensed) != nil else { return .needsLicense(account, reason: reason) }
        return .readOnly(account, reason: reason ?? (isOffline
            ? "Auvren couldn’t check your license for two weeks. Connect to the internet and choose Try Again."
            : "Your license needs to be renewed."))
    }

    init(service: LicenseService = LicenseService()) {
        self.service = service
        restore()
    }

    // MARK: State

    private var sessionToken: String? { Keychain.read(Keys.session) }

    private var latestSeen: Date {
        Date(timeIntervalSince1970: Double(Keychain.read(Keys.latestSeen) ?? "") ?? 0)
    }

    private func noteTime(_ date: Date) {
        if date > latestSeen { Keychain.write(Keys.latestSeen, String(date.timeIntervalSince1970)) }
    }

    /// The stored token, if it's genuine and still lets this computer run.
    private func validStoredToken() -> LicenseToken? {
        guard let publicKey, let raw = Keychain.read(Keys.token), let token = LicenseToken(raw, publicKey: publicKey) else { return nil }
        return token.permits(device: DeviceIdentity.current, now: .now, latestSeen: latestSeen) ? token : nil
    }

    /// Rebuilds the state from the keychain at launch, offline.
    private func restore() {
        guard sessionToken != nil,
              let data = Keychain.read(Keys.account)?.data(using: .utf8),
              let account = try? JSONDecoder().decode(LicenseAccount.self, from: data) else {
            phase = .signedOut
            return
        }
        if !account.verified {
            phase = .verifying(account)
        } else if let token = validStoredToken() {
            noteTime(.now)
            phase = .licensed(account, token)
        } else {
            phase = lapsed(account, reason: clockReason())
        }
    }

    private func clockReason() -> String? {
        Date.now.addingTimeInterval(LicenseConfig.clockTolerance) < latestSeen
            ? "Your computer’s date and time look wrong. Set them correctly, then try again." : nil
    }

    private func save(_ account: LicenseAccount) {
        Keychain.write(Keys.account, (try? JSONEncoder().encode(account)).flatMap { String(data: $0, encoding: .utf8) })
    }

    private func accept(_ issued: LicenseService.Issued, account: LicenseAccount) throws {
        guard let publicKey else {
            throw LicenseServiceError(status: 0, code: "unconfigured", message: "This build of the app isn’t set up for licensing.")
        }
        guard let token = LicenseToken(issued.token, publicKey: publicKey),
              token.permits(device: DeviceIdentity.current, now: .now, latestSeen: latestSeen) else {
            throw LicenseServiceError(status: 0, code: "bad_token", message: "The server’s answer couldn’t be verified. Try again.")
        }
        Keychain.write(Keys.token, issued.token)
        Keychain.write(Keys.everLicensed, "1")
        noteTime(token.issuedAt)
        isOffline = false
        phase = .licensed(account, token)
    }

    /// Runs a request, showing its error message if it fails. A 401 means the session ended.
    private func run(_ work: () async throws -> Void) async {
        isWorking = true
        lastError = nil
        defer { isWorking = false }
        do {
            try await work()
        } catch let error as LicenseServiceError {
            if error.isSignedOut { forgetSession() }
            lastError = error.message
        } catch {
            lastError = "Something went wrong. Try again."
        }
    }

    private func forgetSession() {
        for key in [Keys.session, Keys.account, Keys.token] { Keychain.write(key, nil) }
        phase = .signedOut
    }

    // MARK: Account

    func signUp(name: String, email: String, password: String) async {
        await run {
            let result = try await service.signUp(name: name, email: email, password: password)
            Keychain.write(Keys.session, result.token)
            save(result.account)
            phase = .verifying(result.account)
        }
    }

    func signIn(email: String, password: String) async {
        await run {
            let result = try await service.signIn(email: email, password: password)
            Keychain.write(Keys.session, result.token)
            // A different person signing in on this computer doesn't inherit the last one's key.
            if account?.email != result.account.email { Keychain.write(Keys.licenseKey, nil); Keychain.write(Keys.token, nil) }
            save(result.account)
            if !result.account.verified { phase = .verifying(result.account); return }
            phase = .needsLicense(result.account, reason: nil)
            await refreshLicense(account: result.account)
        }
    }

    func verify(code: String) async {
        guard let token = sessionToken else { return }
        await run {
            let account = try await service.verify(code: code.trimmingCharacters(in: .whitespaces), token: token)
            save(account)
            phase = .needsLicense(account, reason: nil)
        }
    }

    func resendCode() async {
        guard let token = sessionToken else { return }
        await run { try await service.resendCode(token: token) }
    }

    func signOut() async {
        if let token = sessionToken { await service.signOut(token: token) }
        forgetSession()
    }

    // MARK: Trial and keys

    func startTrial() async {
        guard let token = sessionToken, let account else { return }
        await run {
            let issued = try await service.trial(token: token)
            Keychain.write(Keys.licenseKey, nil)
            try accept(issued, account: account)
        }
    }

    func activate(key: String) async {
        guard let token = sessionToken, let account else { return }
        await run {
            let issued = try await service.activate(key: key, token: token)
            Keychain.write(Keys.licenseKey, key)
            try accept(issued, account: account)
        }
    }

    /// Frees this computer's place on the key, so it can be used on another one.
    func deactivate() async {
        guard let token = sessionToken, let key = licenseKey, let account else { return }
        await run {
            try await service.deactivate(key: key, token: token)
            Keychain.write(Keys.licenseKey, nil)
            Keychain.write(Keys.token, nil)
            phase = lapsed(account, reason: "This computer’s key was deactivated.")
        }
    }

    /// "Try Again": checks with the server now, and says so if it still can't be reached.
    func retry() async {
        lastError = nil
        await refresh()
        if isOffline { lastError = "Couldn’t reach the Auvren server. Check your internet connection and try again." }
    }

    /// Checks the account and license with the server and takes a fresh token. Offline, the
    /// stored token keeps working until it expires.
    func refresh() async {
        guard let token = sessionToken, account != nil else { return }
        do {
            let current = try await service.me(token: token)
            save(current)
            guard current.verified else { phase = .verifying(current); return }
            await refreshLicense(account: current)
        } catch let error as LicenseServiceError where error.isSignedOut {
            forgetSession()
        } catch {
            // Offline: keep what we have.
            isOffline = true
        }
    }

    private func refreshLicense(account: LicenseAccount) async {
        guard let token = sessionToken else { return }
        do {
            let issued: LicenseService.Issued
            if let key = licenseKey {
                issued = try await service.validate(key: key, token: token)
            } else if let stored = Keychain.read(Keys.token), let publicKey, LicenseToken(stored, publicKey: publicKey)?.isTrial == true {
                issued = try await service.trial(token: token)
            } else {
                switch phase {
                case .licensed, .readOnly: break
                default: phase = .needsLicense(account, reason: nil)
                }
                return
            }
            try accept(issued, account: account)
        } catch let error as LicenseServiceError where error.status == 403 || error.status == 409 {
            // The server says no: trial over, subscription ended, key moved to another email…
            Keychain.write(Keys.token, nil)
            if error.code == "not_activated" || error.code == "email_mismatch" { Keychain.write(Keys.licenseKey, nil) }
            phase = lapsed(account, reason: error.message)
        } catch let error as LicenseServiceError where error.isSignedOut {
            forgetSession()
        } catch {
            // Offline or a server hiccup: the stored token (if any) stays in charge.
            isOffline = true
            if let stored = validStoredToken() { phase = .licensed(account, stored) }
        }
    }

    /// Re-checks now and then while the app runs, and when a stored token is close to expiring.
    func startRefreshing() {
        guard refreshTask == nil else { return }
        refreshTask = Task { [weak self] in
            var lastCheck = Date.distantPast
            while !Task.isCancelled {
                if Date.now.timeIntervalSince(lastCheck) >= LicenseConfig.refreshInterval {
                    lastCheck = .now
                    await self?.refresh()
                }
                // Often enough to notice the token running out (and the warning starting) on time,
                // even with no server answer in between.
                try? await Task.sleep(for: .seconds(15 * 60))
                if let self, case .licensed(let account, _) = self.phase, self.validStoredToken() == nil {
                    self.phase = self.lapsed(account, reason: self.clockReason())
                }
            }
        }
    }
}

extension LicenseManager.Phase {
    /// "Free trial" / "Monthly" / "Yearly" and when it runs out.
    var planDescription: String? {
        guard case .licensed(_, let token) = self else { return nil }
        let date = token.expiresAt.formatted(date: .abbreviated, time: .omitted)
        switch token.payload.plan {
        case "trial": return "Free trial · ends \(date)"
        case "monthly": return "Monthly key · next check by \(date)"
        default: return "Yearly key · next check by \(date)"
        }
    }
}
