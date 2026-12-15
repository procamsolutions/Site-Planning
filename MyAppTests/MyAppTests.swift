import Testing
import Foundation
import CoreGraphics
import SceneKit
import SwiftUI
import AppKit
import simd
import MapKit
import Metal
import UniformTypeIdentifiers
import ImageIO
@testable import Site_Planning

private func isApprox(_ a: Double, _ b: Double, tolerance: Double = 0.01) -> Bool {
    abs(a - b) <= tolerance
}

@Suite("Satellite map projection")
@MainActor
struct MapProjectionTests {
    private let origin = GeoCoordinate(latitude: 40.8111, longitude: -73.2148)

    /// A real MapKit view showing about 200 m around the origin.
    private func mapView() -> MKMapView {
        let mapView = MKMapView(frame: CGRect(x: 0, y: 0, width: 800, height: 600))
        mapView.setRegion(MKCoordinateRegion(
            center: CLLocationCoordinate2D(latitude: origin.latitude, longitude: origin.longitude),
            latitudinalMeters: 150, longitudinalMeters: 200
        ), animated: false)
        mapView.layoutSubtreeIfNeeded()
        return mapView
    }

    @Test("Plan meters land where MapKit draws that coordinate, top-down")
    func matchesMapKit() throws {
        let mapView = mapView()
        let projection = CanvasProjection.map(mapView: mapView, origin: origin)
        let point = try #require(projection.toView(.zero))
        var expected = mapView.convert(CLLocationCoordinate2D(latitude: origin.latitude, longitude: origin.longitude), toPointTo: mapView)
        if !mapView.isFlipped { expected.y = mapView.bounds.height - expected.y }
        #expect(abs(point.x - expected.x) < 0.5)
        #expect(abs(point.y - expected.y) < 0.5)
    }

    @Test("North is up, east is right, at true scale, and points round-trip")
    func orientationScaleRoundTrip() throws {
        let mapView = mapView()
        let projection = CanvasProjection.map(mapView: mapView, origin: origin)
        let a = try #require(projection.toView(.zero))
        let east = try #require(projection.toView(CGPoint(x: 20, y: 0)))
        let south = try #require(projection.toView(CGPoint(x: 0, y: 20)))
        #expect(east.x > a.x && abs(east.y - a.y) < 0.5)
        #expect(south.y > a.y && abs(south.x - a.x) < 0.5)
        // Equal ground distances are equal screen distances (no stretching).
        #expect(abs((east.x - a.x) - (south.y - a.y)) < 0.5)

        let back = try #require(projection.toMeters(CGPoint(x: east.x, y: south.y)))
        #expect(abs(back.x - 20) < 0.05)
        #expect(abs(back.y - 20) < 0.05)
    }

    @Test("Without a map view the projection is unavailable")
    func unavailableWithoutMapView() {
        #expect(CanvasProjection.map(mapView: nil, origin: origin).toView(.zero) == nil)
    }
}

@Suite("Floors")
@MainActor
struct FloorTests {
    private func floorPlanStore() -> ProjectStore {
        // A locked map gives a stable meter grid so items can be placed.
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        return store
    }

    @Test("Projects from before floors put everything on a ground floor")
    func legacyProjectsGetAGroundFloor() throws {
        let json = #"{"name":"Old","walls":[{"start":[0,0],"end":[5,0]}],"cameras":[{"name":"C1","position":[1,1]}]}"#
        let decoded = try JSONDecoder().decode(ProjectModel.self, from: Data(json.utf8))
        let store = ProjectStore(project: decoded)
        let ground = try #require(store.project.floors.first)
        #expect(store.project.floors.count == 1)
        #expect(ground.level == 0 && ground.name == "Ground Floor")
        #expect(store.project.walls.allSatisfy { $0.floorID == ground.id })
        #expect(store.project.cameras.allSatisfy { $0.floorID == ground.id })
        #expect(store.currentFloorID == ground.id)
    }

    @Test("Adding a floor copies the outline and switches to it; items stay on their floor")
    func floorsAreIndependent() throws {
        let store = floorPlanStore()
        let ground = try #require(store.currentFloorID)
        store.tool = .wall
        for point in [CGPoint(x: 0, y: 0), CGPoint(x: 10, y: 0), CGPoint(x: 10, y: 10)] { store.handleCanvasClick(at: point) }
        store.tool = .camera
        store.handleCanvasClick(at: CGPoint(x: 2, y: 2))

        store.addFloor(below: false)
        let upper = try #require(store.currentFloor)
        #expect(upper.level == 1 && upper.name == "Floor 2")
        #expect(store.floorProject.walls.count == 2)       // outline copied
        #expect(store.floorProject.cameras.isEmpty)        // devices aren't
        store.tool = .camera
        store.handleCanvasClick(at: CGPoint(x: 5, y: 5))
        #expect(store.floorProject.cameras.count == 1)

        store.currentFloorID = ground
        #expect(store.floorProject.cameras.count == 1)
        #expect(store.floorProject.cameras[0].position == CGPoint(x: 2, y: 2))
        #expect(store.project.walls.count == 4)
    }

    @Test("Basements go below the lowest floor and floors can be renamed")
    func basementsAndNames() throws {
        let store = floorPlanStore()
        store.addFloor(below: true)
        store.addFloor(below: true)
        #expect(store.project.floorsTopDown.map(\.level) == [0, -1, -2])
        #expect(store.project.floorsTopDown.map(\.name) == ["Ground Floor", "Basement", "Basement 2"])
        let id = try #require(store.currentFloorID)
        store.renameFloor(id, to: "Parking Garage")
        #expect(store.currentFloor?.name == "Parking Garage")
    }

    @Test("Deleting a floor removes its items and cables to them; the last floor stays")
    func deleteFloor() throws {
        let store = floorPlanStore()
        let ground = try #require(store.currentFloorID)
        store.tool = .recorder
        store.handleCanvasClick(at: .zero)
        let recorderID = try #require(store.project.recorders.first?.id)
        store.addFloor(below: false)
        store.tool = .camera
        store.handleCanvasClick(at: CGPoint(x: 4, y: 4))
        let cameraIndex = try #require(store.project.cameras.indices.first)
        store.project.cameras[cameraIndex].assignedRecorderID = recorderID

        store.deleteFloor(ground)
        #expect(store.project.floors.count == 1)
        #expect(store.project.recorders.isEmpty)
        #expect(store.project.cameras.first?.assignedRecorderID == nil)
        let remaining = try #require(store.currentFloorID)
        store.deleteFloor(remaining)
        #expect(store.project.floors.count == 1)
    }

    @Test("New walls only join walls on the same floor")
    func wallsJoinOnlyTheirFloor() throws {
        let store = floorPlanStore()
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))
        store.addFloor(below: false)
        store.project.walls.removeAll { $0.floorID == store.currentFloorID }
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0.2, y: 0.2), joinRadius: 0.5)
        store.handleCanvasClick(at: CGPoint(x: 5, y: 5), joinRadius: 0.5)
        #expect(store.floorProject.walls.first?.start == CGPoint(x: 0.2, y: 0.2))
    }
}

@Suite("Site photos")
@MainActor
struct SitePhotoTests {
    /// A PNG of the given pixel size.
    private func pngData(width: Int, height: Int) throws -> Data {
        let context = try #require(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.setFillColor(CGColor(red: 0.2, green: 0.5, blue: 0.8, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let image = try #require(context.makeImage())
        return try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
    }

    private func lockedStore() -> ProjectStore {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        return store
    }

    @Test("Imported photos become JPEGs no larger than the size limit, linked and selected")
    func importNormalizesAndLinks() throws {
        let store = lockedStore()
        store.tool = .recorder
        store.handleCanvasClick(at: .zero)
        let recorderID = try #require(store.project.recorders.first?.id)

        let failures = store.addPhotos([try pngData(width: 4000, height: 3000), Data("not an image".utf8)], linkedTo: .recorder(recorderID))
        #expect(failures == 1)
        let photo = try #require(store.project.photos.first)
        #expect(store.project.photos.count == 1)
        #expect(store.selection == .photo(photo.id))
        #expect(store.project.photos(of: .recorder(recorderID)).count == 1)

        let source = try #require(CGImageSourceCreateWithData(photo.imageData as CFData, nil))
        #expect(CGImageSourceGetType(source) as String? == UTType.jpeg.identifier)
        let image = try #require(CGImageSourceCreateImageAtIndex(source, 0, nil))
        #expect(max(image.width, image.height) == SitePhoto.maxPixelSize)
        #expect(store.thumbnail(for: photo) != nil)
    }

    @Test("Pinning places a photo on the current floor with the next canvas click")
    func pinOnCurrentFloor() throws {
        let store = lockedStore()
        store.addPhotos([try pngData(width: 40, height: 30)])
        let photo = try #require(store.project.photos.first)
        store.beginPinning(photo.id)
        store.handleCanvasClick(at: CGPoint(x: 3, y: 4))
        #expect(store.project.photos[0].position == CGPoint(x: 3, y: 4))
        #expect(store.project.photos[0].floorID == store.currentFloorID)
        #expect(store.floorProject.photos.count == 1)
        #expect(store.pendingPhotoPinID == nil)

        store.addFloor(below: false)
        #expect(store.floorProject.photos.isEmpty)
        // Dragging a pin moves it.
        store.currentFloorID = store.project.defaultFloorID
        store.move(.photo(photo.id), to: CGPoint(x: 6, y: 1))
        #expect(store.project.photos[0].position == CGPoint(x: 6, y: 1))
    }

    @Test("Deleting a device keeps its photos but unlinks them")
    func deletingDeviceUnlinksPhotos() throws {
        let store = lockedStore()
        store.tool = .camera
        store.handleCanvasClick(at: .zero)
        let cameraID = try #require(store.project.cameras.first?.id)
        store.addPhotos([try pngData(width: 40, height: 30)], linkedTo: .camera(cameraID))
        store.selection = .camera(cameraID)
        store.deleteSelection()
        #expect(store.project.photos.count == 1)
        #expect(store.project.photos[0].subject == nil)
    }

    @Test("Photos and floors survive save and reopen")
    func photosAndFloorsPersist() throws {
        let store = lockedStore()
        store.addFloor(below: true)
        store.addPhotos([try pngData(width: 40, height: 30)])
        store.project.photos[0].caption = "NVR rack"
        let reopened = try CamPlanFile.decode(try CamPlanFile.encode(store.project))
        #expect(reopened.floors == store.project.floors)
        // Dates are saved to the second, so compare everything else.
        let saved = try #require(reopened.photos.first), original = store.project.photos[0]
        #expect(reopened.photos.count == 1)
        #expect(saved.id == original.id && saved.imageData == original.imageData && saved.caption == "NVR rack")
        #expect(abs(saved.addedAt.timeIntervalSince(original.addedAt)) < 1)
    }
}

@Suite("Cameras on walls, styles, floor heights and plan rotation")
@MainActor
struct CameraMountAndRotationTests {
    private func roomStore() -> ProjectStore {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        store.tool = .wall
        for point in [CGPoint(x: 0, y: 0), CGPoint(x: 10, y: 0), CGPoint(x: 10, y: 8)] { store.handleCanvasClick(at: point) }
        store.tool = .camera
        return store
    }

    @Test("A camera placed near a wall mounts on its face, facing away, below the wall top")
    func placeOnWall() throws {
        let store = roomStore()
        store.handleCanvasClick(at: CGPoint(x: 4, y: 0.4), joinRadius: 0.6)
        let camera = try #require(store.project.cameras.first)
        #expect(camera.mount == .wall)
        #expect(abs(camera.position.x - 4) < 0.001)
        #expect(camera.position.y > 0.07 && camera.position.y < 0.4)   // Off the wall face, room side.
        #expect(abs(camera.panDegrees - 90) < 0.001)                   // Facing into the room (+y).
        #expect(camera.mountingHeightMeters <= 2.8 - 0.3 + 0.0001)
    }

    @Test("Far from walls, or with ⌥ (zero radius), cameras go on a pole; dragging off a wall unmounts")
    func poleAndDragOff() throws {
        let store = roomStore()
        store.handleCanvasClick(at: CGPoint(x: 5, y: 4), joinRadius: 0.6)
        store.handleCanvasClick(at: CGPoint(x: 4, y: 0.3), joinRadius: 0)
        #expect(store.project.cameras.map(\.mount) == [.pole, .pole])

        let id = store.project.cameras[0].id
        store.move(.camera(id), to: CGPoint(x: 9.7, y: 4), wallSnapRadius: 0.6)
        #expect(store.project.cameras[0].mount == .wall)
        #expect(abs(store.project.cameras[0].panDegrees - 180) < 0.001)   // Turned away from the x = 10 wall.
        store.move(.camera(id), to: CGPoint(x: 5, y: 4), wallSnapRadius: 0.6)
        #expect(store.project.cameras[0].mount == .pole)
    }

    @Test("Camera presets set the housing style")
    func presetStyle() {
        var camera = CameraNode(name: "C", position: .zero)
        CameraPreset.library.first { $0.bodyStyle == .dome }?.apply(to: &camera)
        #expect(camera.bodyStyle == .dome)
        CameraPreset.library.first { $0.bodyStyle == .bullet }?.apply(to: &camera)
        #expect(camera.bodyStyle == .bullet)
    }

    @Test("Floors stack right on top of the walls below (no gap); basements go below ground")
    func floorElevations() throws {
        let store = roomStore()
        let ground = try #require(store.currentFloorID)
        let wallHeight = try #require(store.project.walls.first).heightMeters
        store.addFloor(below: false)
        let second = try #require(store.currentFloorID)
        // The next floor starts at the top of the walls, not at the default 3.5 m floor height.
        #expect(store.project.elevationMeters(ofFloor: second) == wallHeight)
        // Setting a floor's height raises its walls to match.
        store.setFloorHeight(ground, to: 4)
        #expect(store.project.walls.filter { $0.floorID == ground }.allSatisfy { $0.heightMeters == 4 })
        #expect(store.project.elevationMeters(ofFloor: second) == 4)
        store.addFloor(below: false)
        let third = try #require(store.currentFloorID)
        store.addFloor(below: true)
        let basement = try #require(store.currentFloorID)
        #expect(store.project.elevationMeters(ofFloor: ground) == 0)
        #expect(store.project.elevationMeters(ofFloor: third) == 4 + wallHeight)
        #expect(store.project.elevationMeters(ofFloor: basement) == -wallHeight)
        // A floor with no walls stacks by its Floor Height.
        store.project.walls.removeAll { $0.floorID == second }
        #expect(store.project.elevationMeters(ofFloor: third) == 4 + Floor.defaultHeightMeters)
    }

    @Test("Rotated plans convert exactly, keep the pivot fixed, and zoom about the pointer")
    func rotatedViewport() {
        var viewport = CanvasViewport(zoom: 1.5, offset: CGPoint(x: 40, y: 20))
        let pivot = CGPoint(x: 300, y: 200)
        let before = viewport.toContent(pivot)
        viewport.setRotation(.pi / 6, pivot: pivot)
        let after = viewport.toContent(pivot)
        #expect(abs(before.x - after.x) < 1e-9 && abs(before.y - after.y) < 1e-9)

        let content = CGPoint(x: 123, y: -45)
        let back = viewport.toContent(viewport.toView(content))
        #expect(abs(back.x - content.x) < 1e-9 && abs(back.y - content.y) < 1e-9)

        let anchor = CGPoint(x: 150, y: 90)
        let underAnchor = viewport.toContent(anchor)
        viewport.zoom(by: 2, anchor: anchor)
        let stillUnder = viewport.toContent(anchor)
        #expect(abs(underAnchor.x - stillUnder.x) < 1e-9 && abs(underAnchor.y - stillUnder.y) < 1e-9)

        // A 90° turn maps content +x to screen +y.
        var quarter = CanvasViewport()
        quarter.setRotation(.pi / 2, pivot: .zero)
        let turned = quarter.toView(CGPoint(x: 10, y: 0))
        #expect(abs(turned.x) < 1e-9 && abs(turned.y - 10) < 1e-9)
    }

