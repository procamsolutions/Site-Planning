import SwiftUI
import UniformTypeIdentifiers

/// Main window: sidebar (setup + inventory), center canvas, and trailing inspector.
struct ContentView: View {
    @Bindable var store: ProjectStore
    @State private var isInspectorPresented = true
    @Environment(\.undoManager) private var undoManager

    var body: some View {
        NavigationSplitView {
            SidebarView(store: store)
                .navigationSplitViewColumnWidth(min: 240, ideal: 280, max: 360)
                // Separate from the floor-plan importer below; one view can't host both.
                .fileImporter(
                    isPresented: $store.isPhotoImporterPresented,
                    allowedContentTypes: [.image],
                    allowsMultipleSelection: true
                ) { result in
                    switch result {
                    case .success(let urls): store.importPhotos(from: urls)
                    case .failure(let error): store.importErrorMessage = error.localizedDescription
                    }
                }
        } detail: {
            // No navigationTitle: DocumentGroup titles the window with the file name.
            CanvasContainerView(store: store)
                // The column takes whatever space the side panels leave. Without this, the
                // status bar and Split View push their widths onto the window, and AppKit's
                // constraint pass loops until the app crashes.
                .frame(minWidth: 0, idealWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
        }
        .inspector(isPresented: $isInspectorPresented) {
            InspectorView(store: store)
                .inspectorColumnWidth(min: 280, ideal: 320, max: 420)
        }
        .toolbar {
            ToolbarItem(placement: .navigation) {
                Picker("View", selection: $store.viewMode) {
                    ForEach(WorkspaceViewMode.allCases) { mode in
                        Label(mode.rawValue, systemImage: mode.systemImage).tag(mode)
                    }
                }
                .pickerStyle(.segmented)
                .help("2D Plan · 3D Blueprint · Split View")
            }
            ToolbarItem(placement: .principal) {
                Picker("Tool", selection: $store.tool) {
                    ForEach(CanvasTool.allCases) { tool in
                        Label(tool.title, systemImage: tool.systemImage)
                            .help(tool.title)
                            .tag(tool)
                    }
                }
                .pickerStyle(.segmented)
            }
            if store.tool == .wall {
                ToolbarItem(placement: .principal) {
                    HStack(spacing: 8) {
                        Picker("Wall Type", selection: $store.newWallKind) {
                            ForEach(WallKind.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                        }
                        .help("Full walls block camera coverage; doorways and low fences don't")
                        PlanColorControl(
                            title: "Wall Color",
                            color: $store.newWallColor,
                            automaticColor: WallSegment.automaticColor(for: store.project.canvasMode, kind: store.newWallKind).color
                        )
                        .help("Color for new walls — pick a dark color on white floor plans")
                    }
                }
            }
            if store.tool == .camera {
                ToolbarItem(placement: .principal) {
                    Picker("Mount", selection: $store.newCameraMount) {
                        ForEach(NewCameraMount.allCases) { Text($0.rawValue).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .help("Auto: on a wall when placed near one, otherwise on a pole · Ceiling: hangs from the ceiling")
                }
            }
            if store.tool == .door {
                ToolbarItem(placement: .principal) {
                    Picker("Door Type", selection: $store.newDoorKind) {
                        ForEach(DoorKind.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }
                    .help("Kind of door to put on a wall")
                }
            }
            if store.tool == .cable {
                ToolbarItem(placement: .principal) {
                    HStack(spacing: 8) {
                        Picker("Cable Type", selection: $store.newCableType) {
                            ForEach(CableType.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                        }
                        .help("Cable type for new runs")
                        PlanColorControl(
                            title: "Cable Color",
                            color: $store.newCableColor,
                            automaticColor: store.newCableType.color,
                            automaticTitle: "Type Color"
                        )
                        .help("Color for new cable runs")
                    }
                }
            }
            ToolbarItem {
                Menu("Display", systemImage: "eye") {
                    Toggle("Coverage Cones", systemImage: "camera.metering.center.weighted", isOn: $store.showCoverage)
                    Toggle("Camera Callouts", systemImage: "text.bubble", isOn: $store.showCameraCallouts)
                    Toggle("Recorder Badges", systemImage: "rectangle.badge.checkmark", isOn: $store.showRecorderBadges)
                }
                .help("Show or hide coverage cones, camera callouts and recorder badges")
            }
            ToolbarItem {
                Button("Export Installation Package", systemImage: "square.and.arrow.up") {
                    store.isExportSheetPresented = true
                }
                .help("Export the PDF site report and CSV camera schedule")
            }
            ToolbarItem {
                Button("Import Floor Plan", systemImage: "square.and.arrow.down") {
                    store.isImporterPresented = true
                }
            }
            ToolbarItem {
                Button("Toggle Inspector", systemImage: "sidebar.trailing") {
                    isInspectorPresented.toggle()
                }
            }
        }
        .fileImporter(isPresented: $store.isImporterPresented, allowedContentTypes: [.png, .jpeg, .pdf]) { result in
            switch result {
            case .success(let url): store.importFloorPlan(from: url)
            case .failure(let error): store.importErrorMessage = error.localizedDescription
            }
        }
        .alert("Couldn’t Import", isPresented: importErrorBinding) {
            Button("OK") {}
        } message: {
            Text(store.importErrorMessage ?? "")
        }
        .onChange(of: store.selection) { _, selection in
            if selection != nil { isInspectorPresented = true }
        }
        // File › Import from iPhone (Continuity Camera): photos taken now go into Site Photos,
        // linked to the selected camera or recorder.
        .importsItemProviders([.image]) { providers in
            importPhotos(from: providers)
            return !providers.isEmpty
        }
        .blueprintSync(store)
        .sheet(isPresented: $store.isExportSheetPresented) {
            ExportPackageSheet(store: store)
        }
        .focusedSceneValue(\.projectStore, store)
        .onAppear { store.attachUndoManager(undoManager) }
        .onChange(of: undoManager) { _, newValue in store.attachUndoManager(newValue) }
    }

    private func importPhotos(from providers: [NSItemProvider]) {
        let subject = store.selectedPhotoSubject
        for provider in providers {
            _ = provider.loadDataRepresentation(for: .image) { data, _ in
                guard let data else { return }
                Task { @MainActor in store.addPhotos([data], linkedTo: subject) }
            }
        }
    }

    private var importErrorBinding: Binding<Bool> {
        Binding(
            get: { store.importErrorMessage != nil },
            set: { if !$0 { store.importErrorMessage = nil } }
        )
    }
}

#Preview("Workspace – Floor Plan") {
    ContentView(store: .preview)
        .frame(width: 1400, height: 850)
}

#Preview("Workspace – Satellite") {
    ContentView(store: ProjectStore(project: ProjectModel(canvasMode: .map)))
        .frame(width: 1400, height: 850)
}
