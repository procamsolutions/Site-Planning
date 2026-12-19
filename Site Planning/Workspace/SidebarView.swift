import SwiftUI

/// Left column: project setup, scale calibration, and the system inventory tree.
struct SidebarView: View {
    @Bindable var store: ProjectStore

    var body: some View {
        let plan = store.floorProject
        List(selection: $store.selection) {
            // Control sections are a single, structurally stable row each. A varying number of
            // conditional rows inside a selectable outline list crashes SwiftUI's row diffing.
            Section("Project Setup") {
                ProjectSetupControls(store: store)
            }

            Section("Floors") {
                FloorControls(store: store)
            }

            Section("Scale Calibration") {
                CalibrationControls(store: store)
            }

            // Sidebar-style sections are natively collapsible on macOS (hover the header for
            // Show/Hide). Explicit `isExpanded:` bindings crash the outline list's initial
            // expansion pass once the sections contain tagged rows.
            Section("Recorders") {
                if plan.recorders.isEmpty {
                    Text("No recorders on this floor").foregroundStyle(.secondary)
                } else {
                    ForEach(plan.recorders) { recorder in
                        RecorderRow(recorder: recorder, activeCount: store.project.activeCameraCount(for: recorder))
                            .tag(CanvasSelection.recorder(recorder.id))
                    }
                }
            }

            Section("Cameras") {
                if plan.cameras.isEmpty {
                    Text("No cameras on this floor").foregroundStyle(.secondary)
                } else {
                    ForEach(plan.cameras) { camera in
                        CameraRow(camera: camera)
                            .tag(CanvasSelection.camera(camera.id))
                    }
                }
            }

            Section("Office Devices") {
                if plan.devices.isEmpty {
                    Text("No office devices on this floor").foregroundStyle(.secondary)
                } else {
                    ForEach(plan.devices) { device in
                        OfficeDeviceRow(device: device)
                            .tag(CanvasSelection.device(device.id))
                    }
                }
            }

            // All floors' photos, newest first.
            Section("Site Photos") {
                PhotoControls(store: store)
                ForEach(store.project.photos.reversed()) { photo in
                    PhotoRow(photo: photo, store: store)
                        .tag(CanvasSelection.photo(photo.id))
                }
            }
        }
        .listStyle(.sidebar)
        #if os(macOS)
        // Delete also works while the sidebar list has keyboard focus.
        .onDeleteCommand { store.deleteSelection() }
        #endif
    }
}

private struct ProjectSetupControls: View {
    @Bindable var store: ProjectStore

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker("Background", selection: $store.project.canvasMode) {
                Label("Satellite", systemImage: "globe.americas").tag(CanvasMode.map)
                Label("Floor Plan", systemImage: "map").tag(CanvasMode.floorPlan)
                Label("Blank", systemImage: "square.grid.3x3").tag(CanvasMode.blank)
            }
            .pickerStyle(.segmented)
            .labelsHidden()

            switch store.project.canvasMode {
            case .floorPlan:
                Button("Import Floor Plan…", systemImage: "square.and.arrow.down") {
                    store.isImporterPresented = true
                }
                BuildFromPlanButton(store: store)
            case .blank:
                Text("Draw walls and place equipment on an empty grid. No image, map or calibration needed.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            case .map:
                Toggle("Lock Map & Calibrate", isOn: Binding(
                    get: { store.isMapLocked },
                    set: { $0 ? store.lockMap() : store.unlockMap() }
                ))
                .disabled(store.mapVisibleRegion == nil)
                Button("Re-anchor Plan to Map Center", systemImage: "scope") {
                    store.reanchorMapOrigin()
                }
                .disabled(store.isMapLocked || store.mapVisibleRegion == nil)
                .help("Moves the plan's 0,0 origin to the center of the visible map")
            }
        }
        .padding(.vertical, 2)
    }
}

/// Current floor picker, its label, and add/delete. One stable row (see the list comment above).
private struct FloorControls: View {
    @Bindable var store: ProjectStore
    @State private var isConfirmingDelete = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker("Floor", selection: $store.currentFloorID) {
                ForEach(store.project.floorsTopDown) { floor in
                    Text(floor.name).tag(UUID?.some(floor.id))
                }
            }
            .labelsHidden()
            .help("The floor shown and edited on the plan and in 3D")

