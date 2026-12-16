import Testing
import Foundation
import CoreGraphics
@testable import Site_Planning

@Suite("Smart Measure: geometry engine")
struct GeometryEngineTests {
    // MARK: Rectangular rooms

    @Test("A rectangle grows from the start anchor; the opposite wall follows and the other side holds")
    func rectangleResize() throws {
        let (p, w) = SM.rectangle()
        let out = SM.proposal(GeometryEngine.propose(SM.lengthRequest(w[0], 14 * SM.ft, .start), in: p))
        let r = try #require(out).project
        #expect(abs(SM.length(w[0].id, r) - 14 * SM.ft) < 1e-6)
        #expect(abs(SM.length(w[2].id, r) - 14 * SM.ft) < 1e-6)       // opposite wall
        #expect(abs(SM.length(w[1].id, r) - 8 * SM.ft) < 1e-6)        // other dimension kept
        #expect(abs(SM.length(w[3].id, r) - 8 * SM.ft) < 1e-6)
        #expect(r.walls[0].start == p.walls[0].start)                  // anchor held
        // Corners are still shared.
        #expect(r.walls[0].end == r.walls[1].start)
        #expect(r.walls[2].end == r.walls[3].start)
    }

    @Test func centerAnchorGrowsBothWays() throws {
        let (p, w) = SM.rectangle()
        let r = try #require(SM.proposal(GeometryEngine.propose(SM.lengthRequest(w[0], 14 * SM.ft, .center), in: p))).project
        let before = (p.walls[0].start.x + p.walls[0].end.x) / 2
        #expect(abs((r.walls[0].start.x + r.walls[0].end.x) / 2 - before) < 1e-6)
        #expect(abs(SM.length(w[0].id, r) - 14 * SM.ft) < 1e-6)
    }

    @Test("Without a rectangle constraint, only connected walls follow; the room is not squared up")
    func noSilentRectangle() throws {
        let (p0, w) = SM.rectangle()
        var p = p0; p.constraints = []
        let r = try #require(SM.proposal(GeometryEngine.propose(SM.lengthRequest(w[0], 14 * SM.ft, .start), in: p))).project
        #expect(abs(SM.length(w[0].id, r) - 14 * SM.ft) < 1e-6)
        #expect(abs(SM.length(w[2].id, r) - 10 * SM.ft) < 1e-9)       // south wall untouched
        #expect(r.walls[1].end == p.walls[1].end)                       // far corner did not move
    }

    @Test("Doors keep their width and their distance from the reference corner")
    func openingsPreserved() throws {
        var (p, w) = SM.rectangle(12 * SM.ft, 8 * SM.ft)
        p.doors = [Door(wallID: w[0].id, widthMeters: 3 * SM.ft, centerOffsetMeters: 2 * SM.ft + 1.5 * SM.ft)]
        for anchor in [Anchor.start, .end, .center] {
            let r = try #require(SM.proposal(GeometryEngine.propose(SM.lengthRequest(w[0], 15 * SM.ft, anchor), in: p))).project
            #expect(abs(r.doors[0].widthMeters - 3 * SM.ft) < 1e-12)
            #expect(abs(r.doors[0].centerOffsetMeters - 3.5 * SM.ft) < 1e-12)   // 2' from the start corner
        }
    }

    @Test("An opening measured from the end keeps that distance when the wall grows")
    func openingFromEnd() throws {
        var (p, w) = SM.rectangle(12 * SM.ft, 8 * SM.ft)
        let door = Door(wallID: w[0].id, widthMeters: 3 * SM.ft, centerOffsetMeters: 12 * SM.ft - 3.5 * SM.ft)   // 2' from the end
        p.doors = [door]
        var oc = GeometryConstraint(kind: "openingOffset", refs: [VertexRef(wallID: w[0].id, end: 1)], openingID: door.id)
        oc.floorID = SM.floor
        p.constraints.append(oc)
        let r = try #require(SM.proposal(GeometryEngine.propose(SM.lengthRequest(w[0], 15 * SM.ft, .start), in: p))).project
        #expect(abs(r.doors[0].centerOffsetMeters - (15 * SM.ft - 3.5 * SM.ft)) < 1e-9)
    }

    @Test func shrinkingPastAnOpeningIsRefused() throws {
        var (p, w) = SM.rectangle(12 * SM.ft, 8 * SM.ft)
        p.doors = [Door(wallID: w[0].id, widthMeters: 3 * SM.ft, centerOffsetMeters: 9 * SM.ft)]
        let d = try #require(SM.failure(GeometryEngine.propose(SM.lengthRequest(w[0], 6 * SM.ft, .start), in: p)))
        #expect(d.reason == .openingInvalid)
        #expect(d.resolutions.contains(.resizeOpening))
    }

