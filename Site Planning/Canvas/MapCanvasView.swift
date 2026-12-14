import SwiftUI
import MapKit

enum SatelliteStyle: String, CaseIterable, Identifiable {
    case hybrid = "Hybrid"
    case imagery = "Satellite"

    var id: Self { self }

    var configuration: MKMapConfiguration {
        // Flat elevation keeps the imagery planar so meter conversions stay accurate.
        switch self {
        case .hybrid: MKHybridMapConfiguration(elevationStyle: .flat)
        case .imagery: MKImageryMapConfiguration(elevationStyle: .flat)
        }
    }
}

/// Apple Maps satellite background with search and a lock that freezes pan/zoom for placement.
struct MapCanvasView: View {
    var store: ProjectStore

    /// The MapKit view, which converts between coordinates and points for the overlay.
    @State private var mapHandle = SatelliteMapView.Handle()
    /// Region the map should move to (restoring a project or showing a search result).
    @State private var regionRequest: SatelliteMapView.RegionRequest?
    @State private var style: SatelliteStyle = .hybrid

    @State private var query = ""

    /// Lets a click on the plan take keyboard focus away from the search box.

    @FocusState private var isSearchFocused: Bool
    @State private var results: [MKMapItem] = []
    @State private var isSearching = false
    @State private var searchMessage: String?

    var body: some View {
        // Reading `revision` re-runs this body whenever the map moves or resizes.
        let projection = CanvasProjection.map(mapView: mapHandle.mapView, origin: store.project.mapOrigin, revision: mapHandle.revision)
        ZStack {
            // Rotation and pitch stay off so the plan's meter grid remains a flat, north-up projection.
            SatelliteMapView(
                handle: mapHandle,
                style: style,
                isLocked: store.isMapLocked,
                regionRequest: regionRequest,
                onCameraSettled: { region in store.mapVisibleRegion = MapRegion(region) },
                onTap: { point in
                    // The grid is anchored on first use, then the tap is read against it.
                    store.anchorMapIfNeeded()
                    let projection = CanvasProjection.map(mapView: mapHandle.mapView, origin: store.project.mapOrigin)
                    PlanOverlayView.handleTap(at: point, store: store, projection: projection)
                },
                onPointerMove: { point in
                    guard !store.isTouchAiming else { return }
                    // Converted with a fresh projection so it's never one camera change behind.
                    store.cursorMeters = point.flatMap {
                        CanvasProjection.map(mapView: mapHandle.mapView, origin: store.project.mapOrigin).toMeters($0)
                    }
                }
            )

            // Locked, the plan's background takes every tap and drag. Unlocked, empty space
            // belongs to the map (so it still pans and zooms) and the map's tap recognizer
            // places and selects instead; walls, cameras and the rest stay interactive.
            PlanOverlayView(store: store, projection: projection, acceptsCanvasClicks: store.isMapLocked)
        }
        .coordinateSpace(CanvasProjection.coordinateSpace)
        #if !os(macOS)
        // On iPad the plan layer covers the map once it's locked, so the map view never sees a
        // hovering Apple Pencil or trackpad pointer; track it here instead.
        .onContinuousHover(coordinateSpace: CanvasProjection.coordinateSpace) { phase in
            guard !store.isTouchAiming else { return }
            switch phase {
            case .active(let location):
                store.cursorMeters = CanvasProjection.map(mapView: mapHandle.mapView, origin: store.project.mapOrigin).toMeters(location)
            case .ended:
                store.cursorMeters = nil
            }
        }
        #endif
        .overlay(alignment: .topLeading) { controls }
        .onAppear {
            // Coming back from the 3D view rebuilds the map: return to the locked region, or to
            // wherever the map was last left while unlocked.
            let region = store.isMapLocked
                ? store.project.mapRegion
                : store.mapVisibleRegion ?? store.project.mapRegion
            if let region {
                regionRequest = .init(region: region.coordinateRegion)
            }
        }
    }

    // MARK: Controls

