import Foundation
import CoreGraphics

/// Edits that change a single property rather than solving geometry: ceiling heights, opening
/// dimensions and wall thickness. They follow the same lifecycle as `GeometryEngine.propose`
/// (validate → diff → one new project value) and report failures the same way.
nonisolated enum ArchitecturalEdits {
    nonisolated enum OpeningProperty: String, Sendable { case width, height, sill, offset }

    static func setCeilingHeight(wallIDs: [UUID], meters: Double, reading: Reading?, in project: ProjectModel) -> GeometryOutcome {
        guard meters.isFinite, meters >= 1, meters <= 20 else {
            return .failed(Diagnosis(reason: .invalidValue, message: "A ceiling height must be between 1 m and 20 m.", resolutions: [.remeasure]))
        }
        var next = project
        var changed: [UUID] = []
        for i in next.walls.indices where wallIDs.contains(next.walls[i].id) && next.walls[i].kind == .fullWall {
            next.walls[i].heightMeters = meters; changed.append(next.walls[i].id)
        }
        guard !changed.isEmpty else { return .failed(Diagnosis(reason: .unknownTarget, message: "Those walls no longer exist.", resolutions: [.remeasure])) }
        return finish(project, next, changed: changed, reading: reading, target: MeasurementTarget(kind: "ceilingHeight", ids: wallIDs))
    }

    static func setWallThickness(wallID: UUID, meters: Double, reading: Reading?, in project: ProjectModel) -> GeometryOutcome {
        guard meters.isFinite, ProjectStoreLimits.thickness.contains(meters) else {
            return .failed(Diagnosis(reason: .invalidValue, message: "Wall thickness must be between 2 cm and 1 m.", resolutions: [.remeasure]))
        }
        var next = project
        guard let i = next.walls.firstIndex(where: { $0.id == wallID }) else {
            return .failed(Diagnosis(reason: .unknownTarget, message: "That wall no longer exists.", resolutions: [.remeasure]))
        }
        next.walls[i].thicknessMeters = meters
        return finish(project, next, changed: [wallID], reading: reading, target: MeasurementTarget(kind: "wallThickness", ids: [wallID]))
    }

    /// Width, height, sill or offset (center from the wall's start) of a door or window.
    static func setOpening(id: UUID, property: OpeningProperty, meters: Double, reading: Reading?, in project: ProjectModel, unit: MeasurementParser.Unit = .feet) -> GeometryOutcome {
        guard meters.isFinite, meters >= 0, meters <= 20 else {
            return .failed(Diagnosis(reason: .invalidValue, message: "That isn't a sensible opening dimension.", resolutions: [.remeasure]))
        }
        var next = project
        var wallID: UUID?
        var kind: String
        if let i = next.doors.firstIndex(where: { $0.id == id }) {
            wallID = next.doors[i].wallID
            switch property {
            case .width: next.doors[i].widthMeters = meters
            case .height: next.doors[i].heightMeters = meters
            case .offset: next.doors[i].centerOffsetMeters = meters
            case .sill: return .failed(Diagnosis(reason: .invalidValue, message: "Doors have no sill height.", resolutions: [.remeasure]))
            }
            kind = "opening" + property.rawValue.capitalizedFirst
        } else if let i = next.windows.firstIndex(where: { $0.id == id }) {
            wallID = next.windows[i].wallID
            switch property {
            case .width: next.windows[i].widthMeters = meters
            case .height: next.windows[i].heightMeters = meters
            case .sill: next.windows[i].sillHeightMeters = meters
            case .offset: next.windows[i].centerOffsetMeters = meters
            }
            kind = property == .sill ? "sillHeight" : "opening" + property.rawValue.capitalizedFirst
        } else {
            return .failed(Diagnosis(reason: .unknownTarget, message: "That door or window no longer exists.", resolutions: [.remeasure]))
        }
        if property == .width || property == .offset, let w = next.walls.first(where: { $0.id == wallID }),
           let issue = GeometryEngine.openingIssue(in: next, wall: w, unit: unit) {
            return .failed(Diagnosis(reason: .openingInvalid, message: issue, affectedWallIDs: [w.id], resolutions: [.resizeOpening, .remeasure]))
        }
        var out = finish(project, next, changed: [], reading: reading, target: MeasurementTarget(kind: OpenTag(rawValue: kind), ids: [id]))
        if case .proposed(var p) = out { p.diff.changedOpeningIDs = [id]; out = .proposed(p) }
        return out
    }

    private static func finish(_ before: ProjectModel, _ after: ProjectModel, changed: [UUID], reading: Reading?, target: MeasurementTarget) -> GeometryOutcome {
        var next = after
        var measurementID: UUID?
        if var m = reading {
            if m.target == nil { m.target = target }
            if let old = before.measurements.last(where: { $0.target == m.target && $0.supersedesID == nil }), m.supersedesID == nil { m.supersedesID = old.id }
            next.measurements.removeAll { $0.id == m.id }   // re-assigning an inbox reading replaces it
            next.measurements.append(m); measurementID = m.id
        }
        var diff = GeometryDiff()
        diff.changedWallIDs = changed
        return .proposed(GeometryProposal(project: next, diff: diff, analysis: SolveAnalysis(), baseSignature: GeometryEngine.signature(of: before), measurementID: measurementID, constraintID: nil))
    }
}

nonisolated enum ProjectStoreLimits {
    /// Mirrors `ProjectStore.wallThicknessRange`.
    static let thickness: ClosedRange<Double> = 0.02...1.0
}
