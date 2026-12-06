import SwiftUI
import AppKit
import CoreGraphics

/// Callbacks from the AppKit event layer, in the canvas's top-left-origin view coordinates.
struct CanvasNavigationHandlers {
    /// Multiply zoom by the factor, anchored at the point.
    var zoom: (CGFloat, CGPoint) -> Void = { _, _ in }
    /// Translate the content by the delta.
    var pan: (CGSize) -> Void = { _ in }
}

/// Adds mouse/trackpad navigation to a SwiftUI canvas:
/// - Mouse scroll wheel: zoom toward the pointer. Shift-scroll / horizontal wheel pans.
/// - Trackpad pinch: zoom toward the pointer. Two-finger scroll: pan (⌘/⌥ + scroll zooms).
/// - Middle-button drag: pan.
/// - Space + left-drag: pan (for trackpads and two-button mice).
///
/// Place it in the canvas's `.background`. It never takes part in hit-testing; instead it watches
/// this window's events with a local monitor and consumes only the ones it handles, so left-click
/// selection and placement gestures in SwiftUI keep working normally.
struct CanvasNavigationEventView: NSViewRepresentable {
    var handlers: CanvasNavigationHandlers

    func makeNSView(context: Context) -> CanvasNavigationNSView {
        let view = CanvasNavigationNSView()
        view.handlers = handlers
        return view
    }

    func updateNSView(_ nsView: CanvasNavigationNSView, context: Context) {
        nsView.handlers = handlers
    }

    static func dismantleNSView(_ nsView: CanvasNavigationNSView, coordinator: ()) {
        nsView.removeMonitor()
    }
}

final class CanvasNavigationNSView: NSView {
    var handlers = CanvasNavigationHandlers()

    private enum PanSource { case middleButton, spaceDrag }

    private static let spaceKeyCode: UInt16 = 49
    private static let middleButtonNumber = 2
    /// Zoom per mouse-wheel line; ~12% per notch feels smooth without being sluggish.
    private static let wheelZoomRate: CGFloat = 0.12
    /// Zoom per point of precise (trackpad / Magic Mouse) scroll with ⌘ or ⌥ held.
    private static let preciseZoomRate: CGFloat = 0.01
    /// Points panned per mouse-wheel line when scrolling horizontally.
    private static let wheelPanStep: CGFloat = 12

    private var monitor: Any?
    private var panSource: PanSource?
    private var lastPanLocation: CGPoint?
    private var isSpaceHeld = false

    // Top-left origin so locations match SwiftUI's coordinate space.
    override var isFlipped: Bool { true }

