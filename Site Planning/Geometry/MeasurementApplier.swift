import Foundation

/// Turns "this value for that target" into a geometry outcome. Typed values, keyboard capture,
/// simulated readings, surveys and the inbox all call this one function, so the same value and
/// target always give the same result.
nonisolated enum MeasurementApplier {
    nonisolated struct Options: Sendable {
        var anchor: Anchor = .auto
        /// Keep the value as an exact rule that later edits must honour.
        var lock = false
        /// The user has agreed to replace a locked or verified value on this target.
        var replaceExisting = false
        var displayUnit: MeasurementParser.Unit = .feet
    }

    static func outcome(for target: MeasurementTarget, meters: Double, reading: Reading?, floorID: UUID?, options: Options = Options(), in project: ProjectModel) -> GeometryOutcome {
        func constraint(_ kind: OpenTag) -> GeometryConstraint {
            var c = GeometryConstraint(kind: kind, refs: target.points, wallIDs: target.ids, value: meters, locked: options.lock)
            c.floorID = floorID
            c.reference = reading?.reference ?? MeasurementReference.centerline
            return c
        }
        func solve(_ kind: OpenTag) -> GeometryOutcome {
            GeometryEngine.propose(PrecisionRequest(
                floorID: floorID, constraint: constraint(kind), anchor: options.anchor, reading: reading,
                persist: options.lock || reading?.status == MeasurementStatus.verified,
                replaceExisting: options.replaceExisting, displayUnit: options.displayUnit), in: project)
        }
        switch target.kind.rawValue {
        case "wallLength": return solve("wallLength")
        case "diagonal": return solve("distance")
        case "ceilingHeight": return ArchitecturalEdits.setCeilingHeight(wallIDs: target.ids, meters: meters, reading: reading, in: project)
        case "wallThickness":
            guard let id = target.ids.first else { return missing() }
            return ArchitecturalEdits.setWallThickness(wallID: id, meters: meters, reading: reading, in: project)
        case "openingWidth", "openingHeight", "openingOffset", "sillHeight":
            guard let id = target.ids.first else { return missing() }
            let property: ArchitecturalEdits.OpeningProperty = target.kind == "openingWidth" ? .width : target.kind == "openingHeight" ? .height : target.kind == "sillHeight" ? .sill : .offset
            return ArchitecturalEdits.setOpening(id: id, property: property, meters: meters, reading: reading, in: project, unit: options.displayUnit)
        default:
            return .failed(Diagnosis(reason: .unknownTarget, message: "Auvren can't apply a reading to “\(target.kind.rawValue)”.", resolutions: [.keepPending]))
        }
    }

    private static func missing() -> GeometryOutcome {
        .failed(Diagnosis(reason: .unknownTarget, message: "That target no longer exists.", resolutions: [.keepPending]))
    }
}
