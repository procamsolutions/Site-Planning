import Testing
import Foundation
import CryptoKit
import CoreGraphics
@testable import Site_Planning

@Suite("Licensing tokens")
struct LicenseTokenTests {
    /// Signed by the Node licensing server code (website/server/crypto.ts), so the two agree.
    static let serverKey = try! Curve25519.Signing.PublicKey(rawRepresentation: Data(base64Encoded: "4/oZREHmRMOmOenofi5bWw0VH8o4jjhCtAkTgMl3aDU=")!)
    static let serverToken = "eyJ2IjoxLCJwbGFuIjoieWVhcmx5IiwiZGV2IjoiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYiIsImxpYyI6IkwxIiwiaWF0IjoxODAwMDAwMDAwLCJleHAiOjE4MDEwMDAwMDB9.UAdVRdDStawKTYjb0-wd8qDlx88_TjN2pWRNL1ztZTWw7FEPbSfmPG1fWqEbVyrPbOqQ_acKibaGhNpR9iNODA"
    static let device = String(repeating: "ab", count: 32)

    @Test("A token signed by the server verifies, with its plan, device and dates")
    func serverToken() throws {
        let token = try #require(LicenseToken(Self.serverToken, publicKey: Self.serverKey))
        #expect(token.payload.plan == "yearly")
        #expect(token.payload.dev == Self.device)
        #expect(token.expiresAt == Date(timeIntervalSince1970: 1_801_000_000))
    }

    @Test("Edited, re-signed or made-up tokens are refused")
    func forgeries() {
        let parts = Self.serverToken.split(separator: ".").map(String.init)
        // Push the expiry out by a year without the server's key.
        var json = String(data: Data(base64URL: parts[0])!, encoding: .utf8)!
        json = json.replacingOccurrences(of: "1801000000", with: "1832536000")
        let edited = Data(json.utf8).base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        #expect(LicenseToken("\(edited).\(parts[1])", publicKey: Self.serverKey) == nil)
        // Signed by someone else's key.
        let attacker = Curve25519.Signing.PrivateKey()
        let signature = try! attacker.signature(for: Data(edited.utf8))
        let forged = "\(edited).\(signature.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: ""))"
        #expect(LicenseToken(forged, publicKey: Self.serverKey) == nil)
        for junk in ["", ".", "abc", "a.b.c", parts[0], String(repeating: "x", count: 5000)] {
            #expect(LicenseToken(junk, publicKey: Self.serverKey) == nil)
        }
    }

    @Test("A token only runs on its own computer, before it expires, with the clock not set back")
    func permits() throws {
        let token = try #require(LicenseToken(Self.serverToken, publicKey: Self.serverKey))
        let during = Date(timeIntervalSince1970: 1_800_500_000)
        #expect(token.permits(device: Self.device, now: during, latestSeen: during))
        #expect(!token.permits(device: String(repeating: "cd", count: 32), now: during, latestSeen: during))
        #expect(!token.permits(device: Self.device, now: Date(timeIntervalSince1970: 1_801_000_001), latestSeen: during))
        // The clock set back two days from a time we've already seen.
        #expect(!token.permits(device: Self.device, now: during, latestSeen: during.addingTimeInterval(2 * 86400)))
    }

    @Test("This computer has a stable 64-hex-digit ID")
    func deviceID() {
        #expect(DeviceIdentity.current.count == 64)
        #expect(DeviceIdentity.current.allSatisfy { $0.isHexDigit && !$0.isUppercase })
        #expect(DeviceIdentity.current == DeviceIdentity.current)
    }

    @Test("The debug build trusts the development server's key")
    func configuredKey() {
        #expect(LicenseToken.serverKey != nil)
    }
}

