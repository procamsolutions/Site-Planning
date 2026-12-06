import SwiftUI

/// Left column: project setup, scale calibration, and the system inventory tree.
struct SidebarView: View {
    @Bindable var store: ProjectStore

    var body: some View {
        List(selection: $store.selection) {
            // Control sections are a single, structurally stable row each. A varying number of
            // conditional rows inside a selectable outline list crashes SwiftUI's row diffing.
            Section("Project Setup") {
                ProjectSetupControls(store: store)
            }

            Section("Scale Calibration") {
                CalibrationControls(store: store)
            }

            // Sidebar-style sections are natively collapsible on macOS (hover the header for
            // Show/Hide). Explicit `isExpanded:` bindings crash the outline list's initial
            // expansion pass once the sections contain tagged rows.
            Section("Recorders") {
                if store.project.recorders.isEmpty {
                    Text("No recorders placed").foregroundStyle(.secondary)
                } else {
                    ForEach(store.project.recorders) { recorder in
                        RecorderRow(recorder: recorder, activeCount: store.project.activeCameraCount(for: recorder))
                            .tag(CanvasSelection.recorder(recorder.id))
                    }
                }
            }

            Section("Cameras") {
                if store.project.cameras.isEmpty {
                    Text("No cameras placed").foregroundStyle(.secondary)
                } else {
                    ForEach(store.project.cameras) { camera in
                        CameraRow(camera: camera)
                            .tag(CanvasSelection.camera(camera.id))
                    }
                }
            }
        }
        .listStyle(.sidebar)
    }
}

private struct ProjectSetupControls: View {
    @Bindable var store: ProjectStore

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker("Background", selection: $store.project.canvasMode) {
                Label("Satellite", systemImage: "globe.americas").tag(CanvasMode.map)
                Label("Floor Plan", systemImage: "map").tag(CanvasMode.floorPlan)
            }
            .pickerStyle(.segmented)
            .labelsHidden()

            switch store.project.canvasMode {
            case .floorPlan:
                Button("Import Floor Plan…", systemImage: "square.and.arrow.down") {
                    store.isImporterPresented = true
                }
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
                .help("Moves the plan's 0,0 m origin to the center of the visible map")
            }
        }
        .padding(.vertical, 2)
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
                    Text("\(measured, format: .number.precision(.fractionLength(2))) m")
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
                        store.applyCalibration()
                    }
                    .disabled(!store.canApplyCalibration)
                    Spacer()
                    Text("\(store.project.pixelsPerMeter, format: .number.precision(.fractionLength(1))) px/m")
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
