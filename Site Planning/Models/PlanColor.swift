import Foundation

/// A user-chosen sRGB color stored in project files (SwiftUI `Color` isn't `Codable`).
nonisolated struct PlanColor: Codable, Hashable, Sendable {
    var red: Double
    var green: Double
    var blue: Double
    var opacity: Double = 1

    init(red: Double, green: Double, blue: Double, opacity: Double = 1) {
        self.red = red
        self.green = green
        self.blue = blue
        self.opacity = opacity
    }

    init(hex: UInt32) {
        self.init(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }

    // Quick swatches offered next to the full color picker.
    static let charcoal = PlanColor(hex: 0x1C1C1E)
    static let white = PlanColor(hex: 0xFFFFFF)
    static let red = PlanColor(hex: 0xE5372B)
    static let orange = PlanColor(hex: 0xF5891F)
    static let yellow = PlanColor(hex: 0xF2C200)
    static let green = PlanColor(hex: 0x2FA84F)
    static let blue = PlanColor(hex: 0x1F6FE5)
    static let purple = PlanColor(hex: 0x8A4BD6)

    static let swatches: [PlanColor] = [.charcoal, .white, .red, .orange, .yellow, .green, .blue, .purple]
}