            if let floor = store.currentFloor {
                TextField("Floor Name", text: Binding(
                    get: { floor.name },
                    set: { store.renameFloor(floor.id, to: $0) }
                ), prompt: Text("Floor name"))
                .textFieldStyle(.roundedBorder)
                .help("Label for this floor, e.g. Lobby, Mezzanine, Sub-basement")

                LabeledContent("Floor Height") {
                    HStack(spacing: 4) {
                        TextField("Floor Height", value: Binding(
                            get: { LengthFormatting.toDisplay(store.project.storeyHeight(of: floor)) },
                            set: { store.setFloorHeight(floor.id, to: LengthFormatting.fromDisplay($0)) }
                        ), format: .number.precision(.fractionLength(0...2)))
                        .labelsHidden()
                        .textFieldStyle(.roundedBorder)
                        .multilineTextAlignment(.trailing)
                        .frame(width: 56)
                        Text(LengthFormatting.symbol).foregroundStyle(.secondary)
                    }
                }
                .help("Height of this floor's walls; the floor above sits right on top of them in 3D")
            }

            HStack {
                Menu("Add Floor", systemImage: "plus") {
                    Button("Floor Above", systemImage: "arrow.up.square") { store.addFloor(below: false) }
                    Button("Basement Below", systemImage: "arrow.down.square") { store.addFloor(below: true) }
                }
                #if os(macOS)
                .fixedSize()
                #else
                .fixedSize(horizontal: true, vertical: false)
                .frame(maxHeight: 36)
                #endif
                .help("New floors start with a copy of this floor's walls")
                Spacer()
                Button("Delete Floor", systemImage: "trash", role: .destructive) {
                    isConfirmingDelete = true
                }
                .labelStyle(.iconOnly)
                .disabled(store.project.floors.count < 2)
                .help("Delete this floor and everything on it")
            }
        }
        .padding(.vertical, 2)
        .confirmationDialog(
            "Delete “\(store.currentFloor?.name ?? "Floor")”?",
            isPresented: $isConfirmingDelete
        ) {
            Button("Delete Floor", role: .destructive) {
                if let id = store.currentFloorID { store.deleteFloor(id) }
            }
        } message: {
            Text("Its walls, cameras, office devices, recorders and cables are removed. Photos are kept but unpinned.")
        }
    }
}

private struct PhotoControls: View {
    var store: ProjectStore

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            AddPhotosButton(store: store, subject: store.selectedPhotoSubject)
            Text(PlatformInfo.isTouchDevice
                 ? "Photos taken or added while a camera, device or recorder is selected are linked to it."
                 : "To take one with your iPhone, choose File › Import from iPhone.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 2)
    }
}

private struct PhotoRow: View {
    let photo: SitePhoto
    var store: ProjectStore

