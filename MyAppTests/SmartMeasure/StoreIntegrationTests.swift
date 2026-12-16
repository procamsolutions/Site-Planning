import Testing
import Foundation
import CoreGraphics
@testable import Site_Planning

@Suite("Smart Measure: store integration")
@MainActor
struct StoreIntegrationTests {
    /// A store with a 10' x 8' room on the default floor. The undo manager is attached only when a
    /// test is about undo: it groups by hand, and flushing an undo step outside a group raises.
    private func makeStore(withUndo: Bool = false) -> (ProjectStore, UndoManager, [WallSegment]) {
        var p = ProjectModel()
        let floor = p.floors[0].id
        let w = 10 * SM.ft, h = 8 * SM.ft
        var walls = SM.polygon([(0, 0), (w, 0), (w, h), (0, h)])
        for i in walls.indices { walls[i].floorID = floor }
        p.walls = walls
        let store = ProjectStore(project: p)
        let undo = UndoManager()
        undo.groupsByEvent = false
        if withUndo { store.attachUndoManager(undo) }
        return (store, undo, walls)
    }

    private func target(_ w: WallSegment) -> MeasurementTarget { MeasurementTarget(kind: "wallLength", ids: [w.id]) }

    private func length(_ store: ProjectStore, _ id: UUID) -> Double { store.project.walls.first { $0.id == id }!.lengthMeters }

    @Test("A typed length changes the wall, keeps the reading, and is one undo step")
    func typedLengthAndUndo() {
        let (store, undo, w) = makeStore(withUndo: true)
        let original = store.project
        store.smart.anchor = .start
        undo.beginUndoGrouping()
        store.smart.submit(text: "14'", target: target(w[0]))      // flushes its own undo step, with no help from the test
        undo.endUndoGrouping()
        #expect(undo.canUndo)
        #expect(abs(length(store, w[0].id) - 14 * SM.ft) < 1e-6)
        #expect(store.project.measurements.count == 1)
        #expect(store.project.measurements[0].rawText == "14'" && store.project.measurements[0].valueMicrometers == 4_267_200)
        undo.undo()
        #expect(store.project == original)          // vertices, measurement and constraints all restored
        undo.redo()
        #expect(abs(length(store, w[0].id) - 14 * SM.ft) < 1e-6)
    }

    @Test("A refused value leaves the plan alone and keeps the reading as pending or conflicting")
    func refusalKeepsReading() {
        let (store, _, w) = makeStore()
        let before = store.project.walls
        store.smart.submit(text: "0.001 m", target: target(w[0]))       // under 1 cm
        #expect(store.project.walls == before)
        #expect(store.smart.diagnosis != nil)
        store.smart.submit(text: "banana", target: target(w[0]))
        #expect(store.project.walls == before)
        #expect(store.smart.diagnosis?.reason == .invalidValue)
    }

    @Test func rectangleRuleIsExplicitAndRefusesCrookedRooms() {
        let (store, _, w) = makeStore()
        #expect(!store.smart.hasRectangleConstraint(w[0].id))
        #expect(store.smart.keepRectangular(wallID: w[0].id))
        #expect(store.smart.hasRectangleConstraint(w[0].id))
        store.smart.anchor = .start
        store.smart.submit(text: "14'", target: target(w[0]))
        #expect(abs(length(store, w[2].id) - 14 * SM.ft) < 1e-6)       // opposite wall followed
        // A skewed room is never forced square.
        let (crooked, _, cw) = makeStore()
        crooked.project.walls[1].end.x += 0.5
        #expect(!crooked.smart.keepRectangular(wallID: cw[0].id))
        #expect(crooked.project.constraints.isEmpty)
    }

    @Test("A reading with no target goes to the inbox and can be assigned later")
    func inboxThenAssign() {
        let (store, _, w) = makeStore()
        store.smart.simulated.connect()
        store.smart.simulated.emit("12'")
        #expect(store.smart.inbox.count == 1)
        #expect(abs(length(store, w[0].id) - 10 * SM.ft) < 1e-9)       // nothing moved
        store.smart.anchor = .start
        store.smart.assign(store.smart.inbox[0], to: target(w[0]))
        #expect(abs(length(store, w[0].id) - 12 * SM.ft) < 1e-6)
        #expect(store.smart.inbox.isEmpty)
        #expect(store.project.measurements.count == 1 && store.project.measurements[0].target != nil)
    }

    @Test("A simulated device reading uses the same pipeline and gives the same result as typing")
    func simulatedEqualsTyped() {
        let (a, _, wa) = makeStore(), (b, _, wb) = makeStore()
        a.smart.anchor = .start; b.smart.anchor = .start
        a.smart.submit(text: "13' 6\"", target: target(wa[0]))
        b.smart.arm(target(wb[0]))
        b.smart.simulated.connect()
        b.smart.simulated.emit("13' 6\"")
        #expect(abs(length(a, wa[0].id) - length(b, wb[0].id)) < 1e-9)
        #expect(b.project.measurements.first?.source == MeasurementSource.simulated)
    }

