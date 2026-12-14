import SwiftUI

extension View {
    /// Apple Pencil double-tap and squeeze on iPad. No effect on macOS.
    func pencilToolShortcuts(store: ProjectStore) -> some View {
        modifier(PencilToolShortcuts(store: store))
    }
}

/// Handles Apple Pencil double-tap (2nd generation, Pro) and squeeze (Pro), following the action
/// chosen in Settings › Apple Pencil:
/// - "Switch Between Current Tool and Last Used" (and "Eraser", which this app doesn't have)
///   flips between the current and previous tool, e.g. Draw Wall ↔ Select.
/// - "Show Color Palette", "Show Ink Attributes" or "Show Tool Palette" shows a tool palette.
/// - "Off" does nothing.
private struct PencilToolShortcuts: ViewModifier {
    var store: ProjectStore
    @State private var isPaletteShown = false

    func body(content: Content) -> some View {
        #if os(macOS)
        content
        #else
        Group {
            if #available(iOS 17.5, *) {
                content.modifier(PencilGestureHandlers(store: store, isPaletteShown: $isPaletteShown))
            } else {
                content
            }
        }
        .overlay(alignment: .top) {
            if isPaletteShown {
                PencilToolPalette(store: store, isShown: $isPaletteShown)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.snappy, value: isPaletteShown)
        #endif
    }
}

#if !os(macOS)
@available(iOS 17.5, *)
private struct PencilGestureHandlers: ViewModifier {
    var store: ProjectStore
    @Binding var isPaletteShown: Bool

    @Environment(\.preferredPencilDoubleTapAction) private var doubleTapAction
    @Environment(\.preferredPencilSqueezeAction) private var squeezeAction

    func body(content: Content) -> some View {
        content
            .onPencilDoubleTap { _ in perform(doubleTapAction) }
            .onPencilSqueeze { phase in
                if case .ended = phase { perform(squeezeAction) }
            }
    }

    private func perform(_ action: PencilPreferredAction) {
        if action == .ignore || action == .runSystemShortcut { return }
        if action == .showColorPalette || action == .showContextualPalette || action == .showInkAttributes {
            isPaletteShown.toggle()
        } else {
            store.switchToPreviousTool()
        }
    }
}

/// A floating row of tools, shown by an Apple Pencil gesture.
private struct PencilToolPalette: View {
    var store: ProjectStore
    @Binding var isShown: Bool

    var body: some View {
        HStack(spacing: 4) {
            ForEach(CanvasTool.allCases) { tool in
                Button {
                    store.tool = tool
                    isShown = false
                } label: {
                    Image(systemName: tool.systemImage)
                        .font(.title3)
                        .frame(width: 44, height: 44)
                        .background(store.tool == tool ? Color.accentColor.opacity(0.25) : .clear, in: RoundedRectangle(cornerRadius: 10))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tool.title)
            }
            Divider().frame(height: 28)
            Button("Close", systemImage: "xmark") { isShown = false }
                .labelStyle(.iconOnly)
                .frame(width: 44, height: 44)
                .buttonStyle(.plain)
        }
        .padding(6)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
        .shadow(radius: 8, y: 2)
    }
}
#endif