    // MARK: Conflicts and validation

    @Test("A reading that contradicts a locked opposite wall is explained, not averaged")
    func contradictionIsDiagnosed() throws {
        var (p, w) = SM.rectangle(12 * SM.ft, 8 * SM.ft)
        var lock = GeometryConstraint(kind: "wallLength", wallIDs: [w[2].id], value: 12 * SM.ft, locked: true); lock.floorID = SM.floor
        p.constraints.append(lock)
        let d = try #require(SM.failure(GeometryEngine.propose(SM.lengthRequest(w[0], 12 * SM.ft + 2 * 0.0254, .start), in: p)))
        #expect(d.reason == .conflict)
        #expect(d.conflictingConstraintIDs.contains(lock.id))
        #expect(d.message.contains("rectangular"))
        #expect(d.resolutions.contains(.keepPending) && d.resolutions.contains(.remeasure))
    }

    @Test func lockedLengthNeedsExplicitReplacement() throws {
        var (p, w) = SM.rectangle(12 * SM.ft, 8 * SM.ft)
        p.constraints = []
        let locked = try #require(SM.proposal(GeometryEngine.propose(SM.lengthRequest(w[0], 13 * SM.ft, .start, lock: true), in: p))).project
        #expect(locked.constraints.count == 1)
        let refused = try #require(SM.failure(GeometryEngine.propose(SM.lengthRequest(w[0], 14 * SM.ft, .start), in: locked)))
        #expect(refused.reason == .locked)
        let replaced = try #require(SM.proposal(GeometryEngine.propose(SM.lengthRequest(w[0], 14 * SM.ft, .start, lock: true, replace: true), in: locked))).project
        #expect(replaced.constraints.count == 1)
        #expect(abs(SM.length(w[0].id, replaced) - 14 * SM.ft) < 1e-6)
    }

    @Test func invalidValuesAreRefusedAndNothingChanges() {
        let (p, w) = SM.rectangle()
        for v in [0.0, -1, Double.nan, Double.infinity, 0.001, 500] {
            #expect(SM.failure(GeometryEngine.propose(SM.lengthRequest(w[0], v), in: p)) != nil, "\(v)")
        }
    }

    @Test func missingTargetIsReported() throws {
        let (p, _) = SM.rectangle()
        let ghost = SM.wall((0, 0), (1, 0))
        let d = try #require(SM.failure(GeometryEngine.propose(SM.lengthRequest(ghost, 3), in: p)))
        #expect(d.reason == .unknownTarget)
    }

    @Test func staleProposalIsDetected() throws {
        let (p, w) = SM.rectangle()
        let proposal = try #require(SM.proposal(GeometryEngine.propose(SM.lengthRequest(w[0], 4), in: p)))
        #expect(!GeometryEngine.isStale(proposal, against: p))
        var changed = p; changed.walls[1].heightMeters += 1
        #expect(GeometryEngine.isStale(proposal, against: changed))
    }

    @Test("A wall cannot be pulled through another wall")
    func crossingRefused() throws {
        // A long wall whose end would sweep through a parallel wall.
        var walls = SM.polygon([(0, 0), (4, 0), (4, 3), (0, 3)])
        walls.append(SM.wall((5, -1), (5, 4)))
        let p = SM.project(walls)
        let d = try #require(SM.failure(GeometryEngine.propose(SM.lengthRequest(walls[0], 7, .start), in: p)))
        #expect(d.reason == .selfIntersection)
    }

    // MARK: Irregular rooms

