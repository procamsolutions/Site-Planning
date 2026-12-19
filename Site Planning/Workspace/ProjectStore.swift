import SwiftUI
import Observation

/// The active canvas editing tool.
enum CanvasTool: String, CaseIterable, Identifiable {
    case select, camera, device, recorder, cable, wall, door, reference

    var id: Self { self }

    var title: String {
        switch self {
        case .select: "Select"
        case .camera: "Add Camera"
        case .device: "Add Office Device"
        case .recorder: "Add DVR/NVR"
        case .cable: "Route Cable"
        case .wall: "Draw Wall"
        case .door: "Add Door"
        case .reference: "Reference Line"
        }
    }

    var systemImage: String {
        switch self {
        case .select: "cursorarrow"
        case .camera: "video"
        case .device: "printer"
        case .recorder: "server.rack"
        case .wall: "square.split.diagonal"
        case .door: "door.left.hand.open"
        case .cable: "cable.connector"
        case .reference: "ruler"
        }
    }
}

/// What the center pane shows.
enum WorkspaceViewMode: String, CaseIterable, Identifiable {
    case plan = "2D Plan"
    case blueprint = "3D Blueprint"
    case split = "Split View"

    var id: Self { self }

    var systemImage: String {
        switch self {
        case .plan: "square.grid.3x3"
        case .blueprint: "cube.transparent"
        case .split: "rectangle.split.2x1"
        }
    }
}

/// How the Add Camera tool mounts new cameras.
enum NewCameraMount: String, CaseIterable, Identifiable {
    /// On a wall when placed near one, otherwise on a pole.
    case auto = "Auto"
    case ceiling = "Ceiling"
    case pole = "Pole"

    var id: Self { self }
}

/// Where a cable being routed started.
enum CableEndpoint: Hashable {
    case recorder(UUID)
    case camera(UUID)
    /// An office device (printer, phone…); like a camera, it's the far end from the recorder.
    case device(UUID)
    /// An open spot on the plan (a freehand cable).
    case point
}

/// Anything that can be selected on the canvas, in the sidebar, or shown in the inspector.
enum CanvasSelection: Hashable {
    case camera(UUID)
    case recorder(UUID)
    case device(UUID)
    case cable(UUID)
    case wall(UUID)
    case photo(UUID)
    case door(UUID)
    case window(UUID)

    /// Items that can be dragged to a new spot on the plan.
    var isMovable: Bool {
        switch self {
        case .camera, .recorder, .device, .door, .window: true
        case .cable, .wall, .photo: false
        }
    }
}

enum LengthUnit: String, CaseIterable, Identifiable {
    case meters = "m"
    case feet = "ft"

    var id: Self { self }

    func toMeters(_ value: Double) -> Double {
        self == .meters ? value : value / CableRun.metersToFeet
    }
}

/// Editor state for one open project: the model plus selection, tools and in-progress drawing.
@Observable
final class ProjectStore {
    var project: ProjectModel {
        didSet {
            snapshotBox?.project = project
            recordUndoableChange(from: oldValue)
        }
    }

    /// Mirror of `project` that the document reads on its background save thread.
    @ObservationIgnored var snapshotBox: ProjectSnapshotBox?

    // MARK: Undo bookkeeping (see ProjectDocument.swift)
    @ObservationIgnored weak var undoManager: UndoManager?
    @ObservationIgnored var pendingUndoBaseline: ProjectModel?
    @ObservationIgnored var pendingUndoCommit: Task<Void, Never>?
    @ObservationIgnored var isRestoringUndoState = false

    /// Smart Measure: exact dimensions, captured readings and guided surveys.
    let smart = SmartMeasureModel()

    /// Presents the Export Installation Package sheet.
    var isExportSheetPresented = false

    var selection: CanvasSelection? {
        didSet {
            if case .wall = selection {} else {
                extraSelectedWallIDs.removeAll()
                isMultiSelecting = false
            }
        }
    }
    /// Touch-friendly ⇧: while on, tapping walls adds them to (or removes them from) the selection.
    var isMultiSelecting = false
    /// Walls ⇧- or ⌘-clicked in addition to the selected wall, so several can be edited at once.
    private(set) var extraSelectedWallIDs: Set<UUID> = []

    /// Every selected wall: the selected one plus any added with ⇧ or ⌘.
    var selectedWallIDs: Set<UUID> {
        guard case .wall(let id) = selection else { return [] }
        return extraSelectedWallIDs.union([id])
    }
    var tool: CanvasTool = .select {
        didSet {
            if oldValue != tool {
                previousTool = oldValue
                // Right-click undo only reaches back through this session with the wall tool.
                placedWallIDs = []
                if tool != .door { doorTemplate = nil; windowTemplate = nil }
            }
            cancelInProgressDrawing()
        }
    }

    /// Walls placed since Draw Wall was picked, newest last, for right-click "remove last wall".
    private(set) var placedWallIDs: [UUID] = []

    /// With Draw Wall: there's a wall from this session to take back.
    var canRemoveLastWall: Bool {
        tool == .wall && placedWallIDs.contains { id in project.walls.contains { $0.id == id } }
    }

    /// Removes the most recently placed wall (and the doors and windows on it) and picks drawing
    /// up again from its start, so the chain continues from there.
    func removeLastPlacedWall() {
        while let id = placedWallIDs.popLast() {
            guard let wall = project.walls.first(where: { $0.id == id }) else { continue }
            project.walls.removeAll { $0.id == id }
            project.doors.removeAll { $0.wallID == id }
            project.windows.removeAll { $0.wallID == id }
            if selectedWallIDs.contains(id) { selection = nil }
            pendingWallStart = wall.start
            if wallChainStart == nil { wallChainStart = wall.start }
            return
        }
    }

    /// A door picked with Add Door / Window: new doors of its kind copy its size and swing.
    var doorTemplate: Door?
    /// A window picked with Add Door / Window: new windows copy its size, sill and style.
    var windowTemplate: WallWindow?

    /// The tool used before the current one, for Apple Pencil's "switch to last used tool".
    private(set) var previousTool: CanvasTool = .select

    /// Flips between the current and previous tool (Apple Pencil double-tap or squeeze).
    func switchToPreviousTool() {
        tool = previousTool == tool ? .select : previousTool
    }

    /// A wall chain or cable is being drawn (Return finishes it, Esc cancels).
    var isDrawingLine: Bool {
        (tool == .wall && pendingWallStart != nil) || isRoutingCable
    }

    /// Return: ends the wall chain at its last corner, or the cable at its last point.
    func finishDrawingFromKeyboard() {
        if tool == .wall, pendingWallStart != nil {
            finishWallChain()
        } else if isRoutingCable {
            finishOpenCable()
        }
    }

    /// `true` while a finger or Apple Pencil is down aiming the next wall or cable point on
    /// iPad; hover updates are ignored meanwhile.
    var isTouchAiming = false

    /// Last cursor location over the canvas, in meters.
    var cursorMeters: CGPoint?

    /// Bumped by every click on the plan, so the canvas takes keyboard focus and Delete / Return
    /// reach it (otherwise they go to whatever had focus before, like the sidebar or a text field).
    private(set) var canvasFocusRequests = 0

    // MARK: Display options
    var showCameraCallouts = true
    var showDeviceCallouts = true
    var showRecorderBadges = true
    var showCoverage = true

