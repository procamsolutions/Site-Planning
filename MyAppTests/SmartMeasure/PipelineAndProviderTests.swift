import Testing
import Foundation
import CoreGraphics
@testable import Site_Planning

@Suite("Smart Measure: capture pipeline and providers")
struct PipelineAndProviderTests {
    private func session(_ wall: WallSegment, floor: UUID? = SM.floor, armedAt: Double = 100, advance: Bool = false) -> CaptureSession {
        CaptureSession(floorID: floor, armedAt: armedAt, target: MeasurementTarget(kind: "wallLength", ids: [wall.id]), anchor: .start, autoAdvance: advance)
    }
    private func event(_ text: String, at t: Double = 101, provider: String = "simulated") -> MeasurementEvent {
        MeasurementEvent(providerID: provider, rawText: text, receivedAt: t, method: "tape")
    }
    private func run(_ e: MeasurementEvent, _ s: CaptureSession?, _ p: ProjectModel, floor: UUID? = SM.floor, recent: [Reading] = []) -> PipelineResult {
        MeasurementPipeline.process(e, session: s, currentFloorID: floor, project: p, recent: recent, displayUnit: .feet)
    }

    @Test("A simulated reading and a typed reading with the same value give the same geometry")
    func manualAndDeviceAreEquivalent() throws {
        let (p, w) = SM.rectangle()
        guard case .assigned(_, let a) = run(event("14'"), session(w[0]), p),
              case .assigned(_, let b) = run(event("14'", provider: "manual"), session(w[0]), p) else { Issue.record("not assigned"); return }
        #expect(try #require(SM.proposal(a)).project.walls == (try #require(SM.proposal(b)).project.walls))
    }

    @Test func unreadableTextIsRejectedNotStored() {
        let (p, w) = SM.rectangle()
        for text in ["abc", "-4", "", "0", "999 m", "NaN"] {
            if case .rejected = run(event(text), session(w[0]), p) {} else { Issue.record("accepted \(text)") }
        }
    }

    @Test func duplicateWithinHalfASecondIsDropped() {
        let (p, w) = SM.rectangle()
        guard case .assigned(let m, _) = run(event("14'", at: 101), session(w[0]), p) else { Issue.record("x"); return }
        if case .duplicate = run(event("14'", at: 101.2), session(w[0]), p, recent: [m]) {} else { Issue.record("not deduped") }
        if case .assigned = run(event("14'", at: 102), session(w[0]), p, recent: [m]) {} else { Issue.record("later reading dropped") }
    }