    @Test("Floor-plan rotation is saved with the project and normalized")
    func rotationPersists() throws {
        let store = ProjectStore()
        store.setFloorPlanRotation(370, pivot: .zero)
        #expect(store.project.floorPlanRotationDegrees == 10)
        let reopened = ProjectStore(project: try CamPlanFile.decode(try CamPlanFile.encode(store.project)))
        #expect(abs(reopened.floorPlanViewport.rotation - 10 * .pi / 180) < 1e-9)
    }
}

@Suite("Freehand cables and rack equipment")
@MainActor
struct FreehandCableAndRackTests {
    private func store() -> ProjectStore {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        return store
    }

    @Test("Clicking open plan starts a cable; Return (or clicking the last point) ends it there")
    func openCable() throws {
        let store = store()
        store.tool = .cable
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0), joinRadius: 0.3)
        #expect(store.isRoutingCable)
        store.handleCanvasClick(at: CGPoint(x: 5, y: 0), joinRadius: 0.3)
        store.handleCanvasClick(at: CGPoint(x: 5, y: 4), joinRadius: 0.3)
        store.finishOpenCable()
        let run = try #require(store.project.cableRuns.first)
        #expect(run.recorderID == nil && run.cameraID == nil)
        #expect(run.waypoints == [CGPoint(x: 0, y: 0), CGPoint(x: 5, y: 0), CGPoint(x: 5, y: 4)])
        #expect(run.floorID == store.currentFloorID)

        // Double-clicking the last point also ends it.
        store.handleCanvasClick(at: CGPoint(x: 10, y: 10), joinRadius: 0.3)
        store.handleCanvasClick(at: CGPoint(x: 12, y: 10), joinRadius: 0.3)
        store.handleCanvasClick(at: CGPoint(x: 12.1, y: 10), joinRadius: 0.3)
        #expect(store.project.cableRuns.count == 2)
        #expect(!store.isRoutingCable)
    }

    @Test("A freehand cable attaches to the device it ends on, oriented recorder → camera")
    func freehandToDevices() throws {
        let store = store()
        store.addRecorder(at: CGPoint(x: 0, y: 0))
        store.addCamera(at: CGPoint(x: 10, y: 0))
        let recorderID = try #require(store.project.recorders.first?.id)
        let cameraID = try #require(store.project.cameras.first?.id)
        store.tool = .cable

        // Open start → camera.
        store.handleCanvasClick(at: CGPoint(x: 5, y: 5))
        store.handleItemClick(.camera(cameraID))
        let toCamera = try #require(store.project.cableRuns.last)
        #expect(toCamera.recorderID == nil && toCamera.cameraID == cameraID)
        #expect(toCamera.waypoints == [CGPoint(x: 5, y: 5), CGPoint(x: 10, y: 0)])

        // Open start → recorder: the recorder becomes the first point.
        store.handleCanvasClick(at: CGPoint(x: 3, y: 3))
        store.handleCanvasClick(at: CGPoint(x: 3, y: 1))
        store.handleItemClick(.recorder(recorderID))
        let toRecorder = try #require(store.project.cableRuns.last)
        #expect(toRecorder.recorderID == recorderID && toRecorder.cameraID == nil)
        #expect(toRecorder.waypoints == [CGPoint(x: 0, y: 0), CGPoint(x: 3, y: 1), CGPoint(x: 3, y: 3)])

        // Camera → open end: the open end comes first, the camera last.
        store.handleItemClick(.camera(cameraID))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 6))
        store.finishOpenCable()
        let fromCamera = try #require(store.project.cableRuns.last)
        #expect(fromCamera.cameraID == cameraID && fromCamera.recorderID == nil)
        #expect(fromCamera.waypoints == [CGPoint(x: 10, y: 6), CGPoint(x: 10, y: 0)])
        // Still one home run per camera.
        #expect(store.project.cableRuns.count { $0.cameraID == cameraID } == 1)

        // Moving the camera drags only its attached end.
        store.move(.camera(cameraID), to: CGPoint(x: 11, y: 1))
        #expect(store.project.cableRuns.last?.waypoints == [CGPoint(x: 10, y: 6), CGPoint(x: 11, y: 1)])
    }

    @Test("Rack devices keep port documentation when resized and save with the project")
    func rackDevices() throws {
        var device = RackDevice(kind: .networkSwitch, name: "Switch 1", portCount: 8)
        #expect(device.isPoE && device.portCount == 8)
        device.ports[0] = RackPort(connection: "Uplink to NVR")
        device.ports[5] = RackPort(connection: "Cam 3", cameraID: UUID())
        device.portCount = 6
        #expect(device.ports[5].connection == "Cam 3" && device.usedPortCount == 2)
        device.portCount = 4
        #expect(device.usedPortCount == 1)
        device.portCount = 500
        #expect(device.portCount == RackDevice.portCountRange.upperBound)

        var recorder = RecorderNode(name: "NVR", position: .zero)
        recorder.rackDevices = [device, RackDevice(kind: .patchPanel, name: "Panel A", portCount: 24)]
        var project = ProjectModel()
        project.recorders = [recorder]
        let reopened = try CamPlanFile.decode(try CamPlanFile.encode(project))
        #expect(reopened.recorders[0].rackDevices == recorder.rackDevices)
        #expect(reopened.recorders[0].rackDevices[1].isPoE == false)
    }
}

@Suite("Port map import/export, ceiling cameras and solid floors")
@MainActor
struct PortMapAndCeilingTests {
    private func sampleDevices(camera: CameraNode) -> [RackDevice] {
        var poeSwitch = RackDevice(kind: .networkSwitch, name: "PoE Switch, Rack A", portCount: 4)
        poeSwitch.model = "16-port \"PoE+\""
        poeSwitch.ports[0] = RackPort(connection: "Uplink to NVR")
        poeSwitch.ports[2] = RackPort(connection: "Lobby, east wall", cameraID: camera.id)
        var panel = RackDevice(kind: .patchPanel, name: "Panel 1", portCount: 3)
        panel.ports[1] = RackPort(connection: "Office drop 12")
        return [poeSwitch, panel]
    }

    @Test("Port-map CSV round-trips devices, ports, quotes/commas and camera links")
    func csvRoundTrip() throws {
        let camera = CameraNode(name: "Cam 3", position: .zero)
        let devices = sampleDevices(camera: camera)
        let csv = PortMapDocument.csv(for: devices, cameras: [camera])
        let imported = try PortMapDocument.devices(fromCSV: csv, cameras: [camera])
        #expect(imported.count == 2)
        #expect(imported[0].kind == .networkSwitch && imported[0].name == "PoE Switch, Rack A")
        #expect(imported[0].model == devices[0].model && imported[0].isPoE)
        #expect(imported[0].ports == devices[0].ports)
        #expect(imported[1].kind == .patchPanel && imported[1].ports == devices[1].ports)
    }

    @Test("Hand-made CSV with only the key columns imports; bad files explain why")
    func handMadeCSV() throws {
        let text = "Device Type,Device Name,Port,Connected To\nSwitch,Core,1,Firewall\nSwitch,Core,8,AP-2\n"
        let devices = try PortMapDocument.devices(fromCSV: text, cameras: [])
        #expect(devices.count == 1 && devices[0].portCount == 8)
        #expect(devices[0].ports[7].connection == "AP-2")
        #expect(throws: PortMapDocument.ImportError.self) { try PortMapDocument.devices(fromCSV: "a,b\n1,2", cameras: []) }
    }

    @Test("Exported PDFs import back; other PDFs are refused with a clear error")
    func pdfRoundTrip() throws {
        let camera = CameraNode(name: "Cam 3", position: .zero)
        let devices = sampleDevices(camera: camera)
        let pdf = PortMapDocument.pdf(for: devices, recorderName: "Main NVR", projectName: "Test Site", cameras: [camera])
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("portmap-test.pdf")
        try pdf.write(to: url)
        let imported = try PortMapDocument.devices(fromFileAt: url, cameras: [camera])
        #expect(imported.map(\.name) == devices.map(\.name))
        #expect(imported[0].ports == devices[0].ports)

        let foreign = FileManager.default.temporaryDirectory.appendingPathComponent("foreign-test.pdf")
        try SiteReport.makePDF(project: ProjectModel(), options: SiteReportOptions(title: "Other"), underlay: nil).write(to: foreign)
        #expect(throws: PortMapDocument.ImportError.self) { try PortMapDocument.devices(fromFileAt: foreign, cameras: []) }
    }

    @Test("Importing replaces same-named devices and keeps the rest")
    func mergeImport() {
        let existing = [RackDevice(kind: .networkSwitch, name: "Core", portCount: 8), RackDevice(kind: .patchPanel, name: "Panel 1", portCount: 24)]
        var replacement = RackDevice(kind: .networkSwitch, name: "Core", portCount: 24)
        replacement.ports[0] = RackPort(connection: "Firewall")
        let merged = PortMapDocument.merge([replacement, RackDevice(kind: .patchPanel, name: "Panel 2", portCount: 12)], into: existing)
        #expect(merged.map(\.name) == ["Core", "Panel 1", "Panel 2"])
        #expect(merged[0].portCount == 24 && merged[0].id == existing[0].id)
    }

    @Test("Ceiling placement hangs a dome from the floor's ceiling and never snaps to walls")
    func ceilingPlacement() throws {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))
        store.newCameraMount = .ceiling
        store.tool = .camera
        store.handleCanvasClick(at: CGPoint(x: 4, y: 0.3), joinRadius: 0.6)
        let camera = try #require(store.project.cameras.first)
        #expect(camera.mount == .ceiling && camera.bodyStyle == .dome)
        #expect(camera.position == CGPoint(x: 4, y: 0.3))
        #expect(abs(camera.mountingHeightMeters - (2.8 - ProjectStore.ceilingDropRodMeters)) < 0.0001)
        store.move(.camera(camera.id), to: CGPoint(x: 5, y: 0.2), wallSnapRadius: 0.6)
        #expect(store.project.cameras[0].position == CGPoint(x: 5, y: 0.2) && store.project.cameras[0].mount == .ceiling)
    }

    @Test("Wall thickness applies to the current floor and new walls, and shows at true size in 3D")
    func wallThickness() throws {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))
        let ground = try #require(store.currentFloorID)
        store.addFloor(below: false)
        store.currentFloorID = ground

        store.setWallThickness(0.08)  // Differs from the 0.03 m default.
        #expect(store.floorProject.walls.allSatisfy { $0.thicknessMeters == 0.08 })
        #expect(store.project.walls.filter { $0.floorID != ground }.allSatisfy { $0.thicknessMeters == WallSegment.defaultThicknessMeters })
        #expect(store.currentFloorWallThickness == 0.08)
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 5))
        store.handleCanvasClick(at: CGPoint(x: 5, y: 5))
        #expect(store.floorProject.walls.last?.thicknessMeters == 0.08)

        let controller = BlueprintSceneController()
        controller.update(project: store.project, currentFloorID: ground, options: BlueprintOptions(), underlay: nil, selection: nil)
        var wallBoxes: [SCNBox] = []
        controller.scene.rootNode.enumerateHierarchy { node, _ in
            if node.name?.hasPrefix("wall:") == true { node.enumerateHierarchy { child, _ in if let box = child.geometry as? SCNBox, box.height > 1 { wallBoxes.append(box) } } }
        }
        #expect(wallBoxes.contains { abs($0.length - 0.08) < 0.0001 })
    }

    @Test("Solid Floors adds an opaque slab under every level")
    func solidFloors() throws {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))
        store.addFloor(below: false)
        let controller = BlueprintSceneController()
        func slabCount(solid: Bool) -> Int {
            var options = BlueprintOptions()
            options.solidFloors = solid
            controller.update(project: store.project, currentFloorID: store.currentFloorID, options: options, underlay: nil, selection: nil)
            var count = 0
            controller.scene.rootNode.enumerateHierarchy { node, _ in
                if let box = node.geometry as? SCNBox, abs(box.height - 0.2) < 0.0001 { count += 1 }
            }
            return count
        }
        #expect(slabCount(solid: false) == 0)
        #expect(slabCount(solid: true) == 2)
    }
}