    private var controls: some View {
        VStack(alignment: .leading, spacing: 6) {
            #if os(macOS)
            HStack(spacing: 8) {
                searchField
                styleAndLock
            }
            #else
            // One row when there's room; otherwise the style and lock controls go underneath.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    searchField
                    styleAndLock
                }
                VStack(alignment: .leading, spacing: 6) {
                    searchField
                    HStack(spacing: 8) { styleAndLock }
                }
            }
            #endif

            if !results.isEmpty {
                searchResults
            } else if let searchMessage {
                Text(searchMessage)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .padding(8)
                    .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
            }
        }
        .padding(12)
    }

    @ViewBuilder private var styleAndLock: some View {
            Picker("Map Style", selection: $style) {
                ForEach(SatelliteStyle.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .fixedSize()

            Toggle(isOn: lockBinding) {
                Label(
                    store.isMapLocked ? "Map Locked" : "Lock Map & Calibrate",
                    systemImage: store.isMapLocked ? "lock.fill" : "lock.open"
                )
            }
            .toggleStyle(.button)
            .fixedSize()
            .disabled(store.mapVisibleRegion == nil)
            .help("Freeze pan and zoom so items can be placed at true scale")
    }

    private var searchField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(.secondary)
            TextField("Search address or place", text: $query)
                .textFieldStyle(.plain)
                .focused($isSearchFocused)
                .onSubmit { Task { await search() } }
                // Clicking the plan hands focus to the canvas, so Delete removes the selection
                // instead of editing the search text.
                .onChange(of: store.canvasFocusRequests) { isSearchFocused = false }
            if isSearching {
                ProgressView().controlSize(.small)
            } else if !query.isEmpty {
                Button("Clear Search", systemImage: "xmark.circle.fill") {
                    query = ""
                    results = []
                    searchMessage = nil
                }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
                .foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(width: 320)
        .background(.regularMaterial, in: Capsule())
        .disabled(store.isMapLocked)
    }

    private var searchResults: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(results.prefix(8), id: \.self) { item in
                Button {
                    show(item)
                } label: {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(item.name ?? "Unnamed Place")
                            .font(.callout.weight(.medium))
                        if let address = Self.addressText(for: item) {
                            Text(address)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                Divider()
            }
        }
        .frame(width: 320)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 10))
    }

    private var lockBinding: Binding<Bool> {
        Binding(
            get: { store.isMapLocked },
            set: { locked in
                if locked { store.lockMap() } else { store.unlockMap() }
            }
        )
    }

    // MARK: Search

    // macOS/iPadOS 26 replaced MKMapItem's placemark with `location`/`address`; use whichever exists.

    static func coordinate(of item: MKMapItem) -> CLLocationCoordinate2D {
        if #available(macOS 26, iOS 26, *) { return item.location.coordinate }
        return item.placemark.coordinate
    }

    static func addressText(for item: MKMapItem) -> String? {
        if #available(macOS 26, iOS 26, *) { return item.address?.shortAddress ?? item.address?.fullAddress }
        return item.placemark.title
    }

    private func search() async {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        isSearching = true
        defer { isSearching = false }

        let request = MKLocalSearch.Request()
        request.naturalLanguageQuery = text
        if let region = store.mapVisibleRegion {
            request.region = region.coordinateRegion
        }
        do {
            results = try await MKLocalSearch(request: request).start().mapItems
            searchMessage = results.isEmpty ? "No results for “\(text)”." : nil
        } catch {
            results = []
            searchMessage = "Search failed: \(error.localizedDescription)"
        }
    }

    private func show(_ item: MKMapItem) {
        regionRequest = .init(region: MKCoordinateRegion(
            center: Self.coordinate(of: item),
            latitudinalMeters: 250,
            longitudinalMeters: 250
        ))
        query = item.name ?? query
        results = []
    }
}

// MARK: - Map ↔ meters