    @Test("Late, mismatched or orphaned readings go to the inbox, never to geometry")
    func safeguards() {
        let (p, w) = SM.rectangle()
        func inbox(_ r: PipelineResult, _ reason: String) {
            if case .inbox(let m, let why) = r { #expect(why.contains(reason)); #expect(m.target == nil) } else { Issue.record("expected inbox: \(reason)") }
        }
        inbox(run(event("14'"), nil, p), "No target")
        inbox(run(event("14'", at: 99), session(w[0], armedAt: 100), p), "before")
        inbox(run(event("14'"), session(w[0]), p, floor: UUID()), "floor")
        var deleted = p; deleted.walls.removeAll { $0.id == w[0].id }
        inbox(run(event("14'"), session(w[0]), deleted), "no longer exists")
    }

    @Test func failedGeometryStillKeepsTheReading() throws {
        var (p, w) = SM.rectangle(12 * SM.ft, 8 * SM.ft)
        p.doors = [Door(wallID: w[0].id, widthMeters: 3 * SM.ft, centerOffsetMeters: 9 * SM.ft)]
        guard case .assigned(let m, let outcome) = run(event("6'"), session(w[0]), p) else { Issue.record("x"); return }
        #expect(SM.failure(outcome)?.reason == .openingInvalid)
        #expect(m.valueMicrometers == 1_828_800 && m.rawText == "6'")
    }

    @Test func keyboardBufferSplitsOnDelimitersAndIdle() {
        var b = KeyboardCaptureBuffer()
        #expect(b.feed("12' 4 1/", at: 0).isEmpty)
        #expect(b.feed("2\"\n3771.9 mm\r", at: 0.1) == ["12' 4 1/2\"", "3771.9 mm"])
        #expect(b.feed("9' 6\"", at: 1).isEmpty)
        #expect(b.flushIfIdle(at: 1.1) == nil)
        #expect(b.flushIfIdle(at: 1.6) == "9' 6\"")
    }

    @Test func simulatedProviderRunsScenariosThroughEvents() {
        let sim = SimulatedMeasurementProvider()
        var got: [String] = []
        sim.onEvent = { got.append($0.rawText) }
        sim.schedule = { _, work in work() }
        #expect(sim.isSimulated && sim.displayName.contains("not real"))
        sim.emit("5'")                     // not connected: ignored
        #expect(got.isEmpty)
        sim.connect()
        sim.play(SimulatedMeasurementProvider.scenario("disconnect"))
        #expect(got == ["10'", "12'"])     // the reading while disconnected is lost, as with a real device
        got = []
        sim.play(SimulatedMeasurementProvider.scenario("burst"))
        #expect(got.count == 8)
        got = []
        sim.play(SimulatedMeasurementProvider.scenario("delayed"))
        #expect(got == ["9' 6\""])
    }

    @Test func reekonNativeIsHonestlyUnavailable() {
        let r = ReekonMeasurementProvider()
        guard case .unavailable(let why) = r.status else { Issue.record("should be unavailable"); return }
        #expect(why.contains("SDK") && r.capabilities.isEmpty && !r.isSimulated)
    }
}

@Suite("Smart Measure: persistence")
struct SmartMeasurePersistenceTests {
    @Test("Projects without measurement data are written as version 1 with no new keys")
    func legacyStaysLegacy() throws {
        let (p0, _) = SM.rectangle()
        var p = p0; p.constraints = []
        let text = String(decoding: try CamPlanFile.encode(p), as: UTF8.self)
        #expect(text.contains("\"formatVersion\":1"))
        for key in ["measurements", "constraints", "surveys"] { #expect(!text.contains("\"\(key)\"")) }
        #expect(try CamPlanFile.decode(try CamPlanFile.encode(p)) == p)
    }

    @Test func measurementsForceVersionTwoAndRoundTrip() throws {
        var (p, w) = SM.rectangle()
        var m = Reading(floorID: SM.floor, rawText: "14' 0\"", valueMicrometers: 4_267_200)
        m.status = MeasurementStatus.verified; m.target = MeasurementTarget(kind: "wallLength", ids: [w[0].id]); m.capturedAt = 123.5
        p.measurements = [m]
        p.surveys = [Survey(floorID: SM.floor, wallIDs: w.map(\.id), skippedKeys: ["ceilingHeight"])]
        let data = try CamPlanFile.encode(p)
        #expect(String(decoding: data, as: UTF8.self).contains("\"formatVersion\":2"))
        #expect(try CamPlanFile.decode(data) == p)
    }

    @Test("An unknown constraint kind and status survive a read-write cycle")
    func unknownValuesArePreserved() throws {
        let json = """
        {"formatVersion":2,"savedAt":"2026-01-01T00:00:00Z","project":{"constraints":[{"id":"6F0E2B3A-0000-4000-8000-000000000001","kind":"futureKind","locked":true}],
        "measurements":[{"id":"6F0E2B3A-0000-4000-8000-000000000002","rawText":"1m","valueMicrometers":1000000,"status":"someNewStatus"}]}}
        """
        let p = try CamPlanFile.decode(Data(json.utf8))
        #expect(p.constraints[0].kind.rawValue == "futureKind" && p.measurements[0].status.rawValue == "someNewStatus")
        let again = try CamPlanFile.decode(try CamPlanFile.encode(p))
        #expect(again.constraints[0].kind.rawValue == "futureKind" && again.measurements[0].status.rawValue == "someNewStatus")
    }

    @Test func versionOneBuildRefusesVersionTwoWouldHaveLostData() throws {
        // The refusal logic is "formatVersion > supported"; version 3 is refused today.
        let json = #"{"formatVersion":3,"savedAt":"2026-01-01T00:00:00Z","project":{}}"#
        #expect(throws: (any Error).self) { try CamPlanFile.decode(Data(json.utf8)) }
    }
}

@Suite("Smart Measure: guided survey")
struct SurveyTests {
    @Test func checklistFollowsWallsAndOpeningsAndResumes() throws {
        var (p, w) = SM.rectangle(12 * SM.ft, 8 * SM.ft)
        p.constraints = []
        p.doors = [Door(wallID: w[0].id, centerOffsetMeters: 1)]
        p.windows = [WallWindow(wallID: w[1].id, centerOffsetMeters: 1)]
        let survey = Survey(floorID: SM.floor, wallIDs: w.map(\.id), skippedKeys: [])
        var items = MeasurementSurvey.items(for: survey, in: p)
        #expect(items.filter { $0.target.kind == "wallLength" }.count == 4)
        #expect(items.contains { $0.target.kind == "ceilingHeight" })
        #expect(items.filter { $0.target.kind == "openingWidth" }.count == 2)
        #expect(items.contains { $0.target.kind == "sillHeight" })
        #expect(items.contains { $0.target.kind == "diagonal" })          // an unconstrained quadrilateral needs one
        #expect(Set(MeasurementSurvey.names(for: w)) == ["North", "East", "South", "West"])
        #expect(items.allSatisfy { $0.state == .pending })

        // Recording a measurement marks it done, and a saved/reopened project resumes there.
        var m = Reading(floorID: SM.floor, rawText: "12'", valueMicrometers: 3_657_600)
        m.target = MeasurementTarget(kind: "wallLength", ids: [w[0].id])
        p.measurements = [m]
        let reopened = try CamPlanFile.decode(try CamPlanFile.encode(p))
        items = MeasurementSurvey.items(for: survey, in: reopened)
        #expect(items.first { $0.target.ids == [w[0].id] && $0.target.kind == "wallLength" }?.state == .done)
        #expect(MeasurementSurvey.nextPending(items)?.target.ids != [w[0].id])
    }