    /// Kind of wall the Draw Wall tool creates.
    var newWallKind: WallKind = .fullWall
    /// Thickness of new walls, in meters.
    var newWallThickness: Double = WallSegment.defaultThicknessMeters
    /// Color for new walls; `nil` = automatic (dark on floor plans, white on satellite).
    var newWallColor: PlanColor?
    /// Cable type and color for new runs drawn with Route Cable (`nil` color = type's color).
    var newCableType: CableType = .cat6
    var newCableColor: PlanColor?
    /// Kind of door the Add Door tool places.
    var newDoorKind: DoorKind = .single
    /// The Add Door tool places a window instead of a door.
    var placesWindow = false
    /// With `placesWindow`: new windows are double (two units with a center mullion).
    var newWindowIsDouble = false
    /// Mount for cameras placed with Add Camera.
    var newCameraMount: NewCameraMount = .auto
    /// Kind of device the Add Office Device tool places.
    var newDeviceKind: OfficeDeviceKind = .printer

    // MARK: 3D blueprint
    var viewMode: WorkspaceViewMode = .plan
    /// A floor-plan recognition run is in progress.
    var isRecognizingPlan = false
    /// What the last Build Walls and Doors found, or why it couldn't, for the summary alert.
    var planBuildReport: PlanBuildReport?
    var blueprintOptions = BlueprintOptions()
    /// Shows the selected camera's simulated first-person feed in the inspector.
    var isCameraFeedPreviewActive = false
    /// Satellite snapshot under the 3D grid in map mode.
    var mapUnderlay: BlueprintUnderlay?
    /// SceneKit scene shared by the 3D view and the camera-feed preview; created on first use.
    @ObservationIgnored lazy var blueprint = BlueprintSceneController()

    /// The 3D scene only needs rebuilding while something is showing it.
    var isBlueprintVisible: Bool { viewMode != .plan || isCameraFeedPreviewActive }

    // MARK: Map state
    var isMapLocked = false
    /// Most recent settled map region, reported by the map canvas.
    var mapVisibleRegion: MapRegion?

    // MARK: In-progress drawing
    private(set) var pendingWallStart: CGPoint?
    /// First corner of the wall chain being drawn, so closing a shape can end it.
    private var wallChainStart: CGPoint?
    /// Where the cable being routed started; routing works from either end.
    private(set) var pendingCableStart: CableEndpoint?
    /// Route so far, beginning at the start endpoint.
    private(set) var pendingCablePoints: [CGPoint] = []
    private(set) var referenceStart: CGPoint?
    private(set) var referenceEnd: CGPoint?

    // MARK: Calibration input
    var referenceLength: Double = 10
    /// Starts in the app's display units (feet by default).
    var referenceUnit: LengthUnit = UnitSettings.shared.system == .feet ? .feet : .meters

    // MARK: Floor plan
    private(set) var floorPlanImage: PlatformImage?
    /// Floor-plan size in image pixels (PDF pages use their point size).
    private(set) var floorPlanPixelSize: CGSize = .zero
    /// Changes whenever a different floor-plan image is loaded.
    private(set) var floorPlanImageID = UUID()
    /// Zoom/pan of the floor-plan canvas; lives here so it survives switching canvas modes.
    var floorPlanViewport = CanvasViewport()
    /// Set when a new image loads; the canvas fits it once it knows its size.
    var floorPlanNeedsFit = true
    var isImporterPresented = false
    var importErrorMessage: String?

    // MARK: Floors
    /// The floor shown and edited on the canvas and in the 3D view.
    var currentFloorID: UUID? {
        didSet {
            guard currentFloorID != oldValue else { return }
            cancelInProgressDrawing()
            // Keep the selection only if it's still visible (photos are listed for all floors).
            if let selection, !floorProject.contains(selection), !isPhoto(selection) { self.selection = nil }
            extraSelectedWallIDs.removeAll()
        }
    }

    // MARK: Site photos
    /// Presents the Add Photos file picker; new photos link to `photoImportSubject`.
    var isPhotoImporterPresented = false
    var photoImportSubject: PhotoSubject?
    /// Photo waiting to be pinned by the next canvas click.
    var pendingPhotoPinID: UUID?
    @ObservationIgnored private var thumbnailCache: [UUID: PlatformImage] = [:]

    init(project: ProjectModel = ProjectModel()) {
        var project = project
        project.assignMissingFloors()
        self.project = project
        currentFloorID = project.defaultFloorID
        smart.store = self
        floorPlanViewport.rotation = CGFloat(project.floorPlanRotationDegrees * .pi / 180)
        reloadFloorPlanImage()
    }

    // MARK: Floor-plan rotation

    /// Rotates the floor plan on screen about `pivot` (the canvas center), normalized to ±180°.
    func setFloorPlanRotation(_ degrees: Double, pivot: CGPoint) {
        var normalized = degrees.truncatingRemainder(dividingBy: 360)
        if normalized > 180 { normalized -= 360 } else if normalized <= -180 { normalized += 360 }
        project.floorPlanRotationDegrees = normalized
        floorPlanViewport.setRotation(CGFloat(normalized * .pi / 180), pivot: pivot)
    }

    // MARK: Derived state

    var currentFloor: Floor? { project.floor(id: currentFloorID) }

    /// Only what's on the current floor, for drawing it in 2D and 3D.
    var floorProject: ProjectModel { project.scoped(to: currentFloorID) }

    /// Cameras, recorders and office devices on other floors, offered as cable endpoints so a
    /// camera or printer upstairs can be wired to an NVR in the basement.
    var otherFloorsDevices: (cameras: [CameraNode], recorders: [RecorderNode], devices: [OfficeDevice]) {
        let fallback = project.defaultFloorID
        return (
            project.cameras.filter { ($0.floorID ?? fallback) != currentFloorID },
            project.recorders.filter { ($0.floorID ?? fallback) != currentFloorID },
            project.devices.filter { ($0.floorID ?? fallback) != currentFloorID }
        )
    }

    /// Walls on the other floors, drawn faintly on the canvas to help line floors up.
    var otherFloorsWalls: [WallSegment] {
        let fallback = project.defaultFloorID
        return project.walls.filter { ($0.floorID ?? fallback) != currentFloorID }
    }

    /// Placement needs a meter grid: a loaded floor plan, the blank grid, or a satellite map (locked or not —
    /// the grid is anchored to the map's geography, so items stay put as the map moves).
    var canPlaceItems: Bool {
        switch project.canvasMode {
        case .floorPlan: floorPlanImage != nil
        case .blank: true
        case .map: project.mapOrigin != nil || mapVisibleRegion != nil
        }
    }

    /// Anchors the satellite map's meter grid before the first item is placed on it.
    func anchorMapIfNeeded() {
        if project.canvasMode == .map, project.mapOrigin == nil { reanchorMapOrigin() }
    }

    var referenceLengthMeters: Double? {
        guard let start = referenceStart, let end = referenceEnd else { return nil }
        return Double(hypot(end.x - start.x, end.y - start.y))
    }

    var canApplyCalibration: Bool {
        project.canvasMode == .floorPlan && (referenceLengthMeters ?? 0) > 0 && referenceLength > 0
    }

    /// Hint for the status bar, in the wording of the current device (click vs. tap).
    var statusHint: String {
        PlatformInfo.isTouchDevice ? Self.touchWording(pointerHint) : pointerHint
    }

