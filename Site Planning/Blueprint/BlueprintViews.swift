import SwiftUI
import SceneKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - SceneKit view

/// SceneKit's jittered supersampling makes a texture the size of the view. Drawn while the view
/// is zero pixels wide or tall (mid-layout), Metal aborts the app with "MTLTextureDescriptor has
/// height of zero". So jitter only while the view has a size.
class JitterSafeSCNView: SCNView {
    /// What the view should do when it has a size.
    var wantsJittering = false { didSet { updateJittering(for: bounds.size) } }

    fileprivate func updateJittering(for size: CGSize) {
        let jitter = wantsJittering && size.width >= 1 && size.height >= 1
        if isJitteringEnabled != jitter { isJitteringEnabled = jitter }
    }

    #if os(macOS)
    override func setFrameSize(_ newSize: NSSize) {
        updateJittering(for: newSize) // Off before shrinking to nothing, on after growing.
        super.setFrameSize(newSize)
        updateJittering(for: newSize)
    }
    #else
    override var frame: CGRect {
        willSet { updateJittering(for: newValue.size) }
        didSet { updateJittering(for: frame.size) }
    }
    override var bounds: CGRect {
        willSet { updateJittering(for: newValue.size) }
        didSet { updateJittering(for: bounds.size) }
    }
    #endif
}

#if os(macOS)

/// SCNView with blueprint navigation that matches the 2D canvas:
/// drag to orbit · ⌥-drag, right-drag, middle-drag or two-finger scroll to pan ·
/// mouse wheel or pinch to zoom · click to select.
final class BlueprintSCNView: JitterSafeSCNView {
    var controller: BlueprintSceneController?
    var onSelect: ((CanvasSelection?) -> Void)?

    private enum DragMode { case orbit, pan }
    private var dragMode: DragMode = .orbit
    private var lastDragLocation: CGPoint?
    private var didDrag = false

    private static let orbitDegreesPerPoint = 0.35
    private static let wheelZoomRate = 0.12
    private static let preciseZoomRate = 0.01

    override var acceptsFirstResponder: Bool { true }

    override func mouseDown(with event: NSEvent) {
        let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        beginDrag(modifiers.contains(.option) ? .pan : .orbit, event: event)
    }

    override func mouseDragged(with event: NSEvent) { continueDrag(event) }

    override func mouseUp(with event: NSEvent) {
        if !didDrag { select(at: convert(event.locationInWindow, from: nil)) }
        lastDragLocation = nil
    }

    override func rightMouseDown(with event: NSEvent) { beginDrag(.pan, event: event) }
    override func rightMouseDragged(with event: NSEvent) { continueDrag(event) }
    override func rightMouseUp(with event: NSEvent) { lastDragLocation = nil }

    override func otherMouseDown(with event: NSEvent) { beginDrag(.pan, event: event) }
    override func otherMouseDragged(with event: NSEvent) { continueDrag(event) }
    override func otherMouseUp(with event: NSEvent) { lastDragLocation = nil }

    override func scrollWheel(with event: NSEvent) {
        guard let controller else { return }
        let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        let physicalDeltaY = event.isDirectionInvertedFromDevice ? -event.scrollingDeltaY : event.scrollingDeltaY
        if !event.hasPreciseScrollingDeltas {
            controller.zoom(by: exp(Double(physicalDeltaY) * Self.wheelZoomRate))
        } else if modifiers.contains(.command) || modifiers.contains(.option) {
            controller.zoom(by: exp(Double(physicalDeltaY) * Self.preciseZoomRate))
        } else {
            controller.pan(screenDelta: CGSize(width: event.scrollingDeltaX, height: event.scrollingDeltaY), viewHeight: bounds.height)
        }
    }

    override func magnify(with event: NSEvent) {
        controller?.zoom(by: 1 + Double(event.magnification))
    }

    private func beginDrag(_ mode: DragMode, event: NSEvent) {
        window?.makeFirstResponder(self)
        dragMode = mode
        lastDragLocation = convert(event.locationInWindow, from: nil)
        didDrag = false
    }

    private func continueDrag(_ event: NSEvent) {
        guard let controller, let last = lastDragLocation else { return }
        let location = convert(event.locationInWindow, from: nil)
        // AppKit's y axis points up; flip so "down" is positive like SwiftUI.
        let delta = CGSize(width: location.x - last.x, height: -(location.y - last.y))
        guard delta != .zero else { return }
        didDrag = true
        switch dragMode {
        case .orbit:
            controller.orbit(deltaYawDegrees: Double(delta.width) * Self.orbitDegreesPerPoint,
                             deltaPitchDegrees: Double(delta.height) * Self.orbitDegreesPerPoint)
        case .pan:
            controller.pan(screenDelta: delta, viewHeight: bounds.height)
        }
        lastDragLocation = location
    }