@Suite("Doors, doorways and wall thickness")
@MainActor
struct DoorTests {
    /// A locked satellite project with one 10 m wall along +x on the current floor.
    private func storeWithWall() throws -> (ProjectStore, WallSegment) {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))
        return (store, try #require(store.project.walls.first))
    }

    @Test("New walls default to 0.03 m thick")
    func defaultThickness() throws {
        let (_, wall) = try storeWithWall()
        #expect(wall.thicknessMeters == 0.03)
        #expect(WallSegment(start: .zero, end: CGPoint(x: 1, y: 0)).thicknessMeters == 0.03)
    }

    @Test("Add Door puts a door on the clicked wall, and only near a wall")
    func placeDoor() throws {
        let (store, wall) = try storeWithWall()
        store.tool = .door
        store.newDoorKind = .garage
        store.handleCanvasClick(at: CGPoint(x: 6, y: 3), joinRadius: 0.4)   // Too far from the wall.
        #expect(store.project.doors.isEmpty)
        store.handleCanvasClick(at: CGPoint(x: 6, y: 0.2), joinRadius: 0.4)
        let door = try #require(store.project.doors.first)
        #expect(door.wallID == wall.id && door.kind == .garage)
        #expect(door.widthMeters == DoorKind.garage.defaultWidthMeters)
        #expect(abs(door.centerOffsetMeters - 6) < 0.001)
        #expect(store.selection == .door(door.id))
        // Near the wall's end the door is kept fully on the wall.
        store.newDoorKind = .single
        store.handleCanvasClick(at: CGPoint(x: 9.9, y: 0), joinRadius: 0.4)
        #expect(abs(store.project.doors[1].centerOffsetMeters - (10 - 0.45)) < 0.001)
    }

    @Test("Doors slide along their wall and are removed with it")
    func moveAndDelete() throws {
        let (store, wall) = try storeWithWall()
        store.tool = .door
        store.handleCanvasClick(at: CGPoint(x: 3, y: 0), joinRadius: 0.4)
        let id = try #require(store.project.doors.first?.id)
        store.move(.door(id), to: CGPoint(x: 7, y: 2))      // Projected onto the wall.
        #expect(abs(store.project.doors[0].centerOffsetMeters - 7) < 0.001)
        store.move(.door(id), to: CGPoint(x: -5, y: 0))     // Clamped to the wall.
        #expect(abs(store.project.doors[0].centerOffsetMeters - 0.45) < 0.001)
        #expect(store.floorProject.doors.count == 1)
        store.selection = .wall(wall.id)
        store.deleteSelection()
        #expect(store.project.doors.isEmpty)
    }

    @Test("Walls get a gap at each door; cameras see through doorways but not garage doors")
    func gapsAndCoverage() throws {
        let wall = WallSegment(start: CGPoint(x: 0, y: 0), end: CGPoint(x: 10, y: 0))
        let door = Door(wallID: wall.id, kind: .single, widthMeters: 1, centerOffsetMeters: 5)
        let pieces = wall.pieces(cutBy: [door])
        #expect(pieces.count == 2)
        #expect(pieces[0].end == CGPoint(x: 4.5, y: 0) && pieces[1].start == CGPoint(x: 5.5, y: 0))

        var project = ProjectModel()
        project.walls = [wall]
        project.doors = [door]
        // Looking straight through the door from the south: no wall in the way.
        #expect(CoverageGeometry.rayHitDistance(origin: CGPoint(x: 5, y: 3), angle: -.pi / 2, walls: project.wallsForCoverage) == nil)
        project.doors[0].kind = .garage
        #expect(CoverageGeometry.rayHitDistance(origin: CGPoint(x: 5, y: 3), angle: -.pi / 2, walls: project.wallsForCoverage) != nil)
        project.doors[0].kind = .opening
        #expect(CoverageGeometry.rayHitDistance(origin: CGPoint(x: 5, y: 3), angle: -.pi / 2, walls: project.wallsForCoverage) == nil)
    }

    @Test("The swing side and hinge set where the open leaf and its arc are drawn")
    func swingDirection() throws {
        let wall = WallSegment(start: CGPoint(x: 0, y: 0), end: CGPoint(x: 10, y: 0))
        var door = Door(wallID: wall.id, kind: .single, widthMeters: 1, centerOffsetMeters: 5)
        var leaf = try #require(DoorGeometry(door: door, wall: wall)?.leaves(for: door).first)
        #expect(leaf.hinge == CGPoint(x: 4.5, y: 0) && leaf.closedTip == CGPoint(x: 5.5, y: 0))
        #expect(abs(leaf.tip.x - 4.5) < 1e-9 && abs(leaf.tip.y + 1) < 1e-9)   // Left of +x is -y (north).

        door.opensLeft = false
        door.hingeAtStart = false
        leaf = try #require(DoorGeometry(door: door, wall: wall)?.leaves(for: door).first)
        #expect(leaf.hinge == CGPoint(x: 5.5, y: 0))
        #expect(abs(leaf.tip.y - 1) < 1e-9)

        let arc = DoorGeometry.swingArc(hinge: leaf.hinge, tip: leaf.tip, closedTip: leaf.closedTip)
        #expect(abs(arc.first!.x - leaf.tip.x) < 1e-9 && abs(arc.last!.x - leaf.closedTip.x) < 1e-9)
        #expect(arc.allSatisfy { abs(hypot($0.x - leaf.hinge.x, $0.y - leaf.hinge.y) - 1) < 1e-9 })

        door.kind = .double
        #expect(DoorGeometry(door: door, wall: wall)?.leaves(for: door).count == 2)
        door.kind = .garage
        #expect(DoorGeometry(door: door, wall: wall)?.leaves(for: door).isEmpty == true)
    }

    @Test("Windows sit on a sill: wall below and above in 3D, glass cameras see through, saved with the project")
    func windows() throws {
        let (store, wall) = try storeWithWall()
        store.tool = .door
        store.newDoorKind = .doubleWindow
        store.handleCanvasClick(at: CGPoint(x: 5, y: 0), joinRadius: 0.4)
        let window = try #require(store.project.doors.first)
        #expect(window.kind == .doubleWindow && window.widthMeters == 1.8)
        #expect(window.effectiveSillHeightMeters == 0.9 && window.effectiveHeightMeters == 1.2)
        #expect(!window.kind.swings && !window.kind.occludesView)
        // Cameras see through the glass: the wall has a gap there for coverage.
        let hit = CoverageGeometry.rayHitDistance(origin: CGPoint(x: 5, y: 3), angle: -.pi / 2, walls: store.project.wallsForCoverage)
        #expect(hit == nil)

        // 3D: full-height pieces either side, 0.9 m under the sill, 0.7 m over the 2.1 m head.
        let controller = BlueprintSceneController()
        controller.update(project: store.project, currentFloorID: store.currentFloorID, options: BlueprintOptions(), underlay: nil, selection: nil)
        var heights: [CGFloat] = []
        controller.scene.rootNode.enumerateHierarchy { node, _ in
            if node.name == "wall:\(wall.id.uuidString)" {
                for child in node.childNodes { if let box = child.geometry as? SCNBox, box.height > 0.1 { heights.append(box.height) } }
            }
        }
        #expect(heights.contains { abs($0 - 0.9) < 0.001 })
        #expect(heights.contains { abs($0 - 0.7) < 0.001 })
        #expect(heights.filter { abs($0 - 2.8) < 0.001 }.count == 2)

        store.project.doors[0].sillHeightMeters = 1.1
        let reopened = try CamPlanFile.decode(try CamPlanFile.encode(store.project))
        #expect(reopened.doors[0].kind == .doubleWindow && reopened.doors[0].effectiveSillHeightMeters == 1.1)
        // Doors still start at the floor.
        #expect(Door(wallID: wall.id, centerOffsetMeters: 2).effectiveSillHeightMeters == 0)
    }

    @Test("Right-click undo removes the last walls placed and continues the chain from there")
    func removeLastWall() throws {
        let (store, first) = try storeWithWall()   // Wall tool, chain at (10, 0).
        store.handleCanvasClick(at: CGPoint(x: 10, y: 6))
        store.handleCanvasClick(at: CGPoint(x: 0, y: 6))
        #expect(store.project.walls.count == 3)
        store.removeLastPlacedWall()
        #expect(store.project.walls.count == 2)
        #expect(store.pendingWallStart == CGPoint(x: 10, y: 6))
        store.handleCanvasClick(at: CGPoint(x: 4, y: 9))   // Carries on from the restored corner.
        #expect(store.project.walls.last?.start == CGPoint(x: 10, y: 6))
        store.removeLastPlacedWall()
        store.removeLastPlacedWall()
        store.removeLastPlacedWall()
        #expect(store.project.walls.isEmpty && !store.canRemoveLastWall)
        // Only walls from this Draw Wall session: switching tools forgets them.
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 5, y: 0))
        store.tool = .select
        store.tool = .wall
        #expect(!store.canRemoveLastWall)
        _ = first
    }

    @Test("Clicking a window with Add Door / Window copies its type, size and sill to new ones")
    func copyWindow() throws {
        let (store, _) = try storeWithWall()
        store.tool = .door
        store.newDoorKind = .window
        store.handleCanvasClick(at: CGPoint(x: 3, y: 0), joinRadius: 0.4)
        let id = try #require(store.project.doors.first?.id)
        store.project.doors[0].widthMeters = 1.4
        store.project.doors[0].heightMeters = 0.8
        store.project.doors[0].sillHeightMeters = 1.3
        store.newDoorKind = .single
        store.handleItemClick(.door(id))
        #expect(store.newDoorKind == .window)
        store.handleCanvasClick(at: CGPoint(x: 8, y: 0), joinRadius: 0.4)
        let copy = try #require(store.project.doors.last)
        #expect(copy.id != id && copy.kind == .window)
        #expect(copy.widthMeters == 1.4 && copy.heightMeters == 0.8 && copy.sillHeightMeters == 1.3)
        // Picking another type places standard ones again.
        store.newDoorKind = .double
        store.handleCanvasClick(at: CGPoint(x: 5.5, y: 0), joinRadius: 0.4)
        #expect(store.project.doors.last?.widthMeters == DoorKind.double.defaultWidthMeters)
    }

    @Test("3D cuts the opening with a header and draws the door")
    func doorIn3D() throws {
        let (store, wall) = try storeWithWall()
        store.tool = .door
        store.handleCanvasClick(at: CGPoint(x: 5, y: 0), joinRadius: 0.4)
        let door = try #require(store.project.doors.first)
        let controller = BlueprintSceneController()
        controller.update(project: store.project, currentFloorID: store.currentFloorID, options: BlueprintOptions(), underlay: nil, selection: nil)
        var wallHeights: [CGFloat] = [], doorNodes = 0
        controller.scene.rootNode.enumerateHierarchy { node, _ in
            if node.name == "wall:\(wall.id.uuidString)" {
                for child in node.childNodes { if let box = child.geometry as? SCNBox, box.height > 0.1 { wallHeights.append(box.height) } }
            }
            if node.name == "door:\(door.id.uuidString)" { doorNodes += 1 }
        }
        // Two full-height pieces either side plus the header above the 2.1 m door.
        #expect(wallHeights.filter { abs($0 - 2.8) < 0.001 }.count == 2)
        #expect(wallHeights.contains { abs($0 - 0.7) < 0.001 })
        #expect(doorNodes == 1)
    }

    @Test("Finishing a wall chain keeps the walls and stops drawing; the next click starts fresh")
    func finishWalls() throws {
        let (store, _) = try storeWithWall()
        store.handleCanvasClick(at: CGPoint(x: 10, y: 6))
        #expect(store.pendingWallStart == CGPoint(x: 10, y: 6))
        store.finishWallChain()
        #expect(store.pendingWallStart == nil)
        #expect(store.project.walls.count == 2)
        store.handleCanvasClick(at: CGPoint(x: 20, y: 20))
        #expect(store.project.walls.count == 2)            // Just starts a new chain.
        #expect(store.pendingWallStart == CGPoint(x: 20, y: 20))
    }

    @Test("Door height sets the 3D header and saves with the project")
    func doorHeight() throws {
        let (store, wall) = try storeWithWall()
        store.tool = .door
        store.handleCanvasClick(at: CGPoint(x: 5, y: 0), joinRadius: 0.4)
        #expect(store.project.doors[0].effectiveHeightMeters == 2.1)
        store.project.doors[0].heightMeters = 2.4
        let controller = BlueprintSceneController()
        controller.update(project: store.project, currentFloorID: store.currentFloorID, options: BlueprintOptions(), underlay: nil, selection: nil)
        var heights: [CGFloat] = []
        controller.scene.rootNode.enumerateHierarchy { node, _ in
            if node.name == "wall:\(wall.id.uuidString)" {
                for child in node.childNodes { if let box = child.geometry as? SCNBox, box.height > 0.1 { heights.append(box.height) } }
            }
        }
        #expect(heights.contains { abs($0 - 0.4) < 0.001 })   // 2.8 m wall over a 2.4 m door.
        let reopened = try CamPlanFile.decode(try CamPlanFile.encode(store.project))
        #expect(reopened.doors[0].heightMeters == 2.4)
    }

    @Test("The door height slider changes the 3D door on full walls, low fences and doorways", arguments: [WallKind.fullWall, .lowFence, .doorway])
    func doorHeightOnEveryWallKind(kind: WallKind) throws {
        let (store, wall) = try storeWithWall()
        store.project.walls[0].kind = kind
        store.tool = .door
        store.handleCanvasClick(at: CGPoint(x: 5, y: 0), joinRadius: 0.4)
        let doorID = try #require(store.project.doors.first?.id)
        let door = try #require(store.binding(for: doorID, in: \.doors))

        /// Top of the door leaves in 3D after setting the height like the inspector slider does.
        func leafTop(at height: Double) throws -> Double {
            door.wrappedValue.heightMeters = height
            let controller = BlueprintSceneController()
            controller.update(project: store.project, currentFloorID: store.currentFloorID, options: BlueprintOptions(), underlay: nil, selection: nil)
            let node = try #require(controller.scene.rootNode.childNode(withName: "door:\(doorID.uuidString)", recursively: true))
            return node.childNodes.compactMap { child -> Double? in
                guard let box = child.geometry as? SCNBox else { return nil }
                return Double(child.simdWorldPosition.y) + Double(box.height) / 2
            }.max() ?? 0
        }
        let low = try leafTop(at: 1.8), high = try leafTop(at: 2.4)
        #expect(abs(low - 1.78) < 0.01 && abs(high - 2.38) < 0.01, "\(kind): \(low) → \(high)")
        #expect(wall.heightMeters >= 2.4)
    }

    @Test("Doorway walls drawn with Draw Wall don't block coverage and draw a floor threshold in 3D")
    func doorwayWallKind() throws {
        let (store, _) = try storeWithWall()
        store.newWallKind = .doorway
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 5))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 5))
        let doorway = try #require(store.project.walls.last)
        #expect(doorway.kind == .doorway && !doorway.kind.occludesView)
        // Through the doorway (y = 5) only the full wall at y = 0 stops the ray.
        let hit = CoverageGeometry.rayHitDistance(origin: CGPoint(x: 5, y: 8), angle: -.pi / 2, walls: store.project.wallsForCoverage)
        #expect(abs((hit ?? 0) - 8) < 0.001)

        let controller = BlueprintSceneController()
        controller.update(project: store.project, currentFloorID: store.currentFloorID, options: BlueprintOptions(), underlay: nil, selection: nil)
        var strips = 0
        controller.scene.rootNode.enumerateHierarchy { node, _ in
            if node.name == "wall:\(doorway.id.uuidString)" { strips = node.childNodes.count }
        }
        #expect(strips > 5)
    }
}

@Suite("Satellite wall placement")
@MainActor
struct SatelliteWallTests {
    private func lockedMapStore() -> ProjectStore {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        store.tool = .wall
        return store
    }

    @Test("Locking the map enables placement and anchors the origin")
    func lockEnablesPlacement() {
        let store = lockedMapStore()
        #expect(store.isMapLocked)
        #expect(store.project.mapOrigin != nil)
        #expect(store.canPlaceItems)
    }

    @Test("Clicks on a locked map create chained walls")
    func clicksCreateWalls() {
        let store = lockedMapStore()
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 5))
        #expect(store.project.walls.count == 2)
        #expect(store.project.walls[1].start == CGPoint(x: 10, y: 0))
    }

    @Test("A new wall point joins a nearby wall endpoint")
    func joinsEndpoint() {
        let store = lockedMapStore()
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0), joinRadius: 0.5)
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0), joinRadius: 0.5)
        store.tool = .wall  // restart the chain elsewhere
        store.handleCanvasClick(at: CGPoint(x: 10.2, y: 4), joinRadius: 0.5)
        store.handleCanvasClick(at: CGPoint(x: 0.3, y: 0.2), joinRadius: 0.5)
        #expect(store.project.walls.count == 2)
        #expect(store.project.walls[1].end == CGPoint(x: 0, y: 0))
    }

    @Test("A new wall point joins the body of a wall for a T-junction")
    func joinsBody() {
        let store = lockedMapStore()
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0), joinRadius: 0.5)
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0), joinRadius: 0.5)
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 5, y: 4), joinRadius: 0.5)
        store.handleCanvasClick(at: CGPoint(x: 5.2, y: 0.3), joinRadius: 0.5)
        #expect(store.project.walls.count == 2)
        #expect(store.project.walls[1].end == CGPoint(x: 5.2, y: 0))
    }

    @Test("Clicking back on the first corner closes the shape and ends the chain")
    func closesShape() {
        let store = lockedMapStore()
        for point in [CGPoint(x: 0, y: 0), CGPoint(x: 10, y: 0), CGPoint(x: 10, y: 10), CGPoint(x: 0.3, y: 0.2)] {
            store.handleCanvasClick(at: point, joinRadius: 0.5)
        }
        #expect(store.project.walls.count == 3)
        #expect(store.project.walls[2].end == CGPoint(x: 0, y: 0))
        #expect(store.pendingWallStart == nil)
    }

    @Test("Picking an editing tool leaves the map unlocked; items can still be placed")
    func editingToolKeepsMapUnlocked() {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.tool = .cable
        #expect(!store.isMapLocked && store.canPlaceItems)
    }

    @Test("A camera can be wired to a recorder on another floor")
    func crossFloorCable() throws {
        let store = lockedMapStore()
        store.tool = .recorder
        store.handleCanvasClick(at: .zero)
        let recorderID = try #require(store.project.recorders.first?.id)
        store.addFloor(below: false)
        store.tool = .camera
        store.handleCanvasClick(at: CGPoint(x: 6, y: 2))
        let cameraID = try #require(store.project.cameras.first?.id)

        store.tool = .cable
        #expect(store.otherFloorsDevices.recorders.map(\.id) == [recorderID])
        store.handleItemClick(.camera(cameraID))
        store.handleItemClick(.recorder(recorderID))
        let run = try #require(store.project.cableRuns.first)
        #expect(run.recorderID == recorderID && run.cameraID == cameraID)
        #expect(run.floorID == store.currentFloorID)  // Drawn on the camera's floor.
        #expect(store.project.camera(id: cameraID)?.assignedRecorderID == recorderID)
    }

    @Test("Walls, cameras and recorders are placed on an unlocked map, anchoring it on first use")
    func unlockedMapPlacement() throws {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        #expect(store.project.mapOrigin == nil)
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))
        #expect(!store.isMapLocked)
        #expect(store.project.walls.count == 1)
        let origin = try #require(store.project.mapOrigin)
        #expect(abs(origin.latitude - 40.7) < 1e-9)
        store.finishWallChain()
        store.tool = .camera
        store.handleCanvasClick(at: CGPoint(x: 5, y: 5))
        store.tool = .recorder
        store.handleCanvasClick(at: CGPoint(x: 2, y: 2))
        #expect(store.project.cameras.count == 1 && store.project.recorders.count == 1)
        // Unlocking mid-drawing keeps the chain going.
        store.lockMap()
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 20, y: 0))
        store.unlockMap()
        store.handleCanvasClick(at: CGPoint(x: 20, y: 10))
        #expect(store.project.walls.count == 2)
    }
}