extension CanvasProjection {
    /// Projects plan meters through the MapKit view. Meters are measured from `origin` along the
    /// Mercator map-point axes (+x east, +y south), scaled by meters-per-map-point at the origin,
    /// which is accurate to well under 1% across a typical site.
    ///
    /// Points are converted by the map view itself, which sits exactly under the overlay. (Working
    /// from SwiftUI's `Map` frame and visible rect put walls tens of meters off, because MapKit
    /// draws under the sidebars and toolbar and reports a visible area that doesn't match either.)
    /// `revision` should change whenever the map's camera does, so the overlay redraws.
    static func map(mapView: MKMapView?, origin: GeoCoordinate?, revision: Int = 0) -> CanvasProjection {
        guard let mapView, let origin else { return .unavailable }
        let originPoint = MKMapPoint(CLLocationCoordinate2D(latitude: origin.latitude, longitude: origin.longitude))
        let metersPerMapPoint = MKMetersPerMapPointAtLatitude(origin.latitude)
        var hasher = Hasher()
        hasher.combine(ObjectIdentifier(mapView))
        hasher.combine(origin)
        hasher.combine(revision)

        return CanvasProjection(
            toView: { meters in
                let mapPoint = MKMapPoint(
                    x: originPoint.x + Double(meters.x) / metersPerMapPoint,
                    y: originPoint.y + Double(meters.y) / metersPerMapPoint
                )
                return MainActor.assumeIsolated {
                    guard mapView.bounds.width > 0 else { return nil }
                    return mapView.topDownPoint(mapView.convert(mapPoint.coordinate, toPointTo: mapView))
                }
            },
            toMeters: { viewPoint in
                let coordinate = MainActor.assumeIsolated {
                    mapView.bounds.width > 0
                        ? mapView.convert(mapView.topDownPoint(viewPoint), toCoordinateFrom: mapView)
                        : nil
                }
                guard let coordinate, CLLocationCoordinate2DIsValid(coordinate) else { return nil }
                let mapPoint = MKMapPoint(coordinate)
                return CGPoint(
                    x: (mapPoint.x - originPoint.x) * metersPerMapPoint,
                    y: (mapPoint.y - originPoint.y) * metersPerMapPoint
                )
            },
            version: hasher.finalize()
        )
    }
}

extension MKMapView {
    /// Converts between the view's own coordinates and top-down (SwiftUI-style) coordinates;
    /// flipping is its own inverse. UIKit views are always top-down.
    func topDownPoint(_ point: CGPoint) -> CGPoint {
        #if os(macOS)
        isFlipped ? point : CGPoint(x: point.x, y: bounds.height - point.y)
        #else
        point
        #endif
    }
}

// MARK: - MapKit view

/// A flat, north-up satellite `MKMapView`. Hosting it directly (rather than SwiftUI's `Map`)
/// means its bounds are exactly the overlay's frame, so its own conversions are exact.
struct SatelliteMapView {
    /// Gives the canvas the map view for coordinate conversion, plus a revision that changes
    /// whenever the map moves or resizes so the overlay redraws. Shared by reference, so MapKit
    /// callbacks reach the canvas no matter when SwiftUI last updated this representable.
    @Observable
    final class Handle {
        @ObservationIgnored fileprivate(set) var mapView: MKMapView?
        fileprivate(set) var revision = 0

        /// Bumps `revision` on the next main-loop turn: MapKit can report changes during
        /// SwiftUI's own view update, where state changes would be dropped.
        fileprivate func invalidate() {
            DispatchQueue.main.async { self.revision &+= 1 }
        }
    }

#if os(macOS)
    /// Reports size changes (which move every point without a camera change) and the pointer.
    ///
    /// The pointer is tracked here rather than with SwiftUI's hover: over this AppKit view,
    /// SwiftUI doesn't reliably get mouse-moved events, so the wall and cable previews never
    /// followed the cursor on the satellite map.
    final class TrackingMapView: MKMapView {
        var onResize: (() -> Void)?
        /// Pointer location in top-down view coordinates, or `nil` when it leaves the map.
        var onPointerMove: ((CGPoint?) -> Void)?

        override func setFrameSize(_ newSize: NSSize) {
            let changed = newSize != frame.size
            super.setFrameSize(newSize)
            if changed { onResize?() }
        }

