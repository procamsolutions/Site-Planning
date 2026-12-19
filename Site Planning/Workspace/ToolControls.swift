import SwiftUI

extension CanvasTool {
    /// Tools with settings for the next item placed (type, color, mount).
    var hasOptions: Bool { self == .wall || self == .camera || self == .device || self == .door || self == .cable }
}

/// 2D Plan · 3D Blueprint · Split View.
struct ViewModePicker: View {
    @Bindable var store: ProjectStore

    var body: some View {
        Picker("View", selection: $store.viewMode) {
            ForEach(WorkspaceViewMode.allCases) { mode in
                // iPad segmented controls show a label's text, so give them just the icon.
                SegmentLabel(title: mode.rawValue, systemImage: mode.systemImage)
                    .tag(mode)
            }
        }
        .pickerStyle(.segmented)
        #if !os(macOS)
        .fixedSize()
        #endif
        .help("2D Plan · 3D Blueprint · Split View")
    }
}

/// Select, place cameras, office devices and recorders, route cables, draw walls and doors, calibrate.
struct ToolPicker: View {
    @Bindable var store: ProjectStore

    var body: some View {
        Picker("Tool", selection: $store.tool) {
            ForEach(CanvasTool.allCases) { tool in
                SegmentLabel(title: tool.title, systemImage: tool.systemImage)
                    .help(tool.title)
                    .tag(tool)
            }
        }
        .pickerStyle(.segmented)
        #if !os(macOS)
        .fixedSize()
        #endif
    }
}

/// What the Add Door / Window tool places next.
enum OpeningChoice: Hashable {
    case door(DoorKind)
    case window(double: Bool)
}

/// Settings for the next wall, camera, office device, door or cable.
struct ToolOptions: View {
    @Bindable var store: ProjectStore

    var body: some View {
        switch store.tool {
        case .wall:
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
        case .camera:
            Picker("Mount", selection: $store.newCameraMount) {
                ForEach(NewCameraMount.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            #if !os(macOS)
            .fixedSize()
            #endif
            .help("Auto: on a wall when placed near one, otherwise on a pole · Ceiling: hangs from the ceiling")
        case .device:
            OfficeDeviceKindPicker(title: "Device Type", selection: $store.newDeviceKind)
                .fixedSize()
                .help("Kind of office device to place")
        case .door:
            // Door kinds, then the two window styles.
            Picker("Door or Window Type", selection: Binding<OpeningChoice>(
                get: { store.placesWindow ? .window(double: store.newWindowIsDouble) : .door(store.newDoorKind) },
                set: { choice in
                    switch choice {
                    case .door(let kind):
                        store.newDoorKind = kind
                        store.placesWindow = false
                    case .window(let double):
                        store.placesWindow = true
                        store.newWindowIsDouble = double
                    }
                }
            )) {
                ForEach(DoorKind.allCases, id: \.self) { Text($0.rawValue).tag(OpeningChoice.door($0)) }
                Text("Window").tag(OpeningChoice.window(double: false))
                Text("Double Window").tag(OpeningChoice.window(double: true))
            }
            .help("Kind of door, or a window, to put on a wall")
        case .cable:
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
        default:
            EmptyView()
        }
    }
}

/// An icon-only segment with a spoken name (the Mac toolbar shows icons for labels already).
private struct SegmentLabel: View {
    let title: String
    let systemImage: String

    var body: some View {
        #if os(macOS)
        Label(title, systemImage: systemImage)
        #else
        Image(systemName: systemImage)
            .accessibilityLabel(title)
        #endif
    }
}

#if !os(macOS)
/// iPad: view mode, tools and tool options in a bar across the top of the canvas. Wraps the
/// options onto a second row when the canvas is narrow (portrait, or both side panels open),
/// and shows Done / Cancel while a wall chain or cable is being drawn (there's no Return key
/// without a keyboard).
struct TouchToolBar: View {
    var store: ProjectStore

    var body: some View {
        // Always two rows (tools, then options or the current hint) so the canvas below doesn't
        // jump when switching tools; scrolls sideways only if a row can't fit.
        VStack(alignment: .leading, spacing: 8) {
            row { tools }
            row {
                // While drawing: Done / Cancel and how to place the next point. Otherwise the
                // tool's options, or its hint.
                if isDrawing {
                    drawingControls
                    hint
                } else if store.tool.hasOptions {
                    ToolOptions(store: store)
                        .fixedSize()  // Keeps "Full Wall" etc. on one line.
                } else if store.viewMode != .blueprint {
                    hint
                }
            }
            .frame(height: 34)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
        .overlay(alignment: .bottom) { Divider() }
    }

    private func row<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                content()
                Spacer(minLength: 0)
            }
            ScrollView(.horizontal) {
                HStack(spacing: 12) { content() }
            }
            .scrollIndicators(.hidden)
        }
    }

    @ViewBuilder private var tools: some View {
        ViewModePicker(store: store)
        Divider().frame(height: 24)
        ToolPicker(store: store)
    }

    /// Takes back the last wall (right-click on a Mac or with a trackpad).
    private var undoWallButton: some View {
        Button("Undo Wall", systemImage: "arrow.uturn.backward") { store.removeLastPlacedWall() }
            .buttonStyle(.bordered)
            .fixedSize()
    }

    @ViewBuilder private var drawingControls: some View {
        Button("Done", systemImage: "checkmark") { finishDrawing() }
            .buttonStyle(.borderedProminent)
            .fixedSize()
        if store.canRemoveLastWall { undoWallButton }
        Button("Cancel", systemImage: "xmark", role: .cancel) { store.cancelInProgressDrawing() }
            .buttonStyle(.bordered)
            .fixedSize()
    }

    private var hint: some View {
        Text(store.statusHint)
            .font(.callout)
            .foregroundStyle(.secondary)
            .lineLimit(1)
    }

    private var isDrawing: Bool {
        (store.tool == .wall && store.pendingWallStart != nil) || store.isRoutingCable
    }

    private func finishDrawing() {
        if store.tool == .wall, store.pendingWallStart != nil {
            store.finishWallChain()
        } else if store.isRoutingCable {
            store.finishOpenCable()
        }
    }
}
#endif
