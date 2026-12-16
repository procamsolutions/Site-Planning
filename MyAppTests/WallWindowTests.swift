import Testing
import Foundation
import CoreGraphics
import SceneKit
@testable import Site_Planning

@Suite("Windows")
@MainActor
struct WallWindowTests {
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

    private func json(_ project: ProjectModel) throws -> [String: Any] {
        let data = try CamPlanFile.encode(project)
        let envelope = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        return try #require(envelope["project"] as? [String: Any])
    }

    @Test("Files without windows don't gain a windows key; files with them round-trip")
    func codable() throws {
        var project = ProjectModel()
        let wall = WallSegment(start: .zero, end: CGPoint(x: 8, y: 0))
        project.walls = [wall]
        #expect(try json(project)["windows"] == nil)

        project.windows = [WallWindow(wallID: wall.id, widthMeters: 1.5, centerOffsetMeters: 3, sillHeightMeters: 1, heightMeters: 1.1)]
        #expect((try json(project)["windows"] as? [Any])?.count == 1)
        let decoded = try CamPlanFile.decode(CamPlanFile.encode(project))
        #expect(decoded.windows == project.windows)
    }

    @Test("Missing window fields fall back to defaults")
    func tolerantDecoding() throws {
        let wallID = UUID()
        let data = Data("{\"wallID\":\"\(wallID.uuidString)\",\"centerOffsetMeters\":2}".utf8)
        let window = try JSONDecoder().decode(WallWindow.self, from: data)
        #expect(window.wallID == wallID && window.centerOffsetMeters == 2)
        #expect(window.widthMeters == WallWindow.defaultWidthMeters)
        #expect(window.sillHeightMeters == 0.9 && window.heightMeters == 1.2)
    }

    @Test("The hand-written encoding keeps every field")
    func everyFieldRoundTrips() throws {
        var project = ProjectModel(
            name: "Every Field", canvasMode: .map, pixelsPerMeter: 37.5,
            mapRegion: MapRegion(centerLatitude: 1, centerLongitude: 2, latitudeDelta: 0.1, longitudeDelta: 0.2),
            mapOrigin: GeoCoordinate(latitude: 1, longitude: 2),
            floorPlanImageData: Data([1, 2, 3]), floorPlanRotationDegrees: 12
        )
        let wall = WallSegment(start: .zero, end: CGPoint(x: 5, y: 0), floorID: project.floors[0].id)
        project.walls = [wall]
        project.cameras = [CameraNode(name: "Cam", position: CGPoint(x: 1, y: 1))]
        project.recorders = [RecorderNode(name: "NVR", position: CGPoint(x: 2, y: 2))]
        project.doors = [Door(wallID: wall.id, centerOffsetMeters: 1)]
        project.windows = [WallWindow(wallID: wall.id, centerOffsetMeters: 3)]
        project.floors.append(Floor(name: "Floor 2", level: 1))
        let decoded = try CamPlanFile.decode(CamPlanFile.encode(project))
        #expect(decoded == project)
    }

    @Test("The door tool places windows on the clicked wall, below its top")
    func placeWindow() throws {
        let (store, wall) = try storeWithWall()
        store.tool = .door
        store.placesWindow = true
        store.handleCanvasClick(at: CGPoint(x: 4, y: 3), joinRadius: 0.4)   // Too far from the wall.
        #expect(store.project.windows.isEmpty)
        store.handleCanvasClick(at: CGPoint(x: 4, y: 0.2), joinRadius: 0.4)
        let window = try #require(store.project.windows.first)
        #expect(window.wallID == wall.id && abs(window.centerOffsetMeters - 4) < 0.001)
        #expect(window.headHeightMeters <= wall.heightMeters)
        #expect(store.selection == .window(window.id))
        #expect(store.project.doors.isEmpty)
    }

    @Test("Windows slide along their wall and go with their wall or floor")
    func moveAndDelete() throws {
        let (store, wall) = try storeWithWall()
        store.tool = .door
        store.placesWindow = true
        store.handleCanvasClick(at: CGPoint(x: 3, y: 0), joinRadius: 0.4)
        let id = try #require(store.project.windows.first?.id)
        store.move(.window(id), to: CGPoint(x: 7, y: 2))
        #expect(abs(store.project.windows[0].centerOffsetMeters - 7) < 0.001)
        store.move(.window(id), to: CGPoint(x: -5, y: 0))
        #expect(abs(store.project.windows[0].centerOffsetMeters - 0.6) < 0.001)
        #expect(store.floorProject.windows.count == 1)
        #expect(store.project.scoped(to: UUID()).windows.isEmpty)

        store.selection = .window(id)
        store.deleteSelection()
        #expect(store.project.windows.isEmpty)

        store.handleCanvasClick(at: CGPoint(x: 3, y: 0), joinRadius: 0.4)
        store.selection = .wall(wall.id)
        store.deleteSelection()
        #expect(store.project.windows.isEmpty)
    }

