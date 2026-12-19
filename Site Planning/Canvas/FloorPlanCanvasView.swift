import SwiftUI

/// Floor-plan background: the imported image (or, for a blank project, a grid) drawn through a
/// zoom/pan viewport, with the plan overlay on top. Navigation input comes from `CanvasNavigationEventView`.
struct FloorPlanCanvasView: View {
    var store: ProjectStore

    @State private var containerSize: CGSize = .zero

    /// Zoom factor applied by the toolbar buttons and ⌘+ / ⌘−.
    private static let buttonZoomStep: CGFloat = 1.25

    var body: some View {
        Group {
            if isBlank || store.floorPlanImage != nil {
                canvas(image: isBlank ? nil : store.floorPlanImage)
                    .overlay(alignment: .bottomTrailing) { zoomControls }
                    .overlay(alignment: .topTrailing) { compass }
            } else {
                emptyState
            }
        }
        .onGeometryChange(for: CGSize.self, of: \.size) { size in
            containerSize = size
            if store.floorPlanNeedsFit { fit() } else { constrain() }
        }
        .onChange(of: store.floorPlanNeedsFit) { _, needsFit in
            if needsFit { fit() }
        }
        .onChange(of: store.project.canvasMode, initial: true) { _, _ in
            // Switching between the image and the blank grid frames the new content.
            store.floorPlanNeedsFit = true
            fit()
        }
        .dropDestination(for: URL.self) { urls, _ in
            guard let url = urls.first else { return false }
            store.importFloorPlan(from: url)
            return true
        }
    }

    private var isBlank: Bool { store.project.canvasMode == .blank }

    private func canvas(image: PlatformImage?) -> some View {
        let viewport = store.floorPlanViewport
        let usesFeet = LengthFormatting.system == .feet
        let pixelSize = store.floorPlanPixelSize
        let projection = CanvasProjection.floorPlan(pixelsPerMeter: store.project.pixelsPerMeter, viewport: viewport)

        return ZStack(alignment: .topLeading) {
            Color.canvasBackground

            // Canvas draws only the visible region at view resolution, so deep zoom stays cheap
            // and PDF plans stay sharp (they're drawn as vectors).
            Canvas { context, size in
                // Drawn in image pixels through the viewport's zoom, pan and rotation.
                context.concatenate(viewport.transform)
                if let image {
                    context.draw(Image(platformImage: image).interpolation(.high), in: CGRect(origin: .zero, size: pixelSize))
                } else {
                    Self.drawGrid(in: &context, viewSize: size, viewport: viewport,
                                  pixelsPerMeter: CGFloat(store.project.pixelsPerMeter), usesFeet: usesFeet)
                }
            }
            .accessibilityLabel(image == nil ? "Blank grid" : "Floor plan")

            PlanOverlayView(store: store, projection: projection, acceptsCanvasClicks: true)
        }
        .clipped()
        .onContinuousHover(coordinateSpace: .local) { phase in
            // A touch that's aiming the next segment owns the cursor until it lifts; touching
            // down also ends Apple Pencil hover, which would otherwise clear the preview.
            guard !store.isTouchAiming else { return }
            switch phase {
            case .active(let location): store.cursorMeters = projection.toMeters(location)
            case .ended: store.cursorMeters = nil
            }
        }
        .coordinateSpace(CanvasProjection.coordinateSpace)
        .background {
            CanvasNavigationEventView(handlers: CanvasNavigationHandlers(
                zoom: { factor, anchor in zoom(by: factor, at: anchor) },
                pan: { delta in pan(by: delta) }
            ))
        }
    }

