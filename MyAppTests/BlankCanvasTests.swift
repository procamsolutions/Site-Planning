import Testing
import Foundation
import CoreGraphics
@testable import Site_Planning

/// The Blank background: draw from scratch with no floor plan image or satellite map.
@Suite("Blank canvas")
@MainActor
struct BlankCanvasTests {
    @Test("Walls and equipment can be placed right away, with no image, map or calibration")
    func placesWithoutBackground() throws {
        let store = ProjectStore(project: ProjectModel(canvasMode: .blank))
        #expect(store.floorPlanImage == nil && store.canPlaceItems)
        store.tool = .wall
        store.handleCanvasClick(at: CGPoint(x: -4, y: 2))   // Negative coordinates are fine: the grid has no edge.
        store.handleCanvasClick(at: CGPoint(x: 6, y: 2))
        #expect(store.project.walls.count == 1)
        store.tool = .camera
        store.handleCanvasClick(at: CGPoint(x: 1, y: 8))
        #expect(store.project.cameras.count == 1)
    }

    @Test("The blank background saves and reopens, and walls are drawn dark on it")
    func persistsAndColors() throws {
        var project = ProjectModel(canvasMode: .blank)
        project.walls = [WallSegment(start: .zero, end: CGPoint(x: 5, y: 0))]
        let reopened = try CamPlanFile.decode(CamPlanFile.encode(project))
        #expect(reopened.canvasMode == .blank && reopened.walls.count == 1)
        #expect(WallSegment.automaticColor(for: .blank, kind: .fullWall) == WallSegment.automaticColor(for: .floorPlan, kind: .fullWall))
        #expect(CanvasMode.blank.displayName == "Blank grid")
    }

    @Test("Zoom to Fit frames a drawing that isn't at the origin")
    func fitContentRect() {
        var viewport = CanvasViewport()
        let rect = CGRect(x: -500, y: -200, width: 1000, height: 400)
        let view = CGSize(width: 800, height: 600)
        viewport.fit(contentRect: rect, in: view)
        let center = viewport.toView(CGPoint(x: rect.midX, y: rect.midY))
        #expect(abs(center.x - 400) < 0.001 && abs(center.y - 300) < 0.001)
        #expect(abs(viewport.zoom - 0.8 * 0.95) < 0.001)
    }
}
