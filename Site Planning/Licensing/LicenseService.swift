import Foundation

/// The signed-in person, as the server describes them.
nonisolated struct LicenseAccount: Codable, Equatable, Sendable {
    var name: String
    var email: String
    /// The employee ID written into project history, e.g. E-7K3QX9.
    var employeeID: String
    var verified: Bool
}

/// A refusal from the server, with the message to show (e.g. the key belongs to another email).
nonisolated struct LicenseServiceError: LocalizedError, Equatable, Sendable {
    var status: Int
    var code: String
    var message: String
    var errorDescription: String? { message }

    var isSignedOut: Bool { status == 401 }
    static let offline = LicenseServiceError(status: 0, code: "offline",
                                             message: "Couldn’t reach the Auvren server. Check your internet connection and try again.")
}

/// Calls the licensing server's app endpoints. The session token goes in the Authorization
/// header; every call is a JSON POST over HTTPS (localhost in debug builds).
nonisolated struct LicenseService: Sendable {
    var baseURL = LicenseConfig.serverURL
    var session: URLSession = .shared

    struct SignedIn: Decodable, Sendable { var token: String; var account: LicenseAccount }
    struct AccountReply: Decodable, Sendable { var account: LicenseAccount }
    struct Issued: Decodable, Sendable { var token: String; var plan: String; var expiresAt: Double }
    private struct Failure: Decodable { var error: String; var message: String }
    private struct Empty: Decodable {}

    func signUp(name: String, email: String, password: String) async throws -> SignedIn {
        try await post("api/auth/signup", ["name": name, "email": email, "password": password, "client": "app"])
    }

    func signIn(email: String, password: String) async throws -> SignedIn {
        try await post("api/auth/signin", ["email": email, "password": password, "client": "app"])
    }

    func signOut(token: String) async {
        let _: Empty? = try? await post("api/auth/signout", [:], token: token)
    }

    func me(token: String) async throws -> LicenseAccount {
        let reply: AccountReply = try await post("api/auth/me", [:], token: token)
        return reply.account
    }

    func verify(code: String, token: String) async throws -> LicenseAccount {
        let reply: AccountReply = try await post("api/auth/verify", ["code": code], token: token)
        return reply.account
    }

    func resendCode(token: String) async throws {
        let _: Empty = try await post("api/auth/resend", [:], token: token)
    }

    func trial(token: String) async throws -> Issued {
        try await post("api/app/trial", ["deviceId": DeviceIdentity.current], token: token)
    }

    func activate(key: String, token: String) async throws -> Issued {
        try await post("api/app/activate", ["key": key, "deviceId": DeviceIdentity.current, "deviceName": DeviceIdentity.name], token: token)
    }

    func validate(key: String, token: String) async throws -> Issued {
        try await post("api/app/validate", ["key": key, "deviceId": DeviceIdentity.current], token: token)
    }

    func deactivate(key: String, token: String) async throws {
        let _: Empty = try await post("api/app/deactivate", ["key": key, "deviceId": DeviceIdentity.current], token: token)
    }

    private func post<T: Decodable>(_ path: String, _ body: [String: String], token: String? = nil) async throws -> T {
        var request = URLRequest(url: baseURL.appending(path: path), timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.cachePolicy = .reloadIgnoringLocalCacheData
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = try JSONEncoder().encode(body)
        let data: Data, response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            throw LicenseServiceError.offline
        }
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let failure = try? JSONDecoder().decode(Failure.self, from: data)
            throw LicenseServiceError(status: status, code: failure?.error ?? "error",
                                      message: failure?.message ?? "Something went wrong. Try again.")
        }
        return try JSONDecoder().decode(T.self, from: data)
    }
}
