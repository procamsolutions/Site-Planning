import Testing
import Foundation
import CoreGraphics
@testable import Site_Planning

@Suite("Plan recognition: building walls and doors", .serialized)
@MainActor
struct PlanBuildTests {
    /// A small generated plan, recognised and built at its true scale.
    private func built(seed: UInt64 = 3) throws -> (ProjectModel, PlanTruth) {
        let plan = SyntheticPlanGenerator.make(seed: seed, options: .small)
        let result = try PlanRecognizer.run(image: plan.image, text: plan.truth.text).result
        var project = ProjectModel(canvasMode: .floorPlan)
        project.pixelsPerMeter = plan.truth.pixelsPerMeter
        let parts = PlanBuild.build(result, options: .init(rasterScale: 1, pixelsPerMeter: plan.truth.pixelsPerMeter,
                                                           floorID: project.defaultFloorID, wallHeightMeters: 2.8))
        project.walls = parts.walls
        project.doors = parts.doors
        return (project, plan.truth)
    }

    @Test("Doors are built on their walls, sized like the drawing")
    func doors() throws {
        let (project, truth) = try built()
        let truthDoors = truth.openings.filter { $0.kind == .door }
        #expect(!project.doors.isEmpty)
        #expect(project.doors.count <= truthDoors.count + 1)
        for door in project.doors {
            let wall = try #require(project.walls.first { $0.id == door.wallID })
            #expect(door.centerOffsetMeters > 0 && door.centerOffsetMeters < wall.lengthMeters)
            if door.kind == .single { #expect(door.widthMeters > 0.6 && door.widthMeters < 1.3) }
        }
        // Only walls and doors: no windows are built.
        #expect(project.windows.isEmpty)
    }

    @Test("Built walls and doors can be selected, moved and deleted like drawn ones")
    func interactive() throws {
        let (project, _) = try built()
        let store = ProjectStore(project: project)
        let wall = try #require(store.project.walls.max { $0.lengthMeters < $1.lengthMeters })
        let middle = CGPoint(x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2)
        // Clicking the middle of a wall picks it (unless a door sits right there).
        let picked = store.item(at: middle, deviceRadius: 0.3, lineRadius: 0.2)
        #expect(picked == .wall(wall.id) || store.project.doors.contains { picked == .door($0.id) })

        let door = try #require(store.project.doors.first)
        let host = try #require(store.project.walls.first { $0.id == door.wallID })
        let before = door.centerOffsetMeters
        let target = CGPoint(x: host.start.x + (host.end.x - host.start.x) * 0.5, y: host.start.y + (host.end.y - host.start.y) * 0.5)
        store.move(.door(door.id), to: target)
        let moved = try #require(store.project.doors.first { $0.id == door.id })
        #expect(abs(moved.centerOffsetMeters - before) > 1e-6 || abs(before - host.lengthMeters / 2) < 0.5)

        store.selection = .wall(host.id)
        store.deleteSelection()
        #expect(!store.project.walls.contains { $0.id == host.id })
        #expect(!store.project.doors.contains { $0.wallID == host.id })
    }

    private func estimate(_ ppm: Double, _ confidence: ScaleEstimate.Confidence, notToScale: Bool = false,
                          source: ScaleEstimate.Source = .dimensions) -> ScaleEstimate {
        ScaleEstimate(pixelsPerMeter: ppm, confidence: confidence, source: source, unit: "mm",
                      agreeing: 4, measured: 5, notToScale: notToScale)
    }

    @Test("The plan's dimensions set the scale only when it's confident and nobody calibrated")
    func scaleChoice() {
        // Raster at 2× the plan: 100 raster px/m is 50 plan px/m.
        #expect(PlanBuild.scaleChoice(estimate(100, .high), rasterScale: 2, current: 50, calibrated: false).apply == 50)
        #expect(PlanBuild.scaleChoice(estimate(100, .medium), rasterScale: 1, current: 50, calibrated: false).apply == 100)
        // The user's calibration wins; a disagreement is reported.
        let kept = PlanBuild.scaleChoice(estimate(100, .high), rasterScale: 1, current: 80, calibrated: true)
        #expect(kept.apply == nil && kept.note.contains("was kept"))
        #expect(PlanBuild.scaleChoice(estimate(81, .high), rasterScale: 1, current: 80, calibrated: true).note.contains("confirm"))
        // Guesses and drawings not to scale never change it.
        #expect(PlanBuild.scaleChoice(estimate(100, .low), rasterScale: 1, current: 50, calibrated: false).apply == nil)
        #expect(PlanBuild.scaleChoice(estimate(100, .low, source: .doorWidths), rasterScale: 1, current: 50, calibrated: false).apply == nil)
        let skewed = PlanBuild.scaleChoice(estimate(100, .low, notToScale: true), rasterScale: 1, current: 50, calibrated: false)
        #expect(skewed.apply == nil && skewed.note.contains("not be drawn to scale"))
        #expect(PlanBuild.scaleChoice(nil, rasterScale: 1, current: 50, calibrated: false).apply == nil)
    }

    @Test("A build sets the scale from the dimensions, keeps placed cameras over the plan, and undoes in one step")
    func applyBuild() throws {
        // A plan whose dimensions agree (most do; some have a single dimension, a guess).
        var picked: (SyntheticPlan, RecognitionResult)?
        for seed in [3, 4, 16, 34, 36, 43] as [UInt64] {
            let plan = SyntheticPlanGenerator.make(seed: seed, options: .small)
            let result = try PlanRecognizer.run(image: plan.image, text: plan.truth.text).result
            if let s = result.scale, s.confidence != .low { picked = (plan, result); break }
        }
        let (plan, result) = try #require(picked)
        let scale = try #require(result.scale)
        #expect(abs(scale.pixelsPerMeter / plan.truth.pixelsPerMeter - 1) < 0.02)

        var project = ProjectModel(canvasMode: .floorPlan)
        project.cameras = [CameraNode(name: "Cam", position: CGPoint(x: 2, y: 3))]
        let store = ProjectStore(project: project)
        let undoManager = UndoManager()
        undoManager.groupsByEvent = false
        store.attachUndoManager(undoManager)
        undoManager.beginUndoGrouping()
        store.applyBuild(result, rasterScale: 1)
        store.commitPendingUndo()
        undoManager.endUndoGrouping()

        #expect(abs(store.project.pixelsPerMeter - scale.pixelsPerMeter) < 1e-9)
        // The camera sits over the same plan pixel: 2 m at 50 px/m is 100 px.
        let camera = try #require(store.project.cameras.first)
        #expect(abs(camera.position.x * store.project.pixelsPerMeter - 100) < 1e-6)
        #expect(!store.project.walls.isEmpty && !store.project.doors.isEmpty)
        #expect(store.planBuildReport?.message.contains("Scale set from the plan's dimensions") == true)
        // The outline is built at true size, within a few percent.
        let xs = store.project.walls.flatMap { [$0.start.x, $0.end.x] }
        let truthXs = plan.truth.walls.flatMap { [$0.start.x, $0.end.x] }.map { $0 / plan.truth.pixelsPerMeter }
        #expect(abs((xs.max()! - xs.min()!) / (truthXs.max()! - truthXs.min()!) - 1) < 0.05)

        undoManager.undo()
        #expect(store.project.walls.isEmpty && store.project.doors.isEmpty)
        #expect(store.project.pixelsPerMeter == ProjectModel.defaultPixelsPerMeter)
    }
}

@Suite("Plan recognition: scale from dimensions", .serialized)
struct ScaleTests {
    @Test("Dimension labels in mm, m, cm and feet and inches")
    func parse() {
        #expect(DimensionParser.parse("14 810") == .integer(14810))
        #expect(DimensionParser.parse("9000") == .integer(9000))
        #expect(DimensionParser.parse("5,72") == .meters(5.72, unit: "m"))
        #expect(DimensionParser.parse("14.00") == .meters(14, unit: "m"))
        #expect(DimensionParser.parse("14.810") == .meters(14.81, unit: "m"))
        if case .meters(let m, "ft-in") = DimensionParser.parse("12'-6\"") { #expect(abs(m - 3.81) < 1e-9) } else { Issue.record("12'-6\"") }
        if case .meters(let m, "ft-in") = DimensionParser.parse("3 1/2\"") { #expect(abs(m - 0.0889) < 1e-9) } else { Issue.record("3 1/2\"") }
        for label in ["13,11 m2", "A:13,84 m²", "1:100", "Bedroom", "PLAN", ""] { #expect(DimensionParser.parse(label) == nil) }
    }

    @Test("Scale from dimension lines on generated plans", arguments: [3, 16, 34] as [UInt64])
    func synthetic(seed: UInt64) throws {
        let plan = SyntheticPlanGenerator.make(seed: seed, options: .small)
        let result = try PlanRecognizer.run(image: plan.image, text: plan.truth.text).result
        let scale = try #require(result.scale)
        // Right within 2%, or honestly marked as a guess.
        #expect(abs(scale.pixelsPerMeter / plan.truth.pixelsPerMeter - 1) <= 0.02 || scale.confidence == .low)
    }
}