    /// Rewrites a mouse-and-keyboard hint for touch: tap instead of click, and the Done button
    /// in place of Return/Esc.
    static func touchWording(_ hint: String) -> String {
        hint.replacingOccurrences(of: "Return or Esc to finish", with: "Done to finish")
            .replacingOccurrences(of: "Return or click the last point to end here", with: "Done or tap the last point to end here")
            .replacingOccurrences(of: " · Esc cancels", with: " · Cancel stops")
            .replacingOccurrences(of: " · Esc to cancel", with: "")
            .replacingOccurrences(of: " · hold ⇧ to snap to 45°", with: "")
            .replacingOccurrences(of: " · right-click removes the last wall", with: "")
            .replacingOccurrences(of: " (⇧ 45°)", with: "")
            .replacingOccurrences(of: " (⌥ to place freely)", with: "")
            .replacingOccurrences(of: "Click to continue", with: "Slide to aim, lift to place")
            .replacingOccurrences(of: "Click to add bends", with: "Slide to aim, lift to add a bend")
            .replacingOccurrences(of: "Click", with: "Tap")
            .replacingOccurrences(of: "click", with: "tap")
    }

    private var pointerHint: String {
        if pendingPhotoPinID != nil {
            return "Click the plan where the photo was taken · Esc to cancel"
        }
        switch tool {
        case .select: return "Click to select · drag to move · drag the handle to rotate"
        case .camera:
            return newCameraMount == .ceiling
                ? "Click to place a ceiling camera"
                : "Click to place a camera · near a wall it mounts on the wall (⌥ to place freely)"
        case .device: return "Click to place a \(newDeviceKind.title.lowercased()) · choose the device type in the tool options"
        case .recorder: return "Click to place a DVR/NVR"
        case .wall:
            return pendingWallStart == nil
                ? "Click to start a \(newWallKind.rawValue.lowercased())"
                : "Click to continue · hold ⇧ to snap to 45° · right-click removes the last wall · Return or Esc to finish"
        case .cable:
            switch pendingCableStart {
            case nil:
                return "Click a camera, device, recorder, or anywhere on the plan to start a cable"
            case .recorder:
                return "Click to add bends (⇧ 45°) · click a camera or device to finish · Return or click the last point to end here · Esc cancels"
            case .camera, .device:
                return "Click to add bends (⇧ 45°) · click a recorder to finish · Return or click the last point to end here · Esc cancels"
            case .point:
                return "Click to add bends (⇧ 45°) · click a camera, device or recorder to attach · Return or click the last point to end here · Esc cancels"
            }
        case .door:
            if placesWindow {
                if windowTemplate?.isDouble == newWindowIsDouble, windowTemplate != nil {
                    return "Click walls to add copies of the picked window · click another window or door to copy it instead"
                }
                return "Click on a wall to add a \(newWindowIsDouble ? "double window" : "window") · click an existing window or door to copy its size"
            }
            if doorTemplate?.kind == newDoorKind {
                return "Click walls to add copies of the picked \(newDoorKind.rawValue.lowercased()) · click another door or window to copy it instead"
            }
            return "Click on a wall to add a \(newDoorKind.rawValue.lowercased()) · click an existing door or window to copy its size"
        case .reference:
            return referenceStart == nil || referenceEnd != nil ? "Click the first reference point" : "Click the second reference point"
        }
    }

    // MARK: Canvas interaction

    /// The point the next wall or cable segment starts from, if one is being drawn.
    var draftAnchor: CGPoint? {
        switch tool {
        case .wall: pendingWallStart
        case .cable: pendingCableStart == nil ? nil : pendingCablePoints.last
        default: nil
        }
    }

    /// Walls and cable bends go at any angle; with `snap` (⇧ held) the point snaps to 45° steps
    /// from the previous point.
    ///
    /// Wall points within `joinRadius` meters of an existing wall join it, so corners and
    /// T-junctions connect without gaps.
    func snappedDraftPoint(_ point: CGPoint, snap: Bool, joinRadius: Double = 0) -> CGPoint {
        var result = point
        if snap, let anchor = draftAnchor { result = RouteGeometry.snap(point, from: anchor) }
        if tool == .wall, joinRadius > 0, let joined = wallJoinPoint(near: result, radius: joinRadius) {
            result = joined
        }
        return result
    }

    /// The nearest existing wall endpoint within `radius` meters, else the nearest point along a
    /// wall's body (a T-junction), else `nil`.
    private func wallJoinPoint(near point: CGPoint, radius: Double) -> CGPoint? {
        func distance(_ a: CGPoint, _ b: CGPoint) -> Double { Double(hypot(a.x - b.x, a.y - b.y)) }

        // Only walls on this floor: other floors are shown, but new walls never join them.
        let walls = floorProject.walls
        let endpoint = walls
            .flatMap { [$0.start, $0.end] }
            .min { distance($0, point) < distance($1, point) }
        if let endpoint, distance(endpoint, point) <= radius { return endpoint }

        var best: (point: CGPoint, distance: Double)?
        for wall in walls {
            let ab = CGPoint(x: wall.end.x - wall.start.x, y: wall.end.y - wall.start.y)
            let lengthSquared = ab.x * ab.x + ab.y * ab.y
            guard lengthSquared > 0 else { continue }
            let t = min(max(((point.x - wall.start.x) * ab.x + (point.y - wall.start.y) * ab.y) / lengthSquared, 0), 1)
            let foot = CGPoint(x: wall.start.x + ab.x * t, y: wall.start.y + ab.y * t)
            let d = distance(foot, point)
            if d <= radius, d < (best?.distance ?? .infinity) { best = (foot, d) }
        }
        return best?.point
    }

    /// Handles a click on empty canvas space at `point` (meters).
    /// `snapAngle` snaps walls and cable bends to 45° steps (⇧ held); `joinRadius` is the
    /// wall auto-connect distance in meters.
    func handleCanvasClick(at rawPoint: CGPoint, snapAngle: Bool = false, joinRadius: Double = 0) {
        canvasFocusRequests += 1
        if let photoID = pendingPhotoPinID {
            guard canPlaceItems else { return }
            anchorMapIfNeeded()
            pin(photoID, at: rawPoint)
            return
        }
        guard tool == .select || tool == .reference || canPlaceItems else { return }
        if tool != .select { anchorMapIfNeeded() }
        let point = snappedDraftPoint(rawPoint, snap: snapAngle, joinRadius: joinRadius)
        switch tool {
        case .select:
            selection = nil
        case .camera:
            addCamera(at: point, wallSnapRadius: joinRadius)
        case .device:
            addDevice(at: point)
        case .recorder:
            addRecorder(at: point)
        case .wall:
            if let start = pendingWallStart {
                guard start != point else { return }
                let wall = WallSegment(
                    start: start, end: point, kind: newWallKind,
                    thicknessMeters: newWallThickness, color: newWallColor, floorID: currentFloorID
                )
                project.walls.append(wall)
                placedWallIDs.append(wall.id)
                // Chain walls so rooms can be traced with consecutive clicks; closing the shape
                // back on its first corner ends the chain.
                if point == wallChainStart {
                    pendingWallStart = nil
                    wallChainStart = nil
                } else {
                    pendingWallStart = point
                }
            } else {
                pendingWallStart = point
                wallChainStart = point
            }
        case .cable:
            guard pendingCableStart != nil, let last = pendingCablePoints.last else {
                // A click on open plan starts a freehand cable.
                pendingCableStart = .point
                pendingCablePoints = [point]
                return
            }
            // Clicking the last point again (a double-click) ends the cable there.
            if Double(hypot(point.x - last.x, point.y - last.y)) <= max(joinRadius, 0.01) {
                finishOpenCable()
            } else {
                pendingCablePoints.append(point)
            }
        case .door:
            addDoor(near: rawPoint, radius: joinRadius)
        case .reference:
            if referenceStart == nil || referenceEnd != nil {
                referenceStart = point
                referenceEnd = nil
            } else {
                referenceEnd = point
            }
        }
    }