    var body: some View {
        HStack(spacing: 8) {
            PhotoThumbnail(photo: photo, store: store)
                .frame(width: 44, height: 33)
            VStack(alignment: .leading, spacing: 1) {
                Text(photo.caption.isEmpty ? "Untitled Photo" : photo.caption)
                    .lineLimit(1)
                Text(store.photoSummary(photo))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
    }
}

private struct CalibrationControls: View {
    @Bindable var store: ProjectStore

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button("Draw Reference Line", systemImage: "ruler") {
                store.clearReferenceLine()
                store.tool = .reference
            }

            if let measured = store.referenceLengthMeters {
                LabeledContent("Line on canvas") {
                    Text(LengthFormatting.length(measured, fractionDigits: 2))
                        .monospacedDigit()
                }
            }

            if store.project.canvasMode == .floorPlan {
                LabeledContent("Known length") {
                    HStack(spacing: 4) {
                        TextField("Known length", value: $store.referenceLength, format: .number.precision(.fractionLength(0...2)))
                            .labelsHidden()
                            .textFieldStyle(.roundedBorder)
                            .multilineTextAlignment(.trailing)
                            .frame(width: 64)
                        Picker("Unit", selection: $store.referenceUnit) {
                            ForEach(LengthUnit.allCases) { Text($0.rawValue).tag($0) }
                        }
                        .labelsHidden()
                        .fixedSize()
                    }
                }
                HStack {
                    Button("Apply Scale", systemImage: "checkmark.circle") {
                        store.requestCalibration()
                    }
                    .disabled(!store.canApplyCalibration)
                    .confirmationDialog(
                        "Calibration rescales \(store.calibrationWarningCount ?? 0) verified \((store.calibrationWarningCount ?? 0) == 1 ? "dimension" : "dimensions")",
                        isPresented: Binding(get: { store.calibrationWarningCount != nil }, set: { if !$0 { store.calibrationWarningCount = nil } }),
                        titleVisibility: .visible
                    ) {
                        Button("Rescale and Continue", role: .destructive) { store.applyCalibration() }
                        Button("Cancel", role: .cancel) { store.calibrationWarningCount = nil }
                    } message: {
                        Text("Locked lengths are rescaled with the plan, and verified readings become ordinary measurements. You can undo this.")
                    }
                    Spacer()
                    Text(LengthFormatting.system == .feet
                         ? "\((store.project.pixelsPerMeter / LengthFormatting.feetPerMeter).formatted(.number.precision(.fractionLength(1)))) px/ft"
                         : "\(store.project.pixelsPerMeter.formatted(.number.precision(.fractionLength(1)))) px/m")
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                        .help("Current floor-plan scale")
                }
            } else {
                Text("Satellite scale comes from MapKit. Use the reference line to check a known distance.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 2)
    }
}

private struct RecorderRow: View {
    let recorder: RecorderNode
    let activeCount: Int

    var body: some View {
        HStack {
            Label {
                VStack(alignment: .leading, spacing: 1) {
                    Text(recorder.name)
                    Text(recorder.recorderType.rawValue)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            } icon: {
                Image(systemName: "server.rack")
            }
            Spacer()
            ChannelBadge(active: activeCount, total: recorder.totalChannels)
        }
    }
}

private struct CameraRow: View {
    let camera: CameraNode

    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: 1) {
                Text(camera.name)
                if !camera.coverageAreaLabel.isEmpty {
                    Text(camera.coverageAreaLabel)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Text(camera.ipAddress.isEmpty ? "No IP" : camera.ipAddress)
                    .font(.caption.monospaced())
                    .foregroundStyle(camera.ipAddress.isEmpty || camera.isIPAddressValid ? Color.secondary : Color.red)
            }
        } icon: {
            Image(systemName: "video")
        }
    }
}

private struct OfficeDeviceRow: View {
    let device: OfficeDevice

    var body: some View {
        Label {
            VStack(alignment: .leading, spacing: 1) {
                Text(device.name)
                Text(device.locationLabel.isEmpty ? device.kindTitle : "\(device.kindTitle) · \(device.locationLabel)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Text(device.ipAddress.isEmpty ? "No IP" : device.ipAddress)
                    .font(.caption.monospaced())
                    .foregroundStyle(device.ipAddress.isEmpty || device.isIPAddressValid ? Color.secondary : Color.red)
            }
        } icon: {
            Image(systemName: device.kind.systemImage)
        }
    }
}

// The store is held in @State so the rows keep stable identities across preview updates.
// (`ProjectStore.preview` builds a fresh store, with new UUIDs, every time it's read.)
#Preview("Sidebar") {
    @Previewable @State var store = ProjectStore.preview
    NavigationSplitView {
        SidebarView(store: store)
            .navigationSplitViewColumnWidth(280)
    } detail: {
        Color.clear
    }
    .frame(width: 600, height: 720)
}

#Preview("Sidebar – Satellite, Empty") {
    @Previewable @State var store = ProjectStore(project: ProjectModel(canvasMode: .map))
    NavigationSplitView {
        SidebarView(store: store)
            .navigationSplitViewColumnWidth(280)
    } detail: {
        Color.clear
    }
    .frame(width: 600, height: 500)
}