        override func updateTrackingAreas() {
            super.updateTrackingAreas()
            if !trackingAreas.contains(where: { $0.owner === self && $0.userInfo?["pointer"] != nil }) {
                addTrackingArea(NSTrackingArea(
                    rect: .zero,
                    options: [.mouseMoved, .mouseEnteredAndExited, .activeInActiveApp, .inVisibleRect],
                    owner: self,
                    userInfo: ["pointer": true]
                ))
            }
        }

        override func mouseMoved(with event: NSEvent) {
            super.mouseMoved(with: event)
            reportPointer(event)
        }

        override func mouseEntered(with event: NSEvent) {
            super.mouseEntered(with: event)
            reportPointer(event)
        }

        override func mouseExited(with event: NSEvent) {
            super.mouseExited(with: event)
            onPointerMove?(nil)
        }

        private func reportPointer(_ event: NSEvent) {
            onPointerMove?(topDownPoint(convert(event.locationInWindow, from: nil)))
        }
    }
    #else
    /// Reports size changes (which move every point without a camera change) and the pointer:
    /// Apple Pencil hover (on iPads that support it) and a trackpad or mouse pointer, so the wall
    /// and cable previews follow them before anything is placed.
    final class TrackingMapView: MKMapView {
        var onResize: (() -> Void)?
        /// Pointer location in top-down view coordinates, or `nil` when it leaves the map.
        var onPointerMove: ((CGPoint?) -> Void)?
        private var lastSize: CGSize = .zero

