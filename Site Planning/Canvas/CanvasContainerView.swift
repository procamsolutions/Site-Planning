import SwiftUI

/// Center pane: 2D plan, 3D blueprint, or both side by side, plus the bottom status bar.
struct CanvasContainerView: View {
    var store: ProjectStore
    /// Keyboard focus, so Return and Esc reach the canvas while drawing.
    @FocusState private var isFocused: Bool

    var body: some View {
        Group {
            switch store.viewMode {
            case .plan:
                planCanvas
            case .blueprint:
                BlueprintPane(store: store)
            case .split:
                #if os(macOS)
                HSplitView {
                    planCanvas.frame(minWidth: 320)
                    BlueprintPane(store: store).frame(minWidth: 320)
                }
                #else
                // Side by side in landscape, stacked in portrait.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 0) {
                        planCanvas.frame(minWidth: 320)
                        Divider()
                        BlueprintPane(store: store).frame(minWidth: 320)
                    }
                    VStack(spacing: 0) {
                        planCanvas
                        Divider()
                        BlueprintPane(store: store)
                    }
                }
                #endif
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            CanvasStatusBar(store: store)
        }
        .focusable()
        .focusEffectDisabled()
        .focused($isFocused)
        // Starting a wall or cable focuses the canvas so Return can finish it.
        .onChange(of: store.pendingWallStart != nil || store.isRoutingCable) { _, isDrawing in
            if isDrawing { isFocused = true }
        }
        #if os(macOS)
        .onExitCommand { store.cancelInProgressDrawing() }
        #else
        .onKeyPress(.escape) {
            store.cancelInProgressDrawing()
            return .handled
        }
        #endif
        // Return finishes what's being drawn: the walls placed so far, or a cable at its last point.
        .onKeyPress(.return) {
            if store.tool == .wall, store.pendingWallStart != nil {
                store.finishWallChain()
                return .handled
            }
            guard store.isRoutingCable else { return .ignored }
            store.finishOpenCable()
            return .handled
        }
        #if os(macOS)
        .onDeleteCommand { store.deleteSelection() }
        #else
        .onKeyPress(.delete) {
            guard store.selection != nil else { return .ignored }
            store.deleteSelection()
            return .handled
        }
        #endif
    }

    private var planCanvas: some View {
        Group {
            switch store.project.canvasMode {
            case .map: MapCanvasView(store: store)
            case .floorPlan: FloorPlanCanvasView(store: store)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .bottomLeading) {
            if store.showCoverage {
                DORILegend().padding(12)
            }
        }
    }
}

struct CanvasStatusBar: View {
    var store: ProjectStore

    var body: some View {
        let project = store.project
        let cableMeters = project.totalCableLengthMeters

        HStack(spacing: 16) {
            Label {
                if let cursor = store.cursorMeters {
                    Text("X \(cursor.x, format: .number.precision(.fractionLength(2))) m   Y \(cursor.y, format: .number.precision(.fractionLength(2))) m")
                } else {
                    Text("X — m   Y — m")
                }
            } icon: {
                Image(systemName: "scope")
            }
            .frame(minWidth: 190, alignment: .leading)

            Divider().frame(height: 14)

            // Totals keep their full width; the hint text truncates first.
            Group {
                Label("\(project.cameras.count) cameras", systemImage: "video")
                Label("\(project.recorders.count) recorders", systemImage: "server.rack")
                Label {
                    Text("\(cableMeters, format: .number.precision(.fractionLength(1))) m (\(cableMeters * CableRun.metersToFeet, format: .number.precision(.fractionLength(0))) ft) cable")
                } icon: {
                    Image(systemName: "cable.connector")
                }
            }
            .fixedSize()

            Spacer(minLength: 12)

            #if os(macOS)
            // On iPad the hint is in the tool bar above the canvas.
            Text(store.statusHint)
                .foregroundStyle(.secondary)
                .lineLimit(1)
            #endif

            if project.canvasMode == .floorPlan {
                Text("\(project.pixelsPerMeter, format: .number.precision(.fractionLength(1))) px/m")
                    .foregroundStyle(.secondary)
            }
        }
        .font(.callout.monospacedDigit())
        .labelStyle(.titleAndIcon)
        .lineLimit(1)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        #if !os(macOS)
        // A narrow iPad canvas scrolls the totals sideways instead of clipping them.
        .fixedSize(horizontal: true, vertical: false)
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(HorizontalScrollOnTouch())
        #endif
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
    }
}

#Preview("Status Bar") {
    CanvasStatusBar(store: .preview)
        .frame(width: 1000)
}

#if !os(macOS)
private struct HorizontalScrollOnTouch: ViewModifier {
    func body(content: Content) -> some View {
        ScrollView(.horizontal) { content }
            .scrollIndicators(.hidden)
            .fixedSize(horizontal: false, vertical: true)
    }
}
#endif
