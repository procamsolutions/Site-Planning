import SwiftUI
import Combine
import UniformTypeIdentifiers

extension UTType {
    /// `.camplan` project files. Declared in Info.plist under UTExportedTypeDeclarations.
    nonisolated static let cameraPlan = UTType(exportedAs: "devplaceholder.oi5xj697.myapp.camplan")
}

/// Lock-protected copy of the latest project, readable from any thread.
nonisolated final class ProjectSnapshotBox: @unchecked Sendable {
    private let lock = NSLock()
    private var value: ProjectModel
    private var history: [ProjectActivity]

    init(_ project: ProjectModel) {
        value = project
        history = project.activity
    }

    var project: ProjectModel {
        get { lock.withLock { value } }
        set { lock.withLock { value = newValue } }
    }

    /// The project's history, kept apart from the model so undo never rewinds it.
    var activity: [ProjectActivity] {
        get { lock.withLock { history } }
        set { lock.withLock { history = newValue } }
    }

    /// The history entry being written (the store summarises it once editing pauses). A save
    /// before then summarises it here, so the newest changes are never left out of the file.
    typealias PendingEntry = ProjectActivity.Pending
    private var pendingEntry: PendingEntry?

    var pending: PendingEntry? {
        get { lock.withLock { pendingEntry } }
        set { lock.withLock { pendingEntry = newValue } }
    }

    /// What's saved: the model with its history, including the entry still being written.
    var saved: ProjectModel {
        lock.withLock {
            var project = value
            project.activity = ProjectActivity.merging(pendingEntry, into: history, current: value)
            return project
        }
    }
}

/// `.camplan` document. Uses `ReferenceFileDocument` so the app runs on macOS 14 and later.
///
/// SwiftUI reads and writes files on a background thread, while all editing state lives in the
/// main-actor `ProjectStore`. This wrapper decodes the file in the background, then hands the
/// model to a store created on the main actor when the window opens. Unsaved-change tracking
/// and autosave come from the store's undo registrations.
nonisolated final class CamPlanDocument: ReferenceFileDocument, @unchecked Sendable {
    typealias Snapshot = ProjectModel

    static var readableContentTypes: [UTType] { [.cameraPlan] }

    /// The model read from disk (or empty for a new project); seeds the store.
    private let initialProject: ProjectModel

    /// Thread-safe copy of the store's model that saving reads from. SwiftUI calls `snapshot`
    /// on a background thread while the main thread waits for the save, so it must never
    /// block on the main thread (that deadlocks and shows the spinning beach ball).
    private let snapshotBox: ProjectSnapshotBox

    /// Live editing state. Only touched on the main actor, which is why the class can be
    /// `@unchecked Sendable`.
    @MainActor lazy var store: ProjectStore = {
        let store = ProjectStore(project: initialProject)
        store.snapshotBox = snapshotBox
        return store
    }()

    init() {
        initialProject = ProjectModel()
        snapshotBox = ProjectSnapshotBox(initialProject)
    }

    /// Called on a background thread when a file is opened.
    required init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        initialProject = try CamPlanFile.decode(data)
        snapshotBox = ProjectSnapshotBox(initialProject)
    }

    /// Captures the current model from the thread-safe mirror; safe on any thread.
    func snapshot(contentType: UTType) throws -> ProjectModel {
        snapshotBox.saved
    }

    /// Called on a background thread to serialize the snapshot.
    func fileWrapper(snapshot: ProjectModel, configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: try CamPlanFile.encode(snapshot))
    }
}

// MARK: - Undo

/// SwiftUI detects unsaved changes (and autosaves) through the undo stack, so every model
/// change must register an undo action. Rapid changes — like the frames of a drag — are
/// coalesced into one undo step.
extension ProjectStore {
    private static let undoCoalescingDelay: Duration = .milliseconds(350)

    /// Connects the window's undo manager. Call from the document's root view.
    func attachUndoManager(_ undoManager: UndoManager?) {
        self.undoManager = undoManager
    }

    /// Called from `project`'s `didSet`.
    func recordUndoableChange(from oldValue: ProjectModel) {
        guard !isRestoringUndoState, undoManager != nil else { return }
        if pendingUndoBaseline == nil { pendingUndoBaseline = oldValue }
        pendingUndoCommit?.cancel()
        pendingUndoCommit = Task { [weak self] in
            try? await Task.sleep(for: Self.undoCoalescingDelay)
            guard !Task.isCancelled else { return }
            self?.commitPendingUndo()
        }
    }

    /// Registers any in-flight coalesced change immediately (e.g. before undo).
    func commitPendingUndo() {
        pendingUndoCommit?.cancel()
        pendingUndoCommit = nil
        guard let baseline = pendingUndoBaseline, let undoManager else { return }
        pendingUndoBaseline = nil
        registerRestore(to: baseline, on: undoManager)
    }

    /// Registers an action that restores `state`; when it runs it registers the inverse,
    /// which gives redo for free.
    private func registerRestore(to state: ProjectModel, on undoManager: UndoManager) {
        undoManager.registerUndo(withTarget: self) { store in
            let current = store.project
            store.replaceProjectWithoutUndo(state)
            store.registerRestore(to: current, on: undoManager)
        }
    }

    /// Replaces the model without recording undo (file loads and undo/redo themselves).
    func replaceProjectWithoutUndo(_ newProject: ProjectModel) {
        let imageChanged = newProject.floorPlanImageData != project.floorPlanImageData
        isRestoringUndoState = true
        project = newProject
        isRestoringUndoState = false
        if imageChanged { reloadFloorPlanImage() }
        if project.floor(id: currentFloorID) == nil { currentFloorID = project.defaultFloorID }
        floorPlanViewport.rotation = CGFloat(project.floorPlanRotationDegrees * .pi / 180)
        // Drop selections or drafts that refer to items that no longer exist.
        if let selection, !project.contains(selection) { self.selection = nil }
        cancelInProgressDrawing()
    }
}

extension ProjectModel {
    func contains(_ selection: CanvasSelection) -> Bool {
        switch selection {
        case .camera(let id): cameras.contains { $0.id == id }
        case .recorder(let id): recorders.contains { $0.id == id }
        case .device(let id): devices.contains { $0.id == id }
        case .cable(let id): cableRuns.contains { $0.id == id }
        case .wall(let id): walls.contains { $0.id == id }
        case .photo(let id): photos.contains { $0.id == id }
        case .door(let id): doors.contains { $0.id == id }
        }
    }
}
