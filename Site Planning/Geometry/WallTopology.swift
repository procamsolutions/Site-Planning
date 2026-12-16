import Foundation
import CoreGraphics

/// Connectivity derived from wall coordinates. Walls do not store vertex IDs: two endpoints are the
/// same corner only when they lie within `vertexTolerance` (1 mm) of each other, so walls that merely
/// sit near one another are never merged. A T-junction is an endpoint that lies on another wall's
/// interior. Nothing here modifies a project; it is rebuilt on demand and never during pointer moves.
nonisolated struct WallTopology {
    static let vertexTolerance: Double = 0.001

    struct Attachment: Hashable, Sendable {
        var vertex: Int
        var host: UUID
        var distanceFromHostStart: Double
    }

    /// An enclosed face of the wall graph. `signedArea` is positive for rooms.
    struct Room: Hashable, Sendable {
        /// Walls around the room in order, each listed once per consecutive run.
        var wallIDs: [UUID]
        /// Every vertex on the boundary, in order (includes T-junction vertices).
        var vertices: [Int]
        /// Corners only: boundary vertices where the boundary turns (not collinear).
        var corners: [Int]
        var signedArea: Double
        var area: Double { abs(signedArea) }
        var perimeter: Double
        var key: Set<UUID> { Set(wallIDs) }
    }

    let walls: [WallSegment]
    private(set) var positions: [CGPoint] = []
    private(set) var vertexOf: [VertexRef: Int] = [:]
    private(set) var incident: [[VertexRef]] = []
    private(set) var attachments: [Attachment] = []
    private(set) var wallIndex: [UUID: Int] = [:]

    init(walls: [WallSegment]) {
        self.walls = walls
        for (i, w) in walls.enumerated() { wallIndex[w.id] = i }
        cluster()
        findAttachments()
    }

    func vertex(_ ref: VertexRef) -> Int? { vertexOf[ref] }
    func wall(_ id: UUID) -> WallSegment? { wallIndex[id].map { walls[$0] } }

    func vertices(of wallID: UUID) -> (Int, Int)? {
        guard let s = vertexOf[VertexRef(wallID: wallID, end: 0)], let e = vertexOf[VertexRef(wallID: wallID, end: 1)] else { return nil }
        return (s, e)
    }

    /// The vertex two walls share, if any.
    func sharedVertex(_ a: UUID, _ b: UUID) -> Int? {
        guard let (as_, ae) = vertices(of: a), let (bs, be) = vertices(of: b) else { return nil }
        for v in [as_, ae] where v == bs || v == be { return v }
        return nil
    }

    // MARK: Building

    private mutating func cluster() {
        struct Key: Hashable { var x: Int; var y: Int }
        let cell = WallTopology.vertexTolerance * 2
        var parent: [Int] = []
        var refs: [VertexRef] = []
        var points: [CGPoint] = []
        for w in walls {
            for (end, p) in [(0, w.start), (1, w.end)] {
                refs.append(VertexRef(wallID: w.id, end: end)); points.append(p); parent.append(parent.count)
            }
        }
        func find(_ i: Int) -> Int { var i = i; while parent[i] != i { parent[i] = parent[parent[i]]; i = parent[i] }; return i }
        var grid: [Key: [Int]] = [:]
        for i in points.indices {
            let k = Key(x: Int((Double(points[i].x) / cell).rounded(.down)), y: Int((Double(points[i].y) / cell).rounded(.down)))
            for dx in -1...1 { for dy in -1...1 {
                for j in grid[Key(x: k.x + dx, y: k.y + dy)] ?? [] {
                    if hypot(Double(points[i].x - points[j].x), Double(points[i].y - points[j].y)) <= WallTopology.vertexTolerance {
                        parent[find(i)] = find(j)
                    }
                }
            } }
            grid[k, default: []].append(i)
        }
        var index: [Int: Int] = [:]
        for i in points.indices {
            let root = find(i)
            let v: Int
            if let existing = index[root] { v = existing } else {
                v = positions.count; index[root] = v; positions.append(points[i]); incident.append([])
            }
            vertexOf[refs[i]] = v
            incident[v].append(refs[i])
        }
    }

    private mutating func findAttachments() {
        for v in positions.indices {
            let p = positions[v]
            for w in walls {
                if incident[v].contains(where: { $0.wallID == w.id }) { continue }
                let dx = Double(w.end.x - w.start.x), dy = Double(w.end.y - w.start.y)
                let len = hypot(dx, dy)
                guard len > 1e-9 else { continue }
                let t = (Double(p.x - w.start.x) * dx + Double(p.y - w.start.y) * dy) / len
                guard t > WallTopology.vertexTolerance, t < len - WallTopology.vertexTolerance else { continue }
                let off = abs((Double(p.x - w.start.x) * dy - Double(p.y - w.start.y) * dx) / len)
                if off <= WallTopology.vertexTolerance { attachments.append(Attachment(vertex: v, host: w.id, distanceFromHostStart: t)) }
            }
        }
    }

    // MARK: Rooms

    private struct Edge { var a: Int; var b: Int; var wall: UUID }

    /// Enclosed rooms, by tracing faces of the planar graph (walls split at T-junctions).
    func rooms() -> [Room] {
        var edges: [Edge] = []
        var seenPair = Set<[Int]>()
        for w in walls {
            guard let (s, e) = vertices(of: w.id), s != e else { continue }
            var chain: [(Double, Int)] = [(0, s), (Double(w.lengthMeters), e)]
            for at in attachments where at.host == w.id { chain.append((at.distanceFromHostStart, at.vertex)) }
            chain.sort { $0.0 < $1.0 }
            for i in 0..<(chain.count - 1) {
                let a = chain[i].1, b = chain[i + 1].1
                guard a != b, seenPair.insert([min(a, b), max(a, b)]).inserted else { continue }
                edges.append(Edge(a: a, b: b, wall: w.id))
            }
        }
        // Neighbours of each vertex, sorted by angle.
        var around: [[(to: Int, edge: Int, angle: Double)]] = Array(repeating: [], count: positions.count)
        for (i, e) in edges.enumerated() {
            let pa = positions[e.a], pb = positions[e.b]
            around[e.a].append((e.b, i, atan2(Double(pb.y - pa.y), Double(pb.x - pa.x))))
            around[e.b].append((e.a, i, atan2(Double(pa.y - pb.y), Double(pa.x - pb.x))))
        }
        for v in around.indices { around[v].sort { $0.angle < $1.angle } }

        var used = Set<[Int]>()  // directed half-edges [from, to]
        var rooms: [Room] = []
        for e in edges {
            for (from, to) in [(e.a, e.b), (e.b, e.a)] {
                if used.contains([from, to]) { continue }
                var loop: [(Int, Int, UUID)] = []
                var cu = from, cv = to
                var guardCount = 0
                while !used.contains([cu, cv]) && guardCount < edges.count * 2 + 4 {
                    used.insert([cu, cv]); guardCount += 1
                    let edgeIndex = around[cu].first(where: { $0.to == cv })!.edge
                    loop.append((cu, cv, edges[edgeIndex].wall))
                    // At cv, the next boundary edge is the one just clockwise of the way we came in.
                    let list = around[cv]
                    guard let back = list.firstIndex(where: { $0.to == cu }) else { break }
                    let next = list[(back - 1 + list.count) % list.count]
                    cu = cv; cv = next.to
                }
                guard loop.count >= 3, cu == from, cv == to else { continue }
                var area = 0.0, perimeter = 0.0
                for (a, b, _) in loop {
                    let p = positions[a], q = positions[b]
                    area += Double(p.x * q.y - q.x * p.y)
                    perimeter += hypot(Double(q.x - p.x), Double(q.y - p.y))
                }
                area /= 2
                guard area > 1e-4 else { continue }
                var wallIDs: [UUID] = []
                for (_, _, w) in loop where wallIDs.last != w { wallIDs.append(w) }
                if wallIDs.count > 1, wallIDs.first == wallIDs.last { wallIDs.removeLast() }
                let verts = loop.map { $0.0 }
                var corners: [Int] = []
                for i in verts.indices {
                    let p = positions[verts[(i + verts.count - 1) % verts.count]], q = positions[verts[i]], r = positions[verts[(i + 1) % verts.count]]
                    let cross = Double((q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x))
                    let scale = hypot(Double(q.x - p.x), Double(q.y - p.y)) * hypot(Double(r.x - q.x), Double(r.y - q.y))
                    if scale > 0, abs(cross) / scale > 1e-4 { corners.append(verts[i]) }
                }
                rooms.append(Room(wallIDs: wallIDs, vertices: verts, corners: corners, signedArea: area, perimeter: perimeter))
            }
        }
        return rooms
    }
}