    @Test("A survey resumes where it stopped and a skipped item stays skipped")
    func surveyFlow() {
        let (store, _, w) = makeStore()
        store.smart.startSurvey(wallID: w[0].id)
        #expect(store.smart.activeSurvey != nil && store.smart.session != nil)
        store.smart.anchor = .start
        store.smart.submit(text: "10'", target: store.smart.session!.target)
        #expect(store.smart.surveyItems.filter { $0.state == .done }.count == 1)
        let skip = store.smart.surveyItems.first { $0.state == .pending }!
        store.smart.skip(skip)
        let reopened = ProjectStore(project: try! CamPlanFile.decode(CamPlanFile.encode(store.project)))
        reopened.smart.activeSurveyID = store.smart.activeSurveyID
        #expect(reopened.smart.surveyItems.filter { $0.state == .done }.count == 1)
        #expect(reopened.smart.surveyItems.first { $0.key == skip.key }?.state == .skipped)
    }

    @Test("Calibration asks first when verified or locked dimensions exist, then rescales them with the plan")
    func calibrationWarnsAndRescales() {
        let (store, _, w) = makeStore()
        store.smart.lockValue = true; store.smart.markVerified = true
        store.smart.submit(text: "14'", target: target(w[0]))
        store.smart.lockValue = false; store.smart.markVerified = false
        #expect(store.project.verifiedDimensionCount == 1)             // the locked rule and its verified reading are one dimension
        store.tool = .reference
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))               // a 10 m line ...
        store.referenceUnit = .meters
        store.referenceLength = 20                                       // ... that is really 20 m
        let before = store.project
        store.requestCalibration()
        #expect(store.calibrationWarningCount == 1)
        #expect(store.project == before)                                  // asking changes nothing
        store.applyCalibration()
        #expect(store.calibrationWarningCount == nil)
        let factor = length(store, w[0].id) / (14 * SM.ft)
        #expect(abs(factor - 1) > 0.01)                                   // the plan really was rescaled
        let rule = store.project.constraints.first { $0.kind == "wallLength" }
        #expect(abs((rule?.value ?? 0) - 14 * SM.ft * factor) < 1e-9)    // the locked length moved with it, so it still holds
        #expect(!store.project.measurements.contains { $0.status == MeasurementStatus.verified })
    }

    @Test("Calibration applies at once when nothing is locked or verified")
    func calibrationWithoutWarning() {
        let (store, _, _) = makeStore()
        store.tool = .reference
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))
        store.referenceUnit = .meters
        store.referenceLength = 20
        store.requestCalibration()
        #expect(store.calibrationWarningCount == nil)
        #expect(!store.canApplyCalibration)                               // applied: the reference line is cleared
    }

    @Test("Never opening Smart Measure changes nothing: no data, version 1, drawing unaffected")
    func ordinaryWorkflowUntouched() throws {
        var p = ProjectModel()
        p.canvasMode = .map
        p.mapOrigin = GeoCoordinate(latitude: 40, longitude: -73)
        let store = ProjectStore(project: p)
        store.isMapLocked = true            // the same set-up the existing drawing tests use
        #expect(!store.smart.isActive)
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 3.7))
        #expect(store.project.walls.last?.end == CGPoint(x: 10, y: 3.7))       // free angle, exactly as before
        store.handleCanvasClick(at: CGPoint(x: 20, y: 4.2), snapAngle: true)
        #expect(abs((store.project.walls.last?.end.y ?? 0) - 3.7) < 1e-9)     // shift still snaps
        store.finishWallChain()
        #expect(store.project.walls.count == 2)
        #expect(!store.project.hasMeasurementData)
        let text = String(decoding: try CamPlanFile.encode(store.project), as: UTF8.self)
        #expect(text.contains("\"formatVersion\":1"))
        for key in ["measurements", "constraints", "surveys"] { #expect(!text.contains("\"\(key)\"")) }
    }

    @Test("Survey items can be moved and added, each as its own undo step")
    func surveyReorderAndCustomItems() {
        let (store, undo, w) = makeStore(withUndo: true)
        store.smart.startSurvey(wallID: w[0].id)
        undo.beginUndoGrouping(); store.commitPendingUndo(); undo.endUndoGrouping()    // creating the survey is its own step
        let before = store.smart.surveyItems
        undo.beginUndoGrouping()
        store.smart.moveSurveyItem(before[2], by: -1)
        undo.endUndoGrouping()
        let after = store.smart.surveyItems
        #expect(after[1].key == before[2].key && after[2].key == before[1].key)
        store.smart.moveSurveyItem(after[0], by: -1)                  // the first one cannot move up
        #expect(store.smart.surveyItems.map(\.key) == after.map(\.key))

        undo.beginUndoGrouping()
        store.smart.addCustomSurveyItem(label: "Thickness of north wall", target: MeasurementTarget(kind: "wallThickness", ids: [w[0].id]))
        undo.endUndoGrouping()
        let custom = store.smart.surveyItems.first { $0.key.hasPrefix("custom:") }
        #expect(custom?.label == "Thickness of north wall")
        undo.undo()
        #expect(!store.smart.surveyItems.contains { $0.key.hasPrefix("custom:") })
        undo.undo()
        #expect(store.smart.surveyItems.map(\.key) == before.map(\.key))
    }
}
