import Foundation

/// A reading as a provider reports it, before any interpretation.
nonisolated struct MeasurementEvent: Hashable, Sendable {
    var providerID: String
    var rawText: String
    /// Seconds since 1970 when the app received it.
    var receivedAt: Double
    var method: OpenTag = "unknown"
    var deviceName: String?
}

/// What an armed capture will do with the next reading. Safeguards against a late reading being
/// applied to something the user has since moved on from: a reading is assigned only if it arrived
/// after the session was armed, the floor is unchanged, and the target still exists.
nonisolated struct CaptureSession: Hashable, Sendable {
    var id: UUID = UUID()
    var floorID: UUID?
    var armedAt: Double
    var target: MeasurementTarget
    var anchor: Anchor = .auto
    /// Keep the value as an exact rule, and/or mark the reading verified.
    var lock = false
    var verified = false
    /// After an applied reading, move on to the next survey item and skip confirmation of ordinary
    /// edits. Off unless the user turns it on; the target is always one the user selected.
    var autoAdvance = false
}

nonisolated enum PipelineResult: Sendable {
    /// The text could not be read as a length. Nothing is stored.
    case rejected(MeasurementParser.Failure, rawText: String)
    /// Same value from the same provider moments ago; dropped (raw text stays in the provider log).
    case duplicate
    /// Stored unassigned, with why it was not applied.
    case inbox(Reading, reason: String)
    /// Ready to preview or apply: the engine ran on the reading.
    case assigned(Reading, GeometryOutcome)
}

/// The single path every reading takes, whether typed, keyboard-captured, simulated or from a
/// native device: parse → validate → deduplicate → match the capture session → geometry.
nonisolated enum MeasurementPipeline {
    static let duplicateWindow = 0.5

    static func process(
        _ event: MeasurementEvent,
        session: CaptureSession?,
        currentFloorID: UUID?,
        project: ProjectModel,
        recent: [Reading],
        displayUnit: MeasurementParser.Unit,
        status: OpenTag = MeasurementStatus.captured
    ) -> PipelineResult {
        let micrometers: Int64
        switch MeasurementParser.parse(event.rawText, defaultUnit: displayUnit) {
        case .failure(let f): return .rejected(f, rawText: event.rawText)
        case .success(let v): micrometers = v
        }
        if recent.contains(where: { $0.source.rawValue == event.providerID && $0.valueMicrometers == micrometers && abs(event.receivedAt - $0.capturedAt) < duplicateWindow }) {
            return .duplicate
        }
        var m = Reading(floorID: currentFloorID, rawText: event.rawText, valueMicrometers: micrometers)
        m.source = OpenTag(rawValue: event.providerID); m.method = event.method; m.deviceName = event.deviceName
        m.capturedAt = event.receivedAt; m.status = status

        guard let session else { return .inbox(m, reason: "No target was selected") }
        guard event.receivedAt >= session.armedAt else { return .inbox(m, reason: "Taken before the target was selected") }
        guard session.floorID == currentFloorID else { return .inbox(m, reason: "The floor changed") }
        if session.verified { m.status = MeasurementStatus.verified }
        if m.target == nil { m.target = session.target }
        let options = MeasurementApplier.Options(anchor: session.anchor, lock: session.lock, replaceExisting: false, displayUnit: displayUnit)
        let outcome = MeasurementApplier.outcome(for: session.target, meters: Double(micrometers) / 1_000_000, reading: m, floorID: session.floorID, options: options, in: project)
        if case .failed(let d) = outcome, d.reason == .unknownTarget {
            m.target = nil
            return .inbox(m, reason: "The target no longer exists")
        }
        return .assigned(m, outcome)
    }
}