@Suite("Camera optics")
struct CameraOpticsTests {
    @Test("HFOV is exactly 90° when sensor width equals 2f")
    func horizontalFOVRightAngle() {
        // 1/2.8" width 5.6 mm at 2.8 mm → 2·atan(1) = 90°
        let hfov = CameraOpticsCalculator.horizontalFOVDegrees(sensorWidthMM: 5.6, focalLengthMM: 2.8)
        #expect(isApprox(hfov, 90))
    }

    @Test("HFOV, VFOV and diagonal FOV for a 1/3\" sensor at 4 mm")
    func fullFieldOfView() {
        let fov = CameraOpticsCalculator.fieldOfView(sensor: .oneThird, focalLengthMM: 4)
        #expect(isApprox(fov.horizontalDegrees, 61.93))  // 2·atan(4.8/8)
        #expect(isApprox(fov.verticalDegrees, 48.46))    // 2·atan(3.6/8)
        #expect(isApprox(fov.diagonalDegrees, 73.74))    // 2·atan(6.0/8)
    }

    @Test("FOV narrows as focal length increases")
    func fovDecreasesWithFocalLength() {
        let fovs = FocalLengthPresets.millimeters.map {
            CameraOpticsCalculator.fieldOfView(sensor: .oneOverTwoPointEight, focalLengthMM: $0).horizontalDegrees
        }
        #expect(fovs == fovs.sorted(by: >))
    }

    @Test("Invalid optics inputs return zero instead of NaN")
    func invalidInputs() {
        #expect(CameraOpticsCalculator.horizontalFOVDegrees(sensorWidthMM: 5.6, focalLengthMM: 0) == 0)
        #expect(CameraOpticsCalculator.maxDistanceMeters(
            forPixelsPerMeter: 0, horizontalPixels: 1920, sensorWidthMM: 5.6, focalLengthMM: 2.8) == 0)
    }

    @Test("DORI distances for 1080p, 1/2.8\", 2.8 mm")
    func doriDistances() {
        // d = Hpx·f / (w·PPM) = 1920·2.8 / (5.6·PPM) = 960 / PPM
        let dori = CameraOpticsCalculator.doriDistances(
            sensor: .oneOverTwoPointEight, focalLengthMM: 2.8, resolution: .p1080)
        #expect(isApprox(dori.detection, 38.4))
        #expect(isApprox(dori.observation, 15.36))
        #expect(isApprox(dori.recognition, 7.68))
        #expect(isApprox(dori.identification, 3.84))
    }

    @Test("Pixel density at the DORI distance equals the threshold", arguments: DORILevel.allCases)
    func doriRoundTrip(level: DORILevel) {
        let distance = CameraOpticsCalculator.maxDistanceMeters(
            forPixelsPerMeter: level.pixelsPerMeter, horizontalPixels: 3840, sensorWidthMM: 7.18, focalLengthMM: 6)
        let ppm = CameraOpticsCalculator.pixelsPerMeter(
            atDistance: distance, horizontalPixels: 3840, sensorWidthMM: 7.18, focalLengthMM: 6)
        #expect(isApprox(ppm, level.pixelsPerMeter, tolerance: 1e-9))
    }

    @Test("PPM ↔ PPF conversion")
    func ppfConversion() {
        #expect(isApprox(DORILevel.identification.pixelsPerFoot, 76.2))
        #expect(isApprox(CameraOpticsCalculator.ppmFromPPF(76.2), 250))
    }

    @Test("CameraNode exposes optics from its own configuration")
    func cameraNodeOptics() {
        let camera = CameraNode(name: "Driveway", position: .zero, focalLengthMM: 2.8, sensorFormat: .oneOverTwoPointEight)
        #expect(isApprox(camera.fieldOfView.horizontalDegrees, 90))
        #expect(isApprox(camera.doriDistances.identification, 3.84))
    }
}

@Suite("Cable runs")
struct CableRunTests {
    private let recorderID = UUID()
    private let cameraID = UUID()

    @Test("Polyline length with bends, vertical run and default 10% slack")
    func totalLength() {
        let run = CableRun(
            recorderID: recorderID, cameraID: cameraID,
            waypoints: [CGPoint(x: 0, y: 0), CGPoint(x: 3, y: 0), CGPoint(x: 3, y: 4)],
            verticalRunMeters: 3)
        #expect(isApprox(run.routedLengthMeters, 10))  // 3 + 4 + 3
        #expect(isApprox(run.totalLengthMeters, 11))   // +10%
        #expect(isApprox(run.totalLengthFeet, 36.089))
    }

    @Test("Diagonal segment uses Euclidean distance; zero slack adds nothing")
    func diagonalNoSlack() {
        let run = CableRun(
            recorderID: recorderID, cameraID: cameraID,
            waypoints: [CGPoint(x: 1, y: 1), CGPoint(x: 4, y: 5)],
            slackPercentage: 0)
        #expect(isApprox(run.totalLengthMeters, 5))
    }

    @Test("Fewer than two waypoints yields zero length")
    func emptyRoute() {
        #expect(CableRun(recorderID: recorderID, cameraID: cameraID).totalLengthMeters == 0)
        #expect(CableRun(recorderID: recorderID, cameraID: cameraID, waypoints: [.zero]).totalLengthMeters == 0)
    }

    @Test("Snapping endpoints follows moved nodes and keeps bends")
    func snapEndpoints() {
        var project = ProjectModel()
        let recorder = RecorderNode(name: "Rack", position: CGPoint(x: 0, y: 0))
        var camera = CameraNode(name: "Gate", position: CGPoint(x: 10, y: 0))
        project.recorders = [recorder]
        project.cameras = [camera]
        project.cableRuns = [CableRun(recorderID: recorder.id, cameraID: camera.id)]

        project.snapCableEndpoints()
        #expect(isApprox(project.cableRuns[0].routedLengthMeters, 10))

        project.cableRuns[0].waypoints.insert(CGPoint(x: 10, y: 5), at: 1)
        camera.position = CGPoint(x: 10, y: 10)
        project.cameras = [camera]
        project.snapCableEndpoints()
        // (0,0)→(10,5)→(10,10)
        #expect(isApprox(project.cableRuns[0].routedLengthMeters, 125.0.squareRoot() + 5))
    }
}

@Suite("Canvas viewport")
@MainActor
struct CanvasViewportTests {
    private func isApprox(_ a: CGPoint, _ b: CGPoint, tolerance: CGFloat = 1e-9) -> Bool {
        abs(a.x - b.x) <= tolerance && abs(a.y - b.y) <= tolerance
    }

    @Test("View ↔ content conversion round-trips at any zoom and pan",
          arguments: [(0.1, CGPoint(x: 0, y: 0)), (1, CGPoint(x: 37, y: -12)), (3.7, CGPoint(x: -812.5, y: 240)), (8, CGPoint(x: 5, y: 5))])
    func roundTrip(zoom: CGFloat, offset: CGPoint) {
        let viewport = CanvasViewport(zoom: zoom, offset: offset)
        let content = CGPoint(x: 413.25, y: 977.5)
        #expect(isApprox(viewport.toContent(viewport.toView(content)), content, tolerance: 1e-9))
    }

    @Test("Zooming keeps the content under the pointer fixed")
    func zoomAnchoredUnderPointer() {
        var viewport = CanvasViewport(zoom: 1.3, offset: CGPoint(x: 40, y: -25))
        let pointer = CGPoint(x: 512, y: 300)
        let contentUnderPointer = viewport.toContent(pointer)

        for factor in [1.12, 1.12, 0.6, 2.5, 0.9] as [CGFloat] {
            viewport.zoom(by: factor, anchor: pointer)
            #expect(isApprox(viewport.toView(contentUnderPointer), pointer, tolerance: 1e-6))
        }
    }

    @Test("Zoom clamps to 10%–800% and stays anchored at the limit")
    func zoomClamped() {
        var viewport = CanvasViewport()
        let pointer = CGPoint(x: 100, y: 80)
        let anchored = viewport.toContent(pointer)

        viewport.zoom(by: 1000, anchor: pointer)
        #expect(viewport.zoom == 8)
        #expect(isApprox(viewport.toView(anchored), pointer, tolerance: 1e-6))

        viewport.zoom(by: 0.0001, anchor: pointer)
        #expect(viewport.zoom == 0.1)
        #expect(isApprox(viewport.toView(anchored), pointer, tolerance: 1e-6))
    }

    @Test("Panning moves content without changing scale")
    func pan() {
        var viewport = CanvasViewport(zoom: 2, offset: .zero)
        viewport.pan(by: CGSize(width: 30, height: -10))
        #expect(viewport.toView(CGPoint(x: 10, y: 10)) == CGPoint(x: 50, y: 10))
        #expect(viewport.zoom == 2)
    }

    @Test("Fit centers the content inside the view")
    func fit() {
        var viewport = CanvasViewport()
        viewport.fit(contentSize: CGSize(width: 1200, height: 800), in: CGSize(width: 600, height: 600), fillFraction: 1)
        #expect(viewport.zoom == 0.5)
        #expect(viewport.viewRect(forContentSize: CGSize(width: 1200, height: 800)) == CGRect(x: 0, y: 100, width: 600, height: 400))
    }

    @Test("Constrain keeps part of the content on screen")
    func constrain() {
        var viewport = CanvasViewport(zoom: 1, offset: CGPoint(x: -5000, y: 9000))
        viewport.constrain(contentSize: CGSize(width: 1000, height: 1000), viewSize: CGSize(width: 800, height: 600), margin: 64)
        #expect(viewport.offset == CGPoint(x: 64 - 1000, y: 600 - 64))
    }

    @Test("Floor-plan projection is exact at any zoom and pan", arguments: [0.1, 0.75, 2.4, 8] as [CGFloat])
    func projectionAccuracy(zoom: CGFloat) {
        var viewport = CanvasViewport()
        viewport.setZoom(zoom, anchor: CGPoint(x: 333, y: 222))
        viewport.pan(by: CGSize(width: -147, height: 89))
        let projection = CanvasProjection.floorPlan(pixelsPerMeter: 42.5, viewport: viewport)

        let meters = CGPoint(x: 12.34, y: 5.67)
        let view = projection.toView(meters)!
        #expect(isApprox(projection.toMeters(view)!, meters, tolerance: 1e-9))
        // 1 m on the plan spans pixelsPerMeter × zoom view points.
        let oneMeterRight = projection.toView(CGPoint(x: meters.x + 1, y: meters.y))!
        #expect(abs((oneMeterRight.x - view.x) - 42.5 * viewport.zoom) < 1e-9)
    }

    @Test("Reference-line calibration gives the same scale at any zoom and pan",
          arguments: [(0.2, CGSize(width: 0, height: 0)), (1, CGSize(width: 300, height: -40)), (5.5, CGSize(width: -2200, height: -900))])
    func calibrationIndependentOfViewport(zoom: CGFloat, pan: CGSize) {
        // A 400 px line on the image (from (100, 100) to (500, 100) px) that's really 10 m long.
        var viewport = CanvasViewport()
        viewport.setZoom(zoom, anchor: .zero)
        viewport.pan(by: pan)
        let store = ProjectStore()
        let projection = CanvasProjection.floorPlan(pixelsPerMeter: store.project.pixelsPerMeter, viewport: viewport)

        // Simulate the user clicking both endpoints on screen.
        let clickA = viewport.toView(CGPoint(x: 100, y: 100))
        let clickB = viewport.toView(CGPoint(x: 500, y: 100))
        store.tool = .reference
        store.handleCanvasClick(at: projection.toMeters(clickA)!)
        store.handleCanvasClick(at: projection.toMeters(clickB)!)
        store.referenceLength = 10
        store.referenceUnit = .meters
        store.applyCalibration()

        #expect(abs(store.project.pixelsPerMeter - 40) < 1e-9)  // 400 px / 10 m
    }
}

@Suite("Coverage geometry & routing")
@MainActor
struct CoverageAndRoutingTests {
    private let wallAtX5 = WallSegment(start: CGPoint(x: 5, y: -10), end: CGPoint(x: 5, y: 10))

    @Test("Ray stops at a full wall")
    func rayHitsWall() {
        let hit = CoverageGeometry.rayHitDistance(origin: .zero, angle: 0, walls: [wallAtX5])
        #expect(isApprox(hit ?? -1, 5))
        #expect(CoverageGeometry.rayHitDistance(origin: .zero, angle: .pi, walls: [wallAtX5]) == nil)
    }

    @Test("Doorways and low fences don't occlude", arguments: [WallKind.doorway, .lowFence])
    func nonOccludingWalls(kind: WallKind) {
        var wall = wallAtX5
        wall.kind = kind
        #expect(CoverageGeometry.rayHitDistance(origin: .zero, angle: 0, walls: [wall]) == nil)
    }

    @Test("Blind zone under the camera follows height, tilt and VFOV")
    func nearBlindRadius() {
        // Bottom edge at 30° + 30° = 60° below horizontal → 3 / tan(60°) ≈ 1.732 m.
        let radius = CoverageGeometry.nearBlindRadius(mountHeightMeters: 3, tiltDegrees: 30, verticalFOVDegrees: 60)
        #expect(isApprox(radius, 3 / 3.0.squareRoot(), tolerance: 1e-9))
        #expect(CoverageGeometry.nearBlindRadius(mountHeightMeters: 3, tiltDegrees: 80, verticalFOVDegrees: 30) == 0)
    }

