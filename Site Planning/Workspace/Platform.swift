import SwiftUI
import SceneKit
import CoreImage
#if os(macOS)
import AppKit

typealias PlatformImage = NSImage
typealias PlatformColor = NSColor
typealias PlatformBezierPath = NSBezierPath
#else
import UIKit
import UIKit.UIGestureRecognizerSubclass

typealias PlatformImage = UIImage
typealias PlatformColor = UIColor
typealias PlatformBezierPath = UIBezierPath
#endif

/// SceneKit's vector component type: `CGFloat` on macOS, `Float` on iPadOS.
#if os(macOS)
typealias SCNFloat = CGFloat
#else
typealias SCNFloat = Float
#endif

// MARK: - Images

extension Image {
    init(platformImage: PlatformImage) {
        #if os(macOS)
        self.init(nsImage: platformImage)
        #else
        self.init(uiImage: platformImage)
        #endif
    }
}

extension PlatformImage {
    /// The image's bitmap, for drawing and Core Image processing.
    var cgImageValue: CGImage? {
        #if os(macOS)
        return cgImage(forProposedRect: nil, context: nil, hints: nil)
        #else
        if let cgImage { return cgImage }
        guard let ciImage else { return nil }
        return CIContext().createCGImage(ciImage, from: ciImage.extent)
        #endif
    }

    /// Wraps a bitmap at the given size in points.
    static func make(cgImage: CGImage, size: CGSize) -> PlatformImage {
        #if os(macOS)
        return NSImage(cgImage: cgImage, size: size)
        #else
        let scale = size.width > 0 ? CGFloat(cgImage.width) / size.width : 1
        return UIImage(cgImage: cgImage, scale: max(scale, 0.01), orientation: .up)
        #endif
    }

    /// Draws into a new image of `size` points with a bottom-left origin, like AppKit.
    static func drawn(size: CGSize, _ draw: @escaping (CGContext, CGRect) -> Void) -> PlatformImage {
        #if os(macOS)
        return NSImage(size: size, flipped: false) { rect in
            guard let context = NSGraphicsContext.current?.cgContext else { return false }
            draw(context, rect)
            return true
        }
        #else
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            let cg = context.cgContext
            // Flip to a bottom-left origin so the same drawing code works on both platforms.
            cg.translateBy(x: 0, y: size.height)
            cg.scaleBy(x: 1, y: -1)
            draw(cg, CGRect(origin: .zero, size: size))
        }
        #endif
    }

    /// Opens PNG, JPEG, HEIC or PDF data. `pixelSize` is the bitmap's pixel dimensions (or a
    /// PDF's page size in points), the same on Mac and iPad so a floor plan's scale carries over.
    static func load(data: Data) -> (image: PlatformImage, pixelSize: CGSize)? {
        #if os(macOS)
        guard let image = NSImage(data: data) else { return nil }
        if let bitmap = image.representations.first as? NSBitmapImageRep {
            return (image, CGSize(width: bitmap.pixelsWide, height: bitmap.pixelsHigh))
        }
        return (image, image.size)
        #else
        if let image = UIImage(data: data) {
            return (image, CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale))
        }
        // PDF floor plans: draw the first page, sharp enough to zoom into.
        guard let provider = CGDataProvider(data: data as CFData),
              let document = CGPDFDocument(provider), let page = document.page(at: 1) else { return nil }
        let box = page.getBoxRect(.mediaBox)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 3
        let image = UIGraphicsImageRenderer(size: box.size, format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: box.size))
            let cg = context.cgContext
            cg.translateBy(x: 0, y: box.height)
            cg.scaleBy(x: 1, y: -1)
            cg.translateBy(x: -box.minX, y: -box.minY)
            cg.drawPDFPage(page)
        }
        return (image, box.size)
        #endif
    }

    var pngRepresentation: Data? {
        #if os(macOS)
        guard let cgImage = cgImageValue else { return nil }
        return NSBitmapImageRep(cgImage: cgImage).representation(using: .png, properties: [:])
        #else
        return pngData()
        #endif
    }

    /// An SF Symbol as an image, e.g. for placeholders.
    static func symbol(_ name: String) -> PlatformImage? {
        #if os(macOS)
        return NSImage(systemSymbolName: name, accessibilityDescription: nil)
        #else
        return UIImage(systemName: name)
        #endif
    }
}

extension ImageRenderer {
    /// The rendered image on either platform.
    @MainActor var platformImage: PlatformImage? {
        #if os(macOS)
        return nsImage
        #else
        return uiImage
        #endif
    }
}

// MARK: - Colors

extension Color {
    init(platformColor: PlatformColor) {
        #if os(macOS)
        self.init(nsColor: platformColor)
        #else
        self.init(uiColor: platformColor)
        #endif
    }
}

