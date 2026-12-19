import SwiftUI
import MapKit

/// Everything the 3D scene is built from, minus the raw image data (which is compared by
/// identity) so equality checks stay cheap during drags.
private struct BlueprintInput: Equatable {
    var cameras: [CameraNode]
    var recorders: [RecorderNode]
    var devices: [OfficeDevice]
    var cableRuns: [CableRun]
    var walls: [WallSegment]
    var doors: [Door]
    var windows: [WallWindow]
    var floors: [Floor]
    var currentFloorID: UUID?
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
        // Every floor is drawn, stacked; the current one is highlighted.
        let input = BlueprintInput(
            cameras: store.project.cameras,
            recorders: store.project.recorders,
            devices: store.project.devices,
            cableRuns: store.project.cableRuns,
            walls: store.project.walls,
            doors: store.project.doors,
            windows: store.project.windows,
            floors: store.project.floors,
            currentFloorID: store.currentFloorID,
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
        case .blank:
            return nil
        case .map:
            return store.mapUnderlay
        }
    }

    private func sync() {
        guard store.isBlueprintVisible else { return }
        store.blueprint.update(
            project: store.project,
            currentFloorID: store.currentFloorID,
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
        return BlueprintUnderlay(image: croppedImage(of: snapshot, toPlanRect: rect, originPoint: originPoint, metersPerMapPoint: metersPerMapPoint), planRect: rect)
    }

    /// MapKit may render a larger area than `mapRect` (it caps the zoom level), so the returned
    /// image isn't guaranteed to span exactly the requested rect. Locate the rect's corners in the
    /// image and crop to them, so the imagery stays true to the plan's meter scale.
    private static func croppedImage(of snapshot: MKMapSnapshotter.Snapshot, toPlanRect rect: CGRect, originPoint: MKMapPoint, metersPerMapPoint: Double) -> PlatformImage {
        func imagePoint(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            let mapPoint = MKMapPoint(x: originPoint.x + Double(x) / metersPerMapPoint, y: originPoint.y + Double(y) / metersPerMapPoint)
            return snapshot.point(for: mapPoint.coordinate)
        }
        let image = snapshot.image
        let topLeft = imagePoint(rect.minX, rect.minY)
        let bottomRight = imagePoint(rect.maxX, rect.maxY)
        #if os(macOS)
        // Points are in the image's AppKit space (origin bottom-left): the plan's top-left
        // corner has the larger y.
        let source = CGRect(x: topLeft.x, y: bottomRight.y, width: bottomRight.x - topLeft.x, height: topLeft.y - bottomRight.y)

        let matchesWholeImage = abs(source.width - image.size.width) < 1 && abs(source.height - image.size.height) < 1
        guard source.width > 1, source.height > 1, !matchesWholeImage else { return image }

        // Keep the output at the source's full pixel density, capped to the original size.
        let scale = min(image.size.width / source.width, 4)
        let outputSize = CGSize(width: source.width * scale, height: source.height * scale)
        return NSImage(size: outputSize, flipped: false) { dest in
            image.draw(in: dest, from: source, operation: .copy, fraction: 1)
            return true
        }
        #else
        // UIKit points have a top-left origin, like the plan.
        let source = CGRect(x: topLeft.x, y: topLeft.y, width: bottomRight.x - topLeft.x, height: bottomRight.y - topLeft.y)
        let matchesWholeImage = abs(source.width - image.size.width) < 1 && abs(source.height - image.size.height) < 1
        guard source.width > 1, source.height > 1, !matchesWholeImage, let bitmap = image.cgImage else { return image }
        let pixels = CGRect(x: source.minX * image.scale, y: source.minY * image.scale,
                            width: source.width * image.scale, height: source.height * image.scale).integral
        guard let cropped = bitmap.cropping(to: pixels) else { return image }
        return UIImage(cgImage: cropped, scale: image.scale, orientation: .up)
        #endif
    }
}

extension View {
    func blueprintSync(_ store: ProjectStore) -> some View {
        modifier(BlueprintSync(store: store))
    }
}