    private func select(at point: CGPoint) {
        let hits = hitTest(point, options: [.searchMode: SCNHitTestSearchMode.all.rawValue])
        onSelect?(hits.lazy.compactMap { BlueprintSceneController.selection(for: $0.node) }.first)
    }
}

/// The 3D blueprint viewport.
struct BlueprintSceneView: NSViewRepresentable {
    let controller: BlueprintSceneController
    var onSelect: (CanvasSelection?) -> Void

    func makeNSView(context: Context) -> BlueprintSCNView {
        let view = BlueprintSCNView(frame: .zero)
        view.scene = controller.scene
        view.pointOfView = controller.orbitCameraNode
        view.antialiasingMode = .multisampling4X
        // Progressive jittered supersampling while the view is still keeps 1 px grid lines crisp.
        view.wantsJittering = true
        view.backgroundColor = BlueprintPalette.background
        view.allowsCameraControl = false  // Navigation is handled by BlueprintSCNView.
        view.controller = controller
        view.onSelect = onSelect
        return view
    }

    func updateNSView(_ view: BlueprintSCNView, context: Context) {
        view.controller = controller
        view.onSelect = onSelect
    }
}

/// First-person preview through a camera's exact position, orientation and lens.
struct CameraFeedView: NSViewRepresentable {
    let controller: BlueprintSceneController

    func makeNSView(context: Context) -> SCNView {
        let view = JitterSafeSCNView(frame: .zero)
        view.scene = controller.scene
        view.pointOfView = controller.feedCameraNode
        view.antialiasingMode = .multisampling4X
        // Progressive jittered supersampling while the view is still keeps 1 px grid lines crisp.
        view.wantsJittering = true
        view.backgroundColor = BlueprintPalette.background
        view.allowsCameraControl = false
        return view
    }

    func updateNSView(_ view: SCNView, context: Context) {
        view.pointOfView = controller.feedCameraNode
    }
}

#else

/// SCNView with touch navigation for iPad: drag (finger or Apple Pencil) to orbit ·
/// two-finger drag or trackpad scroll to pan · pinch to zoom · tap to select.
final class BlueprintSCNView: JitterSafeSCNView, UIGestureRecognizerDelegate {
    var controller: BlueprintSceneController?
    var onSelect: ((CanvasSelection?) -> Void)?

    private static let orbitDegreesPerPoint = 0.35
    private var lastPinchScale: CGFloat = 1

    override init(frame: CGRect, options: [String: Any]? = nil) {
        super.init(frame: frame, options: options)
        installGestures()
    }

    required init?(coder: NSCoder) {
        super.init(coder: coder)
        installGestures()
    }

    private func installGestures() {
        let orbit = UIPanGestureRecognizer(target: self, action: #selector(handleOrbit(_:)))
        orbit.maximumNumberOfTouches = 1
        orbit.allowedScrollTypesMask = []
        orbit.delegate = self
        addGestureRecognizer(orbit)

        let pan = UIPanGestureRecognizer(target: self, action: #selector(handlePan(_:)))
        pan.minimumNumberOfTouches = 2
        pan.allowedScrollTypesMask = .continuous  // Trackpad / Magic Keyboard two-finger scroll.
        pan.delegate = self
        addGestureRecognizer(pan)

        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(handlePinch(_:)))
        pinch.delegate = self
        addGestureRecognizer(pinch)

        let tap = UITapGestureRecognizer(target: self, action: #selector(handleTap(_:)))
        addGestureRecognizer(tap)
    }

    @objc private func handleOrbit(_ gesture: UIPanGestureRecognizer) {
        guard let controller else { return }
        let delta = gesture.translation(in: self)
        gesture.setTranslation(.zero, in: self)
        controller.orbit(deltaYawDegrees: Double(delta.x) * Self.orbitDegreesPerPoint,
                         deltaPitchDegrees: Double(delta.y) * Self.orbitDegreesPerPoint)
    }

    @objc private func handlePan(_ gesture: UIPanGestureRecognizer) {
        guard let controller else { return }
        let delta = gesture.translation(in: self)
        gesture.setTranslation(.zero, in: self)
        controller.pan(screenDelta: CGSize(width: delta.x, height: delta.y), viewHeight: bounds.height)
    }

    @objc private func handlePinch(_ gesture: UIPinchGestureRecognizer) {
        guard let controller else { return }
        if gesture.state == .began { lastPinchScale = 1 }
        let step = gesture.scale / lastPinchScale
        lastPinchScale = gesture.scale
        controller.zoom(by: Double(step))
    }

    @objc private func handleTap(_ gesture: UITapGestureRecognizer) {
        let hits = hitTest(gesture.location(in: self), options: [.searchMode: SCNHitTestSearchMode.all.rawValue])
        onSelect?(hits.lazy.compactMap { BlueprintSceneController.selection(for: $0.node) }.first)
    }

    // Pinch and two-finger pan work together, like Maps.
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        !(gestureRecognizer is UIPanGestureRecognizer && (gestureRecognizer as? UIPanGestureRecognizer)?.maximumNumberOfTouches == 1)
    }
}

/// The 3D blueprint viewport.
struct BlueprintSceneView: UIViewRepresentable {
    let controller: BlueprintSceneController
    var onSelect: (CanvasSelection?) -> Void