        override init(frame: CGRect) {
            super.init(frame: frame)
            addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hovered(_:))))
        }

        required init?(coder: NSCoder) {
            super.init(coder: coder)
            addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hovered(_:))))
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            if bounds.size != lastSize {
                lastSize = bounds.size
                onResize?()
            }
        }

        @objc private func hovered(_ gesture: UIHoverGestureRecognizer) {
            switch gesture.state {
            case .began, .changed: onPointerMove?(gesture.location(in: self))
            default: onPointerMove?(nil)
            }
        }
    }
    #endif

    struct RegionRequest: Equatable {
        let id = UUID()
        let region: MKCoordinateRegion

        static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }
    }

    let handle: Handle
    var style: SatelliteStyle
    var isLocked: Bool
    var regionRequest: RegionRequest?
    /// Called once the map settles, with its visible region.
    var onCameraSettled: (MKCoordinateRegion) -> Void
    /// Called for a single tap or click on the map (top-down view point).
    var onTap: (CGPoint) -> Void
    /// Called as the pointer moves over the map (top-down view point), `nil` when it leaves.
    var onPointerMove: (CGPoint?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(handle: handle) }

    fileprivate func makeMapView(coordinator: Coordinator) -> MKMapView {
        let mapView = TrackingMapView()
        mapView.onResize = { [weak mapView, coordinator] in
            guard let mapView else { return }
            coordinator.mapViewDidResize(mapView)
        }
        mapView.delegate = coordinator
        #if os(macOS)
        let tap = NSClickGestureRecognizer(target: coordinator, action: #selector(Coordinator.mapTapped(_:)))
        #else
        let tap = UITapGestureRecognizer(target: coordinator, action: #selector(Coordinator.mapTapped(_:)))
        #endif
        mapView.addGestureRecognizer(tap)
        mapView.isRotateEnabled = false
        mapView.isPitchEnabled = false
        mapView.showsCompass = false
        mapView.showsScale = true
        handle.mapView = mapView
        // The overlay was drawn before this view existed; have it re-project once it does.
        handle.invalidate()
        return mapView
    }

    fileprivate func updateMapView(_ mapView: MKMapView, coordinator: Coordinator) {
        coordinator.parent = self
        (mapView as? TrackingMapView)?.onPointerMove = onPointerMove
        if coordinator.appliedStyle != style {
            coordinator.appliedStyle = style
            mapView.preferredConfiguration = style.configuration
        }
        mapView.isZoomEnabled = !isLocked
        mapView.isScrollEnabled = !isLocked
        if let regionRequest, coordinator.appliedRequestID != regionRequest.id {
            coordinator.appliedRequestID = regionRequest.id
            coordinator.show(regionRequest.region, in: mapView)
        }
    }

    final class Coordinator: NSObject, MKMapViewDelegate {
        let handle: Handle
        var parent: SatelliteMapView?
        var appliedStyle: SatelliteStyle?
        var appliedRequestID: UUID?

        /// Region waiting for the map to get a size: applied at zero size, MapKit keeps the
        /// center but loses the zoom, leaving the map (and the plan on it) zoomed far out.
        private var pendingRegion: MKCoordinateRegion?

        init(handle: Handle) { self.handle = handle }

        #if os(macOS)
        @objc func mapTapped(_ recognizer: NSClickGestureRecognizer) {
            guard recognizer.state == .ended, let mapView = recognizer.view as? MKMapView else { return }
            parent?.onTap(mapView.topDownPoint(recognizer.location(in: mapView)))
        }
        #else
        @objc func mapTapped(_ recognizer: UITapGestureRecognizer) {
            guard recognizer.state == .ended, let mapView = recognizer.view as? MKMapView else { return }
            parent?.onTap(mapView.topDownPoint(recognizer.location(in: mapView)))
        }
        #endif

        func show(_ region: MKCoordinateRegion, in mapView: MKMapView) {
            guard mapView.bounds.width > 0, mapView.bounds.height > 0 else {
                pendingRegion = region
                return
            }
            pendingRegion = nil
            mapView.setRegion(region, animated: false)
            #if os(macOS)
            mapView.layoutSubtreeIfNeeded()
            #else
            mapView.layoutIfNeeded()
            #endif
            // MapKit applies the jump lazily and doesn't always report it through its delegate,
            // which left the overlay drawn for the previous camera: redraw now and once more
            // after MapKit has settled.
            handle.invalidate()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [handle] in handle.invalidate() }
        }

        /// Size changes move every point without a camera change, so the overlay must redraw.
        func mapViewDidResize(_ mapView: MKMapView) {
            if let pendingRegion {
                show(pendingRegion, in: mapView)
            } else {
                handle.invalidate()
            }
        }

        func mapViewDidChangeVisibleRegion(_ mapView: MKMapView) {
            handle.invalidate()
        }

        func mapView(_ mapView: MKMapView, regionDidChangeAnimated animated: Bool) {
            handle.invalidate()
            // Deferred for the same reason as `invalidate()`.
            let region = mapView.region
            DispatchQueue.main.async { [weak self] in self?.parent?.onCameraSettled(region) }
        }
    }
}

#if os(macOS)
extension SatelliteMapView: NSViewRepresentable {
    func makeNSView(context: Context) -> MKMapView { makeMapView(coordinator: context.coordinator) }
    func updateNSView(_ mapView: MKMapView, context: Context) { updateMapView(mapView, coordinator: context.coordinator) }
}
#else
extension SatelliteMapView: UIViewRepresentable {
    func makeUIView(context: Context) -> MKMapView { makeMapView(coordinator: context.coordinator) }
    func updateUIView(_ mapView: MKMapView, context: Context) { updateMapView(mapView, coordinator: context.coordinator) }
}
#endif

extension MapRegion {
    init(_ region: MKCoordinateRegion) {
        self.init(
            centerLatitude: region.center.latitude,
            centerLongitude: region.center.longitude,
            latitudeDelta: region.span.latitudeDelta,
            longitudeDelta: region.span.longitudeDelta
        )
    }

    var coordinateRegion: MKCoordinateRegion {
        MKCoordinateRegion(
            center: CLLocationCoordinate2D(latitude: centerLatitude, longitude: centerLongitude),
            span: MKCoordinateSpan(latitudeDelta: latitudeDelta, longitudeDelta: longitudeDelta)
        )
    }
}

#Preview("Satellite Map") {
    MapCanvasView(store: ProjectStore(project: ProjectModel(canvasMode: .map)))
        .frame(width: 900, height: 600)
}