    @Test("A diagonal fixes a quadrilateral's shape; an impossible diagonal is refused")
    func diagonalsAndTriangles() throws {
        let walls = SM.polygon([(0, 0), (4, 0), (4, 3), (0, 3)])
        var p = SM.project(walls)
        func lock(_ i: Int, _ v: Double) { var c = GeometryConstraint(kind: "wallLength", wallIDs: [walls[i].id], value: v, locked: true); c.floorID = SM.floor; p.constraints.append(c) }
        lock(0, 4); lock(1, 3); lock(2, 4); lock(3, 3)
        let topo = WallTopology(walls: walls)
        let ac = [VertexRef(wallID: walls[0].id, end: 0), VertexRef(wallID: walls[1].id, end: 1)]
        var diag = GeometryConstraint(kind: "distance", refs: ac, value: 5.4); diag.floorID = SM.floor
        let ok = try #require(SM.proposal(GeometryEngine.propose(PrecisionRequest(floorID: SM.floor, constraint: diag, anchor: .start, persist: true), in: p)))
        let r = ok.project
        let a = r.walls[0].start, c = r.walls[1].end
        #expect(abs(hypot(Double(c.x - a.x), Double(c.y - a.y)) - 5.4) < 1e-6)
        for i in 0..<4 { #expect(abs(r.walls[i].lengthMeters - [4, 3, 4, 3][i]) < 1e-6) }
        #expect(WallTopology(walls: r.walls).rooms().first!.signedArea > 0)   // not flipped
        _ = topo
        var impossible = diag; impossible.value = 8   // longer than 4 + 3
        let d = SM.failure(GeometryEngine.propose(PrecisionRequest(floorID: SM.floor, constraint: impossible, anchor: .start, persist: true), in: p))
        #expect(d != nil)
    }

    @Test func angleConstraintSetsACorner() throws {
        let walls = SM.polygon([(0, 0), (4, 0), (4, 3), (0, 3)])
        var p = SM.project(walls); p.constraints = []
        var c = GeometryConstraint(kind: "angle", wallIDs: [walls[0].id, walls[1].id], value: 100 * .pi / 180); c.floorID = SM.floor
        let r = try #require(SM.proposal(GeometryEngine.propose(PrecisionRequest(floorID: SM.floor, constraint: c, anchor: .start, persist: true), in: p))).project
        let topo = WallTopology(walls: r.walls)
        let s = topo.sharedVertex(walls[0].id, walls[1].id)!
        let u = CGPoint(x: r.walls[0].start.x - topo.positions[s].x, y: r.walls[0].start.y - topo.positions[s].y)
        let v = CGPoint(x: r.walls[1].end.x - topo.positions[s].x, y: r.walls[1].end.y - topo.positions[s].y)
        let angle = abs(atan2(Double(u.x * v.y - u.y * v.x), Double(u.x * v.x + u.y * v.y)))
        #expect(abs(angle - 100 * .pi / 180) < 1e-6)
    }

    @Test("A T-junction slides along its host wall when the host is lengthened")
    func tJunctionFollowsHost() throws {
        var walls = SM.polygon([(0, 0), (6, 0), (6, 3), (0, 3)])
        let partition = SM.wall((3, 0), (3, 3)); walls.append(partition)
        let p = SM.project(walls)
        let r = try #require(SM.proposal(GeometryEngine.propose(SM.lengthRequest(walls[0], 8, .start), in: p))).project
        let topo = WallTopology(walls: r.walls)
        let hostWall = r.walls[0]
        let tip = r.walls[4].start
        // The partition's top end is still on the north wall.
        #expect(abs(Double(tip.y - hostWall.start.y)) < 1e-6)
        #expect(tip.x >= hostWall.start.x && tip.x <= hostWall.end.x)
        #expect(topo.attachments.contains { $0.host == walls[0].id })
    }

    // MARK: Degrees of freedom and the advisor

    @Test func advisorAsksForTheMinimumAndPrefersWalls() {
        let walls = SM.polygon([(0, 0), (4, 0), (4, 3), (0, 3)])
        let p = SM.project(walls)
        let topo = WallTopology(walls: walls)
        let room = topo.rooms()[0]
        // Nothing known: a quadrilateral has 5 shape DOF; 4 lengths leave 1, which needs a diagonal.
        let none = MeasurementAdvisor.analyze(room: room, topo: topo, constraints: [])
        #expect(none.remainingShapeDOF == 5)
        #expect(none.suggestions.count == 5)
        #expect(none.suggestions.filter { $0.kind == .diagonal }.count == 1)
        #expect(none.suggestions.filter { $0.kind == .wallLength }.count == 4)
        // A rectangle needs only two adjacent lengths.
        var rect = GeometryConstraint(kind: "rectangle", wallIDs: walls.map(\.id)); rect.floorID = SM.floor
        let r = MeasurementAdvisor.analyze(room: room, topo: topo, constraints: [rect])
        #expect(r.suggestions.count == 2 && r.suggestions.allSatisfy { $0.kind == .wallLength })
        _ = p
    }

    @Test func skippedMeasurementsAreReplacedByAlternatives() {
        let walls = SM.polygon([(0, 0), (4, 0), (4, 3), (0, 3)])
        let topo = WallTopology(walls: walls)
        var rect = GeometryConstraint(kind: "rectangle", wallIDs: walls.map(\.id)); rect.floorID = SM.floor
        let skip = Set(walls.map { "wallLength:\($0.id.uuidString)" })
        let r = MeasurementAdvisor.analyze(room: topo.rooms()[0], topo: topo, constraints: [rect], skipped: skip)
        #expect(!r.suggestions.isEmpty)
        #expect(r.suggestions.allSatisfy { $0.kind != .wallLength })
    }

    @Test func fullyDeterminedRoomNeedsNothing() throws {
        var (p, w) = SM.rectangle()
        for i in [0, 1] { var c = GeometryConstraint(kind: "wallLength", wallIDs: [w[i].id], value: w[i].lengthMeters); c.floorID = SM.floor; p.constraints.append(c) }
        let topo = WallTopology(walls: p.walls)
        let r = MeasurementAdvisor.analyze(room: topo.rooms()[0], topo: topo, constraints: p.constraints)
        #expect(r.isFullyDetermined && r.suggestions.isEmpty)
    }

    // MARK: Repeated edits and undo

    @Test("100 resizes of a rectangle never drift or break it")
    func repeatedResizeIsStable() throws {
        var (p, w) = SM.rectangle()
        var rng = SeededGenerator(seed: 7)
        for _ in 0..<100 {
            let wall = w[Int.random(in: 0..<4, using: &rng)]
            let v = Double.random(in: 1.5...9, using: &rng)
            let anchor = Anchor.allCases.randomElement(using: &rng)!
            if let r = SM.proposal(GeometryEngine.propose(SM.lengthRequest(wall, v, anchor), in: p)) { p = r.project }
        }
        let topo = WallTopology(walls: p.walls)
        #expect(topo.positions.count == 4)
        try assertRectangle(p.walls)
    }

    // MARK: Property test

    @Test("Random edit sequences keep every invariant", arguments: [1, 2, 3, 4, 5])
    func propertyInvariants(seed: UInt64) throws {
        var rng = SeededGenerator(seed: seed)
        let w = Double.random(in: 2...8, using: &rng), h = Double.random(in: 2...6, using: &rng)
        var (p, walls) = SM.rectangle(w, h)
        let door = Door(wallID: walls[0].id, widthMeters: 0.8, centerOffsetMeters: 0.6)
        p.doors = [door]
        for _ in 0..<40 {
            let before = p
            let wall = walls[Int.random(in: 0..<4, using: &rng)]
            let v = Double.random(in: 0.5...12, using: &rng)
            let anchor = Anchor.allCases.randomElement(using: &rng)!
            let lock = Bool.random(using: &rng)
            switch GeometryEngine.propose(SM.lengthRequest(wall, v, anchor, lock: lock, replace: true), in: p) {
            case .proposed(let pr):
                p = pr.project
                for ww in p.walls { #expect([ww.start.x, ww.start.y, ww.end.x, ww.end.y].allSatisfy { $0.isFinite }) }
                try assertRectangle(p.walls)
                #expect(WallTopology(walls: p.walls).positions.count == 4)           // still connected
                let len = p.walls[0].lengthMeters
                for d in p.doors { #expect(d.centerOffsetMeters - d.widthMeters / 2 >= -1e-9 && d.centerOffsetMeters + d.widthMeters / 2 <= len + 1e-9) }
                if lock { #expect(abs(SM.length(wall.id, p) - v) < 1e-5) }
                // Save and reopen.
                let data = try CamPlanFile.encode(p)
                let reopened = try CamPlanFile.decode(data)
                #expect(reopened.walls == p.walls && reopened.constraints == p.constraints)
            case .failed:
                #expect(p == before)
            }
        }
    }

    private func assertRectangle(_ walls: [WallSegment]) throws {
        let s = walls.map { ($0.end.x - $0.start.x, $0.end.y - $0.start.y) }
        for i in 0..<4 {
            let a = s[i], b = s[(i + 1) % 4]
            let dot = Double(a.0 * b.0 + a.1 * b.1) / max(hypot(Double(a.0), Double(a.1)) * hypot(Double(b.0), Double(b.1)), 1e-12)
            #expect(abs(dot) < 1e-6)
        }
        #expect(abs(walls[0].lengthMeters - walls[2].lengthMeters) < 1e-6)
        #expect(abs(walls[1].lengthMeters - walls[3].lengthMeters) < 1e-6)
    }
}

/// Deterministic random numbers so a failing property case can be replayed.
struct SeededGenerator: RandomNumberGenerator {
    private var state: UInt64
    init(seed: UInt64) { state = seed &+ 0x9E3779B97F4A7C15 }
    mutating func next() -> UInt64 {
        state &+= 0x9E3779B97F4A7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58476D1CE4E5B9
        z = (z ^ (z >> 27)) &* 0x94D049BB133111EB
        return z ^ (z >> 31)
    }
}