extension Color {
    /// The neutral backdrop around a floor-plan drawing.
    static var canvasBackground: Color {
        #if os(macOS)
        Color(nsColor: .underPageBackgroundColor)
        #else
        Color(uiColor: .secondarySystemBackground)
        #endif
    }
}

extension PlatformColor {
    convenience init(hex: UInt32, alpha: CGFloat = 1) {
        self.init(
            srgbRed: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }

    /// sRGB components, or `nil` if the color can't be expressed in sRGB.
    var srgbComponents: (red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat)? {
        #if os(macOS)
        guard let rgb = usingColorSpace(.sRGB) else { return nil }
        return (rgb.redComponent, rgb.greenComponent, rgb.blueComponent, rgb.alphaComponent)
        #else
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard getRed(&r, green: &g, blue: &b, alpha: &a) else { return nil }
        return (r, g, b, a)
        #endif
    }

    /// Multiplies RGB by `factor` (for additive-blend intensities and dimmed emissions).
    func scaled(by factor: CGFloat) -> PlatformColor {
        guard let rgb = srgbComponents else { return self }
        return PlatformColor(srgbRed: rgb.red * factor, green: rgb.green * factor, blue: rgb.blue * factor, alpha: rgb.alpha)
    }
}

#if !os(macOS)
extension UIColor {
    /// AppKit-style initializer so color code is shared with macOS.
    convenience init(srgbRed red: CGFloat, green: CGFloat, blue: CGFloat, alpha: CGFloat) {
        self.init(red: red, green: green, blue: blue, alpha: alpha)
    }
}

extension UIBezierPath {
    /// AppKit spelling, so path-building code is shared with macOS.
    func line(to point: CGPoint) { addLine(to: point) }
}
#endif

// MARK: - Clipboard

enum PlatformPasteboard {
    static func copy(_ string: String) {
        #if os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(string, forType: .string)
        #else
        UIPasteboard.general.string = string
        #endif
    }
}

// MARK: - Keyboard modifiers

/// Modifier keys held right now. On iPad these come from a hardware keyboard, tracked by
/// `trackKeyModifiers()` at the root of the window; without a keyboard they're all off.
@MainActor
enum KeyModifiers {
    #if !os(macOS)
    static var current: EventModifiers = []
    #endif

    static var shift: Bool {
        #if os(macOS)
        NSEvent.modifierFlags.contains(.shift)
        #else
        current.contains(.shift)
        #endif
    }

    static var option: Bool {
        #if os(macOS)
        NSEvent.modifierFlags.contains(.option)
        #else
        current.contains(.option)
        #endif
    }

    static var command: Bool {
        #if os(macOS)
        NSEvent.modifierFlags.contains(.command)
        #else
        current.contains(.command)
        #endif
    }
}

extension View {
    /// Keeps `KeyModifiers` up to date from an iPad's hardware keyboard. No effect on macOS,
    /// where `NSEvent.modifierFlags` is always current.
    func trackKeyModifiers() -> some View {
        #if os(macOS)
        return self
        #else
        return background(ModifierTrackingView().allowsHitTesting(false))
        #endif
    }
}

#if !os(macOS)
/// Installs a passive recognizer on the window that notes the keyboard modifiers held at the start
/// of every touch, so SwiftUI tap and drag handlers can read them (e.g. ⇧-tap to add to a selection).
private struct ModifierTrackingView: UIViewRepresentable {
    func makeUIView(context: Context) -> TrackingView { TrackingView() }
    func updateUIView(_ uiView: TrackingView, context: Context) {}

    final class TrackingView: UIView {
        private let recognizer = ModifierRecognizer()

        override func didMoveToWindow() {
            super.didMoveToWindow()
            recognizer.view?.removeGestureRecognizer(recognizer)
            window?.addGestureRecognizer(recognizer)
        }
    }

    final class ModifierRecognizer: UIGestureRecognizer {
        override init(target: Any?, action: Selector?) {
            super.init(target: target, action: action)
            cancelsTouchesInView = false
            delaysTouchesBegan = false
            delaysTouchesEnded = false
        }

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
            let flags = modifierFlags
            var modifiers: EventModifiers = []
            if flags.contains(.shift) { modifiers.insert(.shift) }
            if flags.contains(.alternate) { modifiers.insert(.option) }
            if flags.contains(.command) { modifiers.insert(.command) }
            let type = touches.first?.type
            MainActor.assumeIsolated {
                KeyModifiers.current = modifiers
                if let type { PencilSettings.shared.noteTouch(type) }
            }
            state = .failed  // Observe only; never interfere with other gestures.
        }

        override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
        override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    }
}
#endif

// MARK: - Apple Pencil

