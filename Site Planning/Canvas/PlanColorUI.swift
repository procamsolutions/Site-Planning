import SwiftUI
import AppKit

extension PlanColor {
    var color: Color { Color(.sRGB, red: red, green: green, blue: blue, opacity: opacity) }
    var nsColor: NSColor { NSColor(srgbRed: red, green: green, blue: blue, alpha: opacity) }

    init(_ color: Color) {
        let rgb = NSColor(color).usingColorSpace(.sRGB) ?? .black
        self.init(red: rgb.redComponent, green: rgb.greenComponent, blue: rgb.blueComponent, opacity: rgb.alphaComponent)
    }

    static let namedSwatches: [(name: String, color: PlanColor)] = [
        ("Charcoal", .charcoal), ("White", .white), ("Red", .red), ("Orange", .orange),
        ("Yellow", .yellow), ("Green", .green), ("Blue", .blue), ("Purple", .purple),
    ]
}

extension WallSegment {
    /// Automatic color: full walls are dark on floor plans (usually white paper) and white on
    /// satellite imagery; doorways and fences keep their own accent so the kinds stay distinct.
    static func automaticColor(for mode: CanvasMode, kind: WallKind) -> PlanColor {
        switch kind {
        case .fullWall: mode == .floorPlan ? .charcoal : .white
        case .doorway: PlanColor(hex: 0x0FA3C8)
        case .lowFence: .green
        }
    }

    func displayPlanColor(in mode: CanvasMode) -> PlanColor {
        color ?? Self.automaticColor(for: mode, kind: kind)
    }
}

extension PlanColor {
    /// Relative luminance (0 dark … 1 light), used to pick a contrasting outline.
    var luminance: Double { 0.2126 * red + 0.7152 * green + 0.0722 * blue }

    /// Black or white, whichever stands out against this color.
    var contrastingHalo: Color { luminance > 0.5 ? Color.black.opacity(0.5) : Color.white.opacity(0.75) }
}

extension CableRun {
    var displayColor: Color { color?.color ?? cableType.color }
}

/// Color control: named swatches plus the system color picker, with an "automatic" option.
struct PlanColorControl: View {
    let title: String
    @Binding var color: PlanColor?
    /// Shown in the well when `color` is nil.
    let automaticColor: Color
    /// Menu label for the automatic choice, e.g. "Automatic" or "Cable Type Color".
    var automaticTitle = "Automatic"

    var body: some View {
        HStack(spacing: 6) {
            Menu {
                Button(automaticTitle) { color = nil }
                Divider()
                ForEach(PlanColor.namedSwatches, id: \.name) { swatch in
                    Button(swatch.name) { color = swatch.color }
                }
            } label: {
                Text(swatchName)
            }
            .fixedSize()
            .help("Choose a preset color")

            ColorPicker(title, selection: Binding(
                get: { color?.color ?? automaticColor },
                set: { color = PlanColor($0) }
            ), supportsOpacity: false)
            .labelsHidden()
            .help("Choose any color")
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(title)
    }

    private var swatchName: String {
        guard let color else { return automaticTitle }
        return PlanColor.namedSwatches.first { $0.color == color }?.name ?? "Custom"
    }
}
