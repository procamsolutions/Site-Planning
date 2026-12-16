import SwiftUI

/// File › Build Walls and Doors from Floor Plan: finds the plan's walls and doors on the device
/// and adds them as ordinary, editable walls and doors.
struct BuildFromPlanCommands: Commands {
    @FocusedValue(\.projectStore) private var store

    var body: some Commands {
        CommandGroup(after: .importExport) {
            Button(store?.isRecognizingPlan == true ? "Finding Walls and Doors…" : "Build Walls and Doors from Floor Plan") {
                store?.buildWallsFromFloorPlan()
            }
            .keyboardShortcut("b", modifiers: [.command, .option])
            .disabled(store?.canBuildFromFloorPlan != true)
        }
    }
}

/// The same command in the sidebar, under Import Floor Plan (and on iPad, which has no menu bar).
struct BuildFromPlanButton: View {
    @Bindable var store: ProjectStore

    var body: some View {
        Button(store.isRecognizingPlan ? "Finding Walls and Doors…" : "Build Walls and Doors",
               systemImage: "square.3.layers.3d") {
            store.buildWallsFromFloorPlan()
        }
        .disabled(!store.canBuildFromFloorPlan)
        .help("Finds the walls and doors on the floor plan and adds them, in 2D and 3D. Undo removes them.")
    }
}

/// The summary shown after a build (or why it couldn't be done).
struct PlanBuildReport: Equatable, Sendable {
    var title: String
    var message: String
}

extension ProjectStore {
    var canBuildFromFloorPlan: Bool {
        project.canvasMode == .floorPlan && floorPlanImage != nil && !isRecognizingPlan
    }

    /// Reads the floor plan's text, finds its walls and doors on the device, and replaces this
    /// floor's walls with them in one undoable step. They are ordinary walls and doors, editable
    /// like hand-drawn ones. If nobody has calibrated the plan and its dimensions agree, its
    /// scale is set from them first. Shows 2D and 3D side by side.
    func buildWallsFromFloorPlan() {
        guard canBuildFromFloorPlan, let image = floorPlanImage else { return }
        let isPDF = project.floorPlanImageData.map(PlanRasterizer.isPDF) ?? false
        guard let raster = PlanRasterizer.rasterize(image, pixelSize: floorPlanPixelSize, isPDF: isPDF) else {
            planBuildReport = PlanBuildReport(title: "Couldn’t Build Walls", message: "This floor plan couldn’t be prepared for analysis.")
            return
        }
        isRecognizingPlan = true
        let imageID = floorPlanImageID
        Task {
            let outcome: Result<RecognitionResult, Error> = await Task.detached(priority: .userInitiated) {
                Result {
                    let text = try raster.image.cgImage().map { try VisionTextReader.read($0) } ?? []
                    return try PlanRecognizer.run(image: raster.image, text: text).result
                }
            }.value
            isRecognizingPlan = false
            // The plan changed while we were working: the result no longer applies.
            guard imageID == floorPlanImageID else { return }
            switch outcome {
            case .failure(let error):
                planBuildReport = PlanBuildReport(title: "Couldn’t Build Walls", message: error.localizedDescription)
            case .success(let result):
                applyBuild(result, rasterScale: raster.scale)
            }
        }
    }

    /// Puts a recognition result into the project as one undoable change.
    func applyBuild(_ result: RecognitionResult, rasterScale: Double) {
        var updated = project
        let scale = PlanBuild.scaleChoice(result.scale, rasterScale: rasterScale, current: project.pixelsPerMeter,
                                          calibrated: project.pixelsPerMeter != ProjectModel.defaultPixelsPerMeter)
        if let ppm = scale.apply {
            // Everything already placed stays over the same spot of the plan.
            updated.recalibrateKeepingPixelPositions(pixelDistance: ppm, realDistanceMeters: 1)
        }
        let built = PlanBuild.build(result, options: .init(
            rasterScale: rasterScale, pixelsPerMeter: updated.pixelsPerMeter, floorID: currentFloorID,
            wallHeightMeters: currentFloor?.heightMeters ?? 2.8))
        guard !built.walls.isEmpty else {
            planBuildReport = PlanBuildReport(title: "No Walls Found",
                                              message: result.warnings.first ?? "No walls were found on this floor plan.")
            return
        }
        let fallback = updated.defaultFloorID
        let replaced = Set(updated.walls.filter { ($0.floorID ?? fallback) == currentFloorID }.map(\.id))
        updated.walls.removeAll { replaced.contains($0.id) }
        updated.doors.removeAll { replaced.contains($0.wallID) }
        updated.windows.removeAll { replaced.contains($0.wallID) }
        updated.walls += built.walls
        updated.doors += built.doors
        project = updated
        selection = nil
        viewMode = .split

        let doorCount = built.doors.filter { $0.kind != .opening }.count
        let openings = built.doors.count - doorCount
        var found = "Found \(built.walls.count) \(built.walls.count == 1 ? "wall" : "walls") and \(doorCount) \(doorCount == 1 ? "door" : "doors")"
        if openings > 0 { found += ", plus \(openings) doorless \(openings == 1 ? "opening" : "openings")" }
        planBuildReport = PlanBuildReport(title: "Walls and Doors Built", message: """
            \(found). \(scale.note)

            Click any wall or door to move, edit or delete it. Undo removes the whole build.
            """)
    }
}
