import SwiftUI
import MapKit

/// Everything the 3D scene is built from, minus the raw image data (which is compared by
/// identity) so equality checks stay cheap during drags.
private struct BlueprintInput: Equatable {
    var cameras: [CameraNode]
    var recorders: [RecorderNode]
    var cableRuns: [CableRun]
    var walls: [WallSegment]
    var options: BlueprintOptions
    var selection: CanvasSelection?
    var underlay: BlueprintUnderlay?
}

/// Request key for a satellite snapshot of the plan's surroundings.
private struct MapSnapshotRequest: Equatable {
    var origin: GeoCoordinate
    var planRect: CGRect
}

/// Keeps the shared 3D scene in sync with the project while a 3D view or feed preview is
/// visible, and fetches the satellite underlay in map mode.
struct BlueprintSync: ViewModifier {
    var store: ProjectStore

    func body(content: Content) -> some View {
        let input = BlueprintInput(
            cameras: store.project.cameras,
            recorders: store.project.recorders,
            cableRuns: store.project.cableRuns,
            walls: store.project.walls,
            options: store.blueprintOptions,
            selection: store.selection,
            underlay: currentUnderlay
        )
        content
            .onChange(of: input, initial: true) { sync() }
            .onChange(of: store.isBlueprintVisible) { sync() }
            .task(id: snapshotRequest) { await fetchSnapshot() }
    }

    private var currentUnderlay: BlueprintUnderlay? {
        switch store.project.canvasMode {
        case .floorPlan:
            guard let image = store.floorPlanImage, store.project.pixelsPerMeter > 0 else { return nil }
            let ppm = CGFloat(store.project.pixelsPerMeter)
            return BlueprintUnderlay(
                id: store.floorPlanImageID,
                image: image,
                planRect: CGRect(x: 0, y: 0, width: store.floorPlanPixelSize.width / ppm, height: store.floorPlanPixelSize.height / ppm),
                invertsForBlueprint: true
            )
        case .map:
            return store.mapUnderlay
        }
    }

    private func sync() {
        guard store.isBlueprintVisible else { return }
        store.blueprint.update(
            project: store.project,
            options: store.blueprintOptions,
            underlay: currentUnderlay,
            selection: store.selection
        )
    }

    // MARK: Satellite underlay

    private var snapshotRequest: MapSnapshotRequest? {
        guard store.isBlueprintVisible, store.project.canvasMode == .map, let origin = store.project.mapOrigin else { return nil }
        // Snap to 20 m so small edits don't refetch imagery.
        let bounds = BlueprintGeometry.planBounds(of: store.project, margin: 20)
        let step: CGFloat = 20
        let rect = CGRect(
            x: floor(bounds.minX / step) * step, y: floor(bounds.minY / step) * step,
            width: ceil(bounds.width / step + 1) * step, height: ceil(bounds.height / step + 1) * step
        )
        return MapSnapshotRequest(origin: origin, planRect: rect)
    }

    private func fetchSnapshot() async {
        guard let request = snapshotRequest else { return }
        do {
            let underlay = try await MapUnderlayLoader.satelliteUnderlay(origin: request.origin, planRect: request.planRect)
            guard !Task.isCancelled else { return }
            store.mapUnderlay = underlay
        } catch {
            // Without network or imagery the blueprint simply renders without an underlay.
            store.mapUnderlay = nil
        }
    }
}

/// Satellite imagery for a plan-space rectangle (meters from the project's map origin).
enum MapUnderlayLoader {
    static func satelliteUnderlay(origin: GeoCoordinate, planRect rect: CGRect, longestSidePoints: CGFloat = 2048) async throws -> BlueprintUnderlay {
        let originPoint = MKMapPoint(CLLocationCoordinate2D(latitude: origin.latitude, longitude: origin.longitude))
        let metersPerMapPoint = MKMetersPerMapPointAtLatitude(origin.latitude)

        let options = MKMapSnapshotter.Options()
        // Same meters ↔ map-point mapping as the 2D map canvas, so the imagery lines up exactly.
        options.mapRect = MKMapRect(
            x: originPoint.x + Double(rect.minX) / metersPerMapPoint,
            y: originPoint.y + Double(rect.minY) / metersPerMapPoint,
            width: Double(rect.width) / metersPerMapPoint,
            height: Double(rect.height) / metersPerMapPoint
        )
        let scale = longestSidePoints / max(rect.width, rect.height)
        options.size = CGSize(width: rect.width * scale, height: rect.height * scale)
        options.preferredConfiguration = MKImageryMapConfiguration()

        let snapshot = try await MKMapSnapshotter(options: options).start()
        return BlueprintUnderlay(image: snapshot.image, planRect: rect)
    }
}

extension View {
    func blueprintSync(_ store: ProjectStore) -> some View {
        modifier(BlueprintSync(store: store))
    }
}
