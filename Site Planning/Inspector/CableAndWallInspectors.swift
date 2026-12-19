import SwiftUI

struct CableInspector: View {
    @Binding var cable: CableRun
    var store: ProjectStore

    var body: some View {
        Form {
            Section("Route") {
                LabeledContent("From", value: endName(store.project.recorder(id: cable.recorderID)?.name, id: cable.recorderID, missing: "Missing recorder"))
                if cable.deviceID != nil {
                    LabeledContent("To", value: endName(store.project.device(id: cable.deviceID)?.name, id: cable.deviceID, missing: "Missing device"))
                } else {
                    LabeledContent("To", value: endName(store.project.camera(id: cable.cameraID)?.name, id: cable.cameraID, missing: "Missing camera"))
                }
                Picker("Cable Type", selection: $cable.cableType) {
                    ForEach(CableType.allCases, id: \.self) { type in
                        Label(type.rawValue, systemImage: "circle.fill")
                            .foregroundStyle(type.color)
                            .tag(type)
                    }
                }
                LabeledContent("Color") {
                    PlanColorControl(title: "Cable Color", color: $cable.color,
                                     automaticColor: cable.cableType.color, automaticTitle: "Type Color")
                }
                LabeledContent("Bends", value: "\(max(0, cable.waypoints.count - 2))")
                Button("Remove Bends", systemImage: "line.diagonal") {
                    if let first = cable.waypoints.first, let last = cable.waypoints.last {
                        cable.waypoints = [first, last]
                    }
                }
                .disabled(cable.waypoints.count <= 2)
            }

            Section("Length") {
                LengthField(title: "Vertical Run", meters: $cable.verticalRunMeters)
                NumberField(title: "Service Slack", value: $cable.slackPercentage, unit: "%", fractionDigits: 0...1)
                LabeledContent("Routed", value: LengthFormatting.length(cable.routedLengthMeters))
                LabeledContent("Total") {
                    Text(LengthFormatting.length(cable.totalLengthMeters))
                        .fontWeight(.semibold)
                }
            }

            Section {
                DeleteSelectionButton(title: "Delete Cable", store: store)
            }
        }
        .formStyle(.grouped)
    }

    /// A device's name, "Open end" for a freehand end, or `missing` if the device was deleted.
    private func endName(_ name: String?, id: UUID?, missing: String) -> String {
        guard id != nil else { return "Open end" }
        return name ?? missing
    }
}

struct WallInspector: View {
    @Binding var wall: WallSegment
    var store: ProjectStore

