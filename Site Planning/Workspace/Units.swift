import SwiftUI
import Observation

/// Units lengths are shown and typed in. Projects always store meters; this only changes
/// what's displayed and how typed values are read.
enum UnitSystem: String, CaseIterable, Identifiable {
    case feet
    case meters

    var id: Self { self }

    var title: String {
        switch self {
        case .feet: "Feet"
        case .meters: "Meters"
        }
    }
}

/// The app-wide unit choice (feet by default), remembered between launches. Views that format
/// lengths read it while drawing, so they redraw when it changes.
@Observable
final class UnitSettings {
    static let shared = UnitSettings()
    private static let defaultsKey = "unitSystem"

    var system: UnitSystem {
        didSet { UserDefaults.standard.set(system.rawValue, forKey: Self.defaultsKey) }
    }

    private init() {
        system = UserDefaults.standard.string(forKey: Self.defaultsKey).flatMap(UnitSystem.init(rawValue:)) ?? .feet
    }
}

/// Converts and formats lengths (stored in meters) for display in the current unit system.
enum LengthFormatting {
    /// Exact (an international foot is 0.3048 m), so typed feet round-trip to the same meters.
    static let feetPerMeter = 1 / 0.3048
    static let inchesPerMeter = feetPerMeter * 12

    static var system: UnitSystem { UnitSettings.shared.system }

    /// "ft" or "m".
    static var symbol: String { system == .feet ? "ft" : "m" }
    /// Unit for small sizes like wall thickness: "in" or "m".
    static var smallSymbol: String { system == .feet ? "in" : "m" }

    static func toDisplay(_ meters: Double) -> Double { system == .feet ? meters * feetPerMeter : meters }
    static func fromDisplay(_ value: Double) -> Double { system == .feet ? value / feetPerMeter : value }
    static func toSmallDisplay(_ meters: Double) -> Double { system == .feet ? meters * inchesPerMeter : meters }
    static func fromSmallDisplay(_ value: Double) -> Double { system == .feet ? value / inchesPerMeter : value }

    /// A length like "32.8 ft" or "10.0 m".
    static func length(_ meters: Double, fractionDigits: Int = 1) -> String {
        "\(toDisplay(meters).formatted(.number.precision(.fractionLength(fractionDigits)))) \(symbol)"
    }

    /// A small size like "1.2 in" or "0.03 m".
    static func small(_ meters: Double) -> String {
        let digits = system == .feet ? 0...1 : 2...2
        return "\(toSmallDisplay(meters).formatted(.number.precision(.fractionLength(digits)))) \(smallSymbol)"
    }

    /// An X/Y position like "12.50 ft".
    static func coordinate(_ meters: CGFloat) -> String { length(Double(meters), fractionDigits: 2) }
}

/// A numeric field for a length stored in meters, typed and shown in the current units.
struct LengthField: View {
    let title: String
    @Binding var meters: Double
    var fractionDigits: ClosedRange<Int> = 0...2

    var body: some View {
        NumberField(
            title: title,
            value: Binding(
                get: { LengthFormatting.toDisplay(meters) },
                set: { meters = LengthFormatting.fromDisplay($0) }
            ),
            unit: LengthFormatting.symbol,
            fractionDigits: fractionDigits
        )
    }
}

/// Feet / Meters picker for the Display menu.
struct UnitSystemPicker: View {
    @Bindable var settings = UnitSettings.shared

    var body: some View {
        Picker("Units", systemImage: "ruler", selection: $settings.system) {
            ForEach(UnitSystem.allCases) { Text($0.title).tag($0) }
        }
    }
}