    @Test("DORI bands are contiguous, ordered, and capped at max range")
    func bands() {
        // Zero height removes the ground blind zone so the first band starts at the camera.
        let camera = CameraNode(name: "Cam", position: .zero, mountingHeightMeters: 0, tiltDegrees: 0, focalLengthMM: 2.8,
                                sensorFormat: .oneOverTwoPointEight, resolution: .p1080, maxIRRangeMeters: 20)
        let bands = CoverageGeometry.bands(for: camera)
        #expect(bands.map(\.level) == [.identification, .recognition, .observation, .detection])
        #expect(isApprox(bands[0].outerRadius, 3.84))
        #expect(isApprox(bands[1].outerRadius, 7.68))
        #expect(isApprox(bands[2].outerRadius, 15.36))
        #expect(bands[3].outerRadius == 20)  // Detection (38.4 m) capped by IR range.
        for (a, b) in zip(bands, bands.dropFirst()) { #expect(a.outerRadius == b.innerRadius) }
    }

    @Test("Coverage cone is clipped at a full wall but passes a doorway")
    func coverageClipping() {
        let camera = CameraNode(name: "Cam", position: .zero, mountingHeightMeters: 0, panDegrees: 0, tiltDegrees: 0, maxIRRangeMeters: 30)
        let clipped = CoverageGeometry.coverage(for: camera, walls: [wallAtX5])
        let maxX = clipped.flatMap(\.points).map(\.x).max() ?? 0
        #expect(maxX <= 5 + 1e-6)

        var doorway = wallAtX5
        doorway.kind = .doorway
        let open = CoverageGeometry.coverage(for: camera, walls: [doorway])
        #expect((open.flatMap(\.points).map(\.x).max() ?? 0) > 20)
    }

    @Test("Wall corners inside the FOV get exact shadow edges")
    func shadowEdgeSamples() {
        let wall = WallSegment(start: CGPoint(x: 5, y: 1), end: CGPoint(x: 5, y: 3))
        let angles = CoverageGeometry.sampleAngles(origin: .zero, panRadians: 0, halfFOVRadians: .pi / 4,
                                                   walls: [wall], maxRange: 30)
        let cornerAngle = atan2(1.0, 5.0)
        #expect(angles.contains { abs($0 - cornerAngle) < 2e-4 && $0 < cornerAngle })
        #expect(angles.contains { abs($0 - cornerAngle) < 2e-4 && $0 > cornerAngle })
        #expect(angles == angles.sorted())
    }

    @Test("Route points snap to clean 45° bends")
    func snapping() {
        let snappedFlat = RouteGeometry.snap(CGPoint(x: 10, y: 1), from: .zero)
        #expect(abs(snappedFlat.y) < 1e-9 && isApprox(Double(snappedFlat.x), 10))
        let snappedDiagonal = RouteGeometry.snap(CGPoint(x: 10, y: 9), from: .zero)
        #expect(abs(snappedDiagonal.x - snappedDiagonal.y) < 1e-9)
        let snappedVertical = RouteGeometry.snap(CGPoint(x: 11, y: -20), from: CGPoint(x: 10, y: 0))
        #expect(abs(snappedVertical.x - 10) < 1e-9)
    }

    @Test("Polyline midpoint is measured by length")
    func midpoint() {
        let points = [CGPoint(x: 0, y: 0), CGPoint(x: 6, y: 0), CGPoint(x: 6, y: 2)]
        #expect(RouteGeometry.midpoint(of: points) == CGPoint(x: 4, y: 0))
    }

    @Test("Route Cable: recorder → snapped bend → camera links the camera and replaces old runs")
    func routeCableWorkflow() throws {
        var project = ProjectModel()
        let recorder = RecorderNode(name: "NVR", position: CGPoint(x: 0, y: 0))
        let camera = CameraNode(name: "Gate", position: CGPoint(x: 10, y: 10))
        project.recorders = [recorder]
        project.cameras = [camera]
        let store = ProjectStore(project: project)
        store.project.canvasMode = .map
        store.project.mapOrigin = GeoCoordinate(latitude: 40, longitude: -73)
        store.isMapLocked = true  // Enables placement without a floor-plan image.

        store.tool = .cable
        store.handleItemClick(.recorder(recorder.id))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0.4), snapAngle: true)  // ⇧ snaps to (10, 0).
        store.handleItemClick(.camera(camera.id))

        let run = try #require(store.project.cableRuns.first)
        #expect(run.waypoints == [CGPoint(x: 0, y: 0), CGPoint(x: 10, y: 0), CGPoint(x: 10, y: 10)])
        #expect(store.project.cameras[0].assignedRecorderID == recorder.id)
        #expect(store.project.cameras[0].channelNumber == 1)

        // Start a second route from the existing bend (junction) to the same camera: replaces the run.
        store.tool = .cable
        store.startCableFromJunction(cableID: run.id, waypointIndex: 1)
        store.handleItemClick(.camera(camera.id))
        #expect(store.project.cableRuns.count == 1)
        #expect(store.project.cableRuns[0].waypoints.first == recorder.position)
    }

    @Test("Aiming a camera sets yaw toward the target, with optional snapping")
    func aimCamera() {
        let camera = CameraNode(name: "Cam", position: .zero)
        let store = ProjectStore(project: ProjectModel(cameras: [camera]))
        store.aimCamera(camera.id, toward: CGPoint(x: 0, y: 5))
        #expect(isApprox(store.project.cameras[0].panDegrees, 90))
        store.aimCamera(camera.id, toward: CGPoint(x: 10, y: 3), snapDegrees: 15)
        #expect(store.project.cameras[0].panDegrees == 15)
    }
}

@Suite("3D blueprint geometry")
@MainActor
struct BlueprintGeometryTests {
    private func isApprox(_ a: SIMD3<Float>, _ b: SIMD3<Float>, tolerance: Float = 1e-4) -> Bool {
        simd_distance(a, b) <= tolerance
    }

    @Test("Plan → scene mapping keeps x, puts plan y on scene z, and height on y")
    func scenePoint() {
        #expect(BlueprintGeometry.scenePoint(CGPoint(x: 3, y: 7), height: 2.5) == SIMD3<Float>(3, 2.5, 7))
    }

    @Test("Camera basis follows yaw and downward tilt", arguments: [0.0, 90, 135, -45])
    func cameraBasis(pan: Double) {
        let basis = BlueprintGeometry.cameraBasis(panDegrees: pan, tiltDegrees: 30)
        let pan = pan * .pi / 180
        // Horizontal heading matches the plan yaw; pitch is 30° down.
        #expect(abs(Double(atan2(basis.forward.z, basis.forward.x)) - CoverageGeometry.normalized(pan)) < 1e-5)
        #expect(abs(Double(basis.forward.y) + sin(30 * .pi / 180)) < 1e-5)
        // Orthonormal, no roll.
        #expect(abs(simd_dot(basis.forward, basis.right)) < 1e-5)
        #expect(abs(basis.right.y) < 1e-6)
        #expect(basis.up.y > 0)
    }

    @Test("Frustum center hits the ground at h / tan(tilt), corners are symmetric")
    func frustumGroundHits() {
        // 3 m high, 45° tilt, square-ish sensor; looking along +x.
        let camera = CameraNode(name: "Cam", position: .zero, mountingHeightMeters: 3, panDegrees: 0, tiltDegrees: 45,
                                focalLengthMM: 4, sensorFormat: .custom(widthMM: 4, heightMM: 2))
        let corners = BlueprintGeometry.frustumCorners(for: camera, maxDistance: 1000)
        #expect(corners.count == 4)
        // Every corner of a downward-looking camera with a modest VFOV lands on the floor.
        for corner in corners { #expect(abs(corner.y) < 1e-4) }
        // Left/right symmetry about the camera's heading (plan x axis).
        #expect(abs(corners[0].z + corners[1].z) < 1e-4)
        #expect(abs(corners[3].z + corners[2].z) < 1e-4)
        // The bottom edge lands nearer than the top edge.
        #expect(corners[3].x < corners[0].x)
        // Bottom edge: 45° + VFOV/2 below horizontal at the center column.
        let vHalf = camera.fieldOfView.verticalDegrees / 2
        let expectedNear = 3 / tan((45 + vHalf) * .pi / 180)
        let bottomMidX = Double(corners[2].x + corners[3].x) / 2
        #expect(bottomMidX > expectedNear - 1e-3)  // Corners sit slightly farther out than the center ray.
    }

    @Test("Frustum rays above the horizon stop at max distance")
    func frustumAboveHorizon() {
        let camera = CameraNode(name: "Cam", position: .zero, mountingHeightMeters: 3, tiltDegrees: 0)
        let corners = BlueprintGeometry.frustumCorners(for: camera, maxDistance: 25)
        let lens = BlueprintGeometry.lensPosition(of: camera)
        // Top corners point up, so they end exactly 25 m from the lens.
        #expect(abs(simd_distance(corners[0], lens) - 25) < 1e-3)
        #expect(corners[0].y > lens.y)
    }

    @Test("Elevated cable path rises to the ceiling, follows bends, then drops to the camera")
    func elevatedCablePath() {
        let run = CableRun(recorderID: UUID(), cameraID: UUID(),
                           waypoints: [CGPoint(x: 0, y: 0), CGPoint(x: 5, y: 0), CGPoint(x: 5, y: 4)])
        let path = BlueprintGeometry.cablePath(for: run, cameraHeight: 3.2, ceilingHeight: 2.6, elevated: true)
        #expect(path == [
            SIMD3(0, 1.2, 0),   // Rack top
            SIMD3(0, 2.6, 0),   // Up to ceiling
            SIMD3(5, 2.6, 0),
            SIMD3(5, 2.6, 4),
            SIMD3(5, 3.2, 4),   // Up to the camera mount
        ])
    }

    @Test("Floor cable path runs along the floor and up the pole")
    func floorCablePath() {
        let run = CableRun(recorderID: UUID(), cameraID: UUID(), waypoints: [CGPoint(x: 0, y: 0), CGPoint(x: 6, y: 0)])
        let path = BlueprintGeometry.cablePath(for: run, cameraHeight: 3, ceilingHeight: 2.6, elevated: false)
        #expect(path.first == SIMD3(0, 1.2, 0))
        #expect(path[1].y == 0.05 && path[2].y == 0.05)
        #expect(path.last == SIMD3(6, 3, 0))
    }

    @Test("Orbit camera stays at its distance, clamps pitch and zoom")
    func orbitCamera() {
        var orbit = OrbitCamera(target: SIMD3(10, 0, 5), yawDegrees: 30, pitchDegrees: 40, distance: 20)
        #expect(abs(simd_distance(orbit.eye, orbit.target) - 20) < 1e-3)
        orbit.orbit(deltaYawDegrees: 0, deltaPitchDegrees: 500)
        #expect(orbit.pitchDegrees == OrbitCamera.pitchRange.upperBound)
        orbit.zoom(by: 1e9)
        #expect(orbit.distance == OrbitCamera.distanceRange.lowerBound)
    }

    @Test("Orbit panning moves the target in the ground plane and follows the drag")
    func orbitPan() {
        var orbit = OrbitCamera(target: .zero, yawDegrees: 90, pitchDegrees: 45, distance: 10)
        let before = orbit.target
        orbit.pan(screenDelta: CGSize(width: 100, height: 0), viewHeight: 500, verticalFOVDegrees: 45)
        #expect(orbit.target.y == before.y)
        // Dragging right moves the target toward screen-left (−right vector).
        let right = SIMD3<Float>(Float(sin(Double.pi / 2)), 0, Float(-cos(Double.pi / 2)))
        #expect(simd_dot(orbit.target - before, right) < 0)
    }

    @Test("Range rings break where a wall blocks them")
    func ringSegments() throws {
        let camera = CameraNode(name: "Cam", position: .zero, mountingHeightMeters: 0, panDegrees: 0, maxIRRangeMeters: 30)
        // A short wall straight ahead at 5 m blocks the 10 m ring's middle.
        let wall = WallSegment(start: CGPoint(x: 5, y: -1), end: CGPoint(x: 5, y: 1))
        let visibility = try #require(CoverageGeometry.visibility(for: camera, walls: [wall], maxRange: 30))
        #expect(visibility.ringSegments(radius: 10).count == 2)
        #expect(visibility.ringSegments(radius: 3).count == 1)
    }

    @Test("Scene controller resolves hit nodes to plan items")
    func hitResolution() {
        let id = UUID()
        let parent = SCNNode()
        parent.name = "camera:\(id.uuidString)"
        let child = SCNNode()
        parent.addChildNode(child)
        #expect(BlueprintSceneController.selection(for: child) == .camera(id))
        #expect(BlueprintSceneController.selection(for: SCNNode()) == nil)
    }
}

@Suite("Persistence, presets & export")
@MainActor
struct PersistenceAndExportTests {
    private func sampleProject() -> ProjectModel {
        var project = ProjectModel(name: "Warehouse, North \"Lot\"")
        let nvr = RecorderNode(name: "Main Rack NVR", position: CGPoint(x: 1, y: 1), ipAddress: "10.0.0.2",
                               serialNumber: "NVR-001", totalChannels: 2, storageCapacityTB: 8)
        var gate = CameraNode(name: "Gate", coverageAreaLabel: "North Gate", position: CGPoint(x: 10, y: 1), ipAddress: "10.0.0.104")
        gate.assignedRecorderID = nvr.id
        gate.channelNumber = 2
        var lobby = CameraNode(name: "Lobby", position: CGPoint(x: 1, y: 8), serialNumber: "SN,42")
        lobby.assignedRecorderID = nvr.id
        lobby.channelNumber = 1
        let spare = CameraNode(name: "Spare", position: .zero)
        project.recorders = [nvr]
        project.cameras = [gate, lobby, spare]
        project.cableRuns = [
            CableRun(recorderID: nvr.id, cameraID: gate.id, waypoints: [nvr.position, gate.position], slackPercentage: 0),
            CableRun(recorderID: nvr.id, cameraID: lobby.id, waypoints: [nvr.position, lobby.position], cableType: .fiber, slackPercentage: 0),
        ]
        project.walls = [WallSegment(start: .zero, end: CGPoint(x: 5, y: 0), kind: .lowFence)]
        project.floorPlanImageData = Data([0x89, 0x50, 0x4E, 0x47])
        return project
    }

    @Test(".camplan files round-trip every model")
    func fileRoundTrip() throws {
        var project = sampleProject()
        project.cameras[0].lensRangeMM = LensRange(minMM: 2.8, maxMM: 12)
        project.mapOrigin = GeoCoordinate(latitude: 40.8, longitude: -73.2)
        let decoded = try CamPlanFile.decode(try CamPlanFile.encode(project))
        #expect(decoded == project)
    }

    @Test("Saving from a background thread doesn't need the main thread (autosave deadlock)")
    @MainActor
    func backgroundSnapshotDoesNotBlockOnMain() throws {
        let document = CamPlanDocument()
        document.store.addCamera(at: CGPoint(x: 1, y: 1))

        // Block the main thread's turn while a background thread takes the snapshot, as
        // NSDocument's autosave does. A main-thread hop would never complete here.
        let semaphore = DispatchSemaphore(value: 0)
        nonisolated(unsafe) var cameraCount = -1
        DispatchQueue.global().async {
            cameraCount = (try? document.snapshot(contentType: .cameraPlan))?.cameras.count ?? -2
            semaphore.signal()
        }
        let finished = semaphore.wait(timeout: .now() + 3) == .success
        #expect(finished)
        #expect(cameraCount == 1)
    }