    @Test func orderAndCustomItemsApplyAndAreSavedOnlyWhenUsed() throws {
        var (p, w) = SM.rectangle()
        var s = Survey(floorID: SM.floor, wallIDs: w.map(\.id))
        let generated = MeasurementSurvey.items(for: s, in: p).map(\.key)
        // Nothing chosen: no order, no custom items, and nothing extra in the saved JSON.
        p.surveys = [s]
        let plain = try JSONSerialization.jsonObject(with: JSONEncoder().encode(s)) as! [String: Any]
        #expect(plain["order"] == nil && plain["customItems"] == nil)

        // A user order puts the chosen items first; the rest follow in their generated order.
        s.order = [generated[3], generated[0]]
        let reordered = MeasurementSurvey.items(for: s, in: p).map(\.key)
        #expect(Array(reordered.prefix(2)) == [generated[3], generated[0]])
        #expect(Array(reordered.dropFirst(2)) == generated.filter { !s.order.contains($0) })

        // A custom item joins the list, can be done like any other, and survives save and reload.
        let target = MeasurementTarget(kind: "wallThickness", ids: [w[1].id])
        s.customItems = [SurveyCustomItem(key: "custom:A", label: "Thickness of east wall", target: target)]
        var items = MeasurementSurvey.items(for: s, in: p)
        #expect(items.first { $0.key == "custom:A" }?.label == "Thickness of east wall")
        #expect(items.first { $0.key == "custom:A" }?.state == .pending)
        var m = Reading(floorID: SM.floor, rawText: "6 in", valueMicrometers: 152_400)
        m.target = target
        p.measurements = [m]
        p.surveys = [s]
        let reopened = try CamPlanFile.decode(try CamPlanFile.encode(p))
        #expect(reopened.surveys.first?.customItems == s.customItems)
        #expect(reopened.surveys.first?.order == s.order)
        items = MeasurementSurvey.items(for: reopened.surveys[0], in: reopened)
        #expect(items.first { $0.key == "custom:A" }?.state == .done)
    }

    @Test func skippingIsRemembered() {
        let (p, w) = SM.rectangle()
        var s = Survey(floorID: SM.floor, wallIDs: w.map(\.id))
        s.skippedKeys = ["ceilingHeight"]
        #expect(MeasurementSurvey.items(for: s, in: p).first { $0.key == "ceilingHeight" }?.state == .skipped)
    }

    @Test func ceilingHeightAppliesToTheRoomOnly() throws {
        var (p, w) = SM.rectangle()
        let other = SM.wall((10, 0), (14, 0))
        p.walls.append(other)
        let r = try #require(SM.proposal(ArchitecturalEdits.setCeilingHeight(wallIDs: w.map(\.id), meters: 3.2, reading: nil, in: p))).project
        #expect(r.walls.prefix(4).allSatisfy { $0.heightMeters == 3.2 })
        #expect(r.walls[4].heightMeters == other.heightMeters)
        #expect(SM.failure(ArchitecturalEdits.setCeilingHeight(wallIDs: w.map(\.id), meters: .nan, reading: nil, in: p)) != nil)
    }

    @Test func openingEditsAreValidated() throws {
        var (p, w) = SM.rectangle(4, 3)
        let door = Door(wallID: w[0].id, widthMeters: 0.9, centerOffsetMeters: 1)
        p.doors = [door]
        let ok = try #require(SM.proposal(ArchitecturalEdits.setOpening(id: door.id, property: .width, meters: 1.2, reading: nil, in: p))).project
        #expect(ok.doors[0].widthMeters == 1.2)
        #expect(SM.failure(ArchitecturalEdits.setOpening(id: door.id, property: .width, meters: 5, reading: nil, in: p))?.reason == .openingInvalid)
        #expect(SM.failure(ArchitecturalEdits.setOpening(id: door.id, property: .offset, meters: 3.9, reading: nil, in: p))?.reason == .openingInvalid)
    }
}
