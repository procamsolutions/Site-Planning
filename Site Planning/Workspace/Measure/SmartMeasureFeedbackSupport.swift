import SwiftUI
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Small touches for Smart Measure on touch screens: finger-sized hit areas and haptics.
extension View {
    /// At least 44 × 44 points on iPad and iPhone (Apple's minimum touch target); unchanged on the Mac,
    /// where the pointer is precise and the controls keep their compact size.
    @ViewBuilder func smartTouchTarget() -> some View {
        #if os(macOS)
        self
        #else
        self.frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        #endif
    }
}

/// A tap of feedback when a reading is applied or refused. On the Mac it uses the trackpad's haptic
/// engine, where there is one. Turned off with the "Haptic feedback" switch in the panel.
@MainActor enum SmartHaptics {
    static let defaultsKey = "smartMeasure.haptics"

    static var isEnabled: Bool {
        get { UserDefaults.standard.object(forKey: defaultsKey) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: defaultsKey) }
    }

    enum Kind { case applied, refused }

    static func play(_ kind: Kind) {
        guard isEnabled else { return }
        #if canImport(UIKit) && !os(watchOS)
        let generator = UINotificationFeedbackGenerator()
        generator.notificationOccurred(kind == .applied ? .success : .warning)
        #elseif canImport(AppKit)
        NSHapticFeedbackManager.defaultPerformer.perform(kind == .applied ? .levelChange : .generic, performanceTime: .now)
        #endif
    }
}
