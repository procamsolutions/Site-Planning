import Foundation
import CoreGraphics

// Reading and constraint records for Smart Measure. Foundation + CoreGraphics only, so the
// Windows compatibility oracle can compile this file with `swiftc`.
//
// Four concepts are kept apart on purpose:
//   1. `Reading`          a raw physical reading, never rewritten when geometry changes
//   2. `MeasurementTarget`    the architectural property a reading is assigned to
//   3. `GeometryConstraint`   a rule the solver must honour (may reference a measurement)
//   4. calculated geometry    the wall coordinates, which stay in `WallSegment`
//
// Kinds, statuses and sources are open strings (not enums) so a file written by a newer app,
// containing a value this build does not know, is still read and written back unchanged.

/// A string-backed value that tolerates values it does not know.
nonisolated struct OpenTag: RawRepresentable, Codable, Hashable, Sendable, ExpressibleByStringLiteral {
    var rawValue: String
    init(rawValue: String) { self.rawValue = rawValue }
    init(stringLiteral value: String) { self.rawValue = value }
    init(from decoder: any Decoder) throws { rawValue = try decoder.singleValueContainer().decode(String.self) }
    func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(rawValue)
    }
}

nonisolated enum MeasurementStatus {
    static let estimated: OpenTag = "estimated"
    static let manual: OpenTag = "manual"
    static let captured: OpenTag = "captured"
    static let verified: OpenTag = "verified"
    static let pending: OpenTag = "pending"
    static let conflicting: OpenTag = "conflicting"
}

nonisolated enum MeasurementSource {
    static let manual: OpenTag = "manual"
    static let keyboard: OpenTag = "keyboard"
    static let simulated: OpenTag = "simulated"
    static let reekon: OpenTag = "reekon"
    static let huepar: OpenTag = "huepar"
}

/// Which physical surface or point a reading refers to.
nonisolated enum MeasurementReference {
    static let centerline: OpenTag = "centerline"
    static let interiorFace: OpenTag = "interiorFace"
    static let exteriorFace: OpenTag = "exteriorFace"
    static let roughOpening: OpenTag = "roughOpening"
    static let finishedOpening: OpenTag = "finishedOpening"
    static let pointToPoint: OpenTag = "pointToPoint"
}

/// One end of a wall: 0 = `start`, 1 = `end`.
nonisolated struct VertexRef: Codable, Hashable, Sendable {
    var wallID: UUID
    var end: Int
}

/// What a reading is assigned to.
nonisolated struct MeasurementTarget: Codable, Hashable, Sendable {
    /// wallLength, wallThickness, wallHeight, diagonal, openingWidth, openingHeight,
    /// openingOffset, sillHeight, ceilingHeight.
    var kind: OpenTag
    /// Wall, door or window the reading is about (`wallLength`, `wallThickness`, openings…).
    var ids: [UUID] = []
    /// The two points of a `diagonal`.
    var points: [VertexRef] = []
}

/// A raw reading. `valueMicrometers` is the normalized integer; `rawText` is what was entered or
/// received and is never changed.
nonisolated struct Reading: Identifiable, Codable, Hashable, Sendable {
    var id: UUID = UUID()
    var floorID: UUID?
    var rawText: String
    var valueMicrometers: Int64
    var source: OpenTag = MeasurementSource.manual
    var method: OpenTag = "manual"
    var deviceName: String?
    /// Seconds since 1970. A plain number so every platform reads it the same way.
    var capturedAt: Double = 0
    /// Physical uncertainty of the reading, if known.
    var uncertaintyMicrometers: Int64?
    var reference: OpenTag = MeasurementReference.centerline
    var status: OpenTag = MeasurementStatus.manual
    /// `nil` while the reading sits unassigned in the inbox.
    var target: MeasurementTarget?
    /// The reading this one replaced.
    var supersedesID: UUID?
    var notes: String = ""

    var meters: Double { Double(valueMicrometers) / 1_000_000 }
}

/// A rule on wall geometry. `kind` is one of: wallLength, distance, angle, horizontal, vertical,
/// parallel, perpendicular, fixedPoint, rectangle, openingOffset.
nonisolated struct GeometryConstraint: Identifiable, Codable, Hashable, Sendable {
    var id: UUID = UUID()
    var floorID: UUID?
    var kind: OpenTag
    /// Points involved (two for a distance, one for fixedPoint).
    var refs: [VertexRef] = []
    /// Walls involved (wallLength, angle, parallel, perpendicular, rectangle in loop order,
    /// openingOffset's host wall).
    var wallIDs: [UUID] = []
    /// Door or window for `openingOffset`.
    var openingID: UUID?
    /// Meters, or radians for `angle`. Fixed point: x in `value`, y in `value2`.
    var value: Double?
    var value2: Double?
    /// A locked constraint is an exact mathematical rule; an unlocked one is a verified or
    /// estimated preference the solver may report on but must not silently break.
    var locked: Bool = false
    var measurementID: UUID?
    var reference: OpenTag = MeasurementReference.centerline
}

