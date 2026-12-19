import SwiftUI

/// Draws and edits walls, cables, cameras, office devices and recorders on top of either canvas background.
///
/// Layers are separate views so each one only re-renders for the state it reads: cursor-driven
/// drafts and hover tags never trigger the (more expensive) occlusion-clipped coverage cones.
struct PlanOverlayView: View {
    var store: ProjectStore
    let projection: CanvasProjection
    /// Whether clicks on empty space reach the store. Off while the map is free to pan.
    let acceptsCanvasClicks: Bool

    /// Canvas size, so labels near an edge can flip to the side with room.
    @State private var canvasSize: CGSize = .zero
    #if !os(macOS)
    @State private var touchDrag: TouchDrag = .undecided
    #endif

    var body: some View {
        // Only the current floor is drawn and edited.
        let plan = store.floorProject
        ZStack(alignment: .topLeading) {
            if acceptsCanvasClicks {
                Color.clear
                    .contentShape(Rectangle())
                    #if os(macOS)
                    .gesture(
                        SpatialTapGesture(coordinateSpace: CanvasProjection.coordinateSpace).onEnded { value in
                            handleBackgroundTap(at: value.location)
                        }
                    )
                    #else
                    // On iPad the canvas's own gesture wins over the items drawn on it, so it
                    // finds what was touched itself: a tap selects or places, and a drag with
                    // the Select tool moves the camera, recorder or door under the finger.
                    .gesture(
                        DragGesture(minimumDistance: 0, coordinateSpace: CanvasProjection.coordinateSpace)
                            .onChanged { value in touchDragChanged(value) }
                            .onEnded { value in touchDragEnded(value) }
                    )
                    #endif
            }

            if store.showCoverage {
                CoverageLayer(store: store, projection: projection)
                    .allowsHitTesting(false)
            }

            // Other floors' walls, faint and inert, so levels can be lined up with each other.
            OtherFloorsLayer(walls: store.otherFloorsWalls, projection: projection)
                .allowsHitTesting(false)

            ForEach(plan.walls) { wall in
                WallView(store: store, wall: wall, doors: plan.doors(onWall: wall.id), windows: plan.windows(onWall: wall.id), projection: projection)
                    // While drawing walls or placing doors, clicks on a wall must reach the canvas
                    // (to join it, or to put a door on it) instead of selecting the wall.
                    .allowsHitTesting(store.tool != .wall && store.tool != .door)
            }

            ForEach(plan.doors) { door in
                if let wall = plan.walls.first(where: { $0.id == door.wallID }) {
                    DoorView(store: store, door: door, wall: wall, projection: projection)
                }
            }

            ForEach(plan.windows) { window in
                if let wall = plan.walls.first(where: { $0.id == window.wallID }) {
                    WindowView(store: store, window: window, wall: wall, projection: projection)
                }
            }

            ForEach(plan.cableRuns) { run in
                CableView(store: store, run: run, projection: projection)
            }

            CableHoverTag(store: store, projection: projection)
                .allowsHitTesting(false)

            DraftLayer(store: store, projection: projection)
                .allowsHitTesting(false)

            SmartMeasureLayer(store: store, projection: projection)

            ForEach(plan.recorders) { recorder in
                if let point = projection.toView(recorder.position) {
                    RecorderMarker(
                        recorder: recorder,
                        activeCount: store.project.activeCameraCount(for: recorder),
                        isSelected: store.selection == .recorder(recorder.id),
                        showsBadge: store.showRecorderBadges,
                        badgeAbove: point.y > canvasSize.height - Self.badgeClearance,
                        frontAngle: RecorderMarker.frontAngle(of: recorder, at: point, projection: projection)
                    )
                    .modifier(ItemInteraction(store: store, item: .recorder(recorder.id), projection: projection))
                    .position(point)
                }
            }

            ForEach(plan.devices) { device in
                if let point = projection.toView(device.position) {
                    OfficeDeviceMarker(
                        device: device,
                        isSelected: store.selection == .device(device.id),
                        showsCallout: store.showDeviceCallouts,
                        calloutOnLeft: point.x > canvasSize.width - Self.calloutClearance
                    )
                    .modifier(ItemInteraction(store: store, item: .device(device.id), projection: projection))
                    .position(point)
                }
            }

            ForEach(plan.cameras) { camera in
                CameraNodeView(store: store, camera: camera, projection: projection, canvasSize: canvasSize)
            }

            if store.tool == .cable {
                OtherFloorEndpoints(store: store, projection: projection)
            }

            ForEach(plan.photos) { photo in
                if let position = photo.position, let point = projection.toView(position) {
                    PhotoPinMarker(isSelected: store.selection == .photo(photo.id), caption: photo.caption)
                        .modifier(ItemInteraction(store: store, item: .photo(photo.id), projection: projection))
                        .position(point)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onGeometryChange(for: CGSize.self, of: \.size) { canvasSize = $0 }
    }

    /// Room a recorder badge needs below its marker before it flips above.
    static let badgeClearance: CGFloat = 100
    /// Screen distance within which a new wall point joins an existing wall.
    /// A tap on the canvas background: selects what's under it with the Select tool, otherwise
    /// places or draws with the current tool.
    private func handleBackgroundTap(at location: CGPoint) {
        Self.handleTap(at: location, store: store, projection: projection)
    }

    /// Shared by the canvas background and the satellite map's own tap recognizer (which takes
    /// taps while the map is unlocked, so it can still be dragged and zoomed).
    static func handleTap(at location: CGPoint, store: ProjectStore, projection: CanvasProjection) {
        // In Pencil mode a finger tap only navigates; the Pencil places.
        if store.tool != .select, PencilSettings.shared.ignoresFingerPlacement { return }
        guard let meters = projection.toMeters(location) else { return }
        // A background tap can win over a wall's or cable's own tap (always on iPad), so with
        // the Select tool find what was tapped here.
        if store.tool == .select,
           let item = store.item(at: meters,
                                 deviceRadius: projection.meters(forViewDistance: deviceTapDistance) ?? 0,
                                 lineRadius: projection.meters(forViewDistance: lineTapDistance) ?? 0) {
            let extending = KeyModifiers.shift || KeyModifiers.command || store.isMultiSelecting
            store.handleItemClick(item, extending: extending)
            return
        }
        // Cameras and doors find walls from a little farther away; ⌥ turns camera snapping off.
        // Add Door / Window: tapping an existing one copies it (on iPad this tap wins over the
        // opening's own tap, so find it here).
        if store.tool == .door,
           let item = store.item(at: meters, deviceRadius: projection.meters(forViewDistance: deviceTapDistance) ?? 0, lineRadius: 0) {
            switch item {
            case .door, .window:
                store.handleItemClick(item)
                return
            default: break
            }
        }
        let snapDistance = store.tool == .camera || store.tool == .door ? cameraWallSnapDistance : wallJoinDistance
        store.handleCanvasClick(
            at: meters,
            snapAngle: KeyModifiers.shift,
            joinRadius: KeyModifiers.option ? 0 : projection.meters(forViewDistance: snapDistance) ?? 0
        )
    }

    private func item(at meters: CGPoint) -> CanvasSelection? {
        store.item(at: meters,
                   deviceRadius: projection.meters(forViewDistance: Self.deviceTapDistance) ?? 0,
                   lineRadius: projection.meters(forViewDistance: Self.lineTapDistance) ?? 0)
    }

    #if !os(macOS)
    /// What a one-finger touch on the iPad canvas is doing once it starts moving.
    private enum TouchDrag: Equatable { case undecided, moving(CanvasSelection), aiming, ignored }

    /// Tools that draw a line from the last point, so a touch shows where it will go first.
    private var toolShowsPreview: Bool {
        store.tool == .wall || store.tool == .cable || store.tool == .reference
    }

    private func touchDragChanged(_ value: DragGesture.Value) {
        // Wall, cable and reference-line tools: the preview follows the finger or Pencil while
        // it's down, and the point is placed where it lifts. (Without hover there's no other
        // way to see where the next segment goes before placing it.)
        if toolShowsPreview, !PencilSettings.shared.ignoresFingerPlacement {
            touchDrag = .aiming
            store.isTouchAiming = true
            store.cursorMeters = projection.toMeters(value.location)
            return
        }
        let distance = hypot(value.translation.width, value.translation.height)
        if touchDrag == .undecided {
            guard distance >= 6 else { return }  // Still a tap.
            // Only the Select tool drags items; other tools act on lift (a tap).
            if store.tool == .select,
               let start = projection.toMeters(value.startLocation),
               let item = item(at: start), item.isMovable {
                store.selection = item
                touchDrag = .moving(item)
            } else {
                touchDrag = .ignored
            }
        }
        if case .moving(let item) = touchDrag, let meters = projection.toMeters(value.location) {
            let snap = KeyModifiers.option ? 0 : projection.meters(forViewDistance: Self.cameraWallSnapDistance) ?? 0
            store.move(item, to: meters, wallSnapRadius: snap)
        }
    }

    private func touchDragEnded(_ value: DragGesture.Value) {
        defer {
            touchDrag = .undecided
            store.isTouchAiming = false
        }
        if touchDrag == .undecided || touchDrag == .aiming { handleBackgroundTap(at: value.location) }
    }
    #endif

    static let wallJoinDistance: CGFloat = 12
    /// Screen distance within which a placed or dragged camera mounts on a wall.
    static let cameraWallSnapDistance: CGFloat = 20
    /// How close (in view points) a Select tap must be to a device marker or to a line. Wider on
    /// iPad, where a fingertip covers more than a mouse pointer.
    static let deviceTapDistance: CGFloat = PlatformInfo.isTouchDevice ? 26 : 18
    static let lineTapDistance: CGFloat = PlatformInfo.isTouchDevice ? 14 : 6
    /// Room a camera callout needs to the right of its marker before it flips left.
    static let calloutClearance: CGFloat = 170
}

// MARK: - Coverage

/// Translucent DORI-banded FOV cones, clipped against full-height walls.
private struct CoverageLayer: View {
    var store: ProjectStore
    let projection: CanvasProjection

    var body: some View {
        let plan = store.floorProject
        // Cameras see through doorways and openings.
        let walls = plan.wallsForCoverage
        ZStack(alignment: .topLeading) {
            ForEach(plan.cameras) { camera in
                let isSelected = store.selection == .camera(camera.id)

                ForEach(CoverageGeometry.coverage(for: camera, walls: walls), id: \.band.level) { polygon in
                    if let path = closedPath(polygon.points) {
                        path.fill(polygon.band.level.color.opacity(Self.opacity(for: polygon.band.level, selected: isSelected)))
                    }
                }

                // Dashed outline of the unobstructed cone: anything inside it but unfilled is a
                // blind spot behind a wall.
                if let outline = closedPath(CoverageGeometry.unoccludedOutline(for: camera)) {
                    outline.stroke(
                        Color.white.opacity(isSelected ? 0.8 : 0.4),
                        style: StrokeStyle(lineWidth: isSelected ? 1.5 : 1, dash: [5, 4])
                    )
                }
            }
        }
    }

    /// Selected camera reads clearly; others stay subtle so overlapping cones don't drown the
    /// plan. The wide detection band is lightest since it covers the most area.
    static func opacity(for level: DORILevel, selected: Bool) -> Double {
        let base = selected ? 0.34 : 0.15
        return level == .detection ? base * 0.6 : base
    }

    private func closedPath(_ points: [CGPoint]) -> Path? {
        guard points.count >= 3, let projected = projection.toView(points) else { return nil }
        return Path { path in
            path.addLines(projected)
            path.closeSubpath()
        }
    }
}

// MARK: - Other floors

/// While routing a cable, devices on other floors appear faded, labeled with their floor, and
/// can be clicked as the cable's other end.
private struct OtherFloorEndpoints: View {
    var store: ProjectStore
    let projection: CanvasProjection

    var body: some View {
        let devices = store.otherFloorsDevices
        ForEach(devices.recorders) { recorder in
            if let point = projection.toView(recorder.position) {
                RecorderMarker(recorder: recorder, activeCount: store.project.activeCameraCount(for: recorder), isSelected: false, showsBadge: false)
                    .opacity(0.5)
                    .overlay(alignment: .top) { floorTag(recorder.floorID).offset(y: 22) }
                    .contentShape(Rectangle())
                    .onTapGesture { store.handleItemClick(.recorder(recorder.id)) }
                    .help("\(recorder.name) on \(store.floorLabel(for: recorder.floorID) ?? "another floor")")
                    .position(point)
            }
        }
        ForEach(devices.cameras) { camera in
            if let point = projection.toView(camera.position) {
                CameraMarker(camera: camera, isSelected: false, showsCallout: false)
                    .opacity(0.5)
                    .overlay(alignment: .top) { floorTag(camera.floorID).offset(y: 18) }
                    .contentShape(Rectangle())
                    .onTapGesture { store.handleItemClick(.camera(camera.id)) }
                    .help("\(camera.name) on \(store.floorLabel(for: camera.floorID) ?? "another floor")")
                    .position(point)
            }
        }
        ForEach(devices.devices) { device in
            if let point = projection.toView(device.position) {
                OfficeDeviceMarker(device: device, isSelected: false, showsCallout: false)
                    .opacity(0.5)
                    .overlay(alignment: .top) { floorTag(device.floorID).offset(y: 18) }
                    .contentShape(Rectangle())
                    .onTapGesture { store.handleItemClick(.device(device.id)) }
                    .help("\(device.name) on \(store.floorLabel(for: device.floorID) ?? "another floor")")
                    .position(point)
            }
        }
    }

    private func floorTag(_ floorID: UUID?) -> some View {
        Text(store.floorLabel(for: floorID) ?? "")
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .background(.regularMaterial, in: Capsule())
            .fixedSize()
    }
}

// MARK: - Walls

/// Walls on the other floors, drawn as thin dashed lines under the current floor's plan.
private struct OtherFloorsLayer: View {
    let walls: [WallSegment]
    let projection: CanvasProjection

    var body: some View {
        Path { path in
            for wall in walls {
                if let a = projection.toView(wall.start), let b = projection.toView(wall.end) {
                    path.move(to: a)
                    path.addLine(to: b)
                }
            }
        }
        .stroke(Color.gray.opacity(0.7), style: StrokeStyle(lineWidth: 1.5, dash: [4, 4]))
    }
}

private struct WallView: View {
    var store: ProjectStore
    let wall: WallSegment
    /// Doors on this wall; the wall is drawn with gaps where they are.
    var doors: [Door] = []
    /// Windows on this wall; drawn in the gaps by `WindowView`.
    var windows: [WallWindow] = []
    let projection: CanvasProjection

    /// The wall's line, with gaps at its doors and windows.
    private var path: Path {
        var path = Path()
        for piece in wall.pieces(cutBy: doors, windows: windows) {
            if let segment = polyline([piece.start, piece.end], projection) { path.addPath(segment) }
        }
        return path
    }

    var body: some View {
        let path = path
        let isSelected = store.selectedWallIDs.contains(wall.id)
        let color = wall.displayPlanColor(in: store.project.canvasMode)
        ZStack {
            if wall.kind == .fullWall {
                // Contrasting halo keeps any wall color readable on light paper or dark imagery.
                path.stroke(color.contrastingHalo, style: StrokeStyle(lineWidth: 7, lineCap: .round))
            }
            path.stroke(isSelected ? Color.accentColor : color.color, style: wall.kind.strokeStyle(selected: isSelected))
        }
        .contentShape(path.strokedPath(StrokeStyle(lineWidth: 12, lineCap: .round)))
        .onTapGesture {
            let extending = KeyModifiers.shift || KeyModifiers.command || store.isMultiSelecting
            store.handleItemClick(.wall(wall.id), extending: extending)
        }
        .help(wall.kind.rawValue)
    }
}

extension WallKind {
    func strokeStyle(selected: Bool) -> StrokeStyle {
        let width: CGFloat = selected ? 5 : 4
        switch self {
        case .fullWall: return StrokeStyle(lineWidth: width, lineCap: .round)
        case .doorway: return StrokeStyle(lineWidth: width - 1, lineCap: .butt, dash: [10, 6])
        case .lowFence: return StrokeStyle(lineWidth: width - 1, lineCap: .round, dash: [0.5, 7])
        }
    }
}

// MARK: - Windows

/// Plan symbol for a window: jamb ticks across the wall and two thin glass lines along it.
private struct WindowView: View {
    var store: ProjectStore
    let window: WallWindow
    let wall: WallSegment
    let projection: CanvasProjection

    var body: some View {
        if let geometry = WindowGeometry(window: window, wall: wall) {
            let isSelected = store.selection == .window(window.id)
            let color = isSelected ? Color.accentColor : wall.displayPlanColor(in: store.project.canvasMode).color
            let symbol = symbolPath(geometry)
            symbol.lines.stroke(color, style: StrokeStyle(lineWidth: isSelected ? 2.5 : 1.5, lineCap: .butt))
                .contentShape(symbol.hitArea)
                .onTapGesture { store.handleItemClick(.window(window.id)) }
                .gesture(
                    DragGesture(minimumDistance: 3, coordinateSpace: CanvasProjection.coordinateSpace).onChanged { value in
                        store.selection = .window(window.id)
                        if let meters = projection.toMeters(value.location) { store.move(.window(window.id), to: meters) }
                    },
                    isEnabled: store.tool == .select
                )
                .help(window.isDouble ? "Double Window" : "Window")
                .accessibilityLabel(window.isDouble ? "Double Window" : "Window")
                .accessibilityAddTraits(isSelected ? .isSelected : [])
        }
    }

    private func symbolPath(_ geometry: WindowGeometry) -> (lines: Path, hitArea: Path) {
        var lines = Path()
        func line(_ a: CGPoint, _ b: CGPoint) {
            if let p = projection.toView([a, b]) { lines.move(to: p[0]); lines.addLine(to: p[1]) }
        }
        let length = max(wall.lengthMeters, 0.001)
        let along = CGPoint(x: (wall.end.x - wall.start.x) / length, y: (wall.end.y - wall.start.y) / length)
        let normal = CGPoint(x: along.y, y: -along.x)
        let half = max(wall.thicknessMeters, 0.08) / 2
        func offset(_ p: CGPoint, _ d: Double) -> CGPoint { CGPoint(x: p.x + normal.x * d, y: p.y + normal.y * d) }
        for jamb in [geometry.jambStart, geometry.jambEnd] { line(offset(jamb, -half), offset(jamb, half)) }
        for side in [-half / 2, half / 2] { line(offset(geometry.jambStart, side), offset(geometry.jambEnd, side)) }
        if window.isDouble {
            // Center mullion between the two units.
            let mid = CGPoint(x: (geometry.jambStart.x + geometry.jambEnd.x) / 2, y: (geometry.jambStart.y + geometry.jambEnd.y) / 2)
            line(offset(mid, -half), offset(mid, half))
        }
        var hitArea = lines.strokedPath(StrokeStyle(lineWidth: 10))
        if let opening = projection.toView([geometry.jambStart, geometry.jambEnd]) {
            hitArea.addPath(Path { $0.addLines(opening) }.strokedPath(StrokeStyle(lineWidth: 14)))
        }
        return (lines, hitArea)
    }
}

// MARK: - Doors

/// Plan symbol for a door on its wall: jambs, the open leaf and its swing arc (hinged doors),
/// a dashed panel (garage doors), or just the jambs (openings).
private struct DoorView: View {
    var store: ProjectStore
    let door: Door
    let wall: WallSegment
    let projection: CanvasProjection

    var body: some View {
        if let geometry = DoorGeometry(door: door, wall: wall) {
            let isSelected = store.selection == .door(door.id)
            let color = isSelected ? Color.accentColor : wall.displayPlanColor(in: store.project.canvasMode).color
            let symbol = symbolPath(geometry)
            ZStack {
                symbol.solid.stroke(color, style: StrokeStyle(lineWidth: isSelected ? 3 : 2, lineCap: .round))
                symbol.dashed.stroke(color.opacity(0.85), style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
            }
            .contentShape(symbol.hitArea)
            .onTapGesture { store.handleItemClick(.door(door.id)) }
            .gesture(
                DragGesture(minimumDistance: 3, coordinateSpace: CanvasProjection.coordinateSpace).onChanged { value in
                    store.selection = .door(door.id)
                    if let meters = projection.toMeters(value.location) { store.move(.door(door.id), to: meters) }
                },
                isEnabled: store.tool == .select
            )
            .help(door.kind.rawValue)
            .accessibilityLabel(door.kind.rawValue)
            .accessibilityAddTraits(isSelected ? .isSelected : [])
        }
    }

    private func symbolPath(_ geometry: DoorGeometry) -> (solid: Path, dashed: Path, hitArea: Path) {
        var solid = Path(), dashed = Path()
        func line(_ a: CGPoint, _ b: CGPoint, into path: inout Path) {
            if let p = projection.toView([a, b]) { path.move(to: p[0]); path.addLine(to: p[1]) }
        }
        // Jamb ticks across the wall at both ends of the opening.
        let tick = max(wall.thicknessMeters, 0.08) / 2 + 0.12
        let n = geometry.swingNormal
        for jamb in [geometry.jambStart, geometry.jambEnd] {
            line(CGPoint(x: jamb.x - n.x * tick, y: jamb.y - n.y * tick), CGPoint(x: jamb.x + n.x * tick, y: jamb.y + n.y * tick), into: &solid)
        }
        switch door.kind {
        case .single, .double:
            for leaf in geometry.leaves(for: door) {
                line(leaf.hinge, leaf.tip, into: &solid)
                if let arc = projection.toView(DoorGeometry.swingArc(hinge: leaf.hinge, tip: leaf.tip, closedTip: leaf.closedTip)) {
                    dashed.addLines(arc)
                }
            }
        case .garage:
            // Closed door across the opening, with its overhead track drawn dashed inside.
            line(geometry.jambStart, geometry.jambEnd, into: &solid)
            let depth = 0.6
            let a = CGPoint(x: geometry.jambStart.x + n.x * depth, y: geometry.jambStart.y + n.y * depth)
            let b = CGPoint(x: geometry.jambEnd.x + n.x * depth, y: geometry.jambEnd.y + n.y * depth)
            line(geometry.jambStart, a, into: &dashed)
            line(a, b, into: &dashed)
            line(b, geometry.jambEnd, into: &dashed)
        case .opening:
            break
        }
        var hitArea = solid.strokedPath(StrokeStyle(lineWidth: 12, lineCap: .round))
        hitArea.addPath(dashed.strokedPath(StrokeStyle(lineWidth: 10)))
        if let opening = projection.toView([geometry.jambStart, geometry.jambEnd]) {
            hitArea.addPath(Path { $0.addLines(opening) }.strokedPath(StrokeStyle(lineWidth: 14)))
        }
        return (solid, dashed, hitArea)
    }
}

// MARK: - Cables

private struct CableView: View {
    var store: ProjectStore
    let run: CableRun
    let projection: CanvasProjection

    var body: some View {
        let isSelected = store.selection == .cable(run.id)
        if let points = projection.toView(run.waypoints), points.count >= 2 {
            let path = Path { $0.addLines(points) }
            let width: CGFloat = isSelected ? 4 : 2.5

            ZStack {
                // Dark under-stroke keeps the dashes readable over imagery and plans.
                path.stroke(Color.black.opacity(0.4), style: StrokeStyle(lineWidth: width + 2.5, lineCap: .round, lineJoin: .round))
                path.stroke(run.displayColor, style: StrokeStyle(
                    lineWidth: width, lineCap: .round, lineJoin: .round, dash: run.cableType.dashPattern
                ))
            }
            .contentShape(path.strokedPath(StrokeStyle(lineWidth: 12, lineCap: .round, lineJoin: .round)))
            .onTapGesture { store.handleItemClick(.cable(run.id)) }
            // While routing, clicks over an existing cable go to the canvas (start or bend there).
            .allowsHitTesting(store.tool != .cable)

            if isSelected, let midpoint = RouteGeometry.midpoint(of: run.waypoints), let tagPoint = projection.toView(midpoint) {
                CableLengthTag(run: run)
                    .position(tagPoint)
                    .allowsHitTesting(false)
            }

            bendHandles(isSelected: isSelected)
        }
    }

    /// Selected cable (Select tool): draggable bends. Route Cable tool: bends are junctions to
    /// start a new run from.
    @ViewBuilder
    private func bendHandles(isSelected: Bool) -> some View {
        let isJunctionMode = store.tool == .cable && !store.isRoutingCable
        if run.waypoints.count > 2, (isSelected && store.tool == .select) || isJunctionMode {
            ForEach(1..<(run.waypoints.count - 1), id: \.self) { index in
                if let point = projection.toView(run.waypoints[index]) {
                    if isJunctionMode {
                        Rectangle()
                            .fill(run.displayColor)
                            .stroke(.white, lineWidth: 1.5)
                            .frame(width: 10, height: 10)
                            .rotationEffect(.degrees(45))
                            .contentShape(Rectangle().inset(by: -4))
                            .onTapGesture { store.startCableFromJunction(cableID: run.id, waypointIndex: index) }
                            .help("Start a new cable from this junction")
                            .position(point)
                    } else {
                        Circle()
                            .fill(.white)
                            .stroke(run.displayColor, lineWidth: 2)
                            .frame(width: 11, height: 11)
                            .contentShape(Circle().inset(by: -4))
                            .gesture(
                                DragGesture(minimumDistance: 1, coordinateSpace: CanvasProjection.coordinateSpace).onChanged { value in
                                    if let meters = projection.toMeters(value.location) {
                                        store.moveCableWaypoint(cableID: run.id, index: index, to: meters)
                                    }
                                }
                            )
                            .position(point)
                    }
                }
            }
        }
    }
}

/// Length tag for the cable under the cursor. Kept separate so only it tracks cursor movement.
private struct CableHoverTag: View {
    var store: ProjectStore
    let projection: CanvasProjection

    private static let hoverDistance: CGFloat = 8

    var body: some View {
        if store.tool == .select || store.tool == .cable,
           let cursor = store.cursorMeters.flatMap(projection.toView),
           let run = hoveredRun(at: cursor),
           store.selection != .cable(run.id),
           let midpoint = RouteGeometry.midpoint(of: run.waypoints),
           let point = projection.toView(midpoint) {
            CableLengthTag(run: run)
                .position(point)
        }
    }

    private func hoveredRun(at cursor: CGPoint) -> CableRun? {
        store.floorProject.cableRuns.first { run in
            guard let points = projection.toView(run.waypoints) else { return false }
            return zip(points, points.dropFirst()).contains { distance(from: cursor, toSegment: $0, $1) <= Self.hoverDistance }
        }
    }

    private func distance(from p: CGPoint, toSegment a: CGPoint, _ b: CGPoint) -> CGFloat {
        let ab = CGPoint(x: b.x - a.x, y: b.y - a.y)
        let lengthSquared = ab.x * ab.x + ab.y * ab.y
        guard lengthSquared > 0 else { return hypot(p.x - a.x, p.y - a.y) }
        let t = min(max(((p.x - a.x) * ab.x + (p.y - a.y) * ab.y) / lengthSquared, 0), 1)
        return hypot(p.x - (a.x + ab.x * t), p.y - (a.y + ab.y * t))
    }
}

struct CableLengthTag: View {
    let run: CableRun

    var body: some View {
        HStack(spacing: 4) {
            Circle().fill(run.displayColor).frame(width: 7, height: 7)
            Text("\(run.cableType.rawValue) · \(LengthFormatting.length(run.totalLengthMeters))")
        }
        .font(.caption2.monospacedDigit().weight(.semibold))
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(.regularMaterial, in: Capsule())
        .fixedSize()
        .offset(y: -14)
    }
}

extension CableType {
    var color: Color {
        switch self {
        case .cat6: .blue
        case .cat5e: .teal
        case .coaxRG59: .orange
        case .fiber: .purple
        }
    }

    /// Each type gets its own dash rhythm so runs are distinguishable without color.
    var dashPattern: [CGFloat] {
        switch self {
        case .cat6: [10, 5]
        case .cat5e: [5, 5]
        case .coaxRG59: [14, 4, 3, 4]
        case .fiber: [1, 5]
        }
    }
}

// MARK: - Drafts

/// Previews of in-progress walls, cables, and the calibration reference line.
private struct DraftLayer: View {
    var store: ProjectStore
    let projection: CanvasProjection

    var body: some View {
        let snap = KeyModifiers.shift
        let joinRadius = projection.meters(forViewDistance: PlanOverlayView.wallJoinDistance) ?? 0
        let cursor = store.cursorMeters.map { store.snappedDraftPoint($0, snap: snap, joinRadius: joinRadius) }

        ZStack(alignment: .topLeading) {
            if let start = store.pendingWallStart, let cursor, let path = polyline([start, cursor], projection) {
                let color = store.newWallColor
                    ?? WallSegment.automaticColor(for: store.project.canvasMode, kind: store.newWallKind)
                path.stroke(color.color.opacity(0.85), style: store.newWallKind.strokeStyle(selected: false))
                if let point = projection.toView(cursor) {
                    draftTag(LengthFormatting.length(RouteGeometry.length(of: [start, cursor])), at: point)
                }
            }

            if store.isRoutingCable {
                let points = store.pendingCablePoints + (cursor.map { [$0] } ?? [])
                let color = store.newCableColor?.color ?? store.newCableType.color
                if let path = polyline(points, projection) {
                    path.stroke(color, style: StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round, dash: [6, 4]))
                }
                // Ring around the endpoint the cable started from, so it's clear routing is active.
                if let start = store.pendingCablePoints.first, let point = projection.toView(start) {
                    Circle()
                        .stroke(color, lineWidth: 3)
                        .frame(width: 44, height: 44)
                        .position(point)
                }
                if let cursor, let point = projection.toView(cursor) {
                    draftTag(LengthFormatting.length(RouteGeometry.length(of: points)), at: point)
                }
            }

            referenceLine
        }
    }

    @ViewBuilder
    private var referenceLine: some View {
        if let start = store.referenceStart {
            let end = store.referenceEnd ?? (store.tool == .reference ? store.cursorMeters : nil) ?? start
            if let a = projection.toView(start), let b = projection.toView(end) {
                Path { path in
                    path.move(to: a)
                    path.addLine(to: b)
                }
                .stroke(Color.red, style: StrokeStyle(lineWidth: 2, dash: [8, 4]))
                Circle().fill(Color.red).frame(width: 8, height: 8).position(a)
                Circle().fill(Color.red).frame(width: 8, height: 8).position(b)
                let meters = Double(hypot(end.x - start.x, end.y - start.y))
                Text(LengthFormatting.length(meters, fractionDigits: 2))
                    .font(.caption.monospacedDigit().weight(.semibold))
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(.red, in: Capsule())
                    .foregroundStyle(.white)
                    .position(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - 14)
            }
        }
    }

    private func draftTag(_ text: String, at point: CGPoint) -> some View {
        Text(text)
            .font(.caption2.monospacedDigit().weight(.semibold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(.regularMaterial, in: Capsule())
            .fixedSize()
            .position(x: point.x + 14, y: point.y - 16)
    }
}

// MARK: - Cameras

/// A camera marker with its callout and, when selected, a draggable yaw handle.
private struct CameraNodeView: View {
    var store: ProjectStore
    let camera: CameraNode
    let projection: CanvasProjection
    var canvasSize: CGSize = .zero

    /// Distance of the rotation handle from the camera, in view points.
    private static let handleDistance: CGFloat = 60

    var body: some View {
        if let center = projection.toView(camera.position) {
            let isSelected = store.selection == .camera(camera.id)

            if isSelected, store.tool == .select, let handle = handlePoint(from: center) {
                Path { path in
                    path.move(to: center)
                    path.addLine(to: handle)
                }
                .stroke(Color.accentColor, style: StrokeStyle(lineWidth: 1.5, dash: [3, 3]))
                .allowsHitTesting(false)

                // Available since macOS 11 (the "trianglehead" variant needs macOS 15).
                Image(systemName: "arrow.triangle.2.circlepath")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 18, height: 18)
                    .background(Circle().fill(Color.accentColor))
                    .overlay(Circle().stroke(.white, lineWidth: 1.5))
                    .shadow(color: .black.opacity(0.4), radius: 1.5)
                    .contentShape(Circle().inset(by: -4))
                    .gesture(
                        DragGesture(minimumDistance: 0, coordinateSpace: CanvasProjection.coordinateSpace).onChanged { value in
                            guard let target = projection.toMeters(value.location) else { return }
                            let snap: Double? = KeyModifiers.shift ? 15 : nil
                            store.aimCamera(camera.id, toward: target, snapDegrees: snap)
                        }
                    )
                    .help("Drag to rotate · ⇧ snaps to 15°")
                    .accessibilityLabel("Rotate \(camera.name)")
                    .position(handle)
            }

            CameraMarker(
                camera: camera, isSelected: isSelected, showsCallout: store.showCameraCallouts,
                calloutOnLeft: canvasSize.width > 0 && center.x > canvasSize.width - PlanOverlayView.calloutClearance
            )
                .modifier(ItemInteraction(store: store, item: .camera(camera.id), projection: projection))
                .position(center)
        }
    }

    /// The handle sits a fixed screen distance along the camera's yaw direction.
    private func handlePoint(from center: CGPoint) -> CGPoint? {
        let pan = camera.panDegrees * .pi / 180
        let ahead = CoverageGeometry.point(from: camera.position, angle: pan, distance: 1)
        guard let aheadView = projection.toView(ahead) else { return nil }
        let dx = aheadView.x - center.x, dy = aheadView.y - center.y
        let length = hypot(dx, dy)
        guard length > 0 else { return nil }
        return CGPoint(x: center.x + dx / length * Self.handleDistance, y: center.y + dy / length * Self.handleDistance)
    }
}

/// Click-to-select (or cable endpoint) and drag-to-move behavior shared by node markers.
private struct ItemInteraction: ViewModifier {
    var store: ProjectStore
    let item: CanvasSelection
    let projection: CanvasProjection

    func body(content: Content) -> some View {
        content
            .contentShape(Rectangle())
            .onTapGesture { store.handleItemClick(item) }
            .gesture(
                DragGesture(minimumDistance: 3, coordinateSpace: CanvasProjection.coordinateSpace).onChanged { value in
                    store.selection = item
                    if let meters = projection.toMeters(value.location) {
                        // ⌥ places a camera freely instead of snapping it onto a wall.
                        let snap = KeyModifiers.option
                            ? 0 : projection.meters(forViewDistance: PlanOverlayView.cameraWallSnapDistance) ?? 0
                        store.move(item, to: meters, wallSnapRadius: snap)
                    }
                },
                isEnabled: store.tool == .select
            )
    }
}

// MARK: - Markers

struct CameraMarker: View {
    let camera: CameraNode
    let isSelected: Bool
    var showsCallout = true
    /// Places the callout on the marker's left (used near the canvas's right edge).
    var calloutOnLeft = false

    var body: some View {
        Image(systemName: "video.fill")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: 26, height: 26)
            .background(Circle().fill(isSelected ? Color.accentColor : Color.blue))
            .overlay(Circle().stroke(.white, lineWidth: 2))
            .shadow(color: .black.opacity(0.4), radius: 2)
            .overlay(alignment: calloutOnLeft ? .trailing : .leading) {
                if showsCallout {
                    CameraCallout(camera: camera, isSelected: isSelected)
                        .offset(x: calloutOnLeft ? -34 : 34)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Camera \(camera.name)")
            .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

/// Compact tag beside a camera: name, coverage area, and IP address.
struct CameraCallout: View {
    let camera: CameraNode
    let isSelected: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(camera.name)
                .font(.caption.weight(.semibold))
            if !camera.coverageAreaLabel.isEmpty {
                Text(camera.coverageAreaLabel)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            Text(camera.ipAddress.isEmpty ? "No IP" : camera.ipAddress)
                .font(.caption2.monospaced())
                .foregroundStyle(camera.ipAddress.isEmpty || camera.isIPAddressValid ? Color.secondary : Color.red)
        }
        .lineLimit(1)
        .padding(.horizontal, 6)
        .padding(.vertical, 3)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(isSelected ? Color.accentColor : Color.black.opacity(0.15)))
        .fixedSize()
    }
}

/// A printer, phone or other office device: its type's icon in a rounded square, with a callout.
struct OfficeDeviceMarker: View {
    let device: OfficeDevice
    let isSelected: Bool
    var showsCallout = true
    /// Places the callout on the marker's left (used near the canvas's right edge).
    var calloutOnLeft = false

    var body: some View {
        Image(systemName: device.kind.systemImage)
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: 26, height: 26)
            .background(RoundedRectangle(cornerRadius: 7).fill(isSelected ? Color.accentColor : Color.teal))
            .overlay(RoundedRectangle(cornerRadius: 7).stroke(.white, lineWidth: 2))
            .shadow(color: .black.opacity(0.4), radius: 2)
            .overlay(alignment: calloutOnLeft ? .trailing : .leading) {
                if showsCallout {
                    OfficeDeviceCallout(device: device, isSelected: isSelected)
                        .offset(x: calloutOnLeft ? -34 : 34)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(device.kindTitle) \(device.name)")
            .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

/// Compact tag beside an office device: name, type or location, and IP address.
struct OfficeDeviceCallout: View {
    let device: OfficeDevice
    let isSelected: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(device.name)
                .font(.caption.weight(.semibold))
            Text(device.locationLabel.isEmpty ? device.kindTitle : device.locationLabel)
                .font(.caption2)
                .foregroundStyle(.secondary)
            Text(device.ipAddress.isEmpty ? "No IP" : device.ipAddress)
                .font(.caption2.monospaced())
                .foregroundStyle(device.ipAddress.isEmpty || device.isIPAddressValid ? Color.secondary : Color.red)
        }
        .lineLimit(1)
        .padding(.horizontal, 6)
        .padding(.vertical, 3)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(isSelected ? Color.accentColor : Color.black.opacity(0.15)))
        .fixedSize()
    }
}

/// Pin marking where a site photo was taken.
struct PhotoPinMarker: View {
    let isSelected: Bool
    var caption = ""

    var body: some View {
        Image(systemName: "camera.fill")
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: 22, height: 22)
            .background(Circle().fill(isSelected ? Color.accentColor : Color.orange))
            .overlay(Circle().stroke(.white, lineWidth: 2))
            .shadow(color: .black.opacity(0.4), radius: 2)
            .help(caption.isEmpty ? "Site photo" : caption)
            .accessibilityLabel(caption.isEmpty ? "Site photo" : "Site photo: \(caption)")
            .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

struct RecorderMarker: View {
    let recorder: RecorderNode
    let activeCount: Int
    let isSelected: Bool
    var showsBadge = true
    /// Places the badge above the marker (used near the canvas's bottom edge).
    var badgeAbove = false
    /// Direction the rack's front faces on screen; draws a pointer on that side.
    var frontAngle: Angle?

    /// Screen direction of the rack's front, following the plan's own rotation.
    static func frontAngle(of recorder: RecorderNode, at point: CGPoint, projection: CanvasProjection) -> Angle? {
        let radians = recorder.rotationDegrees * .pi / 180
        let ahead = CGPoint(x: recorder.position.x - sin(radians), y: recorder.position.y + cos(radians))
        guard let tip = projection.toView(ahead) else { return nil }
        return .radians(atan2(tip.y - point.y, tip.x - point.x))
    }

    var body: some View {
        Image(systemName: "server.rack")
            .font(.system(size: 14, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: 32, height: 32)
            .background(RoundedRectangle(cornerRadius: 6).fill(isSelected ? Color.accentColor : Color.indigo))
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(.white, lineWidth: 2))
            .shadow(color: .black.opacity(0.4), radius: 2)
            .background {
                if let frontAngle {
                    // A notch on the rack's front side.
                    Image(systemName: "arrowtriangle.right.fill")
                        .font(.system(size: 9))
                        .foregroundStyle(isSelected ? Color.accentColor : Color.indigo)
                        .shadow(color: .white, radius: 0.5)
                        .offset(x: 21)
                        .rotationEffect(frontAngle)
                }
            }
            .overlay(alignment: badgeAbove ? .bottom : .top) {
                if showsBadge {
                    RecorderBadge(recorder: recorder, activeCount: activeCount, isSelected: isSelected)
                        .offset(y: badgeAbove ? -38 : 38)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(recorder.recorderType.rawValue) \(recorder.name)")
            .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

/// Recorder tag: name, IP, storage, and used/total channels.
struct RecorderBadge: View {
    let recorder: RecorderNode
    let activeCount: Int
    let isSelected: Bool

    var body: some View {
        VStack(spacing: 2) {
            Text(recorder.name)
                .font(.caption.weight(.semibold))
            Text(recorder.ipAddress.isEmpty ? "No IP" : recorder.ipAddress)
                .font(.caption2.monospaced())
                .foregroundStyle(recorder.ipAddress.isEmpty || recorder.isIPAddressValid ? Color.secondary : Color.red)
            HStack(spacing: 4) {
                Text("\(recorder.storageCapacityTB, format: .number) TB")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.secondary)
                ChannelBadge(active: activeCount, total: recorder.totalChannels)
            }
        }
        .lineLimit(1)
        .padding(.horizontal, 6)
        .padding(.vertical, 3)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).stroke(isSelected ? Color.accentColor : Color.black.opacity(0.15)))
        .fixedSize()
    }
}

/// "used/total Ch" badge: amber when every channel is used, red when over capacity.
struct ChannelBadge: View {
    let active: Int
    let total: Int

    private enum Status { case available, full, over }

    private var status: Status {
        if active > total { return .over }
        return active == total ? .full : .available
    }

    var body: some View {
        Text("\(active)/\(total) Ch")
            .font(.caption2.monospacedDigit().weight(.semibold))
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .foregroundStyle(status == .available ? Color.primary : Color.white)
            .background(background, in: Capsule())
            .help(helpText)
    }

    private var background: Color {
        switch status {
        case .available: Color.secondary.opacity(0.2)
        case .full: Color.orange
        case .over: Color.red
        }
    }

    private var helpText: String {
        switch status {
        case .available: "\(total - active) channels free"
        case .full: "All channels in use"
        case .over: "\(active - total) more cameras linked than this recorder has channels"
        }
    }
}

// MARK: - Shared

extension DORILevel {
    var color: Color {
        switch self {
        case .identification: .red
        case .recognition: .orange
        case .observation: .yellow
        case .detection: .green
        }
    }
}

/// Legend for the DORI cone colors.
struct DORILegend: View {
    var body: some View {
        HStack(spacing: 10) {
            ForEach(DORILevel.allCases.reversed(), id: \.self) { level in
                HStack(spacing: 4) {
                    RoundedRectangle(cornerRadius: 2)
                        .fill(level.color.opacity(0.7))
                        .frame(width: 10, height: 10)
                    Text(level.rawValue)
                }
                .help("\(level.rawValue): ≥ \(level.pixelsPerMeter.formatted()) px/m")
            }
        }
        .font(.caption2)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(.regularMaterial, in: Capsule())
    }
}


private func polyline(_ points: [CGPoint], _ projection: CanvasProjection) -> Path? {
    guard points.count >= 2, let projected = projection.toView(points) else { return nil }
    return Path { $0.addLines(projected) }
}

#Preview("Plan Overlay") {
    let store = ProjectStore.preview
    store.selection = store.project.cameras.first.map { .camera($0.id) }
    return PlanOverlayView(
        store: store,
        projection: .floorPlan(pixelsPerMeter: 30, viewport: CanvasViewport(zoom: 1, offset: CGPoint(x: 20, y: 20))),
        acceptsCanvasClicks: true
    )
    .frame(width: 800, height: 560)
    .background(Color.gray)
}

