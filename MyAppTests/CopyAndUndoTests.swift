import Testing
import Foundation
import CoreGraphics
@testable import Site_Planning

/// Right-click wall undo, copying doors and windows to new walls, double windows, and opening
/// files from builds that stored windows as doors.
@Suite("Copy and undo")
@MainActor
struct CopyAndUndoTests {
    private func storeWithWall() throws -> (ProjectStore, WallSegment) {
        let store = ProjectStore(project: ProjectModel(canvasMode: .map))
        store.mapVisibleRegion = MapRegion(centerLatitude: 40.7, centerLongitude: -73.9, latitudeDelta: 0.002, longitudeDelta: 0.002)
        store.lockMap()
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: 0, y: 0))
        store.handleCanvasClick(at: CGPoint(x: 10, y: 0))
        return (store, try #require(store.project.walls.first))
    }

    @Test("Right-click undo removes the last walls placed and continues the chain from there")
    func removeLastWall() throws {
        let (store, _) = try storeWithWall()   // Wall tool, chain at (10, 0).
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
    }

    @Test("Clicking a window with Add Door / Window copies its size, sill and style to new ones")
    func copyWindow() throws {
        let (store, _) = try storeWithWall()
        store.tool = .door
        store.placesWindow = true
        store.newWindowIsDouble = true
        store.handleCanvasClick(at: CGPoint(x: 3, y: 0), joinRadius: 0.4)
        let original = try #require(store.project.windows.first)
        #expect(original.isDouble)
        store.project.windows[0].widthMeters = 1.4
        store.project.windows[0].heightMeters = 0.8
        store.project.windows[0].sillHeightMeters = 1.3

        store.placesWindow = false   // A door kind is picked in the toolbar…
        store.handleItemClick(.window(original.id))   // …then the window is clicked.
        #expect(store.placesWindow && store.newWindowIsDouble)
        store.handleCanvasClick(at: CGPoint(x: 8, y: 0), joinRadius: 0.4)
        let copy = try #require(store.project.windows.last)
        #expect(copy.id != original.id && copy.isDouble)
        #expect(copy.widthMeters == 1.4 && copy.heightMeters == 0.8 && copy.sillHeightMeters == 1.3)
    }

    @Test("Clicking a door copies its kind, width and swing")
    func copyDoor() throws {
        let (store, _) = try storeWithWall()
        store.tool = .door
        store.newDoorKind = .double
        store.handleCanvasClick(at: CGPoint(x: 3, y: 0), joinRadius: 0.4)
        let original = try #require(store.project.doors.first)
        store.project.doors[0].widthMeters = 2.2
        store.project.doors[0].opensLeft = false
        store.newDoorKind = .single
        store.handleItemClick(.door(original.id))
        store.handleCanvasClick(at: CGPoint(x: 8, y: 0), joinRadius: 0.4)
        let copy = try #require(store.project.doors.last)
        #expect(copy.kind == .double && copy.widthMeters == 2.2 && !copy.opensLeft)
    }

    @Test("Double windows save; single windows are written exactly as before")
    func doubleWindowPersistence() throws {
        var project = ProjectModel()
        let wall = WallSegment(start: .zero, end: CGPoint(x: 10, y: 0))
        project.walls = [wall]
        project.windows = [WallWindow(wallID: wall.id, centerOffsetMeters: 3, isDouble: true),
                           WallWindow(wallID: wall.id, centerOffsetMeters: 7)]
        let data = try CamPlanFile.encode(project)
        let reopened = try CamPlanFile.decode(data)
        #expect(reopened.windows.map(\.isDouble) == [true, false])
        let single = try JSONEncoder().encode(WallWindow(wallID: wall.id, centerOffsetMeters: 1))
        #expect(!String(decoding: single, as: UTF8.self).contains("isDouble"))
    }

    @Test("Files that stored windows as doors open with them as real windows")
    func legacyWindowsBecomeWindows() throws {
        var project = ProjectModel()
        let wall = WallSegment(start: .zero, end: CGPoint(x: 10, y: 0))
        project.walls = [wall]
        project.doors = [Door(wallID: wall.id, centerOffsetMeters: 2)]
        var json = try #require(try JSONSerialization.jsonObject(with: CamPlanFile.encode(project)) as? [String: Any])
        var body = try #require(json["project"] as? [String: Any])   // The file wraps the project in an envelope.
        var doors = try #require(body["doors"] as? [[String: Any]])
        doors.append(["id": UUID().uuidString, "wallID": wall.id.uuidString, "kind": "Double Window",
                      "widthMeters": 1.8, "centerOffsetMeters": 6, "heightMeters": 1.1, "sillHeightMeters": 1.0])
        body["doors"] = doors
        json["project"] = body
        let reopened = try CamPlanFile.decode(JSONSerialization.data(withJSONObject: json))
        #expect(reopened.doors.count == 1)
        let window = try #require(reopened.windows.first)
        #expect(window.isDouble && window.widthMeters == 1.8 && window.sillHeightMeters == 1.0 && window.heightMeters == 1.1)
    }
}
