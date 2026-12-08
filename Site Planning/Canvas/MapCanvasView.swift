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
    /// Bumped on every camera change so the overlay re-projects while the map moves.
    @State private var cameraRevision = 0
    /// Region the map should move to (restoring a project or showing a search result).
    @State private var regionRequest: SatelliteMapView.RegionRequest?
    @State private var style: SatelliteStyle = .hybrid

    @State private var query = ""
    @State private var results: [MKMapItem] = []
    @State private var isSearching = false
    @State private var searchMessage: String?

    var body: some View {
        let _ = cameraRevision
        let projection = CanvasProjection.map(mapView: mapHandle.mapView, origin: store.project.mapOrigin)
        ZStack {
            // Rotation and pitch stay off so the plan's meter grid remains a flat, north-up projection.
            SatelliteMapView(
                handle: mapHandle,
                style: style,
                isLocked: store.isMapLocked,
                regionRequest: regionRequest,
                onCameraChange: { cameraRevision &+= 1 },
                onCameraSettled: { region in store.mapVisibleRegion = MapRegion(region) }
            )

            PlanOverlayView(store: store, projection: projection, acceptsCanvasClicks: store.isMapLocked)
                // With only the building locked, drags pass through to the map, even ones that
                // start on a wall or camera.
                .allowsHitTesting(store.isMapLocked || !store.isBuildingLocked)
        }
        .onContinuousHover(coordinateSpace: .local) { phase in
            switch phase {
            case .active(let location): store.cursorMeters = projection.toMeters(location)
            case .ended: store.cursorMeters = nil
            }
        }
        .coordinateSpace(CanvasProjection.coordinateSpace)
        .overlay(alignment: .topLeading) { controls }
        .onAppear {
            if let region = store.project.mapRegion {
                regionRequest = .init(region: region.coordinateRegion)
            }
        }
    }

    // MARK: Controls

    private var controls: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                searchField
                Picker("Map Style", selection: $style) {
                    ForEach(SatelliteStyle.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()

                lockMenu
            }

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

    private var searchField: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(.secondary)
            TextField("Search address or place", text: $query)
                .textFieldStyle(.plain)
                .onSubmit { Task { await search() } }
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

    /// One lock button for both layers: the map (pan and zoom) and the traced building.
    private var lockMenu: some View {
        Menu {
            Toggle("Lock Map & Calibrate", isOn: Binding(
                get: { store.isMapLocked },
                set: { $0 ? store.lockMap() : store.unlockMap() }
            ))
            .disabled(store.mapVisibleRegion == nil)
            Toggle("Lock Building", isOn: Binding(
                get: { store.isBuildingLocked },
                set: { store.isBuildingLocked = $0 }
            ))
            Divider()
            Button("Lock Both") {
                store.lockMap()
                store.isBuildingLocked = true
            }
            .disabled(store.mapVisibleRegion == nil)
            Button("Unlock Both") {
                store.unlockMap()
                store.isBuildingLocked = false
            }
        } label: {
            Label(lockTitle, systemImage: store.isMapLocked || store.isBuildingLocked ? "lock.fill" : "lock.open")
                .labelStyle(.titleAndIcon)
        }
        .fixedSize()
        .help("Lock the map to place items at scale. Lock the building so nothing on it can move.")
    }

    private var lockTitle: String {
        switch (store.isMapLocked, store.isBuildingLocked) {
        case (true, true): "Both Locked"
        case (true, false): "Map Locked"
        case (false, true): "Building Locked"
        case (false, false): "Unlocked"
        }
    }

    // MARK: Search

    // macOS 26 replaced MKMapItem's placemark with `location`/`address`; use whichever exists.

    static func coordinate(of item: MKMapItem) -> CLLocationCoordinate2D {
        if #available(macOS 26, *) { return item.location.coordinate }
        return item.placemark.coordinate
    }

    static func addressText(for item: MKMapItem) -> String? {
        if #available(macOS 26, *) { return item.address?.shortAddress ?? item.address?.fullAddress }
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
    static func map(mapView: MKMapView?, origin: GeoCoordinate?) -> CanvasProjection {
        guard let mapView, let origin else { return .unavailable }
        let originPoint = MKMapPoint(CLLocationCoordinate2D(latitude: origin.latitude, longitude: origin.longitude))
        let metersPerMapPoint = MKMetersPerMapPointAtLatitude(origin.latitude)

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
            }
        )
    }
}

private extension MKMapView {
    /// Converts between the view's own coordinates and top-down (SwiftUI-style) coordinates;
    /// flipping is its own inverse.
    func topDownPoint(_ point: CGPoint) -> CGPoint {
        isFlipped ? point : CGPoint(x: point.x, y: bounds.height - point.y)
    }
}

// MARK: - MapKit view

/// A flat, north-up satellite `MKMapView`. Hosting it directly (rather than SwiftUI's `Map`)
/// means its bounds are exactly the overlay's frame, so its own conversions are exact.
struct SatelliteMapView: NSViewRepresentable {
    /// Gives the canvas access to the map view for coordinate conversion.
    final class Handle {
        fileprivate(set) var mapView: MKMapView?
    }

    struct RegionRequest: Equatable {
        let id = UUID()
        let region: MKCoordinateRegion

        static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id }
    }

    let handle: Handle
    var style: SatelliteStyle
    var isLocked: Bool
    var regionRequest: RegionRequest?
    /// Called continuously while the visible area changes.
    var onCameraChange: () -> Void
    /// Called once the map settles, with its visible region.
    var onCameraSettled: (MKCoordinateRegion) -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> MKMapView {
        let mapView = MKMapView()
        mapView.delegate = context.coordinator
        mapView.isRotateEnabled = false
        mapView.isPitchEnabled = false
        mapView.showsCompass = false
        mapView.showsScale = true
        handle.mapView = mapView
        return mapView
    }

    func updateNSView(_ mapView: MKMapView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        if coordinator.appliedStyle != style {
            coordinator.appliedStyle = style
            mapView.preferredConfiguration = style.configuration
        }
        mapView.isZoomEnabled = !isLocked
        mapView.isScrollEnabled = !isLocked
        if let regionRequest, coordinator.appliedRequestID != regionRequest.id {
            coordinator.appliedRequestID = regionRequest.id
            mapView.setRegion(regionRequest.region, animated: false)
        }
    }

    final class Coordinator: NSObject, MKMapViewDelegate {
        var parent: SatelliteMapView?
        var appliedStyle: SatelliteStyle?
        var appliedRequestID: UUID?

        func mapViewDidChangeVisibleRegion(_ mapView: MKMapView) {
            parent?.onCameraChange()
        }

        func mapView(_ mapView: MKMapView, regionDidChangeAnimated animated: Bool) {
            parent?.onCameraChange()
            parent?.onCameraSettled(mapView.region)
        }
    }
}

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
