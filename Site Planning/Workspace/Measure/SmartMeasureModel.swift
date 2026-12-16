import Foundation
import SwiftUI

/// A computed change waiting for the user's Apply.
struct PendingEdit {
    var proposal: GeometryProposal
    var summary: String
    var target: MeasurementTarget
}

/// Editor state for Smart Measure. Every reading, typed or captured, is turned into a
/// `MeasurementEvent` and goes through `MeasurementPipeline`; committing is one assignment to
/// `store.project`, so each applied reading is one undo step, and a refused or cancelled one leaves
/// the plan untouched and the reading in the inbox as pending.
@Observable
final class SmartMeasureModel {
    @ObservationIgnored weak var store: ProjectStore?

    /// The Smart Measure workspace is open. Turning it off changes nothing about drawing.
    var isActive = false
    var anchor: Anchor = .auto
    var lockValue = false
    var markVerified = false
    var autoAdvance = false

    var session: CaptureSession?
    var pending: PendingEdit?
    var diagnosis: Diagnosis? {
        didSet { if let d = diagnosis, d.message != oldValue?.message { SmartHaptics.play(.refused) } }
    }
    var notice: String?
    var captureText = ""
    var activeSurveyID: UUID?
    var skippedAdvisorKeys: Set<String> = []
    /// Corners to ring on the canvas (a suggested diagonal, say).
    var highlight: [CGPoint] = []
    /// The last reading a refused edit kept, so "Replace existing" can retry it.
    var lastRefused: Reading?
    /// Provider connection state, shown in the panel.
    var simulatedStatus: ProviderStatus = .disconnected
    var keyboardStatus: ProviderStatus = .connected
    /// The Huepar laser meter: connection, found devices, model, last reading, recording.
    var hueparState = HueparPanelState()

    @ObservationIgnored let keyboard = KeyboardMeasurementProvider()
    @ObservationIgnored let simulated = SimulatedMeasurementProvider()
    @ObservationIgnored let reekon = ReekonMeasurementProvider()
    @ObservationIgnored let huepar: HueparBLEProvider

    /// `hueparTransport` is replaced by a fake in tests. The real one creates no Bluetooth
    /// session until the user presses Connect.
    init(hueparTransport: HueparTransport = CoreBluetoothHueparTransport()) {
        huepar = HueparBLEProvider(transport: hueparTransport)
        huepar.onEvent = { [weak self] e in self?.receive(e) }
        huepar.onChange = { [weak self] s in self?.hueparState = s }
        keyboard.onEvent = { [weak self] e in self?.receive(e) }
        simulated.onEvent = { [weak self] e in self?.receive(e) }
        simulated.onStatus = { [weak self] s in self?.simulatedStatus = s }
    }

    var unit: MeasurementParser.Unit { UnitSettings.shared.system == .feet ? .feet : .meters }
    private var now: Double { Date().timeIntervalSince1970 }
    private var project: ProjectModel { store?.project ?? ProjectModel() }
    private var floorID: UUID? { store?.currentFloorID }

    // MARK: Readings

    /// Typed value for an explicit target. Equivalent to a device reading of the same value.
    func submit(text: String, target: MeasurementTarget) {
        arm(target)
        receive(MeasurementEvent(providerID: MeasurementSource.manual.rawValue, rawText: text, receivedAt: now, method: "manual"), status: markVerified ? MeasurementStatus.verified : MeasurementStatus.manual)
    }

    /// Selects what the next reading is for.
    func arm(_ target: MeasurementTarget) {
        diagnosis = nil; pending = nil; notice = nil; highlight = []
        session = CaptureSession(floorID: floorID, armedAt: now - 0.001, target: target, anchor: anchor, lock: lockValue, verified: markVerified, autoAdvance: autoAdvance)
    }

    func disarm() { session = nil; highlight = [] }

    func receive(_ event: MeasurementEvent, status: OpenTag = MeasurementStatus.captured) {
        guard let store else { return }
        let recent = Array(project.measurements.suffix(8))
        switch MeasurementPipeline.process(event, session: session, currentFloorID: floorID, project: project, recent: recent, displayUnit: unit, status: status) {
        case .rejected(let failure, let raw):
            diagnosis = Diagnosis(reason: .invalidValue, message: Self.message(for: failure, raw: raw), resolutions: [.remeasure])
        case .duplicate:
            notice = "Ignored a repeated reading."
        case .inbox(let reading, let reason):
            store.project.measurements.append(reading)
            notice = "Saved to the inbox — \(reason.lowercasedFirst)."
        case .assigned(let reading, let outcome):
            stage(outcome, reading: reading)
        }
    }

