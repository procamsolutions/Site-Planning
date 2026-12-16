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
                #if !os(macOS)
                // On iPad the document's title bar holds the window controls, so the view
                // mode, tools and their options get their own bar above the canvas.
                .safeAreaInset(edge: .top, spacing: 0) { TouchToolBar(store: store) }
                .toolbar(.hidden, for: .navigationBar)
                #endif
        }
        .inspector(isPresented: $isInspectorPresented) {
            InspectorView(store: store)
                .inspectorColumnWidth(min: 280, ideal: 320, max: 420)
        }
        .toolbar {
            #if os(macOS)
            ToolbarItem(placement: .navigation) {
                ViewModePicker(store: store)
            }
            ToolbarItem(placement: .principal) {
                ToolPicker(store: store)
            }
            if store.tool.hasOptions {
                ToolbarItem(placement: .principal) {
                    ToolOptions(store: store)
                }
            }
            #endif
            ToolbarItem {
                Toggle("Smart Measure", systemImage: "ruler", isOn: Bindable(store.smart).isActive)
                    .toggleStyle(.button)
                    .help("Open Smart Measure: exact dimensions, captured readings and guided room surveys")
            }
            ToolbarItem {
                Menu("Display", systemImage: "eye") {
                    Toggle("Coverage Cones", systemImage: "camera.metering.center.weighted", isOn: $store.showCoverage)
                    Toggle("Camera Callouts", systemImage: "text.bubble", isOn: $store.showCameraCallouts)
                    Toggle("Device Callouts", systemImage: "text.bubble.fill", isOn: $store.showDeviceCallouts)
                    Toggle("Recorder Badges", systemImage: "rectangle.badge.checkmark", isOn: $store.showRecorderBadges)
                    Divider()
                    UnitSystemPicker()
                }
                .help("Show or hide coverage cones, callouts and badges, and choose feet or meters")
            }
            ToolbarItem {
                Button("Export Installation Package", systemImage: "square.and.arrow.up") {
                    store.isExportSheetPresented = true
                }
                .help("Export the PDF site report and CSV camera and device schedules")
            }
            ToolbarItem {
                Button("Import Floor Plan", systemImage: "square.and.arrow.down") {
                    store.isImporterPresented = true
                }
            }
            #if !os(macOS)
            ToolbarItem {
                Toggle("Draw with Apple Pencil Only", systemImage: "applepencil", isOn: Bindable(PencilSettings.shared).pencilOnlyDrawing)
                    .toggleStyle(.button)
                    .help("On: Apple Pencil places and draws, fingers pan, zoom and select. Off: fingers draw too.")
            }
            #endif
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
        .alert(store.planBuildReport?.title ?? "", isPresented: planBuildReportBinding, presenting: store.planBuildReport) { _ in
            Button("OK") {}
        } message: { report in
            Text(report.message)
        }
        .onChange(of: store.selection) { _, selection in
            if selection != nil { isInspectorPresented = true }
        }
        #if os(macOS)
        // File › Import from iPhone (Continuity Camera): photos taken now go into Site Photos,
        // linked to the selected camera or recorder.
        .importsItemProviders([.image]) { providers in
            importPhotos(from: providers)
            return !providers.isEmpty
        }
        #endif
        .trackKeyModifiers()
        .pencilToolShortcuts(store: store)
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

    private var planBuildReportBinding: Binding<Bool> {
        Binding(
            get: { store.planBuildReport != nil },
            set: { if !$0 { store.planBuildReport = nil } }
        )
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