    @Test("Deleting a floor removes its windows")
    func deleteFloor() throws {
        let (store, _) = try storeWithWall()
        store.tool = .door
        store.placesWindow = true
        store.handleCanvasClick(at: CGPoint(x: 3, y: 0), joinRadius: 0.4)
        let ground = try #require(store.currentFloorID)
        store.addFloor(below: false)
        store.deleteFloor(ground)
        #expect(store.project.windows.isEmpty)
    }

    @Test("Windows block camera coverage, like the wall around them")
    func coverage() throws {
        let wall = WallSegment(start: CGPoint(x: 0, y: 0), end: CGPoint(x: 10, y: 0))
        var project = ProjectModel()
        project.walls = [wall]
        project.windows = [WallWindow(wallID: wall.id, widthMeters: 2, centerOffsetMeters: 5)]
        #expect(CoverageGeometry.rayHitDistance(origin: CGPoint(x: 5, y: 3), angle: -.pi / 2, walls: project.wallsForCoverage) != nil)
    }

    @Test("Walls get a gap at each window on the plan")
    func gaps() {
        let wall = WallSegment(start: CGPoint(x: 0, y: 0), end: CGPoint(x: 10, y: 0))
        let window = WallWindow(wallID: wall.id, widthMeters: 2, centerOffsetMeters: 3)
        let door = Door(wallID: wall.id, widthMeters: 1, centerOffsetMeters: 8)
        let pieces = wall.pieces(cutBy: [door], windows: [window])
        #expect(pieces.count == 3)
        #expect(pieces[0].end == CGPoint(x: 2, y: 0) && pieces[1].start == CGPoint(x: 4, y: 0))
        #expect(pieces[1].end == CGPoint(x: 7.5, y: 0) && pieces[2].start == CGPoint(x: 8.5, y: 0))
    }

    @Test("3D leaves wall under the sill and over the head, with glass between")
    func windowIn3D() throws {
        let (store, wall) = try storeWithWall()
        store.tool = .door
        store.placesWindow = true
        store.handleCanvasClick(at: CGPoint(x: 5, y: 0), joinRadius: 0.4)
        let window = try #require(store.project.windows.first)
        let controller = BlueprintSceneController()
        controller.update(project: store.project, currentFloorID: store.currentFloorID, options: BlueprintOptions(), underlay: nil, selection: nil)
        var wallHeights: [CGFloat] = [], panes = 0
        controller.scene.rootNode.enumerateHierarchy { node, _ in
            if node.name == "wall:\(wall.id.uuidString)" {
                for child in node.childNodes { if let box = child.geometry as? SCNBox, box.height > 0.1 { wallHeights.append(box.height) } }
            }
            if node.name == "window:\(window.id.uuidString)" { panes += 1 }
        }
        // Two full-height pieces, 0.9 m under the sill and 0.7 m over the 2.1 m head.
        #expect(wallHeights.filter { abs($0 - 2.8) < 0.001 }.count == 2)
        #expect(wallHeights.contains { abs($0 - 0.9) < 0.001 })
        #expect(wallHeights.contains { abs($0 - 0.7) < 0.001 })
        #expect(panes == 1)
        let hit = SCNNode()
        hit.name = "window:\(window.id.uuidString)"
        #expect(BlueprintSceneController.selection(for: hit) == .window(window.id))
    }

    @Test("Recalibrating keeps doors and windows over the same plan pixels")
    func recalibration() {
        var project = ProjectModel(pixelsPerMeter: 50)
        let wall = WallSegment(start: .zero, end: CGPoint(x: 10, y: 0))
        project.walls = [wall]
        project.doors = [Door(wallID: wall.id, widthMeters: 1, centerOffsetMeters: 4)]
        project.windows = [WallWindow(wallID: wall.id, widthMeters: 2, centerOffsetMeters: 8)]
        // 400 px is really 10 m → 40 px/m, so everything measured in meters grows by 50/40.
        project.recalibrateKeepingPixelPositions(pixelDistance: 400, realDistanceMeters: 10)
        #expect(abs(project.doors[0].centerOffsetMeters - 5) < 1e-9)
        #expect(abs(project.doors[0].widthMeters - 1.25) < 1e-9)
        #expect(abs(project.windows[0].centerOffsetMeters - 10) < 1e-9)
        #expect(abs(project.windows[0].widthMeters - 2.5) < 1e-9)
        // Sill and height are real-world heights, not plan lengths.
        #expect(project.windows[0].sillHeightMeters == 0.9)
    }
}