    private func stage(_ outcome: GeometryOutcome, reading: Reading) {
        switch outcome {
        case .failed(let d):
            diagnosis = d
            lastRefused = reading
            // The reading is never lost: keep it, unassigned-by-geometry, marked for review.
            var kept = reading
            kept.status = d.reason == .conflict || d.reason == .locked ? MeasurementStatus.conflicting : MeasurementStatus.pending
            store?.project.measurements.removeAll { $0.id == kept.id }
            store?.project.measurements.append(kept)
        case .proposed(let p):
            diagnosis = nil
            let target = reading.target ?? session?.target ?? MeasurementTarget(kind: "wallLength")
            if p.diff.affectedRoomCount > 1 || p.diff.changedWallIDs.count > 6, !(session?.autoAdvance ?? false) {
                pending = PendingEdit(proposal: p, summary: Self.summary(of: p), target: target)
            } else {
                commit(p, target: target)
            }
        }
    }

    func applyPending() {
        guard let pending else { return }
        commit(pending.proposal, target: pending.target)
    }

    func cancelPending() {
        guard let pending, let id = pending.proposal.readingID,
              let reading = pending.proposal.project.readings(id: id) else { self.pending = nil; return }
        // Keep the reading for later review rather than discarding it.
        var kept = reading
        kept.status = MeasurementStatus.pending
        store?.project.measurements.removeAll { $0.id == kept.id }
        store?.project.measurements.append(kept)
        self.pending = nil
    }

    private func commit(_ proposal: GeometryProposal, target: MeasurementTarget) {
        guard let store else { return }
        if GeometryEngine.isStale(proposal, against: store.project) {
            pending = nil
            diagnosis = Diagnosis(reason: .cannotSolve, message: "The plan changed while this was being worked out, so it wasn't applied. Enter the value again.", resolutions: [.remeasure])
            return
        }
        // A typed or captured value is always its own undo step: close whatever drawing came just
        // before it, make the one assignment, then close that too so nothing merges into it.
        store.commitPendingUndo()
        store.project = proposal.project           // one assignment = one undo step
        store.commitPendingUndo()
        SmartHaptics.play(.applied)
        pending = nil; diagnosis = nil
        notice = "Applied."
        if session?.autoAdvance == true { armNextSurveyItem() } else { session = nil }
    }

    // MARK: Inbox

    var inbox: [Reading] { project.measurements.filter { $0.target == nil && ($0.floorID == nil || $0.floorID == floorID) } }
    var history: [Reading] { project.measurements.filter { $0.target != nil }.sorted { $0.capturedAt > $1.capturedAt } }

    func assign(_ reading: Reading, to target: MeasurementTarget) {
        var r = reading
        r.target = target
        r.status = MeasurementStatus.manual
        arm(target)
        stage(MeasurementApplier.outcome(for: target, meters: r.meters, reading: r, floorID: floorID, options: options, in: project), reading: r)
    }

    func delete(_ reading: Reading) { store?.project.measurements.removeAll { $0.id == reading.id } }

    /// Replaces an existing locked or verified value after the user agreed to.
    func replaceExisting(_ reading: Reading, target: MeasurementTarget) {
        var o = options; o.replaceExisting = true
        var r = reading; r.target = target
        stage(MeasurementApplier.outcome(for: target, meters: r.meters, reading: r, floorID: floorID, options: o, in: project), reading: r)
    }

    private var options: MeasurementApplier.Options {
        MeasurementApplier.Options(anchor: anchor, lock: lockValue, replaceExisting: false, displayUnit: unit)
    }

    // MARK: Rules

    func describeRule(_ id: UUID) -> String {
        guard let c = project.constraints.first(where: { $0.id == id }) else { return "rule" }
        switch c.kind.rawValue {
        case "rectangle": return "Keep this room rectangular"
        case "wallLength": return "Locked \(MeasurementParser.format(micrometers: Int64(((c.value ?? 0) * 1e6).rounded()), unit: unit)) wall"
        case "distance": return "Locked diagonal"
        case "angle": return "Locked corner angle"
        default: return "Rule “\(c.kind.rawValue)”"
        }
    }