/// How Apple Pencil and fingers split the work on iPad, following Apple's drawing-app pattern:
/// once a Pencil touches the screen (or with "Only Draw with Apple Pencil" turned on in Settings),
/// the Pencil places and draws while fingers pan, pinch and select. Without a Pencil, fingers do
/// everything and two fingers navigate. Always off on the Mac.
@MainActor
@Observable
final class PencilSettings {
    static let shared = PencilSettings()

    private static let defaultsKey = "PencilOnlyDrawing"

    /// The Pencil draws; fingers navigate.
    var pencilOnlyDrawing: Bool {
        didSet { UserDefaults.standard.set(pencilOnlyDrawing, forKey: Self.defaultsKey) }
    }

    /// Whether the most recent touch came from a finger (rather than the Pencil or a pointer).
    private(set) var lastTouchWasFinger = false

    /// `true` once an Apple Pencil has been used in this session.
    private(set) var hasSeenPencil = false

    private init() {
        if let saved = UserDefaults.standard.object(forKey: Self.defaultsKey) as? Bool {
            pencilOnlyDrawing = saved
        } else {
            #if os(macOS)
            pencilOnlyDrawing = false
            #else
            if #available(iOS 17.5, *) {
                pencilOnlyDrawing = UIPencilInteraction.prefersPencilOnlyDrawing
            } else {
                pencilOnlyDrawing = false
            }
            #endif
        }
    }

    /// Fingers pan the canvas with one finger, as the Pencil is doing the drawing.
    static var fingersNavigate: Bool { shared.pencilOnlyDrawing }

    /// A finger tap that should navigate or select rather than place something.
    var ignoresFingerPlacement: Bool { pencilOnlyDrawing && lastTouchWasFinger }

    #if !os(macOS)
    func noteTouch(_ type: UITouch.TouchType) {
        lastTouchWasFinger = type == .direct
        if type == .pencil, !hasSeenPencil {
            hasSeenPencil = true
            // First Pencil touch: switch to Pencil drawing unless the person turned it off.
            if UserDefaults.standard.object(forKey: Self.defaultsKey) == nil { pencilOnlyDrawing = true }
        }
    }
    #endif
}

// MARK: - Device

enum PlatformInfo {
    /// `true` on iPad, where input is touch and Apple Pencil rather than mouse and trackpad.
    static var isTouchDevice: Bool {
        #if os(macOS)
        false
        #else
        true
        #endif
    }
}

// MARK: - Secondary click

extension View {
    /// Runs `action` on a right-click (Mac) or secondary click from an iPad trackpad or mouse
    /// inside this view. The click is consumed only when `action` returns `true`.
    func onSecondaryClick(_ action: @escaping () -> Bool) -> some View {
        background(SecondaryClickView(action: action))
    }
}

#if os(macOS)
private struct SecondaryClickView: NSViewRepresentable {
    var action: () -> Bool

    func makeNSView(context: Context) -> MonitorView {
        let view = MonitorView()
        view.action = action
        return view
    }

    func updateNSView(_ view: MonitorView, context: Context) { view.action = action }

    static func dismantleNSView(_ view: MonitorView, coordinator: ()) { view.removeMonitor() }

    /// Watches this window's right-clicks with a local monitor (it takes no part in hit-testing,
    /// so the canvas and map above it keep their own clicks).
    final class MonitorView: NSView {
        var action: () -> Bool = { false }
        private var monitor: Any?

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            removeMonitor()
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .rightMouseDown) { [weak self] event in
                guard let self, let window = self.window, event.window === window, !self.isHidden,
                      self.bounds.contains(self.convert(event.locationInWindow, from: nil)) else { return event }
                return self.action() ? nil : event
            }
        }

        func removeMonitor() {
            if let monitor { NSEvent.removeMonitor(monitor) }
            monitor = nil
        }
    }
}
#else
private struct SecondaryClickView: UIViewRepresentable {
    var action: () -> Bool

    func makeUIView(context: Context) -> RecognizerView {
        let view = RecognizerView()
        view.action = action
        return view
    }

    func updateUIView(_ view: RecognizerView, context: Context) { view.action = action }

    /// A secondary-button tap recognizer on the window, limited to this view's bounds.
    final class RecognizerView: UIView, UIGestureRecognizerDelegate {
        var action: () -> Bool = { false }
        private lazy var recognizer: UITapGestureRecognizer = {
            let tap = UITapGestureRecognizer(target: self, action: #selector(secondaryTapped))
            tap.buttonMaskRequired = .secondary
            tap.delegate = self
            return tap
        }()

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
        }

        required init?(coder: NSCoder) {
            super.init(coder: coder)
            isUserInteractionEnabled = false
        }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            recognizer.view?.removeGestureRecognizer(recognizer)
            window?.addGestureRecognizer(recognizer)
        }

        @objc private func secondaryTapped() { _ = action() }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            !isHidden && bounds.contains(touch.location(in: self))
        }
    }
}
#endif