    var body: some View {
        Form {
            Section("Type") {
                Picker("Wall Type", selection: $wall.kind) {
                    ForEach(WallKind.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                Text(wall.kind.occludesView ? "Blocks camera coverage." : "Cameras see through or over it.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                LabeledContent("Color") {
                    PlanColorControl(title: "Wall Color", color: $wall.color,
                                     automaticColor: WallSegment.automaticColor(for: store.project.canvasMode, kind: wall.kind).color)
                }
            }

            Section("Endpoints") {
                LengthField(title: "Start X", meters: $wall.start.x.asDouble)
                LengthField(title: "Start Y", meters: $wall.start.y.asDouble)
                LengthField(title: "End X", meters: $wall.end.x.asDouble)
                LengthField(title: "End Y", meters: $wall.end.y.asDouble)
                LabeledContent("Length", value: LengthFormatting.length(wall.lengthMeters, fractionDigits: 2))
            }

            ExactLengthSection(wall: wall, store: store)

            Section {
                SliderRow(title: "Thickness", value: $wall.thicknessMeters, range: ProjectStore.wallThicknessRange, step: 0.01, isSmall: true)
                SliderRow(title: "Height", value: $wall.heightMeters, range: 0.5...10, step: 0.05)
            } header: {
                Text("Dimensions")
            } footer: {
                Text(PlatformInfo.isTouchDevice
                     ? "Drag the sliders to see the wall change in 3D. Turn on Tap Walls to Add Them to adjust several together."
                     : "Drag the sliders to see the wall change in 3D. ⇧-click more walls to adjust them together.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section {
                if PlatformInfo.isTouchDevice {
                    // No ⇧ key without a keyboard: tapping walls adds them while this is on.
                    Toggle("Tap Walls to Add Them", isOn: Bindable(store).isMultiSelecting)
                }
                Button("Select All Walls on This Floor", systemImage: "square.dashed") { store.selectAllWalls() }
                DeleteSelectionButton(title: "Delete Wall", store: store)
            }
        }
        .formStyle(.grouped)
    }
}

struct DoorInspector: View {
    @Binding var door: Door
    var store: ProjectStore

    var body: some View {
        let wall = store.project.walls.first { $0.id == door.wallID }
        Form {
            Section("Door") {
                Picker("Type", selection: Binding(
                    get: { door.kind },
                    set: { kind in
                        // Switching type adopts that type's standard width.
                        if door.widthMeters == door.kind.defaultWidthMeters { door.widthMeters = kind.defaultWidthMeters }
                        door.kind = kind
                    }
                )) {
                    ForEach(DoorKind.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                Text(door.kind.occludesView ? "Drawn closed: blocks camera coverage." : "Cameras see through the opening.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            if door.kind.swings {
                Section {
                    Picker("Opens", selection: $door.opensLeft) {
                        Text("Left Side").tag(true)
                        Text("Right Side").tag(false)
                    }
                    .pickerStyle(.segmented)
                    if door.kind == .single {
                        Picker("Hinge", selection: $door.hingeAtStart) {
                            Text("Start End").tag(true)
                            Text("Far End").tag(false)
                        }
                        .pickerStyle(.segmented)
                    }
                    HStack {
                        Button("Flip Swing", systemImage: "arrow.up.and.down.righttriangle.up.righttriangle.down") {
                            door.opensLeft.toggle()
                        }
                        if door.kind == .single {
                            Button("Swap Hinge", systemImage: "arrow.left.and.right.righttriangle.left.righttriangle.right") {
                                door.hingeAtStart.toggle()
                            }
                        }
                    }
                } header: {
                    Text("Swing")
                } footer: {
                    Text("The arc on the plan shows which way the door opens.")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }

            ExactOpeningSection(id: door.id, width: door.widthMeters, height: door.effectiveHeightMeters, offset: door.centerOffsetMeters, store: store)

            Section {
                if let wall {
                    // Slides the door's center between the wall's start and end; the plan updates live.
                    let half = min(door.widthMeters, wall.lengthMeters) / 2
                    let range = half...max(half, wall.lengthMeters - half)
                    SliderRow(title: "From Wall Start", value: $door.centerOffsetMeters, range: range, step: 0.05)
                }
                SliderRow(
                    title: "Width",
                    value: Binding(
                        get: { door.widthMeters },
                        set: { width in
                            door.widthMeters = width
                            // Keep the wider door fully on its wall.
                            if let wall {
                                let half = min(width, wall.lengthMeters) / 2
                                door.centerOffsetMeters = min(max(door.centerOffsetMeters, half), max(half, wall.lengthMeters - half))
                            }
                        }
                    ),
                    range: 0.5...max(0.6, min(wall?.lengthMeters ?? 6, 6)),
                    step: 0.05
                )
                SliderRow(
                    title: "Height",
                    value: Binding(get: { door.effectiveHeightMeters }, set: { door.heightMeters = $0 }),
                    range: 1.5...max(1.6, min(wall?.heightMeters ?? 4, 6)),
                    step: 0.05
                )
                Button("Select Wall", systemImage: "square.split.diagonal") { store.selection = .wall(door.wallID) }
                Button("Place More Like This Door", systemImage: "plus.square.on.square") { store.copyDoor(door) }
                    .help("Switch to Add Door / Window; every wall you click gets a copy with this type, size and swing")
            } header: {
                Text("Position & Size")
            } footer: {
                Text("Drag the sliders to see the door change on the plan and in 3D.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section {
                DeleteSelectionButton(title: "Delete Door", store: store)
            }
        }
        .formStyle(.grouped)
    }
}

struct WindowInspector: View {
    @Binding var window: WallWindow
    var store: ProjectStore

    var body: some View {
        let wall = store.project.walls.first { $0.id == window.wallID }
        let wallHeight = wall?.heightMeters ?? 2.8
        Form {
            ExactOpeningSection(id: window.id, width: window.widthMeters, height: window.heightMeters, sill: window.sillHeightMeters, offset: window.centerOffsetMeters, store: store)

            Section {
                if let wall {
                    let half = min(window.widthMeters, wall.lengthMeters) / 2
                    let range = half...max(half, wall.lengthMeters - half)
                    SliderRow(title: "From Wall Start", value: $window.centerOffsetMeters, range: range, step: 0.05)
                }
                SliderRow(
                    title: "Width",
                    value: Binding(
                        get: { window.widthMeters },
                        set: { width in
                            window.widthMeters = width
                            // Keep the wider window fully on its wall.
                            if let wall {
                                let half = min(width, wall.lengthMeters) / 2
                                window.centerOffsetMeters = min(max(window.centerOffsetMeters, half), max(half, wall.lengthMeters - half))
                            }
                        }
                    ),
                    range: 0.3...max(0.4, min(wall?.lengthMeters ?? 6, 6)),
                    step: 0.05
                )
                SliderRow(
                    title: "Sill Height",
                    value: Binding(
                        get: { window.sillHeightMeters },
                        set: { sill in
                            window.sillHeightMeters = sill
                            // The window stays below the top of its wall.
                            window.heightMeters = min(window.heightMeters, max(wallHeight - sill, 0.2))
                        }
                    ),
                    range: 0...max(0.1, wallHeight - 0.3),
                    step: 0.05
                )
                SliderRow(
                    title: "Height",
                    value: $window.heightMeters,
                    range: 0.2...max(0.3, wallHeight - window.sillHeightMeters),
                    step: 0.05
                )
                Toggle("Double Window", isOn: $window.isDouble)
                    .help("Two units side by side with a center divider")
                Button("Select Wall", systemImage: "square.split.diagonal") { store.selection = .wall(window.wallID) }
                Button("Place More Like This Window", systemImage: "plus.square.on.square") { store.copyWindow(window) }
                    .help("Switch to Add Door / Window; every wall you click gets a copy with this size and sill")
            } header: {
                Text("Window")
            } footer: {
                Text("Windows block camera coverage, like the wall around them.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section {
                DeleteSelectionButton(title: "Delete Window", store: store)
            }
        }
        .formStyle(.grouped)
    }
}

/// A labeled slider with its value in meters, for live adjustments.
/// A labeled slider for a length stored in meters; the label shows it in the chosen units.
struct SliderRow: View {
    let title: String
    @Binding var value: Double
    let range: ClosedRange<Double>
    var step: Double = 0.01
    /// Small sizes (wall thickness) read in inches when showing feet.
    var isSmall = false

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            LabeledContent(title) {
                Text(isSmall ? LengthFormatting.small(value) : LengthFormatting.length(value, fractionDigits: 2))
                    .monospacedDigit()
            }
            Slider(value: Binding(get: { min(max(value, range.lowerBound), range.upperBound) }, set: { value = $0 }), in: range, step: step)
                .labelsHidden()
                .accessibilityLabel(title)
        }
    }
}

/// Edits the shared dimensions of several selected walls at once.
struct MultiWallInspector: View {
    var store: ProjectStore

    private var walls: [WallSegment] {
        let ids = store.selectedWallIDs
        return store.project.walls.filter { ids.contains($0.id) }
    }

    /// Shows the first wall's value and writes to every selected wall.
    private func dimension(_ keyPath: WritableKeyPath<WallSegment, Double>) -> Binding<Double> {
        Binding(
            get: { walls.first?[keyPath: keyPath] ?? 0 },
            set: { store.setSelectedWalls(keyPath, to: $0) }
        )
    }

    var body: some View {
        let walls = walls
        let totalLength = walls.reduce(0) { $0 + $1.lengthMeters }
        Form {
            Section("Selection") {
                LabeledContent("Walls", value: "\(walls.count)")
                LabeledContent("Total Length", value: LengthFormatting.length(totalLength, fractionDigits: 2))
            }

            Section {
                SliderRow(title: "Thickness", value: dimension(\.thicknessMeters), range: ProjectStore.wallThicknessRange, step: 0.01, isSmall: true)
                SliderRow(title: "Height", value: dimension(\.heightMeters), range: 0.5...10, step: 0.05)
            } header: {
                Text("Dimensions")
            } footer: {
                Text(PlatformInfo.isTouchDevice
                     ? "Changes apply to all \(walls.count) selected walls. With Tap Walls to Add Them on, tap a wall to add or remove it."
                     : "Changes apply to all \(walls.count) selected walls. ⇧-click a wall to add or remove it.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section {
                if PlatformInfo.isTouchDevice {
                    Toggle("Tap Walls to Add Them", isOn: Bindable(store).isMultiSelecting)
                }
                Button("Select All Walls on This Floor", systemImage: "square.dashed") { store.selectAllWalls() }
                DeleteSelectionButton(title: "Delete \(walls.count) Walls", store: store)
            }
        }
        .formStyle(.grouped)
    }
}