    // Invisible to hit-testing: SwiftUI views above keep receiving clicks.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        removeMonitor()
        if window != nil { installMonitor() }
    }

    func removeMonitor() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        endPan()
        isSpaceHeld = false
    }

    private func installMonitor() {
        let mask: NSEvent.EventTypeMask = [
            .scrollWheel, .magnify,
            .otherMouseDown, .otherMouseDragged, .otherMouseUp,
            .leftMouseDown, .leftMouseDragged, .leftMouseUp,
            .keyDown, .keyUp,
        ]
        monitor = NSEvent.addLocalMonitorForEvents(matching: mask) { [weak self] event in
            guard let self else { return event }
            return self.handle(event)
        }
    }

    // MARK: Event routing

    /// Returns `nil` to consume the event, or the event to let it continue normally.
    private func handle(_ event: NSEvent) -> NSEvent? {
        guard let window, event.window === window else { return event }
        let location = convert(event.locationInWindow, from: nil)
        let isInside = bounds.contains(location) && !isHidden

        switch event.type {
        case .scrollWheel:
            guard isInside else { return event }
            handleScroll(event, at: location)
            return nil

        case .magnify:
            guard isInside else { return event }
            handlers.zoom(1 + event.magnification, location)
            return nil

        case .otherMouseDown:
            guard isInside, event.buttonNumber == Self.middleButtonNumber, panSource == nil else { return event }
            beginPan(.middleButton, at: location)
            return nil

        case .otherMouseDragged:
            guard panSource == .middleButton else { return event }
            continuePan(to: location)
            return nil

        case .otherMouseUp:
            guard panSource == .middleButton, event.buttonNumber == Self.middleButtonNumber else { return event }
            endPan()
            return nil

        case .leftMouseDown:
            // Re-check the physical key so a space release missed while unfocused can't stick.
            guard isInside, isSpaceHeld, Self.isSpaceKeyPhysicallyDown, panSource == nil else { return event }
            beginPan(.spaceDrag, at: location)
            return nil

        case .leftMouseDragged:
            guard panSource == .spaceDrag else { return event }
            continuePan(to: location)
            return nil

        case .leftMouseUp:
            guard panSource == .spaceDrag else { return event }
            endPan()
            return nil

        case .keyDown:
            guard event.keyCode == Self.spaceKeyCode, canUseSpaceForPanning(event) else { return event }
            guard isSpaceHeld || isPointerInside else { return event }
            if !isSpaceHeld {
                isSpaceHeld = true
                if panSource == nil { NSCursor.openHand.set() }
            }
            return nil  // Also swallows key repeats so they don't beep.

        case .keyUp:
            guard event.keyCode == Self.spaceKeyCode, isSpaceHeld else { return event }
            isSpaceHeld = false
            if panSource == .spaceDrag { endPan() }
            if panSource == nil { NSCursor.arrow.set() }
            return nil

        default:
            return event
        }
    }

    private func handleScroll(_ event: NSEvent, at location: CGPoint) {
        let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        // Undo "natural scrolling" inversion so zoom direction follows the physical gesture:
        // wheel up / fingers up = zoom in.
        let physicalDeltaY = event.isDirectionInvertedFromDevice ? -event.scrollingDeltaY : event.scrollingDeltaY

        if !event.hasPreciseScrollingDeltas {
            // Classic mouse wheel, in line units.
            if abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY) {
                handlers.pan(CGSize(width: event.scrollingDeltaX * Self.wheelPanStep, height: 0))
            } else if physicalDeltaY != 0 {
                handlers.zoom(exp(physicalDeltaY * Self.wheelZoomRate), location)
            }
        } else if modifiers.contains(.command) || modifiers.contains(.option) {
            handlers.zoom(exp(physicalDeltaY * Self.preciseZoomRate), location)
        } else {
            // Two-finger trackpad scroll (including momentum) pans; deltas already follow the
            // user's scroll-direction preference, so content tracks the fingers.
            handlers.pan(CGSize(width: event.scrollingDeltaX, height: event.scrollingDeltaY))
        }
    }

    // MARK: Panning

    private func beginPan(_ source: PanSource, at location: CGPoint) {
        panSource = source
        lastPanLocation = location
        NSCursor.closedHand.set()
    }

    private func continuePan(to location: CGPoint) {
        guard let last = lastPanLocation else { return }
        handlers.pan(CGSize(width: location.x - last.x, height: location.y - last.y))
        lastPanLocation = location
        NSCursor.closedHand.set()
    }

    private func endPan() {
        guard panSource != nil else { return }
        panSource = nil
        lastPanLocation = nil
        (isSpaceHeld ? NSCursor.openHand : NSCursor.arrow).set()
    }

    // MARK: Helpers

    private var isPointerInside: Bool {
        guard let window else { return false }
        return bounds.contains(convert(window.mouseLocationOutsideOfEventStream, from: nil))
    }

    /// Space only pans when it isn't being typed into a text field and has no modifiers.
    private func canUseSpaceForPanning(_ event: NSEvent) -> Bool {
        let modifiers = event.modifierFlags.intersection([.command, .control, .option])
        return modifiers.isEmpty && !(window?.firstResponder is NSText)
    }

    private static var isSpaceKeyPhysicallyDown: Bool {
        CGEventSource.keyState(.combinedSessionState, key: CGKeyCode(spaceKeyCode))
    }
}
