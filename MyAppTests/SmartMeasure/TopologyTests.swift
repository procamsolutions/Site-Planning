import Testing
import Foundation
import CoreGraphics
@testable import Site_Planning

@Suite("Smart Measure: wall topology")
struct TopologyTests {
    @Test func rectangleHasFourSharedCornersAndOneRoom() {
        let walls = SM.polygon([(0, 0), (4, 0), (4, 3), (0, 3)])
        let topo = WallTopology(walls: walls)
        #expect(topo.positions.count == 4)
        #expect(topo.vertices(of: walls[0].id)!.1 == topo.vertices(of: walls[1].id)!.0)
        let rooms = topo.rooms()
        #expect(rooms.count == 1)
        #expect(abs(rooms[0].area - 12) < 1e-9)
        #expect(abs(rooms[0].perimeter - 14) < 1e-9)
        #expect(rooms[0].corners.count == 4)
    }

    @Test("Walls a few millimetres apart are not merged")
    func nearbyWallsStaySeparate() {
        let a = SM.wall((0, 0), (4, 0)), b = SM.wall((4.01, 0), (4.01, 3))
        #expect(WallTopology(walls: [a, b]).positions.count == 4)
        let c = SM.wall((4.0005, 0), (4.0005, 3))
        #expect(WallTopology(walls: [a, c]).positions.count == 3)
    }

    @Test func tJunctionIsAnAttachmentAndSplitsTheRoom() {
        var walls = SM.polygon([(0, 0), (6, 0), (6, 3), (0, 3)])
        walls.append(SM.wall((3, 0), (3, 3)))   // partition from the north wall to the south wall
        let topo = WallTopology(walls: walls)
        #expect(topo.attachments.count == 2)
        #expect(topo.attachments.allSatisfy { abs($0.distanceFromHostStart - 3) < 1e-9 || $0.host == walls[1].id || $0.host == walls[3].id })
        let rooms = topo.rooms()
        #expect(rooms.count == 2)
        #expect(rooms.allSatisfy { abs($0.area - 9) < 1e-9 })
    }

    @Test func lShapeIsOneRoomWithSixCorners() {
        let walls = SM.polygon([(0, 0), (4, 0), (4, 2), (2, 2), (2, 4), (0, 4)])
        let rooms = WallTopology(walls: walls).rooms()
        #expect(rooms.count == 1)
        #expect(abs(rooms[0].area - 12) < 1e-9)
        #expect(rooms[0].corners.count == 6)
    }

    @Test func openChainHasNoRoom() {
        let walls = [SM.wall((0, 0), (4, 0)), SM.wall((4, 0), (4, 3))]
        #expect(WallTopology(walls: walls).rooms().isEmpty)
    }
}