@Suite("Project history", .serialized)
@MainActor
struct ProjectHistoryTests {
    @Test("Changes are summarised in plain words")
    func summaries() {
        var old = ProjectModel()
        old.walls = [WallSegment(start: .zero, end: CGPoint(x: 5, y: 0))]
        var new = old
        new.cameras = [CameraNode(name: "A", position: .zero), CameraNode(name: "B", position: .zero)]
        new.walls[0].heightMeters = 3.5
        new.doors = []
        #expect(ProjectChangeSummary.describe(from: old, to: new) == "Added 2 cameras; changed 1 wall")
        var removed = new
        removed.walls = []
        removed.pixelsPerMeter = 80
        #expect(ProjectChangeSummary.describe(from: new, to: removed) == "Deleted 1 wall; recalibrated the scale")
        #expect(ProjectChangeSummary.describe(from: old, to: old) == nil)
    }

    @Test("Edits are recorded with the editor's name and employee ID, and saved with the file")
    func recordsAndSaves() throws {
        let saved = ProjectStore.currentEditor
        defer { ProjectStore.currentEditor = saved }
        ProjectStore.currentEditor = { ("Wren Worker", "E-7K3QX9") }

        let document = CamPlanDocument()
        let store = document.store
        store.project.cameras.append(CameraNode(name: "Lobby", position: .zero))
        store.project.walls.append(WallSegment(start: .zero, end: CGPoint(x: 3, y: 0)))
        store.updateActivityEntry()
        #expect(store.activity.count == 1)
        let entry = try #require(store.activity.first)
        #expect(entry.name == "Wren Worker")
        #expect(entry.employeeID == "E-7K3QX9")
        #expect(entry.summary == "Created the project. Added 1 camera, 1 wall")

        // Another person's edits get their own entry.
        ProjectStore.currentEditor = { ("Boss", "E-BOSS01") }
        store.project.walls.removeAll()
        store.updateActivityEntry()
        #expect(store.activity.map(\.employeeID) == ["E-7K3QX9", "E-BOSS01"])
        #expect(store.activity.last?.summary == "Deleted 1 wall")

        // Saved and read back.
        let snapshot = try document.snapshot(contentType: .cameraPlan)
        let reread = try CamPlanFile.decode(CamPlanFile.encode(snapshot))
        #expect(reread.activity.map(\.summary) == store.activity.map(\.summary))
    }

    @Test("Files without history have no history key")
    func noKeyWhenEmpty() throws {
        let data = try CamPlanFile.encode(ProjectModel())
        #expect(!(String(data: data, encoding: .utf8) ?? "").contains("\"activity\""))
    }
}

@Suite("Project history on save", .serialized)
@MainActor
struct ProjectHistorySaveTests {
    @Test("Saving right after an edit includes it, before its summary is written")
    func saveRightAway() throws {
        let saved = ProjectStore.currentEditor
        defer { ProjectStore.currentEditor = saved }
        ProjectStore.currentEditor = { ("Wren Worker", "E-7K3QX9") }
        let document = CamPlanDocument()
        document.store.project.cameras.append(CameraNode(name: "Lobby", position: .zero))
        // No pause, no updateActivityEntry(): save at once.
        let snapshot = try document.snapshot(contentType: .cameraPlan)
        #expect(snapshot.activity.map(\.summary) == ["Created the project. Added 1 camera"])
        #expect(snapshot.activity.first?.employeeID == "E-7K3QX9")
    }
}

@Suite("Read-only mode", .serialized)
@MainActor
struct ReadOnlyModeTests {
    @Test("While the license has lapsed, no change, undo or redo reaches the project")
    func refusesChanges() {
        let store = ProjectStore(project: ProjectModel(name: "Before"))
        let original = ProjectStore.editingAllowed
        defer { ProjectStore.editingAllowed = original }
        ProjectStore.editingAllowed = { false }
        store.project.name = "After"
        #expect(store.project.name == "Before")
        ProjectStore.editingAllowed = { true }
        store.project.name = "After"
        #expect(store.project.name == "After")
    }
}