    func removeRule(_ id: UUID) {
        store?.project.constraints.removeAll { $0.id == id }
        diagnosis = nil
    }

    /// Re-offers a refused reading, replacing the locked or verified value on its target.
    func retryReplacingExisting() {
        guard let r = lastRefused, let target = r.target else { return }
        replaceExisting(r, target: target)
    }

    // MARK: Rooms, rectangle constraint

    func room(containing wallID: UUID) -> WallTopology.Room? {
        let topo = WallTopology(walls: project.walls.filter { $0.floorID == floorID })
        return topo.rooms().filter { $0.wallIDs.contains(wallID) }.min { $0.area < $1.area }
    }

    func hasRectangleConstraint(_ wallID: UUID) -> Bool {
        project.constraints.contains { $0.kind == "rectangle" && $0.wallIDs.contains(wallID) }
    }

    /// Adds a locked "stays rectangular" rule. Only offered for a four-sided room whose corners are
    /// already square; Smart Measure never decides a room is rectangular on its own.
    @discardableResult
    func keepRectangular(wallID: UUID) -> Bool {
        guard let store, let room = room(containing: wallID), room.corners.count == 4, room.wallIDs.count == 4 else {
            diagnosis = Diagnosis(reason: .invalidValue, message: "Only a four-walled room can be kept rectangular.")
            return false
        }
        let walls = room.wallIDs.compactMap { id in project.walls.first { $0.id == id } }
        for i in 0..<4 {
            let a = walls[i], b = walls[(i + 1) % 4]
            let u = (Double(a.end.x - a.start.x), Double(a.end.y - a.start.y)), v = (Double(b.end.x - b.start.x), Double(b.end.y - b.start.y))
            let cos = abs(u.0 * v.0 + u.1 * v.1) / max(hypot(u.0, u.1) * hypot(v.0, v.1), 1e-12)
            if cos > 0.0087 {   // more than half a degree off square
                diagnosis = Diagnosis(reason: .invalidValue, message: "This room's corners aren't square, so Auvren won't force them to be. Fix the corners first, or leave the room free-form.")
                return false
            }
        }
        var c = GeometryConstraint(kind: "rectangle", wallIDs: room.wallIDs, locked: true)
        c.floorID = floorID
        store.project.constraints.append(c)
        notice = "This room will stay rectangular when you change a wall."
        return true
    }

    func removeRectangle(wallID: UUID) {
        store?.project.constraints.removeAll { $0.kind == "rectangle" && $0.wallIDs.contains(wallID) }
    }

    func isLocked(wallID: UUID) -> Bool {
        project.constraints.contains { $0.kind == "wallLength" && $0.wallIDs.first == wallID && $0.locked }
    }

    func unlock(wallID: UUID) {
        store?.project.constraints.removeAll { $0.kind == "wallLength" && $0.wallIDs.first == wallID }
    }

    /// Display state for a wall's dimension label.
    func labelState(for wallID: UUID) -> DimensionState {
        if isLocked(wallID: wallID) { return .locked }
        let latest = project.measurements.last { $0.target?.kind == "wallLength" && $0.target?.ids == [wallID] }
        switch latest?.status {
        case MeasurementStatus.verified?: return .verified
        case MeasurementStatus.conflicting?: return .conflicting
        case MeasurementStatus.pending?: return .pending
        case MeasurementStatus.manual?, MeasurementStatus.captured?: return .measured
        default: return .estimated
        }
    }

    // MARK: Surveys

    var activeSurvey: Survey? { project.surveys.first { $0.id == activeSurveyID } }
    var surveyItems: [SurveyItem] { activeSurvey.map { MeasurementSurvey.items(for: $0, in: project) } ?? [] }

    func startSurvey(wallID: UUID) {
        guard let store, let room = room(containing: wallID) else {
            diagnosis = Diagnosis(reason: .invalidValue, message: "Draw a closed room first; a survey needs walls that enclose it.")
            return
        }
        if let existing = project.surveys.first(where: { Set($0.wallIDs) == Set(room.wallIDs) && $0.floorID == floorID }) {
            activeSurveyID = existing.id
        } else {
            let s = Survey(floorID: floorID, wallIDs: room.wallIDs)
            store.project.surveys.append(s)
            activeSurveyID = s.id
        }
        armNextSurveyItem()
    }