    @Test("Document saves the store's current edits and reads them back")
    func documentRoundTrip() throws {
        let document = CamPlanDocument()
        document.store.project.name = "Edited Site"
        document.store.addCamera(at: CGPoint(x: 4, y: 2))

        let snapshot = try document.snapshot(contentType: .cameraPlan)
        #expect(snapshot.name == "Edited Site")
        let data = try #require(CamPlanFile.encode(snapshot) as Data?)
        let reopened = try CamPlanFile.decode(data)
        #expect(reopened.cameras.count == 1)
        #expect(reopened.cameras[0].position == CGPoint(x: 4, y: 2))
    }

    @Test("Files missing newer fields still open with defaults")
    func tolerantDecoding() throws {
        let json = """
        {"formatVersion":1,"savedAt":"2026-01-01T00:00:00Z","project":{
          "name":"Old Site",
          "cameras":[{"name":"Cam A","position":[3,4]}],
          "walls":[{"start":[0,0],"end":[1,0]}]
        }}
        """
        let project = try CamPlanFile.decode(Data(json.utf8))
        #expect(project.name == "Old Site")
        #expect(project.pixelsPerMeter == 50)
        #expect(project.cameras[0].position == CGPoint(x: 3, y: 4))
        #expect(project.cameras[0].focalLengthMM == 2.8)
        #expect(project.cameras[0].lensRangeMM == nil)
        #expect(project.walls[0].kind == .fullWall)
        #expect(project.walls[0].heightMeters == 2.8)
    }

    @Test("Files from a newer format version are rejected clearly")
    func futureVersionRejected() {
        let json = #"{"formatVersion":99,"savedAt":"2026-01-01T00:00:00Z","project":{}}"#
        #expect(throws: CocoaError.self) { try CamPlanFile.decode(Data(json.utf8)) }
    }

    @Test("Camera presets apply optics, stay matched while zooming, and unmatch on manual edits")
    func cameraPresets() throws {
        let varifocal = try #require(CameraPreset.library.first { $0.lensRange != nil })
        var camera = CameraNode(name: "Cam", position: .zero, ipAddress: "10.0.0.9")
        varifocal.apply(to: &camera)
        #expect(CameraPreset.matching(camera)?.id == varifocal.id)
        #expect(camera.ipAddress == "10.0.0.9")  // Network fields untouched.

        camera.focalLengthMM = 8  // Zooming within range keeps the preset.
        #expect(CameraPreset.matching(camera)?.id == varifocal.id)
        camera.resolution = .p1080  // A manual change becomes "Custom".
        #expect(CameraPreset.matching(camera) == nil)
    }

    @Test("Recorder presets cover the common NVR sizes")
    func recorderPresets() throws {
        let preset = try #require(RecorderPreset.library.first { $0.totalChannels == 32 })
        var recorder = RecorderNode(name: "Rack", position: .zero)
        preset.apply(to: &recorder)
        #expect(recorder.storageCapacityTB == 16)
        #expect(RecorderPreset.matching(recorder) == preset)
    }

    @Test("Schedule orders cameras by recorder and channel, flags capacity, and totals cable")
    func schedule() {
        let schedule = InstallationSchedule(project: sampleProject())
        #expect(schedule.cameras.map(\.name) == ["Lobby", "Gate", "Spare"])
        #expect(schedule.recorders[0].channelsUsed == 2)
        #expect(schedule.recorders[0].channelsAvailable == 0)
        #expect(!schedule.recorders[0].isOverCapacity)
        #expect(schedule.cableTotals.map(\.type) == [.cat6, .fiber])
        #expect(isApprox(schedule.cableTotals[0].totalMeters, 9))
        #expect(schedule.cableTotals[0].boxes == 1)
        #expect(isApprox(schedule.totalCableMeters, 16))
    }

    @Test("CSV has a BOM, CRLF rows, and escapes commas and quotes")
    func csv() {
        let csv = InstallationSchedule(project: sampleProject()).cameraCSV()
        #expect(csv.hasPrefix("\u{FEFF}Recorder,Channel,Camera Name"))
        let lines = csv.dropFirst().components(separatedBy: "\r\n").filter { !$0.isEmpty }
        #expect(lines.count == 4)  // Header + 3 cameras.
        #expect(lines[1].hasPrefix("Main Rack NVR,1,Lobby,"))
        #expect(lines[1].contains("\"SN,42\""))
        #expect(InstallationSchedule.csvField("He said \"hi\"") == "\"He said \"\"hi\"\"\"")
        #expect(InstallationSchedule.csvField("plain") == "plain")
    }

    @Test("Report paginates long tables and always ends with cable totals")
    func pagination() {
        var project = sampleProject()
        project.cameras += (1...50).map { CameraNode(name: "Extra \($0)", position: .zero) }
        let pages = SiteReport.pages(for: InstallationSchedule(project: project))
        let cameraPages = pages.filter { if case .cameras = $0 { true } else { false } }
        #expect(cameraPages.count == 3)  // 53 rows at 24 per page.
        if case .layout = pages[0] {} else { Issue.record("First page should be the layout") }
        guard case .cables(_, let includeTotals) = pages.last else { Issue.record("Last page should be cables"); return }
        #expect(includeTotals)
    }

    @Test("Site report renders a multi-page PDF")
    func pdf() throws {
        let data = SiteReport.makePDF(project: sampleProject(), options: SiteReportOptions(title: "Test Site"), underlay: nil)
        let document = try #require(CGDataProvider(data: data as CFData).flatMap(CGPDFDocument.init))
        #expect(document.numberOfPages == SiteReport.pages(for: InstallationSchedule(project: sampleProject())).count)
        #expect(document.page(at: 1)?.getBoxRect(.mediaBox).size == SiteReport.pageSize)
    }

    @Test("Edits coalesce into one undo step, and undo/redo restore the model")
    func undoRedo() {
        let store = ProjectStore(project: ProjectModel(name: "Before"))
        let undoManager = UndoManager()
        undoManager.groupsByEvent = false
        store.attachUndoManager(undoManager)

        store.project.name = "Typing"
        store.project.name = "After"
        undoManager.beginUndoGrouping()
        store.commitPendingUndo()
        undoManager.endUndoGrouping()

        #expect(undoManager.canUndo)
        undoManager.undo()
        #expect(store.project.name == "Before")
        #expect(undoManager.canRedo)
        undoManager.redo()
        #expect(store.project.name == "After")
    }
}

@Suite("UI hosting")
@MainActor
struct UIHostingTests {
    /// Lays a view out in a real window and runs the run loop so SwiftUI builds its AppKit lists.
    private func host<V: View>(_ view: V, size: CGSize) -> (NSWindow, NSHostingView<V>) {
        let window = NSWindow(contentRect: CGRect(origin: .zero, size: size), styleMask: [.titled], backing: .buffered, defer: false)
        // Code-created windows default to releasing themselves on close, which double-frees under ARC.
        window.isReleasedWhenClosed = false
        let hosting = NSHostingView(rootView: view)
        hosting.frame = CGRect(origin: .zero, size: size)
        window.contentView = hosting
        pump(hosting)
        return (window, hosting)
    }

    private func pump(_ view: NSView) {
        for _ in 0..<4 {
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
            view.layoutSubtreeIfNeeded()
        }
    }

    @Test("Sidebar outline list survives inventory changes (add, remove, empty)")
    func sidebarDiffing() {
        let store = ProjectStore.preview
        let (window, hosting) = host(
            NavigationSplitView { SidebarView(store: store) } detail: { Color.clear },
            size: CGSize(width: 640, height: 720)
        )
        store.addCamera(at: CGPoint(x: 5, y: 5))
        pump(hosting)
        store.project.recorders.removeAll()
        pump(hosting)
        store.project.cameras.removeAll()
        pump(hosting)
        store.project.canvasMode = .map
        pump(hosting)
        store.addRecorder(at: .zero)
        pump(hosting)
        #expect(store.project.recorders.count == 1)
        window.close()
    }

    @Test("Returning from 3D rebuilds the satellite map at the locked region")
    func mapSurvivesBlueprintRoundTrip() throws {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        let region = MapRegion(centerLatitude: 40.81116, centerLongitude: -73.21481, latitudeDelta: 0.0008, longitudeDelta: 0.0008)
        store.mapVisibleRegion = region
        store.lockMap()
        store.project.walls = [WallSegment(start: .zero, end: CGPoint(x: 10, y: 0))]
        let (window, hosting) = host(ContentView(store: store), size: CGSize(width: 1400, height: 850))
        for mode in [WorkspaceViewMode.blueprint, .plan] {
            store.viewMode = mode
            for _ in 0..<5 { pump(hosting) }
        }
        func mapView(in view: NSView) -> MKMapView? {
            if let map = view as? MKMapView { return map }
            return view.subviews.lazy.compactMap(mapView(in:)).first
        }
        let map = try #require(mapView(in: hosting))
        #expect(abs(map.centerCoordinate.latitude - region.centerLatitude) < 0.0001)
        #expect(abs(map.centerCoordinate.longitude - region.centerLongitude) < 0.0001)
        window.close()
    }

    @Test("Moving the pointer over the satellite map updates the cursor for wall previews")
    func pointerTracksOverSatelliteMap() async throws {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.81116, centerLongitude: -73.21481, latitudeDelta: 0.0008, longitudeDelta: 0.0008)
        store.lockMap()
        let (window, hosting) = host(ContentView(store: store), size: CGSize(width: 1400, height: 850))
        // Sleeping (not spinning the run loop) lets the map's main-queue callbacks run.
        for _ in 0..<8 { try await Task.sleep(for: .milliseconds(60)); hosting.layoutSubtreeIfNeeded() }

        func mapView(in view: NSView) -> MKMapView? {
            if let map = view as? MKMapView { return map }
            return view.subviews.lazy.compactMap(mapView(in:)).first
        }
        let map = try #require(mapView(in: hosting))
        let center = map.convert(CGPoint(x: map.bounds.midX, y: map.bounds.midY), to: nil)
        let event = try #require(NSEvent.mouseEvent(
            with: .mouseMoved, location: center, modifierFlags: [], timestamp: 0,
            windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 0, pressure: 0
        ))
        map.mouseMoved(with: event)

        // The map is centered on the plan origin, so the cursor should be near (0, 0) m.
        let cursor = try #require(store.cursorMeters)
        #expect(abs(cursor.x) < 1 && abs(cursor.y) < 1)
        map.mouseExited(with: event)
        #expect(store.cursorMeters == nil)
        window.close()
    }

    @Test("Editing a door in the inspector rebuilds the open 3D view")
    func doorEditsRebuild3D() async throws {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))
        let wallID = try #require(store.project.walls.first?.id)
        store.tool = .door
        store.handleCanvasClick(at: CGPoint(x: 5, y: 0), joinRadius: 0.4)
        store.viewMode = .blueprint
        let (window, hosting) = host(ContentView(store: store), size: CGSize(width: 1200, height: 800))
        func headerHeights() async throws -> [CGFloat] {
            for _ in 0..<6 { try await Task.sleep(for: .milliseconds(50)); hosting.layoutSubtreeIfNeeded() }
            var heights: [CGFloat] = []
            store.blueprint.scene.rootNode.enumerateHierarchy { node, _ in
                if node.name == "wall:\(wallID.uuidString)" {
                    for child in node.childNodes { if let box = child.geometry as? SCNBox, box.height > 0.1, box.height < 2 { heights.append(box.height) } }
                }
            }
            return heights
        }
        #expect(try await headerHeights().contains { abs($0 - 0.7) < 0.001 })   // 2.8 m wall, 2.1 m door.
        store.project.doors[0].heightMeters = 2.5
        #expect(try await headerHeights().contains { abs($0 - 0.3) < 0.001 })
        window.close()
    }

    @Test("Full workspace lays out in 2D, 3D and split modes")
    func workspaceModes() {
        let store = ProjectStore.preview
        let (window, hosting) = host(ContentView(store: store), size: CGSize(width: 1400, height: 850))
        for mode in WorkspaceViewMode.allCases {
            store.viewMode = mode
            pump(hosting)
        }
        store.selection = store.project.cameras.first.map { .camera($0.id) }
        store.isCameraFeedPreviewActive = true
        pump(hosting)
        window.close()
    }
}

@Suite("Free-angle drawing, colors & two-way cable routing")
@MainActor
struct DrawingAndRoutingTests {
    /// A store where placement is allowed (locked map) with one recorder and one camera.
    private func makeStore() -> (ProjectStore, RecorderNode, CameraNode) {
        var project = ProjectModel()
        let recorder = RecorderNode(name: "NVR", position: CGPoint(x: 0, y: 0))
        let camera = CameraNode(name: "Gate", position: CGPoint(x: 10, y: 10))
        project.recorders = [recorder]
        project.cameras = [camera]
        project.canvasMode = .map
        project.mapOrigin = GeoCoordinate(latitude: 40, longitude: -73)
        let store = ProjectStore(project: project)
        store.isMapLocked = true
        return (store, recorder, camera)
    }

    @Test("Walls go at any angle by default; ⇧ snaps to 45°")
    func freeAngleWalls() {
        let (store, _, _) = makeStore()
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 3.7))
        #expect(store.project.walls.last?.end == CGPoint(x: 10, y: 3.7))

        store.handleCanvasClick(at: CGPoint(x: 20, y: 4.2), snapAngle: true)  // Chained from (10, 3.7).
        #expect(abs((store.project.walls.last?.end.y ?? 0) - 3.7) < 1e-9)  // Snapped horizontal.
    }

    @Test("New walls and cables use the chosen type and color")
    func newItemDefaults() throws {
        let (store, recorder, camera) = makeStore()
        store.newWallColor = .red
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 5))
        store.handleCanvasClick(at: CGPoint(x: 5, y: 5))
        #expect(store.project.walls.last?.color == .red)

        store.newCableType = .fiber
        store.newCableColor = .purple
        store.tool = .cable
        store.handleItemClick(.recorder(recorder.id))
        store.handleItemClick(.camera(camera.id))
        let run = try #require(store.project.cableRuns.first)
        #expect(run.cableType == .fiber)
        #expect(run.color == .purple)
    }

    @Test("Cables can be routed starting from the camera")
    func cameraFirstRouting() throws {
        let (store, recorder, camera) = makeStore()
        store.tool = .cable
        store.handleItemClick(.camera(camera.id))
        #expect(store.isRoutingCable)
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))  // Bend.
        store.handleItemClick(.recorder(recorder.id))

        let run = try #require(store.project.cableRuns.first)
        // Stored recorder → camera regardless of drawing direction.
        #expect(run.waypoints == [recorder.position, CGPoint(x: 10, y: 0), camera.position])
        #expect(store.project.cameras[0].assignedRecorderID == recorder.id)
        #expect(!store.isRoutingCable)
    }

    @Test("Clicking a second camera restarts the route from it")
    func restartFromSameKind() {
        let (store, _, camera) = makeStore()
        let other = CameraNode(name: "Lobby", position: CGPoint(x: 3, y: 3))
        store.project.cameras.append(other)
        store.tool = .cable
        store.handleItemClick(.camera(camera.id))
        store.handleItemClick(.camera(other.id))
        #expect(store.pendingCablePoints == [other.position])
        #expect(store.project.cableRuns.isEmpty)
    }

    @Test("Wall and cable colors survive save and reopen")
    func colorsPersist() throws {
        var project = ProjectModel()
        project.walls = [WallSegment(start: .zero, end: CGPoint(x: 1, y: 0), color: PlanColor(red: 0.1, green: 0.2, blue: 0.3))]
        project.cableRuns = [CableRun(recorderID: UUID(), cameraID: UUID(), waypoints: [.zero, CGPoint(x: 1, y: 1)], color: .orange)]
        let decoded = try CamPlanFile.decode(try CamPlanFile.encode(project))
        #expect(decoded.walls[0].color == project.walls[0].color)
        #expect(decoded.cableRuns[0].color == .orange)
    }

    @Test("Automatic wall color contrasts with the background")
    func automaticWallColor() {
        #expect(WallSegment.automaticColor(for: .floorPlan, kind: .fullWall).luminance < 0.2)  // Dark on paper.
        #expect(WallSegment.automaticColor(for: .map, kind: .fullWall).luminance > 0.9)      // White on satellite.
    }
}