    private var zoomControls: some View {
        let center = CGPoint(x: containerSize.width / 2, y: containerSize.height / 2)
        return HStack(spacing: 2) {
            Button("Zoom Out", systemImage: "minus.magnifyingglass") {
                zoom(by: 1 / Self.buttonZoomStep, at: center)
            }
            .keyboardShortcut("-", modifiers: .command)

            Text(store.floorPlanViewport.zoom, format: .percent.precision(.fractionLength(0)))
                .font(.caption.monospacedDigit())
                .frame(minWidth: 44)

            Button("Zoom In", systemImage: "plus.magnifyingglass") {
                zoom(by: Self.buttonZoomStep, at: center)
            }
            .keyboardShortcut("=", modifiers: .command)

            Button("Zoom to Fit", systemImage: "arrow.up.left.and.down.right.magnifyingglass") { fit() }
                .keyboardShortcut("0", modifiers: .command)
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        .padding(6)
        .background(.regularMaterial, in: Capsule())
        .padding(12)
        .help("Scroll or pinch to zoom · two-finger scroll, middle-drag, or Space-drag to pan")
    }

    /// Compass and rotate buttons. The needle points to the plan's north (its top edge);
    /// clicking the compass turns the plan back to north-up.
    private var compass: some View {
        let degrees = store.project.floorPlanRotationDegrees
        let center = CGPoint(x: containerSize.width / 2, y: containerSize.height / 2)
        return HStack(spacing: 6) {
            Button("Rotate Left", systemImage: "rotate.left") {
                store.setFloorPlanRotation(degrees - Self.rotationStep, pivot: center)
            }
            .help("Rotate the plan 15° counterclockwise")

            Button {
                store.setFloorPlanRotation(0, pivot: center)
            } label: {
                ZStack {
                    Circle().fill(.regularMaterial)
                    Circle().stroke(.secondary.opacity(0.5), lineWidth: 1)
                    VStack(spacing: 0) {
                        Text("N").font(.system(size: 9, weight: .bold))
                        Image(systemName: "location.north.fill")
                            .font(.system(size: 14))
                            .foregroundStyle(.red)
                    }
                    .rotationEffect(.degrees(degrees))
                }
                .frame(width: 40, height: 40)
            }
            .buttonStyle(.plain)
            .help(degrees == 0 ? "North is up" : "Rotated \(Int(degrees.rounded()))° · click to turn north up")
            .accessibilityLabel("Compass, plan rotated \(Int(degrees.rounded())) degrees. Reset to north up.")

            Button("Rotate Right", systemImage: "rotate.right") {
                store.setFloorPlanRotation(degrees + Self.rotationStep, pivot: center)
            }
            .help("Rotate the plan 15° clockwise")
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        .padding(6)
        .background(.regularMaterial, in: Capsule())
        .padding(12)
    }

    private static let rotationStep = 15.0

    private var emptyState: some View {
        ContentUnavailableView {
            Label("No Floor Plan", systemImage: "map")
        } description: {
            Text("Import a PNG, JPEG, or PDF floor plan, or drag one here.")
        } actions: {
            Button("Import Floor Plan…") { store.isImporterPresented = true }
                .buttonStyle(.borderedProminent)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: Viewport changes

    private func zoom(by factor: CGFloat, at anchor: CGPoint) {
        store.floorPlanViewport.zoom(by: factor, anchor: anchor)
        constrain()
    }

    private func pan(by delta: CGSize) {
        store.floorPlanViewport.pan(by: delta)
        constrain()
    }

    private func constrain() {
        // The blank grid goes on forever; Zoom to Fit brings the drawing back.
        guard !isBlank else { return }
        store.floorPlanViewport.constrain(contentSize: store.floorPlanPixelSize, viewSize: containerSize)
    }

    /// Fits the plan once the container has a real size (the first layout pass can be tiny).
    private func fit() {
        guard isBlank || store.floorPlanImage != nil, containerSize.width > 100, containerSize.height > 100 else { return }
        if isBlank {
            // Frame the drawing (or a 30 m square around the origin when there's nothing yet).
            let ppm = CGFloat(store.project.pixelsPerMeter)
            let meters = BlueprintGeometry.planBounds(of: store.project, margin: 3)
            let pixels = CGRect(x: meters.minX * ppm, y: meters.minY * ppm, width: meters.width * ppm, height: meters.height * ppm)
            store.floorPlanViewport.fit(contentRect: pixels, in: containerSize)
        } else {
            store.floorPlanViewport.fit(contentSize: store.floorPlanPixelSize, in: containerSize)
        }
        store.floorPlanNeedsFit = false
    }

    // MARK: Blank grid

    /// Grid lines every foot (or meter), with heavier lines every 10 ft (or 5 m). When lines would
    /// crowd closer than a few points, coarser steps are used so zooming out stays readable.
    private static func drawGrid(in context: inout GraphicsContext, viewSize: CGSize, viewport: CanvasViewport, pixelsPerMeter: CGFloat, usesFeet feet: Bool) {
        guard pixelsPerMeter > 0, viewport.zoom > 0 else { return }
        let factor: CGFloat = feet ? 10 : 5
        var minor: CGFloat = (feet ? 0.3048 : 1) * pixelsPerMeter   // In content pixels.
        while minor * viewport.zoom < 10 { minor *= factor }
        let major = minor * factor

        // The visible area in content pixels (a bounding box, so it also covers rotated views).
        let visible = CGRect(origin: .zero, size: viewSize).applying(viewport.transform.inverted())
        func lines(step: CGFloat, skipping skip: CGFloat?) -> Path {
            var path = Path()
            var x = (visible.minX / step).rounded(.down) * step
            while x <= visible.maxX {
                if skip.map({ abs(remainder(x, $0)) > step / 2 }) ?? true {
                    path.move(to: CGPoint(x: x, y: visible.minY)); path.addLine(to: CGPoint(x: x, y: visible.maxY))
                }
                x += step
            }
            var y = (visible.minY / step).rounded(.down) * step
            while y <= visible.maxY {
                if skip.map({ abs(remainder(y, $0)) > step / 2 }) ?? true {
                    path.move(to: CGPoint(x: visible.minX, y: y)); path.addLine(to: CGPoint(x: visible.maxX, y: y))
                }
                y += step
            }
            return path
        }
        let hairline = 1 / viewport.zoom   // One screen point at any zoom.
        context.stroke(lines(step: minor, skipping: major), with: .color(.gray.opacity(0.18)), lineWidth: hairline)
        context.stroke(lines(step: major, skipping: nil), with: .color(.gray.opacity(0.4)), lineWidth: hairline)
    }
}

#Preview("Floor Plan – Fit") {
    FloorPlanCanvasView(store: .preview)
        .frame(width: 800, height: 600)
}

#Preview("Floor Plan – 250% Zoom, Panned") {
    let store = ProjectStore.preview
    // Zoomed toward the NVR corner, as if scrolled with the pointer there.
    store.floorPlanNeedsFit = false
    store.floorPlanViewport = CanvasViewport(zoom: 2.5, offset: CGPoint(x: -200, y: -150))
    return FloorPlanCanvasView(store: store)
        .frame(width: 800, height: 600)
}

#Preview("Empty Floor Plan") {
    FloorPlanCanvasView(store: ProjectStore())
        .frame(width: 600, height: 400)
}

#Preview("Blank Grid") {
    var project = ProjectModel(canvasMode: .blank)
    project.walls = [
        WallSegment(start: CGPoint(x: -6, y: -4), end: CGPoint(x: 6, y: -4)),
        WallSegment(start: CGPoint(x: 6, y: -4), end: CGPoint(x: 6, y: 4)),
        WallSegment(start: CGPoint(x: 6, y: 4), end: CGPoint(x: -6, y: 4)),
        WallSegment(start: CGPoint(x: -6, y: 4), end: CGPoint(x: -6, y: -4)),
    ]
    return FloorPlanCanvasView(store: ProjectStore(project: project))
        .frame(width: 800, height: 600)
}