    func armNextSurveyItem() {
        guard let next = MeasurementSurvey.nextPending(surveyItems) else { session = nil; notice = "Survey complete."; return }
        arm(next.target)
        session?.autoAdvance = autoAdvance
    }

    func skip(_ item: SurveyItem) {
        guard let store, let i = store.project.surveys.firstIndex(where: { $0.id == activeSurveyID }) else { return }
        if !store.project.surveys[i].skippedKeys.contains(item.key) { store.project.surveys[i].skippedKeys.append(item.key) }
        if session?.target == item.target { armNextSurveyItem() }
    }

    func unskip(_ item: SurveyItem) {
        guard let store, let i = store.project.surveys.firstIndex(where: { $0.id == activeSurveyID }) else { return }
        store.project.surveys[i].skippedKeys.removeAll { $0 == item.key }
    }

    /// Changes the active survey as its own undo step, apart from any drawing just before it.
    private func editSurvey(_ change: (inout Survey) -> Void) {
        guard let store, let i = store.project.surveys.firstIndex(where: { $0.id == activeSurveyID }) else { return }
        store.commitPendingUndo()
        change(&store.project.surveys[i])
        store.commitPendingUndo()
    }

    /// Moves a checklist item up (-1) or down (+1). The whole order is stored, so it stays put as
    /// the plan changes.
    func moveSurveyItem(_ item: SurveyItem, by delta: Int) {
        var keys = surveyItems.map(\.key)
        guard let from = keys.firstIndex(of: item.key), keys.indices.contains(from + delta) else { return }
        keys.swapAt(from, from + delta)
        editSurvey { $0.order = keys }
    }

    /// Adds an item of the user's own: any measurement of any wall, door or window.
    func addCustomSurveyItem(label: String, target: MeasurementTarget) {
        let trimmed = label.trimmingCharacters(in: .whitespaces)
        let item = SurveyCustomItem(key: "custom:\(UUID().uuidString)", label: trimmed.isEmpty ? "Measurement" : trimmed, target: target)
        editSurvey { $0.customItems.append(item) }
    }

    func removeCustomSurveyItem(key: String) {
        editSurvey {
            $0.customItems.removeAll { $0.key == key }
            $0.order.removeAll { $0 == key }
            $0.skippedKeys.removeAll { $0 == key }
        }
    }

    func completeness(for wallID: UUID) -> RoomCompleteness? {
        guard let room = room(containing: wallID) else { return nil }
        let topo = WallTopology(walls: project.walls.filter { $0.floorID == floorID })
        return MeasurementAdvisor.analyze(room: room, topo: topo, constraints: project.constraints.filter { $0.floorID == floorID }, skipped: skippedAdvisorKeys)
    }

    // MARK: Providers

    func connectSimulated() { simulated.connect() }
    func disconnectSimulated() { simulated.disconnect() }

    func connectHuepar() { huepar.connect() }
    func disconnectHuepar() { huepar.disconnect() }
    func selectHuepar(_ device: HueparPeripheral) { huepar.select(device) }
    /// Asks the meter for one reading, the same as pressing its button.
    func measureWithHuepar() { huepar.measure() }

    /// Characters from the dedicated capture field (a Bluetooth keyboard-mode device types here).
    func submitCaptureField() {
        let text = captureText
        captureText = ""
        guard !text.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        keyboard.receive(text + "\n")
    }

    // MARK: Messages

    static func message(for failure: MeasurementParser.Failure, raw: String) -> String {
        switch failure {
        case .empty: return "Enter a length."
        case .notPositive: return "A length has to be greater than zero."
        case .tooLarge: return "That's longer than 300 m, which can't be right."
        case .unreadable: return "“\(raw)” isn't a length Auvren can read. Try 12' 4 1/2\", 148.5\", 3.77 m or 3771 mm."
        }
    }

    static func summary(of p: GeometryProposal) -> String {
        let rooms = p.diff.affectedRoomCount
        return "This changes \(p.diff.changedWallIDs.count) walls" + (rooms > 1 ? " across \(rooms) rooms." : ".")
    }
}

enum DimensionState { case estimated, measured, verified, locked, pending, conflicting }

extension String {
    var lowercasedFirst: String { prefix(1).lowercased() + dropFirst() }
}

extension ProjectModel {
    func readings(id: UUID) -> Reading? { measurements.first { $0.id == id } }
}

extension GeometryProposal {
    var readingID: UUID? { measurementID }
}