@Suite("Recorders and validation")
struct RecorderAndValidationTests {
    @Test("Active camera count and over-capacity warning")
    func recorderCapacity() {
        let recorder = RecorderNode(name: "Main Rack NVR", position: .zero, totalChannels: 4)
        let other = UUID()
        var cameras = (1...4).map { (channel: Int) in
            CameraNode(name: "Cam \(channel)", position: .zero, assignedRecorderID: recorder.id, channelNumber: channel)
        }
        cameras.append(CameraNode(name: "Elsewhere", position: .zero, assignedRecorderID: other))

        #expect(recorder.activeCameraCount(in: cameras) == 4)
        #expect(!recorder.isOverCapacity(in: cameras))

        cameras.append(CameraNode(name: "Cam 5", position: .zero, assignedRecorderID: recorder.id))
        #expect(recorder.isOverCapacity(in: cameras))
    }

    @Test("Valid IPv4 addresses", arguments: ["192.168.1.64", "0.0.0.0", "255.255.255.255", "10.0.0.1"])
    func validIPv4(_ address: String) {
        #expect(NetworkAddressValidator.isValidIPv4(address))
    }

    @Test("Invalid IPv4 addresses", arguments: ["", "192.168.1", "192.168.1.256", "192.168.01.1", "a.b.c.d", "1.2.3.4.5", "1..2.3", " 1.2.3.4"])
    func invalidIPv4(_ address: String) {
        #expect(!NetworkAddressValidator.isValidIPv4(address))
    }

    @Test("Scale calibration from a reference line")
    func calibration() {
        var project = ProjectModel()
        project.calibrateScale(pixelDistance: 400, realDistanceMeters: 8)
        #expect(project.pixelsPerMeter == 50)
        #expect(project.pixelsToMeters(CGPoint(x: 100, y: 250)) == CGPoint(x: 2, y: 5))
    }

    @Test("Recalibration keeps items over the same floor-plan pixels")
    func recalibrationKeepsPixelPositions() {
        var project = ProjectModel(pixelsPerMeter: 50)
        project.cameras = [CameraNode(name: "Cam", position: CGPoint(x: 4, y: 2))]   // 200, 100 px
        project.walls = [WallSegment(start: .zero, end: CGPoint(x: 10, y: 0))]        // 500 px long

        // A 400 px reference line is really 10 m → 40 px/m.
        project.recalibrateKeepingPixelPositions(pixelDistance: 400, realDistanceMeters: 10)
        #expect(project.pixelsPerMeter == 40)
        #expect(project.metersToPixels(project.cameras[0].position) == CGPoint(x: 200, y: 100))
        #expect(isApprox(project.walls[0].lengthMeters, 12.5))
    }

    @Test("Project round-trips through JSON")
    func codableRoundTrip() throws {
        var project = ProjectModel(canvasMode: .map)
        project.mapRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.4, latitudeDelta: 0.01, longitudeDelta: 0.01)
        project.cameras = [CameraNode(name: "Loading Bay", position: CGPoint(x: 1, y: 2), ipAddress: "10.0.0.5")]
        let decoded = try JSONDecoder().decode(ProjectModel.self, from: JSONEncoder().encode(project))
        #expect(decoded == project)
    }
}

@Suite("Floor outlines")
@MainActor
struct FloorOutlineTests {
    private func walls(_ points: [(CGFloat, CGFloat)], closed: Bool = true) -> [WallSegment] {
        let corners = points.map { CGPoint(x: $0.0, y: $0.1) }
        let ends = closed ? corners + [corners[0]] : corners
        return zip(ends, ends.dropFirst()).map { WallSegment(start: $0, end: $1) }
    }

    @Test("An L-shaped building with interior walls outlines just the outside")
    func lShapeWithInteriorWalls() throws {
        var all = walls([(0, 0), (20, 0), (20, 10), (8, 10), (8, 25), (0, 25)])
        all.append(WallSegment(start: CGPoint(x: 0, y: 6), end: CGPoint(x: 20, y: 6)))   // Corner to corner across.
        all.append(WallSegment(start: CGPoint(x: 4, y: 6), end: CGPoint(x: 4, y: 3)))    // Dead end inside.
        let outlines = FloorOutline.polygons(walls: all)
        let outline = try #require(outlines.first)
        #expect(outlines.count == 1)
        #expect(abs(abs(FloorOutline.area(of: outline)) - (20 * 10 + 8 * 15)) < 0.01)
    }

    @Test("Adding a floor builds upward: the drawing, ground and camera stay with the original floor")
    func addFloorBuildsUpward() throws {
        let store = ProjectStore(project: ProjectModel())
        let ground = store.currentFloorID
        store.project.walls = walls([(0, 0), (20, 0), (20, 10), (8, 10), (8, 25), (0, 25)]).map { var w = $0; w.floorID = ground; return w }
        let size = NSSize(width: 200, height: 250)
        let image = NSImage(size: size, flipped: false) { rect in NSColor.white.setFill(); rect.fill(); return true }
        let underlay = BlueprintUnderlay(image: image, planRect: CGRect(x: 0, y: 0, width: 20, height: 25), invertsForBlueprint: true)
        var options = BlueprintOptions()
        options.solidFloors = true

        let controller = BlueprintSceneController()
        controller.update(project: store.project, currentFloorID: ground, options: options, underlay: underlay, selection: nil)
        let eyeBefore = controller.orbitCameraNode.simdWorldPosition
        store.addFloor(below: false)
        controller.update(project: store.project, currentFloorID: store.currentFloorID, options: options, underlay: underlay, selection: nil)
        #expect(simd_distance(controller.orbitCameraNode.simdWorldPosition, eyeBefore) < 0.001)
        let planes = controller.scene.rootNode.childNodes { node, _ in node.geometry is SCNPlane }
        #expect(!planes.isEmpty)
        #expect(planes.allSatisfy { abs($0.simdWorldPosition.y) < 0.1 })
    }

    @Test("Open wall chains give no outline; separate buildings give one each")
    func openAndSeparate() {
        #expect(FloorOutline.polygons(walls: walls([(0, 0), (10, 0), (10, 10)], closed: false)).isEmpty)
        let two = walls([(0, 0), (5, 0), (5, 5), (0, 5)]) + walls([(10, 0), (14, 0), (14, 3), (10, 3)])
        let areas = FloorOutline.polygons(walls: two).map { abs(FloorOutline.area(of: $0)) }.sorted()
        #expect(areas.count == 2 && abs(areas[0] - 12) < 0.01 && abs(areas[1] - 25) < 0.01)
    }

    @Test("Solid floors follow the wall outline; floors above stack over the ground, basements under it")
    func solidFloorsAndStacking() throws {
        let store = ProjectStore(project: ProjectModel())
        let ground = store.currentFloorID
        store.project.walls = walls([(0, 0), (20, 0), (20, 10), (8, 10), (8, 25), (0, 25)]).map { var w = $0; w.floorID = ground; return w }
        store.addFloor(below: false)
        let upper = try #require(store.currentFloorID)
        store.currentFloorID = ground
        store.addFloor(below: true)
        let basement = try #require(store.currentFloorID)
        #expect(store.project.elevationMeters(ofFloor: upper) > 0)
        #expect(store.project.elevationMeters(ofFloor: basement) < 0)
        #expect(store.project.floorsTopDown.map(\.id) == [upper, ground, basement].compactMap { $0 })

        var options = BlueprintOptions()
        options.solidFloors = true
        let controller = BlueprintSceneController()
        controller.update(project: store.project, currentFloorID: upper, options: options, underlay: nil, selection: nil)
        var slabs: [SCNNode] = []
        controller.scene.rootNode.enumerateHierarchy { node, _ in if node.geometry is SCNShape { slabs.append(node) } }
        #expect(slabs.count == 3)
        // L-shaped, not the padded bounding box.
        let (minimum, maximum) = try #require(slabs.first).boundingBox
        #expect(abs(CGFloat(maximum.x - minimum.x) - 20) < 0.01)
        #expect(abs(CGFloat(maximum.y - minimum.y) - 25) < 0.01)
        // The ground grid stays at street level while an upper floor is edited.
        let gridPlane = try #require(controller.scene.rootNode.childNodes(passingTest: { node, _ in node.geometry is SCNPlane }).first)
        #expect(abs(gridPlane.worldPosition.y) < 0.1)
    }

    @Test("⇧-clicking walls builds a multi-selection whose dimensions change together")
    func multiWallSelection() throws {
        let store = ProjectStore(project: ProjectModel())
        store.project.walls = walls([(0, 0), (10, 0), (10, 5), (0, 5)]).map { var w = $0; w.floorID = store.currentFloorID; return w }
        let ids = store.project.walls.map(\.id)
        store.handleItemClick(.wall(ids[0]))
        store.handleItemClick(.wall(ids[1]), extending: true)
        store.handleItemClick(.wall(ids[2]), extending: true)
        #expect(store.selectedWallIDs == Set(ids[0...2]))
        store.setSelectedWalls(\.thicknessMeters, to: 0.25)
        store.setSelectedWalls(\.heightMeters, to: 4)
        #expect(store.project.walls.filter { $0.thicknessMeters == 0.25 && $0.heightMeters == 4 }.count == 3)
        #expect(store.project.walls[3].heightMeters == 2.8)
        // ⇧-clicking the main wall again drops it but keeps the rest.
        store.handleItemClick(.wall(ids[0]), extending: true)
        #expect(store.selectedWallIDs == Set(ids[1...2]))
        // A plain click goes back to one wall; Select All takes the whole floor.
        store.handleItemClick(.wall(ids[3]))
        #expect(store.selectedWallIDs == [ids[3]])
        store.selectAllWalls()
        #expect(store.selectedWallIDs == Set(ids))
        store.deleteSelection()
        #expect(store.project.walls.isEmpty)
    }
}

@Suite("Rack patching and recorder placement")
@MainActor
struct RackPatchingTests {
    @Test("Switch ports patch to patch panel ports, and the link survives CSV export, import and merge")
    func patchLinks() throws {
        var panel = RackDevice(kind: .patchPanel, name: "PP1", portCount: 24)
        panel.ports[11].connection = "Lobby Dome"
        var networkSwitch = RackDevice(kind: .networkSwitch, name: "SW1", portCount: 8)
        networkSwitch.ports[2].patchPanelID = panel.id
        networkSwitch.ports[2].patchPanelPort = 12
        let rack = [networkSwitch, panel]
        #expect(rack.patchLabel(for: networkSwitch.ports[2]) == "PP1 · 12")
        let feed = try #require(rack.switchPort(patchedTo: panel.id, port: 12))
        #expect(feed.device.name == "SW1" && feed.port == 3)
        #expect(networkSwitch.usedPortCount == 1)

        let csv = PortMapDocument.csv(for: rack, cameras: [])
        #expect(csv.contains("PP1,12"))
        let imported = try PortMapDocument.devices(fromCSV: csv, cameras: [])
        // Merging into the existing rack keeps the existing IDs, so the link must follow them.
        let merged = PortMapDocument.merge(imported, into: rack)
        let mergedSwitch = try #require(merged.first { $0.kind == .networkSwitch })
        #expect(mergedSwitch.ports[2].patchPanelID == panel.id)
        #expect(mergedSwitch.ports[2].patchPanelPort == 12)
        #expect(merged.first { $0.kind == .patchPanel }?.ports[11].connection == "Lobby Dome")
    }

    @Test("Linking from the patch panel sets the switch port, and a panel port has only one switch port")
    func linkFromPanelSide() throws {
        let panel = RackDevice(kind: .patchPanel, name: "PP1", portCount: 24)
        let sw = RackDevice(kind: .networkSwitch, name: "SW1", portCount: 8)
        var rack = [sw, panel]
        rack.patch(switchID: sw.id, switchPort: 2, toPanel: panel.id, port: 5)
        #expect(rack[0].ports[1].patchPanelPort == 5)
        // Picking another switch port for the same panel port moves the link.
        rack.patch(switchID: sw.id, switchPort: 7, toPanel: panel.id, port: 5)
        #expect(!rack[0].ports[1].isPatched)
        #expect(rack.switchPort(patchedTo: panel.id, port: 5)?.port == 7)
        rack.unpatch(panel: panel.id, port: 5)
        #expect(rack.switchPort(patchedTo: panel.id, port: 5) == nil)
    }

