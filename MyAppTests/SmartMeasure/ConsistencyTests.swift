import Testing
import Foundation
import SceneKit
@testable import Site_Planning

@Suite("Smart Measure: 2D and 3D agree")
@MainActor
struct ConsistencyTests {
    /// What the 3D view stands on the ground along a wall, plus its doors' openings, must be exactly
    /// the wall's length in the model that the 2D plan draws from: a typed length can never leave the
    /// two views disagreeing.
    private func groundCoverage(of wall: WallSegment, in project: ProjectModel, floorID: UUID) -> Double {
        let controller = BlueprintSceneController()
        controller.update(project: project, currentFloorID: floorID, options: BlueprintOptions(), underlay: nil, selection: nil)
        var covered = 0.0
        controller.scene.rootNode.enumerateHierarchy { node, _ in
            guard node.name == "wall:\(wall.id.uuidString)" else { return }
            for child in node.childNodes {
                // Blocks standing on the floor; trims (thin) and headers (off the floor) do not count.
                guard let box = child.geometry as? SCNBox, box.height > 0.1, abs(Double(child.position.y) - Double(box.height) / 2) < 1e-3 else { continue }
                covered += Double(box.width)
            }
        }
        for door in project.doors where door.wallID == wall.id {
            covered += min(door.widthMeters, wall.lengthMeters)
        }
        return covered
    }

    @Test("After typed lengths, every wall is the same length in 2D and 3D, doors and windows included")
    func typedLengthsMatchIn3D() {
        var (p, w) = SM.rectangle(10 * SM.ft, 8 * SM.ft)
        p.doors = [Door(wallID: w[0].id, centerOffsetMeters: 1.2)]
        p.windows = [WallWindow(wallID: w[1].id, centerOffsetMeters: 1.0)]
        p.floors[0].id = SM.floor                       // the floor these walls are on
        let floorID = SM.floor
        let store = ProjectStore(project: p)
        store.smart.anchor = .start
        store.smart.submit(text: "14'", target: MeasurementTarget(kind: "wallLength", ids: [w[0].id]))
        store.smart.submit(text: "11' 3 1/2\"", target: MeasurementTarget(kind: "wallLength", ids: [w[1].id]))
        let walls = store.project.walls
        #expect(abs(walls[0].lengthMeters - 14 * SM.ft) < 1e-6)
        for wall in walls {
            #expect(abs(groundCoverage(of: wall, in: store.project, floorID: floorID) - wall.lengthMeters) < 1e-3, "wall \(wall.id)")
        }
    }
}