extension Reading {
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            id: try c.decode(.id, default: UUID()),
            floorID: try c.decodeIfPresent(UUID.self, forKey: .floorID),
            rawText: try c.decode(.rawText, default: ""),
            valueMicrometers: try c.decode(.valueMicrometers, default: 0),
            source: try c.decode(.source, default: MeasurementSource.manual),
            method: try c.decode(.method, default: "manual"),
            deviceName: try c.decodeIfPresent(String.self, forKey: .deviceName),
            capturedAt: try c.decode(.capturedAt, default: 0),
            uncertaintyMicrometers: try c.decodeIfPresent(Int64.self, forKey: .uncertaintyMicrometers),
            reference: try c.decode(.reference, default: MeasurementReference.centerline),
            status: try c.decode(.status, default: MeasurementStatus.manual),
            target: try c.decodeIfPresent(MeasurementTarget.self, forKey: .target),
            supersedesID: try c.decodeIfPresent(UUID.self, forKey: .supersedesID),
            notes: try c.decode(.notes, default: "")
        )
    }
}

extension MeasurementTarget {
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            kind: try c.decode(OpenTag.self, forKey: .kind),
            ids: try c.decode(.ids, default: []),
            points: try c.decode(.points, default: [])
        )
    }
}

extension GeometryConstraint {
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            id: try c.decode(.id, default: UUID()),
            floorID: try c.decodeIfPresent(UUID.self, forKey: .floorID),
            kind: try c.decode(OpenTag.self, forKey: .kind),
            refs: try c.decode(.refs, default: []),
            wallIDs: try c.decode(.wallIDs, default: []),
            openingID: try c.decodeIfPresent(UUID.self, forKey: .openingID),
            value: try c.decodeIfPresent(Double.self, forKey: .value),
            value2: try c.decodeIfPresent(Double.self, forKey: .value2),
            locked: try c.decode(.locked, default: false),
            measurementID: try c.decodeIfPresent(UUID.self, forKey: .measurementID),
            reference: try c.decode(.reference, default: MeasurementReference.centerline)
        )
    }
}

/// A guided room survey. The checklist itself is derived from the room's walls and openings each
/// time (so it always matches the plan); only the user's choices are stored.
nonisolated struct Survey: Identifiable, Codable, Hashable, Sendable {
    var id: UUID = UUID()
    var floorID: UUID?
    /// The room's walls; identifies the room.
    var wallIDs: [UUID]
    /// Items the user chose to skip, by `SurveyItem.key`.
    var skippedKeys: [String] = []
    /// The user's order of the checklist, by item key. Items not listed follow in the generated
    /// order. Not saved when empty.
    var order: [String] = []
    /// Items the user added on top of the generated checklist. Not saved when empty.
    var customItems: [SurveyCustomItem] = []

    nonisolated enum CodingKeys: String, CodingKey { case id, floorID, wallIDs, skippedKeys, order, customItems }
}

/// A checklist item the user added: any measurement of any wall, door or window.
nonisolated struct SurveyCustomItem: Codable, Hashable, Sendable {
    var key: String
    var label: String
    var target: MeasurementTarget
}

extension Survey {
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            id: try c.decode(.id, default: UUID()),
            floorID: try c.decodeIfPresent(UUID.self, forKey: .floorID),
            wallIDs: try c.decode(.wallIDs, default: []),
            skippedKeys: try c.decode(.skippedKeys, default: []),
            order: try c.decode(.order, default: []),
            customItems: try c.decode(.customItems, default: [])
        )
    }

    /// Same keys as the synthesized encoding, except `order` and `customItems` are left out when
    /// empty so a survey that uses neither stays exactly as it was.
    nonisolated func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encodeIfPresent(floorID, forKey: .floorID)
        try c.encode(wallIDs, forKey: .wallIDs)
        try c.encode(skippedKeys, forKey: .skippedKeys)
        if !order.isEmpty { try c.encode(order, forKey: .order) }
        if !customItems.isEmpty { try c.encode(customItems, forKey: .customItems) }
    }
}

// MARK: - Calibration

extension GeometryConstraint {
    /// Rules whose numbers are lengths or positions in meters, so they change with the plan's scale.
    nonisolated var isLinear: Bool { ["wallLength", "distance", "openingOffset", "fixedPoint"].contains(kind.rawValue) }
}

extension ProjectModel {
    /// How many locked or verified dimensions a recalibration would change: each locked length
    /// rule or verified reading once, even when a reading and its rule are the same dimension.
    nonisolated var verifiedDimensionCount: Int {
        var keys = Set<UUID>()
        for c in constraints where c.locked && c.isLinear { keys.insert(c.measurementID ?? c.id) }
        for m in measurements where m.status == MeasurementStatus.verified { keys.insert(m.id) }
        return keys.count
    }

    /// Called after the plan's scale changed by `factor`: the geometry has been rescaled, so the
    /// rules that fix lengths are rescaled with it (they stay satisfied), and readings that were
    /// "verified" no longer describe the drawing, so they become ordinary measurements.
    nonisolated mutating func rescaleMeasuredDimensions(by factor: Double) {
        for i in constraints.indices where constraints[i].isLinear {
            constraints[i].value = constraints[i].value.map { $0 * factor }
            if constraints[i].kind == "fixedPoint" { constraints[i].value2 = constraints[i].value2.map { $0 * factor } }
        }
        for i in measurements.indices where measurements[i].status == MeasurementStatus.verified {
            measurements[i].status = MeasurementStatus.manual
        }
    }
}