    func makeUIView(context: Context) -> BlueprintSCNView {
        let view = BlueprintSCNView(frame: .zero)
        view.scene = controller.scene
        view.pointOfView = controller.orbitCameraNode
        view.antialiasingMode = .multisampling4X
        view.wantsJittering = true
        view.backgroundColor = BlueprintPalette.background
        view.allowsCameraControl = false  // Navigation is handled by BlueprintSCNView.
        view.controller = controller
        view.onSelect = onSelect
        return view
    }

    func updateUIView(_ view: BlueprintSCNView, context: Context) {
        view.controller = controller
        view.onSelect = onSelect
    }
}

/// First-person preview through a camera's exact position, orientation and lens.
struct CameraFeedView: UIViewRepresentable {
    let controller: BlueprintSceneController

    func makeUIView(context: Context) -> SCNView {
        let view = JitterSafeSCNView(frame: .zero)
        view.scene = controller.scene
        view.pointOfView = controller.feedCameraNode
        view.antialiasingMode = .multisampling4X
        view.wantsJittering = true
        view.backgroundColor = BlueprintPalette.background
        view.allowsCameraControl = false
        return view
    }

    func updateUIView(_ view: SCNView, context: Context) {
        view.pointOfView = controller.feedCameraNode
    }
}
#endif

// MARK: - Pane

/// Center-pane 3D view with its display toolbar.
struct BlueprintPane: View {
    @Bindable var store: ProjectStore

    var body: some View {
        BlueprintSceneView(controller: store.blueprint) { selection in
            store.selection = selection
        }
        .accessibilityLabel("3D blueprint view")
        .overlay(alignment: .top) {
            // Scrolls sideways when the pane is narrower than the controls.
            ScrollView(.horizontal) { toolbar }
                .scrollIndicators(.hidden)
                .fixedSize(horizontal: false, vertical: true)
        }
        .overlay(alignment: .bottomTrailing) {
            Text(PlatformInfo.isTouchDevice
                 ? "Drag to orbit · two fingers to pan · pinch to zoom · tap to select"
                 : "Drag to orbit · ⌥/right-drag or two-finger scroll to pan · wheel or pinch to zoom")
                .font(.caption2)
                .foregroundStyle(Color(platformColor: BlueprintPalette.cyanTrim).opacity(0.8))
                .padding(8)
        }
    }

    /// Thickness for every wall on the current floor (and new walls). Single walls can still be
    /// set in the wall inspector.
    private var wallThicknessControl: some View {
        // Shown in inches when the app uses feet.
        let thickness = Binding(
            get: { LengthFormatting.toSmallDisplay(store.currentFloorWallThickness) },
            set: { store.setWallThickness(LengthFormatting.fromSmallDisplay($0)) }
        )
        let range = LengthFormatting.toSmallDisplay(ProjectStore.wallThicknessRange.lowerBound)...LengthFormatting.toSmallDisplay(ProjectStore.wallThicknessRange.upperBound)
        return HStack(spacing: 4) {
            Image(systemName: "rectangle.portrait")
                .accessibilityHidden(true)
            TextField("Wall Thickness", value: thickness, format: .number.precision(.fractionLength(0...2)))
                .labelsHidden()
                .textFieldStyle(.roundedBorder)
                .multilineTextAlignment(.trailing)
                .frame(width: PlatformInfo.isTouchDevice ? 64 : 48)
            Text(LengthFormatting.smallSymbol).foregroundStyle(.secondary)
            Stepper("Wall Thickness", value: thickness, in: range, step: LengthFormatting.system == .feet ? 1 : 0.05)
                .labelsHidden()
        }
        .help("Wall thickness for every wall on this floor and for new walls; change one wall in its inspector")
    }

