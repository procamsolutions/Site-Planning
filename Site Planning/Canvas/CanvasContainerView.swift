import SwiftUI
#if os(macOS)
import AppKit
#endif

/// Center pane: 2D plan, 3D blueprint, or both side by side, plus the bottom status bar.
struct CanvasContainerView: View {
    var store: ProjectStore
    #if os(macOS)
    /// The window this canvas is in (not just whichever window is frontmost).
    @State private var windowFinder = WindowFinder()
    #endif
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
        #if os(macOS)
        .background { WindowFinderView(finder: windowFinder) }
        #endif
        .safeAreaInset(edge: .bottom, spacing: 0) {
            CanvasStatusBar(store: store)
        }
        // Keyboard focus sits on an empty view behind the panes rather than on the panes
        // themselves: focusing a container can hand focus to a text field inside it (the map's
        // search box in Split View), which then swallows Delete. Key commands still bubble up
        // to the handlers below.
        .background {
            Color.clear
                .focusable()
                .focusEffectDisabled()
                .focused($isFocused)
        }
        // Clicking the plan focuses the canvas so Delete removes the selection.
        .onChange(of: store.canvasFocusRequests) {
            #if os(macOS)
            // A text field AppKit focused on its own (like the map's search box when the window
            // opens) isn't released by SwiftUI focus alone; end its editing first, which keeps
            // what was typed.
            if let window = windowFinder.window, window.firstResponder is NSText {
                window.makeFirstResponder(nil)
            }
            #endif
            isFocused = true
        }
        // Starting a wall or cable focuses the canvas so Return can finish it.
        .onChange(of: store.pendingWallStart != nil || store.isRoutingCable) { _, isDrawing in
            if isDrawing { isFocused = true }
        }
        #if os(macOS)
        .onExitCommand { store.cancelInProgressDrawing() }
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
        #endif
    }

    private var planCanvas: some View {
        Group {
            switch store.project.canvasMode {
            case .map: MapCanvasView(store: store)
            case .floorPlan, .blank: FloorPlanCanvasView(store: store)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .overlay(alignment: .bottomLeading) {
            if store.showCoverage {
                DORILegend().padding(12)
            }
        }
        // Draw Wall: right-click takes back the last wall placed.
        .onSecondaryClick {
            guard store.canRemoveLastWall else { return false }
            store.removeLastPlacedWall()
            return true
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
                    Text("X \(LengthFormatting.coordinate(cursor.x))   Y \(LengthFormatting.coordinate(cursor.y))")
                } else {
                    Text("X — \(LengthFormatting.symbol)   Y — \(LengthFormatting.symbol)")
                }
            } icon: {
                Image(systemName: "scope")
            }
            .frame(minWidth: 190, alignment: .leading)

            Divider().frame(height: 14)

            // Totals keep their full width; the hint text truncates first.
            Group {
                Label("\(project.cameras.count) cameras", systemImage: "video")
                Label("\(project.devices.count) devices", systemImage: "printer")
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

#if os(macOS)
/// Remembers the window a view is in.
final class WindowFinder {
    weak var window: NSWindow?
}

/// An invisible AppKit view that reports its window to a `WindowFinder`.
private struct WindowFinderView: NSViewRepresentable {
    let finder: WindowFinder

    func makeNSView(context: Context) -> NSView { FinderNSView(finder: finder) }
    func updateNSView(_ nsView: NSView, context: Context) {}

    private final class FinderNSView: NSView {
        let finder: WindowFinder
        init(finder: WindowFinder) {
            self.finder = finder
            super.init(frame: .zero)
        }
        required init?(coder: NSCoder) { nil }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            finder.window = window
        }
    }
}
#endif