    // MARK: Doors

    /// The nearest wall on the current floor within `radius` meters of `point`, and the distance
    /// along it of the closest point.
    func nearestWall(to point: CGPoint, radius: Double) -> (wall: WallSegment, offset: Double)? {
        var best: (wall: WallSegment, offset: Double, distance: Double)?
        for wall in floorProject.walls {
            let length = wall.lengthMeters
            guard length > 0 else { continue }
            let dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y
            let t = min(max(Double(((point.x - wall.start.x) * dx + (point.y - wall.start.y) * dy) / (dx * dx + dy * dy)), 0), 1)
            let foot = CGPoint(x: wall.start.x + dx * CGFloat(t), y: wall.start.y + dy * CGFloat(t))
            let distance = max(0, Double(hypot(point.x - foot.x, point.y - foot.y)) - wall.thicknessMeters / 2)
            if distance <= radius, distance < (best?.distance ?? .infinity) { best = (wall, t * length, distance) }
        }
        return best.map { ($0.wall, $0.offset) }
    }

    /// What a tap at `point` lands on, for touch screens where a background tap can win over a
    /// thin line's own tap: the nearest camera, recorder or office device within `deviceRadius`, otherwise a
    /// cable or wall within `lineRadius` (all in meters, current floor only).
    func item(at point: CGPoint, deviceRadius: Double, lineRadius: Double) -> CanvasSelection? {
        func distance(_ a: CGPoint, _ b: CGPoint) -> Double { Double(hypot(a.x - b.x, a.y - b.y)) }
        let plan = floorProject
        let devices: [(CanvasSelection, Double)] =
            plan.cameras.map { (.camera($0.id), distance($0.position, point)) } +
            plan.recorders.map { (.recorder($0.id), distance($0.position, point)) } +
            plan.devices.map { (.device($0.id), distance($0.position, point)) }
        if let device = devices.filter({ $0.1 <= deviceRadius }).min(by: { $0.1 < $1.1 }) { return device.0 }

        let doors: [(CanvasSelection, Double)] = plan.doors.compactMap { door in
            guard let wall = plan.walls.first(where: { $0.id == door.wallID }),
                  let geometry = DoorGeometry(door: door, wall: wall) else { return nil }
            let center = CGPoint(x: (geometry.jambStart.x + geometry.jambEnd.x) / 2, y: (geometry.jambStart.y + geometry.jambEnd.y) / 2)
            let reach = max(deviceRadius, door.widthMeters / 2)
            let d = distance(center, point)
            return d <= reach ? (.door(door.id), d) : nil
        }
        if let door = doors.min(by: { $0.1 < $1.1 }) { return door.0 }

        let windows: [(CanvasSelection, Double)] = plan.windows.compactMap { window in
            guard let wall = plan.walls.first(where: { $0.id == window.wallID }),
                  let geometry = WindowGeometry(window: window, wall: wall) else { return nil }
            let center = CGPoint(x: (geometry.jambStart.x + geometry.jambEnd.x) / 2, y: (geometry.jambStart.y + geometry.jambEnd.y) / 2)
            let reach = max(deviceRadius, window.widthMeters / 2)
            let d = distance(center, point)
            return d <= reach ? (.window(window.id), d) : nil
        }
        if let window = windows.min(by: { $0.1 < $1.1 }) { return window.0 }

        func segmentDistance(_ a: CGPoint, _ b: CGPoint) -> Double {
            let dx = b.x - a.x, dy = b.y - a.y
            let lengthSquared = dx * dx + dy * dy
            guard lengthSquared > 0 else { return distance(a, point) }
            let t = min(max(((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared, 0), 1)
            return distance(CGPoint(x: a.x + dx * t, y: a.y + dy * t), point)
        }
        let cable = plan.cableRuns
            .map { run in (run, zip(run.waypoints, run.waypoints.dropFirst()).map { segmentDistance($0, $1) }.min() ?? .infinity) }
            .filter { $0.1 <= lineRadius }
            .min { $0.1 < $1.1 }
        if let cable { return .cable(cable.0.id) }
        if let (wall, _) = nearestWall(to: point, radius: lineRadius) { return .wall(wall.id) }
        return nil
    }

    /// Puts a new door of `newDoorKind` on the nearest wall within `radius` meters, centered where
    /// the wall was clicked. Returns `false` (and adds nothing) when no wall is that close.
    @discardableResult
    func addDoor(near point: CGPoint, radius: Double) -> Bool {
        if placesWindow { return addWindow(near: point, radius: radius) }
        guard let (wall, offset) = nearestWall(to: point, radius: max(radius, 0.05)) else { return false }
        // A picked door of this kind is copied: same width, height and swing.
        let template = doorTemplate.flatMap { $0.kind == newDoorKind ? $0 : nil }
        let width = min(template?.widthMeters ?? newDoorKind.defaultWidthMeters, wall.lengthMeters)
        var door = Door(
            wallID: wall.id, kind: newDoorKind, widthMeters: width,
            centerOffsetMeters: min(max(offset, width / 2), wall.lengthMeters - width / 2)
        )
        if let template {
            door.heightMeters = template.heightMeters
            door.hingeAtStart = template.hingeAtStart
            door.opensLeft = template.opensLeft
        }
        project.doors.append(door)
        selection = .door(door.id)
        return true
    }

    /// Switches to Add Door / Window with `door` as the pattern: each wall clicked gets a copy.
    func copyDoor(_ door: Door) {
        if tool != .door { tool = .door }
        placesWindow = false
        newDoorKind = door.kind
        doorTemplate = door
    }

    /// Switches to Add Door / Window with `window` as the pattern: each wall clicked gets a copy.
    func copyWindow(_ window: WallWindow) {
        if tool != .door { tool = .door }
        placesWindow = true
        newWindowIsDouble = window.isDouble
        windowTemplate = window
    }

    /// Puts a new window on the nearest wall within `radius` meters, centered where the wall was
    /// clicked. Returns `false` (and adds nothing) when no wall is that close.
    @discardableResult
    func addWindow(near point: CGPoint, radius: Double) -> Bool {
        guard let (wall, offset) = nearestWall(to: point, radius: max(radius, 0.05)) else { return false }
        // A picked window of the same style is copied: same width, sill and height.
        let template = windowTemplate.flatMap { $0.isDouble == newWindowIsDouble ? $0 : nil }
        let standardWidth = newWindowIsDouble ? WallWindow.defaultWidthMeters * 1.5 : WallWindow.defaultWidthMeters
        let width = min(template?.widthMeters ?? standardWidth, wall.lengthMeters)
        // Keep the window below the top of its wall.
        let wantedSill = template?.sillHeightMeters ?? WallWindow.defaultSillHeightMeters
        let wantedHeight = template?.heightMeters ?? WallWindow.defaultHeightMeters
        let sill = min(wantedSill, max(wall.heightMeters - wantedHeight - 0.1, 0))
        let height = min(wantedHeight, max(wall.heightMeters - sill - 0.1, 0.2))
        let window = WallWindow(
            wallID: wall.id, widthMeters: width,
            centerOffsetMeters: min(max(offset, width / 2), wall.lengthMeters - width / 2),
            sillHeightMeters: sill, heightMeters: height, isDouble: newWindowIsDouble
        )
        project.windows.append(window)
        selection = .window(window.id)
        return true
    }

    /// Handles a click on an existing item. The cable tool uses items as endpoints.
    /// With `extending` (⇧/⌘-click), walls are added to or removed from a multi-wall selection.
    func handleItemClick(_ item: CanvasSelection, extending: Bool = false) {
        canvasFocusRequests += 1
        if tool == .cable {
            handleCableEndpointClick(item)
            return
        }
        // Add Door / Window: clicking an existing one picks it up as the pattern for new ones.
        if tool == .door {
            if case .door(let id) = item, let door = project.doors.first(where: { $0.id == id }) {
                copyDoor(door)
                selection = item
                return
            }
            if case .window(let id) = item, let window = project.windows.first(where: { $0.id == id }) {
                copyWindow(window)
                selection = item
                return
            }
        }
        if extending, case .wall(let id) = item, case .wall(let primary) = selection {
            if id == primary {
                // Hand the selection to another wall; the only selected wall stays selected.
                if let next = extraSelectedWallIDs.first {
                    extraSelectedWallIDs.remove(next)
                    let remaining = extraSelectedWallIDs
                    selection = .wall(next)
                    extraSelectedWallIDs = remaining
                }
            } else if extraSelectedWallIDs.remove(id) == nil {
                extraSelectedWallIDs.insert(id)
            }
            return
        }
        extraSelectedWallIDs.removeAll()
        selection = item
    }

    /// Selects every wall on the current floor.
    func selectAllWalls() {
        let ids = floorProject.walls.map(\.id)
        guard let first = ids.first else { return }
        selection = .wall(first)
        extraSelectedWallIDs = Set(ids.dropFirst())
    }

    /// Sets a dimension on every selected wall.
    func setSelectedWalls(_ keyPath: WritableKeyPath<WallSegment, Double>, to value: Double) {
        let ids = selectedWallIDs
        for index in project.walls.indices where ids.contains(project.walls[index].id) {
            project.walls[index][keyPath: keyPath] = value
        }
    }

    /// Route Cable works in either direction: click a camera, office device or recorder to start,
    /// then the other end to finish (a recorder, or a camera or device). Clicking the same end
    /// again restarts from the new item. A freehand cable (started on open plan) attaches to
    /// whichever device is clicked.
    private func handleCableEndpointClick(_ item: CanvasSelection) {
        switch (item, pendingCableStart) {
        // Only the device clicked to finish is passed; the starting one comes from the route.
        case (.recorder(let id), .camera), (.recorder(let id), .device), (.recorder(let id), .point):
            finishCable(end: .recorder(id))
        case (.camera(let id), .recorder), (.camera(let id), .point):
            finishCable(end: .camera(id))
        case (.device(let id), .recorder), (.device(let id), .point):
            finishCable(end: .device(id))
        case (.recorder(let id), _):
            guard let recorder = project.recorder(id: id) else { return }
            pendingCableStart = .recorder(id)
            pendingCablePoints = [recorder.position]
        case (.camera(let id), _):
            guard let camera = project.camera(id: id) else { return }
            pendingCableStart = .camera(id)
            pendingCablePoints = [camera.position]
        case (.device(let id), _):
            guard let device = project.device(id: id) else { return }
            pendingCableStart = .device(id)
            pendingCablePoints = [device.position]
        default:
            break
        }
    }

    var isRoutingCable: Bool { pendingCableStart != nil }

    /// Recorder a cable in progress started from, if it started at a recorder.
    var pendingCableRecorderID: UUID? {
        if case .recorder(let id) = pendingCableStart { id } else { nil }
    }

    /// Starts a new cable from a bend of an existing run. The new cable follows the same pathway
    /// back to that run's recorder (each camera still gets its own home-run cable), so its
    /// length includes the shared section.
    func startCableFromJunction(cableID: UUID, waypointIndex: Int) {
        guard tool == .cable,
              let run = project.cableRuns.first(where: { $0.id == cableID }),
              run.waypoints.indices.contains(waypointIndex) else { return }
        pendingCableStart = run.recorderID.map { .recorder($0) } ?? .point
        pendingCablePoints = Array(run.waypoints[...waypointIndex])
    }

    /// Points a camera toward `target` (meters). `snapDegrees` rounds the yaw, e.g. 15° with ⇧.
    func aimCamera(_ cameraID: UUID, toward target: CGPoint, snapDegrees: Double? = nil) {
        guard let index = project.cameras.firstIndex(where: { $0.id == cameraID }) else { return }
        let position = project.cameras[index].position
        guard target != position else { return }
        var degrees = atan2(Double(target.y - position.y), Double(target.x - position.x)) * 180 / .pi
        if let snapDegrees, snapDegrees > 0 { degrees = (degrees / snapDegrees).rounded() * snapDegrees }
        project.cameras[index].panDegrees = degrees == -180 ? 180 : degrees
    }

    func cancelInProgressDrawing() {
        pendingPhotoPinID = nil
        pendingWallStart = nil
        wallChainStart = nil
        pendingCableStart = nil
        pendingCablePoints = []
    }

    func clearReferenceLine() {
        referenceStart = nil
        referenceEnd = nil
    }

    // MARK: Editing

    /// Adds a camera. Within `wallSnapRadius` meters of a full wall it mounts on the wall,
    /// facing away from it.
    func addCamera(at point: CGPoint, wallSnapRadius: Double = 0) {
        var camera = CameraNode(name: "Camera \(project.cameras.count + 1)", position: point)
        camera.floorID = currentFloorID
        switch newCameraMount {
        case .ceiling:
            camera.mount = .ceiling
            camera.bodyStyle = .dome
            camera.mountingHeightMeters = ceilingMountHeight(onFloor: currentFloorID)
        case .pole, .auto:
            break
        }
        if newCameraMount == .auto, let mount = wallMount(near: point, radius: wallSnapRadius) {
            camera.position = mount.position
            camera.mount = .wall
            camera.panDegrees = mount.facingDegrees
            camera.mountingHeightMeters = Self.wallMountHeight(camera.mountingHeightMeters, wallHeight: mount.wallHeight)
        }
        project.cameras.append(camera)
        selection = .camera(camera.id)
    }

    /// Where a camera near `point` would mount on a full wall of the current floor within `radius`
    /// meters: just off the wall face on the point's side, facing away from the wall.
    func wallMount(near point: CGPoint, radius: Double) -> (position: CGPoint, facingDegrees: Double, wallHeight: Double)? {
        guard radius > 0 else { return nil }
        var best: (position: CGPoint, facingDegrees: Double, wallHeight: Double, distance: Double)?
        for wall in floorProject.walls where wall.kind == .fullWall {
            let dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y
            let lengthSquared = dx * dx + dy * dy
            guard lengthSquared > 0 else { continue }
            let t = min(max(((point.x - wall.start.x) * dx + (point.y - wall.start.y) * dy) / lengthSquared, 0), 1)
            let foot = CGPoint(x: wall.start.x + dx * t, y: wall.start.y + dy * t)
            let halfThickness = wall.thicknessMeters / 2
            // Measured from the wall face, so thick walls snap as readily as thin ones.
            let distance = max(0, Double(hypot(point.x - foot.x, point.y - foot.y)) - halfThickness)
            guard distance <= radius, distance < (best?.distance ?? .infinity) else { continue }

            let length = sqrt(lengthSquared)
            var normal = CGPoint(x: -dy / length, y: dx / length)
            if (point.x - foot.x) * normal.x + (point.y - foot.y) * normal.y < 0 {
                normal = CGPoint(x: -normal.x, y: -normal.y)
            }
            // Out far enough for the mounting arm to show in 3D.
            let offset = CGFloat(halfThickness + 0.18)
            best = (
                CGPoint(x: foot.x + normal.x * offset, y: foot.y + normal.y * offset),
                atan2(Double(normal.y), Double(normal.x)) * 180 / .pi,
                wall.heightMeters,
                distance
            )
        }
        return best.map { ($0.position, $0.facingDegrees, $0.wallHeight) }
    }

    /// Camera height for a ceiling mount on a floor: its drop rod reaches up to the ceiling, taken
    /// as the floor's tallest wall (2.8 m when it has none).
    func ceilingMountHeight(onFloor floorID: UUID?) -> Double {
        let ceiling = project.scoped(to: floorID).walls.map(\.heightMeters).max() ?? 2.8
        return max(ceiling - Self.ceilingDropRodMeters, 0.5)
    }

    /// Length of the drop rod drawn above a ceiling-mounted camera in 3D.
    static let ceilingDropRodMeters = 0.35

    /// A wall-mounted camera must sit below the top of its wall.
    private static func wallMountHeight(_ height: Double, wallHeight: Double) -> Double {
        min(height, max(wallHeight - 0.3, 0.5))
    }

    /// Adds an office device of `newDeviceKind`, numbered among devices of that kind.
    func addDevice(at point: CGPoint) {
        let number = project.devices.count { $0.kind == newDeviceKind } + 1
        var device = OfficeDevice(name: "\(newDeviceKind.shortName) \(number)", kind: newDeviceKind, position: point)
        device.floorID = currentFloorID
        project.devices.append(device)
        selection = .device(device.id)
    }

    func addRecorder(at point: CGPoint) {
        var recorder = RecorderNode(name: "NVR \(project.recorders.count + 1)", position: point)
        recorder.floorID = currentFloorID
        project.recorders.append(recorder)
        selection = .recorder(recorder.id)
    }

    /// Moves an item. Cameras dragged within `wallSnapRadius` meters of a full wall mount on it,
    /// and dragging a wall-mounted camera away puts it back on a pole.
    func move(_ item: CanvasSelection, to point: CGPoint, wallSnapRadius: Double = 0) {
        switch item {
        case .camera(let id):
            guard let index = project.cameras.firstIndex(where: { $0.id == id }) else { return }
            var camera = project.cameras[index]
            // Ceiling cameras move freely; only wall and pole mounts snap to walls.
            if camera.mount != .ceiling, let mount = wallMount(near: point, radius: wallSnapRadius) {
                camera.position = mount.position
                if camera.mount == .pole { camera.mount = .wall }
                if camera.mount == .wall {
                    camera.mountingHeightMeters = Self.wallMountHeight(camera.mountingHeightMeters, wallHeight: mount.wallHeight)
                }
                // Turn it around if it would look into the wall it's now on.
                let facing = mount.facingDegrees * .pi / 180, pan = camera.panDegrees * .pi / 180
                if cos(pan - facing) < 0 { camera.panDegrees = mount.facingDegrees }
            } else {
                camera.position = point
                if camera.mount == .wall, wallSnapRadius > 0 { camera.mount = .pole }
            }
            project.cameras[index] = camera
        case .recorder(let id):
            guard let index = project.recorders.firstIndex(where: { $0.id == id }) else { return }
            project.recorders[index].position = point
        case .device(let id):
            guard let index = project.devices.firstIndex(where: { $0.id == id }) else { return }
            project.devices[index].position = point
        case .photo(let id):
            guard let index = project.photos.firstIndex(where: { $0.id == id }) else { return }
            project.photos[index].position = point
            return
        case .door(let id):
            // Doors slide along their own wall.
            guard let index = project.doors.firstIndex(where: { $0.id == id }),
                  let wall = project.walls.first(where: { $0.id == project.doors[index].wallID }) else { return }
            let dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y
            let lengthSquared = dx * dx + dy * dy
            guard lengthSquared > 0 else { return }
            let t = Double(((point.x - wall.start.x) * dx + (point.y - wall.start.y) * dy) / lengthSquared)
            let half = project.doors[index].widthMeters / 2
            project.doors[index].centerOffsetMeters = min(max(t * wall.lengthMeters, half), wall.lengthMeters - half)
            return
        case .window(let id):
            // Windows slide along their own wall, like doors.
            guard let index = project.windows.firstIndex(where: { $0.id == id }),
                  let wall = project.walls.first(where: { $0.id == project.windows[index].wallID }) else { return }
            let dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y
            let lengthSquared = dx * dx + dy * dy
            guard lengthSquared > 0 else { return }
            let t = Double(((point.x - wall.start.x) * dx + (point.y - wall.start.y) * dy) / lengthSquared)
            let half = project.windows[index].widthMeters / 2
            project.windows[index].centerOffsetMeters = min(max(t * wall.lengthMeters, half), wall.lengthMeters - half)
            return
        case .cable, .wall:
            return
        }
        project.snapCableEndpoints()
    }

    func moveCableWaypoint(cableID: UUID, index: Int, to point: CGPoint) {
        guard let cableIndex = project.cableRuns.firstIndex(where: { $0.id == cableID }),
              project.cableRuns[cableIndex].waypoints.indices.contains(index) else { return }
        project.cableRuns[cableIndex].waypoints[index] = point
    }

    func deleteSelection() {
        guard let selection else { return }
        switch selection {
        case .camera(let id):
            project.cameras.removeAll { $0.id == id }
            project.cableRuns.removeAll { $0.cameraID == id }
            unlinkPhotos(from: .camera(id))
        case .recorder(let id):
            project.recorders.removeAll { $0.id == id }
            project.cableRuns.removeAll { $0.recorderID == id }
            unlinkPhotos(from: .recorder(id))
            for index in project.cameras.indices where project.cameras[index].assignedRecorderID == id {
                project.cameras[index].assignedRecorderID = nil
                project.cameras[index].channelNumber = nil
            }
        case .device(let id):
            project.devices.removeAll { $0.id == id }
            project.cableRuns.removeAll { $0.deviceID == id }
            unlinkPhotos(from: .device(id))
            unlinkRackPorts(fromDevice: id)
        case .cable(let id):
            project.cableRuns.removeAll { $0.id == id }
        case .wall:
            let ids = selectedWallIDs
            project.walls.removeAll { ids.contains($0.id) }
            project.doors.removeAll { ids.contains($0.wallID) }
            project.windows.removeAll { ids.contains($0.wallID) }
        case .photo(let id):
            project.photos.removeAll { $0.id == id }
            thumbnailCache[id] = nil
        case .door(let id):
            project.doors.removeAll { $0.id == id }
        case .window(let id):
            project.windows.removeAll { $0.id == id }
        }
        self.selection = nil
    }

    /// Lowest channel on `recorder` not used by any other camera.
    func nextFreeChannel(on recorder: RecorderNode) -> Int? {
        let used = Set(project.cameras.filter { $0.assignedRecorderID == recorder.id }.compactMap(\.channelNumber))
        return (1...max(1, recorder.totalChannels)).first { !used.contains($0) }
    }

    /// Clears rack patch-panel links to a deleted office device (its typed details stay).
    private func unlinkRackPorts(fromDevice id: UUID) {
        for recorderIndex in project.recorders.indices {
            for deviceIndex in project.recorders[recorderIndex].rackDevices.indices {
                for portIndex in project.recorders[recorderIndex].rackDevices[deviceIndex].ports.indices
                where project.recorders[recorderIndex].rackDevices[deviceIndex].ports[portIndex].deviceID == id {
                    project.recorders[recorderIndex].rackDevices[deviceIndex].ports[portIndex].deviceID = nil
                }
            }
        }
    }

    /// Finishes the walls being drawn: the walls placed so far stay, the next one isn't started.
    func finishWallChain() {
        pendingWallStart = nil
        wallChainStart = nil
    }

    /// Ends the cable being routed at its last point, leaving that end unattached.
    func finishOpenCable() {
        guard pendingCableStart != nil, pendingCablePoints.count >= 2 else { return }
        finishCable(end: nil)
    }

    /// Creates the run from the route so far plus the device clicked to finish it (if any).
    /// Waypoints are stored recorder → camera (or office device), whichever end the user started
    /// from: an attached recorder is always the first point and an attached camera or device the last.
    private func finishCable(end: CableEndpoint?) {
        var recorderID: UUID?, cameraID: UUID?, deviceID: UUID?
        for endpoint in [pendingCableStart, end] {
            switch endpoint {
            case .recorder(let id): recorderID = id
            case .camera(let id): cameraID = id
            case .device(let id): deviceID = id
            case .point, nil: break
            }
        }
        var startedAtFarEnd = false
        switch pendingCableStart {
        case .camera, .device: startedAtFarEnd = true
        default: break
        }
        let finishedAtRecorder: Bool
        if case .recorder = end { finishedAtRecorder = true } else { finishedAtRecorder = false }

        let recorder = project.recorder(id: recorderID)
        let cameraIndex = cameraID.flatMap { id in project.cameras.firstIndex { $0.id == id } }
        let camera = cameraIndex.map { project.cameras[$0] }
        // A cable ends at one device: a camera, or else an office device.
        let device = camera == nil ? project.device(id: deviceID) : nil
        let farEndPosition = camera?.position ?? device?.position

        // The route as drawn, oriented to run from the recorder (or open start) to the far end.
        var waypoints = pendingCablePoints
        if startedAtFarEnd || finishedAtRecorder { waypoints.reverse() }
        if finishedAtRecorder, let recorder { waypoints.insert(recorder.position, at: 0) }
        if end != nil, !finishedAtRecorder, let farEndPosition { waypoints.append(farEndPosition) }
        guard waypoints.count >= 2 else { return }

        let run = CableRun(
            recorderID: recorder?.id,
            cameraID: camera?.id,
            deviceID: device?.id,
            waypoints: waypoints,
            cableType: newCableType,
            // Default the vertical rise to the mount height; editable in the inspector.
            verticalRunMeters: camera?.mountingHeightMeters ?? device?.mountingHeightMeters ?? 0,
            color: newCableColor,
            // Shown with the far end's floor; freehand cables stay on the floor they're drawn on.
            floorID: camera?.floorID ?? device?.floorID ?? currentFloorID
        )
        // A camera or device has one home-run cable; routing it again replaces the old route.
        if let cameraID = camera?.id { project.cableRuns.removeAll { $0.cameraID == cameraID } }
        if let deviceID = device?.id { project.cableRuns.removeAll { $0.deviceID == deviceID } }
        project.cableRuns.append(run)

        // Wiring a camera to a recorder links it to a channel if it isn't linked yet.
        if let recorder, let cameraIndex, project.cameras[cameraIndex].assignedRecorderID != recorder.id {
            project.cameras[cameraIndex].assignedRecorderID = recorder.id
            project.cameras[cameraIndex].channelNumber = nextFreeChannel(on: recorder)
        }
        cancelInProgressDrawing()
        selection = .cable(run.id)
    }

    // MARK: Calibration

    /// Set when applying the scale would change dimensions the user locked or verified; the
    /// sidebar asks first.
    var calibrationWarningCount: Int?

    /// The "Apply Scale" button: applies at once, or asks first when verified or locked
    /// dimensions would be rescaled.
    func requestCalibration() {
        guard canApplyCalibration else { return }
        let count = project.verifiedDimensionCount
        if count > 0 { calibrationWarningCount = count } else { applyCalibration() }
    }

    func applyCalibration() {
        calibrationWarningCount = nil
        guard canApplyCalibration, let measured = referenceLengthMeters else { return }
        let pixelDistance = measured * project.pixelsPerMeter
        project.recalibrateKeepingPixelPositions(
            pixelDistance: pixelDistance,
            realDistanceMeters: referenceUnit.toMeters(referenceLength)
        )
        clearReferenceLine()
        tool = .select
    }

    // MARK: Map

    func lockMap() {
        guard let region = mapVisibleRegion else { return }
        project.mapRegion = region
        if project.mapOrigin == nil { reanchorMapOrigin() }
        isMapLocked = true
    }

    func unlockMap() {
        isMapLocked = false
    }

    /// Moves the meter grid origin to the center of the visible map.
    func reanchorMapOrigin() {
        guard let region = mapVisibleRegion else { return }
        project.mapOrigin = GeoCoordinate(latitude: region.centerLatitude, longitude: region.centerLongitude)
    }

    // MARK: Floor plan import

    func importFloorPlan(from url: URL) {
        let didAccess = url.startAccessingSecurityScopedResource()
        defer { if didAccess { url.stopAccessingSecurityScopedResource() } }
        do {
            let data = try Data(contentsOf: url)
            guard PlatformImage.load(data: data) != nil else {
                importErrorMessage = "“\(url.lastPathComponent)” isn’t a readable PNG, JPEG, or PDF."
                return
            }
            project.floorPlanImageData = data
            project.canvasMode = .floorPlan
            reloadFloorPlanImage()
        } catch {
            importErrorMessage = error.localizedDescription
        }
    }

    func reloadFloorPlanImage() {
        guard let data = project.floorPlanImageData, let loaded = PlatformImage.load(data: data) else {
            floorPlanImage = nil
            floorPlanPixelSize = .zero
            return
        }
        floorPlanImage = loaded.image
        floorPlanImageID = UUID()
        // True pixel dimensions for bitmaps, so DPI metadata doesn't skew the scale.
        floorPlanPixelSize = loaded.pixelSize
        floorPlanNeedsFit = true
    }

    // MARK: Floors

    /// Adds a level above the top floor or a basement below the lowest one, copying the
    /// current floor's walls so the building outline carries over. Switches to the new floor.
    func addFloor(below: Bool) {
        let levels = project.floors.map(\.level)
        let level = below ? min(0, (levels.min() ?? 0)) - 1 : (levels.max() ?? 0) + 1
        let floor = Floor(name: Floor.defaultName(forLevel: level), level: level)
        let copiedWalls = floorProject.walls.map { wall in
            var copy = wall
            copy.id = UUID()
            copy.floorID = floor.id
            return copy
        }
        project.floors.append(floor)
        project.walls += copiedWalls
        currentFloorID = floor.id
    }

    /// Removes a floor and everything on it. The last remaining floor can't be deleted.
    func deleteFloor(_ floorID: UUID) {
        guard project.floors.count > 1, project.floor(id: floorID) != nil else { return }
        let scoped = project.scoped(to: floorID)
        let cameraIDs = Set(scoped.cameras.map(\.id)), recorderIDs = Set(scoped.recorders.map(\.id))
        let deviceIDs = Set(scoped.devices.map(\.id))
        let wallIDs = Set(scoped.walls.map(\.id)), cableIDs = Set(scoped.cableRuns.map(\.id))

        var updated = project
        updated.floors.removeAll { $0.id == floorID }
        updated.walls.removeAll { wallIDs.contains($0.id) }
        updated.doors.removeAll { wallIDs.contains($0.wallID) }
        updated.windows.removeAll { wallIDs.contains($0.wallID) }
        updated.cameras.removeAll { cameraIDs.contains($0.id) }
        updated.recorders.removeAll { recorderIDs.contains($0.id) }
        updated.devices.removeAll { deviceIDs.contains($0.id) }
        // Cables to or from a removed device go too, wherever they were drawn.
        updated.cableRuns.removeAll {
            cableIDs.contains($0.id)
                || $0.cameraID.map(cameraIDs.contains) == true
                || $0.recorderID.map(recorderIDs.contains) == true
                || $0.deviceID.map(deviceIDs.contains) == true
        }
        for index in updated.cameras.indices where updated.cameras[index].assignedRecorderID.map(recorderIDs.contains) == true {
            updated.cameras[index].assignedRecorderID = nil
            updated.cameras[index].channelNumber = nil
        }
        // Photos are kept: pins on the floor are removed, links to removed devices cleared.
        for index in updated.photos.indices {
            if updated.photos[index].floorID == floorID {
                updated.photos[index].position = nil
                updated.photos[index].floorID = nil
            }
            switch updated.photos[index].subject {
            case .camera(let id) where cameraIDs.contains(id), .recorder(let id) where recorderIDs.contains(id),
                 .device(let id) where deviceIDs.contains(id):
                updated.photos[index].subject = nil
            default: break
            }
        }
        project = updated
        if currentFloorID == floorID { currentFloorID = project.defaultFloorID }
    }

    static let wallThicknessRange = 0.02...1.0

    /// Thickness shown in the 3D toolbar: the current floor's walls (if they all match), else the
    /// thickness used for new walls.
    var currentFloorWallThickness: Double {
        let thicknesses = Set(floorProject.walls.map(\.thicknessMeters))
        return thicknesses.count == 1 ? thicknesses.first! : newWallThickness
    }

    /// Sets every wall on the current floor, and new walls, to `meters` thick.
    func setWallThickness(_ meters: Double) {
        let meters = min(max(meters, Self.wallThicknessRange.lowerBound), Self.wallThicknessRange.upperBound)
        newWallThickness = meters
        let ids = Set(floorProject.walls.map(\.id))
        guard !ids.isEmpty else { return }
        var walls = project.walls
        for index in walls.indices where ids.contains(walls[index].id) { walls[index].thicknessMeters = meters }
        project.walls = walls
    }

    /// Sets a floor's height and raises or lowers its full walls to match, so the floor above
    /// sits directly on them.
    func setFloorHeight(_ floorID: UUID, to meters: Double) {
        guard meters > 0, let index = project.floors.firstIndex(where: { $0.id == floorID }) else { return }
        project.floors[index].heightMeters = meters
        let defaultID = project.defaultFloorID
        for wallIndex in project.walls.indices
        where project.walls[wallIndex].kind == .fullWall && (project.walls[wallIndex].floorID ?? defaultID) == floorID {
            project.walls[wallIndex].heightMeters = meters
        }
    }

    func renameFloor(_ floorID: UUID, to name: String) {
        guard let index = project.floors.firstIndex(where: { $0.id == floorID }) else { return }
        project.floors[index].name = name
    }

    /// Floor name for showing next to an item, only when the project has more than one floor.
    func floorLabel(for floorID: UUID?) -> String? {
        guard project.floors.count > 1 else { return nil }
        return project.floor(id: floorID ?? project.defaultFloorID)?.name
    }

    // MARK: Site photos

    /// Adds images (any format) as site photos, optionally linked to a device, and selects the
    /// last one. Returns how many couldn't be read as images.
    @discardableResult
    func addPhotos(_ images: [Data], linkedTo subject: PhotoSubject? = nil) -> Int {
        var added: [SitePhoto] = []
        for data in images {
            guard let jpeg = SitePhoto.normalizedJPEG(from: data) else { continue }
            added.append(SitePhoto(imageData: jpeg, subject: subject))
        }
        guard !added.isEmpty else { return images.count }
        project.photos += added
        selection = added.last.map { .photo($0.id) }
        return images.count - added.count
    }

    /// Imports photo files picked in the Add Photos panel, linked to `photoImportSubject`.
    func importPhotos(from urls: [URL]) {
        let images = urls.compactMap { url -> Data? in
            let didAccess = url.startAccessingSecurityScopedResource()
            defer { if didAccess { url.stopAccessingSecurityScopedResource() } }
            return try? Data(contentsOf: url)
        }
        let failed = addPhotos(images, linkedTo: photoImportSubject) + (urls.count - images.count)
        if failed > 0 {
            importErrorMessage = failed == 1 ? "One file isn’t a readable image." : "\(failed) files aren’t readable images."
        }
        photoImportSubject = nil
    }

    /// Opens the Add Photos panel; the photos will be linked to `subject`.
    func presentPhotoImporter(linkedTo subject: PhotoSubject?) {
        photoImportSubject = subject
        isPhotoImporterPresented = true
    }

    /// The device to link photos taken now to: the selected camera, recorder or office device, if any.
    var selectedPhotoSubject: PhotoSubject? {
        switch selection {
        case .camera(let id): .camera(id)
        case .recorder(let id): .recorder(id)
        case .device(let id): .device(id)
        default: nil
        }
    }

    /// Waits for a canvas click to pin the photo there.
    func beginPinning(_ photoID: UUID) {
        tool = .select
        pendingPhotoPinID = photoID
        selection = .photo(photoID)
    }

    func pin(_ photoID: UUID, at point: CGPoint) {
        guard let index = project.photos.firstIndex(where: { $0.id == photoID }) else { return }
        project.photos[index].position = point
        project.photos[index].floorID = currentFloorID
        pendingPhotoPinID = nil
        selection = .photo(photoID)
    }

    func unpin(_ photoID: UUID) {
        guard let index = project.photos.firstIndex(where: { $0.id == photoID }) else { return }
        project.photos[index].position = nil
        project.photos[index].floorID = nil
    }

    private func unlinkPhotos(from subject: PhotoSubject) {
        for index in project.photos.indices where project.photos[index].subject == subject {
            project.photos[index].subject = nil
        }
    }

    private func isPhoto(_ selection: CanvasSelection) -> Bool {
        if case .photo = selection { true } else { false }
    }

    /// A cached small preview for lists and inspectors.
    func thumbnail(for photo: SitePhoto) -> PlatformImage? {
        if let cached = thumbnailCache[photo.id] { return cached }
        guard let cgImage = photo.thumbnail(maxPixelSize: 480) else { return nil }
        let image = PlatformImage.make(cgImage: cgImage, size: CGSize(width: cgImage.width, height: cgImage.height))
        thumbnailCache[photo.id] = image
        return image
    }

    // MARK: Bindings

    /// A binding to one element of a model collection, looked up by id on every access.
    func binding<Element: Identifiable>(
        for id: Element.ID,
        in keyPath: WritableKeyPath<ProjectModel, [Element]>
    ) -> Binding<Element>? {
        guard let current = project[keyPath: keyPath].first(where: { $0.id == id }) else { return nil }
        return Binding(
            get: { self.project[keyPath: keyPath].first { $0.id == id } ?? current },
            set: { newValue in
                guard let index = self.project[keyPath: keyPath].firstIndex(where: { $0.id == id }) else { return }
                self.project[keyPath: keyPath][index] = newValue
                self.project.snapCableEndpoints()
            }
        )
    }
}