    private var toolbar: some View {
        HStack(spacing: 10) {
            Toggle("Labels", systemImage: "tag", isOn: $store.blueprintOptions.showLabels)
            Toggle("Wiring", systemImage: "cable.connector", isOn: $store.blueprintOptions.showWiring)
            Toggle("Ceiling Routing", systemImage: "arrow.up.and.down.square", isOn: $store.blueprintOptions.elevatedCableRouting)
                .disabled(!store.blueprintOptions.showWiring)
                .help("Route cables up the wall and along the ceiling instead of along the floor")
            Toggle("Range Rings", systemImage: "circle.dashed", isOn: $store.blueprintOptions.showRangeRings)
            Toggle("Frustums", systemImage: "pyramid", isOn: $store.blueprintOptions.showFrustums)
                .help("Show each camera's 3D view pyramid")
            Toggle("Solid Floors", systemImage: "square.stack.3d.up.fill", isOn: $store.blueprintOptions.solidFloors)
                .help("Draw a solid slab under each floor to separate the levels; off lets you see through them")
            wallThicknessControl
            Divider().frame(height: 16)
            Picker("Projection", selection: $store.blueprintOptions.isometric) {
                Text("Perspective").tag(false)
                Text("Isometric").tag(true)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .fixedSize()
            Divider().frame(height: 16)
            Label("Underlay", systemImage: store.project.canvasMode == .map ? "globe.americas" : "map")
                .labelStyle(.iconOnly)
                .help("Floor plan / satellite underlay opacity")
            Slider(value: $store.blueprintOptions.underlayOpacity, in: 0...1)
                .frame(width: 90)
                .accessibilityLabel("Underlay opacity")
            Button("Reset View", systemImage: "scope") { store.blueprint.resetView() }
        }
        .toggleStyle(.button)
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        .controlSize(.small)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(.regularMaterial, in: Capsule())
        .padding(10)
    }
}

/// Inspector viewport showing what the selected camera sees.
struct CameraFeedPreview: View {
    var store: ProjectStore
    let camera: CameraNode

    var body: some View {
        let fov = camera.fieldOfView
        // The viewport matches the sensor's aspect so both the vertical and horizontal FOV are exact.
        let aspect = tan(fov.horizontalDegrees / 2 * .pi / 180) / tan(fov.verticalDegrees / 2 * .pi / 180)

        CameraFeedView(controller: store.blueprint)
            .aspectRatio(aspect, contentMode: .fit)
            .overlay(alignment: .topLeading) {
                Text(camera.name.uppercased())
                    .font(.caption2.monospaced().weight(.semibold))
                    .padding(4)
            }
            .overlay(alignment: .bottomLeading) {
                Text("\(camera.focalLengthMM.formatted()) mm · \(fov.horizontalDegrees.formatted(.number.precision(.fractionLength(1))))° × \(fov.verticalDegrees.formatted(.number.precision(.fractionLength(1))))° · \(camera.resolution.name)")
                    .font(.caption2.monospaced())
                    .padding(4)
            }
            .overlay(alignment: .topTrailing) {
                Label("SIMULATED", systemImage: "record.circle")
                    .font(.caption2.monospaced().weight(.semibold))
                    .foregroundStyle(.red)
                    .padding(4)
            }
            .foregroundStyle(.white)
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color(platformColor: BlueprintPalette.cyanTrim).opacity(0.5)))
            .accessibilityLabel("Simulated feed from \(camera.name)")
    }
}

#Preview("3D Blueprint") {
    let store = ProjectStore.preview
    store.viewMode = .blueprint
    return BlueprintPane(store: store)
        .blueprintSync(store)
        .frame(width: 1000, height: 650)
}

#Preview("3D Blueprint – Frustums, Isometric") {
    let store = ProjectStore.preview
    store.viewMode = .blueprint
    store.blueprintOptions.showFrustums = true
    store.blueprintOptions.isometric = true
    return BlueprintPane(store: store)
        .blueprintSync(store)
        .frame(width: 1000, height: 650)
}

#Preview("Camera Feed") {
    let store = ProjectStore.preview
    let camera = store.project.cameras[0]
    store.selection = .camera(camera.id)
    store.isCameraFeedPreviewActive = true
    return CameraFeedPreview(store: store, camera: camera)
        .blueprintSync(store)
        .frame(width: 320)
        .padding()
}