    @Test("Patch panel ports keep device address, MAC and location through CSV and old files")
    func patchPanelDetails() throws {
        var panel = RackDevice(kind: .patchPanel, name: "PP1", portCount: 2)
        panel.ports[0] = RackPort(connection: "Lobby Dome", deviceAddress: "192.168.1.20", macAddress: "00:11:22:33:44:55", location: "Lobby, east wall")
        var sw = RackDevice(kind: .networkSwitch, name: "SW1", portCount: 2)
        sw.ports[1].connection = "Uplink to NVR"
        let csv = PortMapDocument.csv(for: [sw, panel], cameras: [])
        let imported = try PortMapDocument.devices(fromCSV: csv, cameras: [])
        let port = try #require(imported.first { $0.kind == .patchPanel }?.ports.first)
        #expect(port.deviceAddress == "192.168.1.20" && port.macAddress == "00:11:22:33:44:55" && port.location == "Lobby, east wall")
        #expect(imported.first { $0.kind == .networkSwitch }?.ports[1].connection == "Uplink to NVR")
        let pdf = PortMapDocument.pdf(for: [sw, panel], recorderName: "NVR", projectName: "Test", cameras: [])
        #expect(!pdf.isEmpty)

        let legacy = try JSONDecoder().decode(RackPort.self, from: Data(#"{"connection":"Cam 1"}"#.utf8))
        #expect(legacy.connection == "Cam 1" && legacy.macAddress.isEmpty && legacy.location.isEmpty)
    }

    @Test("Recorder rotation and 3D size save with the project and shape the 3D rack")
    func recorderRotationAndSize() throws {
        var project = ProjectModel()
        var recorder = RecorderNode(name: "NVR", position: CGPoint(x: 3, y: 4))
        recorder.rotationDegrees = 90
        recorder.rackWidthMeters = 1.0
        recorder.rackHeightMeters = 0.5
        project.recorders = [recorder]
        let reopened = try CamPlanFile.decode(try CamPlanFile.encode(project))
        #expect(reopened.recorders[0].rotationDegrees == 90)
        #expect(reopened.recorders[0].rackWidthMeters == 1.0 && reopened.recorders[0].rackHeightMeters == 0.5)

        let controller = BlueprintSceneController()
        controller.update(project: project, currentFloorID: nil, options: BlueprintOptions(), underlay: nil, selection: nil)
        let node = try #require(controller.scene.rootNode.childNode(withName: "recorder:\(recorder.id.uuidString)", recursively: true))
        var box: SCNNode?
        node.enumerateHierarchy { child, stop in
            if let geometry = child.geometry as? SCNBox, geometry.height > 0.1 { box = child; stop.pointee = true }
        }
        let rack = try #require(box)
        let geometry = try #require(rack.geometry as? SCNBox)
        #expect(abs(geometry.width - 1.0) < 0.001 && abs(geometry.height - 0.5) < 0.001)
        // Turned 90°, the 1 m width runs along the plan's y (scene z).
        let (minimum, maximum) = rack.boundingBox
        let corner = rack.simdConvertPosition(SIMD3(Float(maximum.x), 0, Float(maximum.z)), to: nil)
        let other = rack.simdConvertPosition(SIMD3(Float(minimum.x), 0, Float(maximum.z)), to: nil)
        #expect(abs(abs(corner.z - other.z) - 1.0) < 0.01)
        #expect(abs(corner.x - other.x) < 0.01)
    }
}


@Suite("Device logins")
@MainActor
struct DeviceLoginTests {
    @Test("Setting the login count adds blank logins or drops the last ones, within 0–50")
    func resize() {
        var logins: [DeviceLogin] = []
        logins.loginCount = 3
        #expect(logins.count == 3 && logins.allSatisfy(\.isEmpty))
        logins[0].username = "admin"
        logins.loginCount = 1
        #expect(logins.count == 1 && logins[0].username == "admin")
        logins.loginCount = 500
        #expect(logins.count == DeviceLogin.countRange.upperBound)
        logins.loginCount = -2
        #expect(logins.isEmpty)
    }

    @Test("Camera and recorder logins save with the project; older files open with none")
    func persistence() throws {
        var project = ProjectModel()
        var camera = CameraNode(name: "Lobby", position: .zero)
        camera.logins = [DeviceLogin(role: "Admin", username: "admin", password: "s3cret"), DeviceLogin(role: "Viewer", username: "guard")]
        var recorder = RecorderNode(name: "NVR", position: .zero)
        recorder.logins = [DeviceLogin(role: "Owner", username: "owner", password: "pw")]
        project.cameras = [camera]
        project.recorders = [recorder]
        let reopened = try CamPlanFile.decode(try CamPlanFile.encode(project))
        #expect(reopened.cameras[0].logins == camera.logins)
        #expect(reopened.recorders[0].logins == recorder.logins)

        let legacy = try JSONDecoder().decode(CameraNode.self, from: Data(#"{"name":"Old","position":[0,0]}"#.utf8))
        #expect(legacy.logins.isEmpty)
    }
}

@Suite("Office devices")
@MainActor
struct OfficeDeviceTests {
    /// A PNG of the given pixel size.
    private func pngData(width: Int, height: Int) throws -> Data {
        let context = try #require(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.setFillColor(CGColor(red: 0.2, green: 0.5, blue: 0.8, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let image = try #require(context.makeImage())
        return try #require(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
    }

    private func store() -> ProjectStore {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        return store
    }

    @Test("Add Office Device places the chosen kind, numbered per kind, on the current floor")
    func placement() throws {
        let store = store()
        store.tool = .device
        store.newDeviceKind = .ipPhone
        store.handleCanvasClick(at: CGPoint(x: 2, y: 3))
        store.handleCanvasClick(at: CGPoint(x: 4, y: 3))
        store.newDeviceKind = .printer
        store.handleCanvasClick(at: CGPoint(x: 6, y: 3))

        #expect(store.project.devices.map(\.name) == ["IP Phone 1", "IP Phone 2", "Printer 1"])
        #expect(store.project.devices.allSatisfy { $0.floorID == store.currentFloorID })
        #expect(store.project.devices[0].mountingHeightMeters == OfficeDeviceKind.ipPhone.defaultMountingHeightMeters)
        let printer = try #require(store.project.devices.last)
        #expect(store.selection == .device(printer.id))

        // Select-tool taps find devices, and they can be dragged.
        #expect(store.item(at: CGPoint(x: 6.1, y: 3), deviceRadius: 0.5, lineRadius: 0.1) == .device(printer.id))
        store.move(.device(printer.id), to: CGPoint(x: 8, y: 8))
        #expect(store.project.device(id: printer.id)?.position == CGPoint(x: 8, y: 8))
    }

    @Test("Route Cable wires a recorder to a device in either direction, one home run per device")
    func cabling() throws {
        let store = store()
        store.addRecorder(at: CGPoint(x: 0, y: 0))
        store.newDeviceKind = .accessPoint
        store.addDevice(at: CGPoint(x: 10, y: 0))
        let recorderID = try #require(store.project.recorders.first?.id)
        let deviceID = try #require(store.project.devices.first?.id)
        store.tool = .cable

        // Recorder → device.
        store.handleItemClick(.recorder(recorderID))
        store.handleCanvasClick(at: CGPoint(x: 5, y: 2))
        store.handleItemClick(.device(deviceID))
        let run = try #require(store.project.cableRuns.last)
        #expect(run.recorderID == recorderID && run.deviceID == deviceID && run.cameraID == nil)
        #expect(run.waypoints == [CGPoint(x: 0, y: 0), CGPoint(x: 5, y: 2), CGPoint(x: 10, y: 0)])
        #expect(run.verticalRunMeters == OfficeDeviceKind.accessPoint.defaultMountingHeightMeters)
        #expect(store.project.endDeviceName(of: run) == "Access Point 1")

        // Device → recorder replaces the old run and is stored recorder-first.
        store.handleItemClick(.device(deviceID))
        store.handleCanvasClick(at: CGPoint(x: 5, y: -2))
        store.handleItemClick(.recorder(recorderID))
        #expect(store.project.cableRuns.count == 1)
        let rerouted = try #require(store.project.cableRuns.first)
        #expect(rerouted.waypoints == [CGPoint(x: 0, y: 0), CGPoint(x: 5, y: -2), CGPoint(x: 10, y: 0)])
        #expect(store.project.devices(wiredTo: recorderID).map(\.id) == [deviceID])
        // Devices don't use recorder channels.
        #expect(store.project.activeCameraCount(for: try #require(store.project.recorders.first)) == 0)

        // Moving the device drags the cable's end with it.
        store.move(.device(deviceID), to: CGPoint(x: 12, y: 1))
        #expect(store.project.cableRuns.first?.waypoints.last == CGPoint(x: 12, y: 1))
    }

    @Test("Deleting a device removes its cable and unlinks its photos and rack ports")
    func deletion() throws {
        let store = store()
        store.addRecorder(at: .zero)
        store.addDevice(at: CGPoint(x: 5, y: 0))
        let deviceID = try #require(store.project.devices.first?.id)
        store.project.cableRuns = [CableRun(recorderID: store.project.recorders[0].id, deviceID: deviceID,
                                            waypoints: [.zero, CGPoint(x: 5, y: 0)])]
        var panel = RackDevice(kind: .patchPanel, name: "Panel", portCount: 2)
        panel.ports[0].deviceID = deviceID
        panel.ports[0].connection = "Printer"
        store.project.recorders[0].rackDevices = [panel]
        store.addPhotos([try pngData(width: 40, height: 30)], linkedTo: .device(deviceID))

        store.selection = .device(deviceID)
        store.deleteSelection()
        #expect(store.project.devices.isEmpty)
        #expect(store.project.cableRuns.isEmpty)
        #expect(store.project.photos.count == 1 && store.project.photos[0].subject == nil)
        let port = store.project.recorders[0].rackDevices[0].ports[0]
        #expect(port.deviceID == nil && port.connection == "Printer")
    }

    @Test("Deleting a floor removes its devices and their cables")
    func floorDeletion() throws {
        let store = store()
        store.addRecorder(at: .zero)
        let recorderID = try #require(store.project.recorders.first?.id)
        store.addFloor(below: false)
        let upstairs = try #require(store.currentFloorID)
        store.addDevice(at: CGPoint(x: 3, y: 3))
        let deviceID = try #require(store.project.devices.first?.id)
        store.project.cableRuns = [CableRun(recorderID: recorderID, deviceID: deviceID, waypoints: [.zero, CGPoint(x: 3, y: 3)],
                                            floorID: store.project.defaultFloorID)]
        store.deleteFloor(upstairs)
        #expect(store.project.devices.isEmpty)
        #expect(store.project.cableRuns.isEmpty)
        #expect(store.project.recorders.count == 1)
    }

    @Test("Devices save with the project; older files open with none")
    func persistence() throws {
        var project = ProjectModel()
        var device = OfficeDevice(name: "Time Clock", kind: .other, position: CGPoint(x: 1, y: 2))
        device.customKindName = "Time Clock"
        device.ipAddress = "10.0.0.5"
        device.logins = [DeviceLogin(role: "Admin", username: "admin", password: "pw")]
        project.devices = [device]
        project.cableRuns = [CableRun(deviceID: device.id, waypoints: [.zero, device.position])]
        let reopened = try CamPlanFile.decode(try CamPlanFile.encode(project))
        #expect(reopened.devices == [device])
        #expect(reopened.devices[0].kindTitle == "Time Clock")
        #expect(reopened.cableRuns[0].deviceID == device.id)

        let legacy = try JSONDecoder().decode(ProjectModel.self, from: Data(#"{"name":"Old"}"#.utf8))
        #expect(legacy.devices.isEmpty)
        let minimal = try JSONDecoder().decode(OfficeDevice.self, from: Data(#"{"kind":"ipPhone","position":[1,1]}"#.utf8))
        #expect(minimal.name == "IP Phone" && minimal.mountingHeightMeters == OfficeDeviceKind.ipPhone.defaultMountingHeightMeters)
    }

    @Test("Schedules list devices with their wiring; the port map links devices by name")
    func exports() throws {
        var project = ProjectModel()
        let recorder = RecorderNode(name: "Main NVR", position: .zero)
        var printer = OfficeDevice(name: "Front Printer", kind: .printer, position: CGPoint(x: 10, y: 0))
        printer.ipAddress = "192.168.1.20"
        printer.jackLabel = "D-1"
        let phone = OfficeDevice(name: "Desk Phone", kind: .ipPhone, position: CGPoint(x: 0, y: 10))
        project.recorders = [recorder]
        project.devices = [phone, printer]
        project.cableRuns = [CableRun(recorderID: recorder.id, deviceID: printer.id, waypoints: [.zero, printer.position], slackPercentage: 0)]

        let schedule = InstallationSchedule(project: project)
        // Sorted by type order: printers before phones.
        #expect(schedule.devices.map(\.name) == ["Front Printer", "Desk Phone"])
        #expect(schedule.devices[0].recorderName == "Main NVR" && schedule.devices[0].cableMeters == 10)
        #expect(schedule.cables.first?.to == "Front Printer")
        let csv = schedule.deviceCSV()
        #expect(csv.contains("Printer,Front Printer,,,192.168.1.20,,,,D-1,Main NVR,Cat6,33,"))
        #expect(SiteReport.pages(for: schedule).contains { if case .devices = $0 { true } else { false } })
        #expect(!SiteReport.pages(for: InstallationSchedule(project: ProjectModel())).contains { if case .devices = $0 { true } else { false } })

        var panel = RackDevice(kind: .patchPanel, name: "Panel", portCount: 1)
        panel.ports[0].deviceID = printer.id
        let portCSV = PortMapDocument.csv(for: [panel], cameras: [], officeDevices: project.devices)
        let imported = try PortMapDocument.devices(fromCSV: portCSV, cameras: [], officeDevices: project.devices)
        #expect(imported[0].ports[0].deviceID == printer.id)
    }
}

@Suite("Display units", .serialized)
@MainActor
struct DisplayUnitTests {
    /// Runs `body` with `system` selected, then restores the user's choice.
    private func with(_ system: UnitSystem, _ body: () throws -> Void) rethrows {
        let saved = UnitSettings.shared.system
        UnitSettings.shared.system = system
        defer { UnitSettings.shared.system = saved }
        try body()
    }

    @Test("Feet show lengths in ft and small sizes in inches; values are stored in meters")
    func feet() {
        with(.feet) {
            #expect(LengthFormatting.length(3.048) == "10.0 ft")
            #expect(LengthFormatting.small(0.0254) == "1 in")
            #expect(LengthFormatting.symbol == "ft")
            #expect(abs(LengthFormatting.fromDisplay(10) - 3.048) < 1e-9)
            #expect(abs(LengthFormatting.toDisplay(LengthFormatting.fromDisplay(12.5)) - 12.5) < 1e-9)
        }
    }

    @Test("Meters show and read values unchanged")
    func meters() {
        with(.meters) {
            #expect(LengthFormatting.length(3.048) == "3.0 m")
            #expect(LengthFormatting.small(0.03) == "0.03 m")
            #expect(LengthFormatting.fromDisplay(10) == 10)
        }
    }

    @Test("The camera schedule CSV lists mount height and ID distance in feet")
    func csvInFeet() {
        var project = ProjectModel()
        project.cameras = [CameraNode(name: "Lobby", position: .zero, mountingHeightMeters: 3.048)]
        let csv = InstallationSchedule(project: project).cameraCSV()
        #expect(csv.contains("Mount Height (ft)") && csv.contains("Max ID Distance (ft)"))
        #expect(csv.contains(",10.0,"))
    }
}

@Suite("Office device 3D models")
struct OfficeDeviceModelTests {
    /// A wall along y = 0; devices are placed on its +y side.
    private let walls = [WallSegment(start: CGPoint(x: -5, y: 0), end: CGPoint(x: 5, y: 0))]

    @Test("Every device type builds its own model", arguments: OfficeDeviceKind.allCases)
    func everyKindBuilds(kind: OfficeDeviceKind) {
        let device = OfficeDevice(name: kind.shortName, kind: kind, position: CGPoint(x: 0, y: 0.5))
        let built = OfficeDeviceModel.build(device, walls: walls, selected: false)
        var parts = 0
        built.node.enumerateHierarchy { node, _ in if node.geometry != nil { parts += 1 } }
        #expect(parts > 3, "a real model, not a single box")
        #expect(built.labelAnchor.y > Float(device.mountingHeightMeters))
    }

    @Test("Wall devices hang on the wall face and face into the room")
    func wallDevicesHangOnWall() {
        for kind in [OfficeDeviceKind.accessControl, .intercom, .display, .networkSwitch] {
            let device = OfficeDevice(name: "D", kind: kind, position: CGPoint(x: 1, y: 0.6))
            let built = OfficeDeviceModel.build(device, walls: walls, selected: false)
            #expect(built.isOnWall)
            let rig = built.node.childNodes[0]
            #expect(abs(rig.simdPosition.z - Float(WallSegment.defaultThicknessMeters / 2)) < 0.001)
            #expect(abs(rig.simdPosition.x - 1) < 0.001)
            // Local front (+z) points along plan +y, away from the wall.
            #expect(simd_distance(rig.simdOrientation.act(SIMD3(0, 0, 1)), SIMD3(0, 0, 1)) < 0.001)
        }
    }

    @Test("Wall devices far from any wall stand on their own")
    func wallDevicesWithoutWall() {
        let device = OfficeDevice(name: "TV", kind: .display, position: CGPoint(x: 0, y: 4))
        #expect(!OfficeDeviceModel.build(device, walls: walls, selected: false).isOnWall)
    }

    @Test("Access points and high speakers go on the ceiling")
    func ceilingMounts() {
        #expect(OfficeDeviceModel.mount(for: OfficeDevice(name: "AP", kind: .accessPoint, position: .zero)) == .ceiling)
        var speaker = OfficeDevice(name: "S", kind: .speaker, position: .zero)
        #expect(OfficeDeviceModel.mount(for: speaker) == .ceiling)
        speaker.mountingHeightMeters = 1.5
        #expect(OfficeDeviceModel.mount(for: speaker) == .wall)
    }
}
