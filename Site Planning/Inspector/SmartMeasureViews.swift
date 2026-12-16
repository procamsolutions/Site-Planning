import SwiftUI

/// A typed exact value for one architectural property. Pressing Return sends it through the same
/// pipeline as a device reading.
struct SmartValueField: View {
    let title: String
    let currentMeters: Double
    let target: MeasurementTarget
    var store: ProjectStore
    @State private var text = ""

    var body: some View {
        LabeledContent(title) {
            TextField(title, text: $text, prompt: Text(MeasurementParser.format(micrometers: Int64((currentMeters * 1e6).rounded()), unit: store.smart.unit)))
                .labelsHidden()
                .multilineTextAlignment(.trailing)
                .autocorrectionDisabled()
                #if !os(macOS)
                .textInputAutocapitalization(.never)
                .keyboardType(.numbersAndPunctuation)
                #endif
                .frame(maxWidth: 140, minHeight: PlatformInfo.isTouchDevice ? 44 : nil)
                .onSubmit { send() }
                .accessibilityLabel("\(title), exact value")
                .accessibilityHint("Type a length such as 12 feet 4 inches or 3.7 meters, then press Return")
        }
    }

    private func send() {
        let value = text
        guard !value.trimmingCharacters(in: .whitespaces).isEmpty else { return }
        text = ""
        store.smart.submit(text: value, target: target)
    }
}

/// Outcome of the last typed or captured value: what happened, or why it was refused.
struct SmartMeasureFeedback: View {
    var store: ProjectStore

    var body: some View {
        let smart = store.smart
        feedback(smart)
            // VoiceOver is told what happened: a refusal as soon as it appears, and what was applied.
            .onChange(of: smart.diagnosis?.message) { _, message in
                if let message { AccessibilityNotification.Announcement("Not applied. \(message)").post() }
            }
            .onChange(of: smart.notice) { _, notice in
                if let notice, smart.diagnosis == nil { AccessibilityNotification.Announcement(notice).post() }
            }
    }

    @ViewBuilder private func feedback(_ smart: SmartMeasureModel) -> some View {
        if let pending = smart.pending {
            VStack(alignment: .leading, spacing: 6) {
                Label(pending.summary, systemImage: "eye")
                HStack {
                    Button("Apply") { smart.applyPending() }.buttonStyle(.borderedProminent).smartTouchTarget()
                    Button("Not Now") { smart.cancelPending() }.smartTouchTarget()
                }
            }
            .font(.callout)
        }
        if let d = smart.diagnosis {
            VStack(alignment: .leading, spacing: 6) {
                Label(d.message, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.orange)
                    .font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(d.conflictingConstraintIDs, id: \.self) { id in
                    Button("Remove “\(smart.describeRule(id))”") { smart.removeRule(id) }
                        .font(.caption)
                }
                HStack {
                    if d.resolutions.contains(.replaceExisting) {
                        Button("Replace Existing Value") { smart.retryReplacingExisting() }
                    }
                    Button("Dismiss") { smart.diagnosis = nil }.smartTouchTarget()
                }
                .font(.caption)
                if smart.lastRefused != nil { Text("Your reading was kept in the inbox.").font(.caption).foregroundStyle(.secondary) }
            }
        } else if let notice = smart.notice, smart.pending == nil {
            Label(notice, systemImage: "checkmark.circle").font(.callout).foregroundStyle(.secondary)
        }
    }
}

/// Exact length, thickness and ceiling height for a selected wall.
struct ExactLengthSection: View {
    let wall: WallSegment
    var store: ProjectStore

    var body: some View {
        let smart = store.smart
        Section {
            SmartValueField(title: "Length", currentMeters: wall.lengthMeters, target: MeasurementTarget(kind: "wallLength", ids: [wall.id]), store: store)
            Picker("Keep Fixed", selection: Bindable(smart).anchor) {
                Text("Automatic").tag(Anchor.auto)
                Text("Start").tag(Anchor.start)
                Text("End").tag(Anchor.end)
                Text("Center").tag(Anchor.center)
            }
            Toggle("Lock this length", isOn: Bindable(smart).lockValue)
            Toggle("Mark as verified", isOn: Bindable(smart).markVerified)
            SmartValueField(title: "Thickness", currentMeters: wall.thicknessMeters, target: MeasurementTarget(kind: "wallThickness", ids: [wall.id]), store: store)
            SmartValueField(title: "Ceiling Height", currentMeters: wall.heightMeters,
                            target: MeasurementTarget(kind: "ceilingHeight", ids: smart.room(containing: wall.id)?.wallIDs ?? [wall.id]), store: store)
            if smart.isLocked(wallID: wall.id) {
                Button("Unlock This Length", systemImage: "lock.open") { smart.unlock(wallID: wall.id) }
            }
            if smart.hasRectangleConstraint(wall.id) {
                Button("Stop Keeping This Room Rectangular", systemImage: "rectangle.dashed") { smart.removeRectangle(wallID: wall.id) }
            } else if let room = smart.room(containing: wall.id), room.corners.count == 4 {
                Button("Keep This Room Rectangular", systemImage: "rectangle") { smart.keepRectangular(wallID: wall.id) }
            }
            SmartMeasureFeedback(store: store)
        } header: {
            Text("Exact Dimensions")
        } footer: {
            Text("Type a length like 12' 4 1/2\", 148.5\" or 3.77 m and press Return. Connected walls follow. Doors and windows keep their size and their distance from the wall's start.")
                .font(.caption).foregroundStyle(.secondary)
        }
    }
}

/// Exact width, height, sill and position for a door or window.
struct ExactOpeningSection: View {
    let id: UUID
    let width: Double
    let height: Double
    var sill: Double?
    let offset: Double
    var store: ProjectStore

    var body: some View {
        Section {
            SmartValueField(title: "Width", currentMeters: width, target: MeasurementTarget(kind: "openingWidth", ids: [id]), store: store)
            SmartValueField(title: "Height", currentMeters: height, target: MeasurementTarget(kind: "openingHeight", ids: [id]), store: store)
            if let sill { SmartValueField(title: "Sill Height", currentMeters: sill, target: MeasurementTarget(kind: "sillHeight", ids: [id]), store: store) }
            SmartValueField(title: "Center From Wall Start", currentMeters: offset, target: MeasurementTarget(kind: "openingOffset", ids: [id]), store: store)
            SmartMeasureFeedback(store: store)
        } header: { Text("Exact Dimensions") }
    }
}

// MARK: - Workspace panel

/// The optional Smart Measure workspace. It sits above the usual inspector so the canvas stays
/// the main thing; closing it leaves ordinary drawing exactly as it was.
struct SmartMeasurePanel: View {
    var store: ProjectStore

    var body: some View {
        let smart = store.smart
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Label("Smart Measure", systemImage: "ruler").font(.headline)
                    Spacer()
                    Button("Close", systemImage: "xmark.circle.fill") { smart.isActive = false; smart.disarm() }
                        .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary)
                        .smartTouchTarget()
                        .accessibilityLabel("Close Smart Measure")
                }
                captureSection
                SmartMeasureFeedback(store: store)
                surveySection
                inboxSection
                deviceSection
            }
            .padding(12)
        }
        .controlSize(PlatformInfo.isTouchDevice ? .large : .regular)
        .frame(maxHeight: 380)
        .background(.bar)
    }

    private var smart: SmartMeasureModel { store.smart }

    @ViewBuilder private var captureSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Capture").font(.subheadline.weight(.semibold))
            if let s = smart.session {
                Label(targetTitle(s.target), systemImage: "scope").font(.callout)
            } else {
                Text("Select a wall dimension, then type or capture its value. Readings with no target go to the inbox.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            TextField("Capture field — Bluetooth keyboard mode types here", text: Bindable(smart).captureText)
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
                .onSubmit { smart.submitCaptureField() }
                .accessibilityLabel("Measurement capture field")
            Toggle("Move on automatically after each reading", isOn: Bindable(smart).autoAdvance)
                .font(.caption)
            #if !os(macOS)
            Toggle("Haptic feedback", isOn: Binding(get: { SmartHaptics.isEnabled }, set: { SmartHaptics.isEnabled = $0 }))
                .font(.caption)
            #endif
            if let id = selectedWallID {
                if let c = smart.completeness(for: id) {
                    if c.isFullyDetermined {
                        Label("This room's shape is fully determined.", systemImage: "checkmark.seal").font(.caption)
                    } else {
                        Text("\(c.remainingShapeDOF) more independent measurement\(c.remainingShapeDOF == 1 ? "" : "s") needed to fix this room's shape.").font(.caption)
                        ForEach(c.suggestions, id: \.key) { s in
                            HStack {
                                Button(s.kind == .diagonal ? "Measure a diagonal…" : "Measure a wall…", systemImage: "arrow.triangle.swap") {
                                    smart.highlight = s.highlight
                                    if let w = s.wallID { store.selection = .wall(w); smart.arm(MeasurementTarget(kind: "wallLength", ids: [w])) }
                                    else { smart.arm(MeasurementTarget(kind: "diagonal", points: s.points)); smart.highlight = s.highlight }
                                }
                                .font(.caption)
                                Button("Skip", systemImage: "forward") { smart.skippedAdvisorKeys.insert(s.key) }
                                    .labelStyle(.iconOnly).font(.caption).help("Can't reach these points — suggest another")
                                .smartTouchTarget().accessibilityLabel("Skip this suggestion")
                            }
                            .help(s.reason)
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder private var surveySection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Room Survey").font(.subheadline.weight(.semibold))
            if smart.activeSurvey == nil {
                Button("Start Survey for Selected Room", systemImage: "list.bullet.clipboard") {
                    if let id = selectedWallID { smart.startSurvey(wallID: id) }
                }
                .disabled(selectedWallID == nil)
                if selectedWallID == nil { Text("Select a wall of the room first.").font(.caption).foregroundStyle(.secondary) }
            } else {
                let items = smart.surveyItems
                let done = items.filter { $0.state == .done }.count
                ProgressView(value: Double(done), total: Double(max(items.count, 1))) { Text("\(done) of \(items.count) measured").font(.caption) }
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    HStack {
                        Image(systemName: icon(item.state)).foregroundStyle(item.state == .done ? Color.green : .secondary)
                            .accessibilityLabel(item.state.rawValue)
                        Button(item.label) { smart.arm(item.target) }.buttonStyle(.plain)
                            .fontWeight(smart.session?.target == item.target ? .semibold : .regular)
                        Spacer()
                        if item.state == .pending { Button("Skip") { smart.skip(item) }.font(.caption).smartTouchTarget().accessibilityLabel("Skip \(item.label)") }
                        if item.state == .skipped { Button("Restore") { smart.unskip(item) }.font(.caption).smartTouchTarget().accessibilityLabel("Restore \(item.label)") }
                        Button { smart.moveSurveyItem(item, by: -1) } label: { Image(systemName: "chevron.up") }
                            .disabled(index == 0).smartTouchTarget().accessibilityLabel("Move \(item.label) up")
                        Button { smart.moveSurveyItem(item, by: 1) } label: { Image(systemName: "chevron.down") }
                            .disabled(index == items.count - 1).smartTouchTarget().accessibilityLabel("Move \(item.label) down")
                        if item.key.hasPrefix("custom:") {
                            Button { smart.removeCustomSurveyItem(key: item.key) } label: { Image(systemName: "trash") }
                                .smartTouchTarget().accessibilityLabel("Remove \(item.label)")
                        }
                    }
                    .font(.callout)
                    .buttonStyle(.borderless)
                }
                Menu("Add Item for Selection", systemImage: "plus") {
                    ForEach(customChoices, id: \.title) { choice in
                        Button(choice.title) { smart.addCustomSurveyItem(label: choice.title, target: choice.target) }
                    }
                }
                .disabled(customChoices.isEmpty)
                if customChoices.isEmpty { Text("Select a wall, door or window to add an item.").font(.caption).foregroundStyle(.secondary) }
                HStack {
                    Button("Next Item", systemImage: "arrow.right") { smart.armNextSurveyItem() }
                    Button("End Survey") { smart.activeSurveyID = nil; smart.disarm() }
                }
            }
        }
    }

    @ViewBuilder private var inboxSection: some View {
        let inbox = smart.inbox
        VStack(alignment: .leading, spacing: 6) {
            Text("Inbox (\(inbox.count))").font(.subheadline.weight(.semibold))
            if inbox.isEmpty { Text("Readings not yet assigned to anything appear here.").font(.caption).foregroundStyle(.secondary) }
            ForEach(inbox) { reading in
                HStack {
                    VStack(alignment: .leading) {
                        Text(MeasurementParser.format(micrometers: reading.valueMicrometers, unit: smart.unit)).font(.callout.monospacedDigit())
                        Text("\(reading.source.rawValue) · “\(reading.rawText)”").font(.caption2).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Menu("Assign", systemImage: "arrow.turn.down.right") {
                        ForEach(assignTargets, id: \.title) { option in
                            Button(option.title) { smart.assign(reading, to: option.target) }
                        }
                        if assignTargets.isEmpty { Text("Select a wall, door or window first") }
                    }
                    .labelStyle(.iconOnly).menuStyle(.borderlessButton).fixedSize().smartTouchTarget()
                    .accessibilityLabel("Assign reading \(reading.rawText)")
                    Button("Delete", systemImage: "trash") { smart.delete(reading) }
                        .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary).smartTouchTarget()
                        .accessibilityLabel("Delete reading \(reading.rawText)")
                }
            }
        }
    }

    @ViewBuilder private var deviceSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Devices").font(.subheadline.weight(.semibold))
            Label("Keyboard / typed — ready", systemImage: "keyboard").font(.caption)
            if case .unavailable(let why) = smart.reekon.status {
                Label("REEKON T1R native Bluetooth — not available. \(why)", systemImage: "antenna.radiowaves.left.and.right.slash")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            HueparDeviceRow(smart: smart)
            #if DEBUG
            GroupBox("Developer: simulated device") {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Not real hardware.").font(.caption2).foregroundStyle(.orange)
                    HStack {
                        Button(smart.simulatedStatus == .connected ? "Disconnect" : "Connect") {
                            smart.simulatedStatus == .connected ? smart.disconnectSimulated() : smart.connectSimulated()
                        }
                        Text(smart.simulatedStatus == .connected ? "Connected (simulated)" : "Disconnected").font(.caption)
                    }
                    ForEach(["valid", "metric", "invalid", "duplicate", "burst", "delayed", "disconnect", "unsupported"], id: \.self) { name in
                        Button(name.capitalized) { smart.simulated.play(SimulatedMeasurementProvider.scenario(name)) }
                            .font(.caption).disabled(smart.simulatedStatus != .connected && name != "valid")
                    }
                }
            }
            #endif
        }
    }

    private var selectedWallID: UUID? {
        if case .wall(let id)? = store.selection { return id }
        return nil
    }

    /// What a survey can be given for the selected wall, door or window, beyond the generated list.
    private var customChoices: [(title: String, target: MeasurementTarget)] {
        func choices(_ id: UUID, _ what: String, _ list: [(String, String)]) -> [(title: String, target: MeasurementTarget)] {
            list.map { (title: "\($0.0) of selected \(what)", target: MeasurementTarget(kind: OpenTag(rawValue: $0.1), ids: [id])) }
        }
        switch store.selection {
        case .wall(let id)?: return choices(id, "wall", [("Length", "wallLength"), ("Thickness", "wallThickness"), ("Height", "ceilingHeight")])
        case .door(let id)?: return choices(id, "door", [("Width", "openingWidth"), ("Height", "openingHeight"), ("Position", "openingOffset")])
        case .window(let id)?: return choices(id, "window", [("Width", "openingWidth"), ("Height", "openingHeight"), ("Sill height", "sillHeight"), ("Position", "openingOffset")])
        default: return []
        }
    }

    private var assignTargets: [(title: String, target: MeasurementTarget)] {
        switch store.selection {
        case .wall(let id)?:
            return [("Length of selected wall", MeasurementTarget(kind: "wallLength", ids: [id])),
                    ("Ceiling height of this room", MeasurementTarget(kind: "ceilingHeight", ids: smart.room(containing: id)?.wallIDs ?? [id])),
                    ("Thickness of selected wall", MeasurementTarget(kind: "wallThickness", ids: [id]))]
        case .door(let id)?, .window(let id)?:
            return [("Width", MeasurementTarget(kind: "openingWidth", ids: [id])), ("Height", MeasurementTarget(kind: "openingHeight", ids: [id])),
                    ("Position from wall start", MeasurementTarget(kind: "openingOffset", ids: [id]))]
        default: return []
        }
    }

    private func targetTitle(_ t: MeasurementTarget) -> String {
        switch t.kind.rawValue {
        case "wallLength": return "Waiting for a wall length"
        case "diagonal": return "Waiting for a diagonal between the ringed corners"
        case "ceilingHeight": return "Waiting for the ceiling height"
        case "openingWidth": return "Waiting for an opening width"
        case "openingHeight": return "Waiting for an opening height"
        case "openingOffset": return "Waiting for an opening position"
        case "sillHeight": return "Waiting for a sill height"
        default: return "Waiting for a reading"
        }
    }

    private func icon(_ s: SurveyItem.State) -> String {
        switch s { case .done: "checkmark.circle.fill"; case .skipped: "forward.circle"; case .pending: "circle" }
    }
}


/// The Huepar laser meter: connect, take a reading from the app, and record raw frames so the
/// decoder can be checked against a real unit.
struct HueparDeviceRow: View {
    let smart: SmartMeasureModel
    @State private var screenNote = ""

    private var state: HueparPanelState { smart.hueparState }
    private var isConnected: Bool { state.status == .connected }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("Huepar laser (S120-BT)", systemImage: "dot.radiowaves.left.and.right").font(.caption.weight(.semibold))
            switch state.status {
            case .connected:
                connectedBody
            case .connecting:
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text(state.devices.isEmpty ? "Looking for the meter… turn it on and keep it close." : "Choose your meter:").font(.caption)
                }
                ForEach(state.devices) { device in
                    Button("Connect to \(device.name)") { smart.selectHuepar(device) }
                        .font(.caption).smartTouchTarget()
                        .accessibilityLabel("Connect to \(device.name)")
                }
                Button("Cancel") { smart.disconnectHuepar() }.font(.caption).smartTouchTarget()
            case .unavailable(let why):
                Text(why).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Button("Try Again") { smart.connectHuepar() }.font(.caption).smartTouchTarget()
            case .disconnected:
                Button("Connect Laser Meter") { smart.connectHuepar() }.font(.caption).smartTouchTarget()
                Text("Turn the meter on first. The first time, the system asks to allow Bluetooth.").font(.caption2).foregroundStyle(.secondary)
            }
            if let notice = state.notice {
                Label(notice, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
            }
            recording
        }
    }

    @ViewBuilder private var connectedBody: some View {
        Text("Connected\(state.connectedName.map { " to \($0)" } ?? "")\(state.model.map { " · \($0)" } ?? "")\(state.firmware.map { " · firmware \($0)" } ?? "")")
            .font(.caption).foregroundStyle(.secondary)
        if !state.verified {
            Label("Not yet verified for this model. Compare each reading with the meter's screen.", systemImage: "questionmark.circle")
                .font(.caption2).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)
        }
        HStack {
            Button { smart.measureWithHuepar() } label: { Label("Measure", systemImage: "scope") }
                .buttonStyle(.borderedProminent).controlSize(PlatformInfo.isTouchDevice ? .large : .regular)
                .smartTouchTarget()
                .accessibilityLabel("Take a measurement with the laser meter")
            Button("Disconnect") { smart.disconnectHuepar() }.font(.caption).smartTouchTarget()
        }
        Text("Or press the button on the meter. Pick what to measure first.").font(.caption2).foregroundStyle(.secondary)
        if let last = state.lastText {
            Text("Meter reading: \(last)").font(.caption.monospacedDigit())
                .accessibilityLabel("Last meter reading \(last)")
        }
    }

    @ViewBuilder private var recording: some View {
        DisclosureGroup("Record raw frames (for support)") {
            VStack(alignment: .leading, spacing: 6) {
                Toggle("Record", isOn: Binding(get: { state.recording }, set: { smart.huepar.setRecording($0) }))
                    .font(.caption)
                Text("Saves what the meter sends so a decoder problem can be found. Take a few readings, note what the meter shows, then export.")
                    .font(.caption2).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                if state.recording {
                    HStack {
                        TextField("Meter's screen showed…", text: $screenNote).textFieldStyle(.roundedBorder).font(.caption)
                            .onSubmit { smart.huepar.annotateLastFrame("screen: \(screenNote)"); screenNote = "" }
                        Button("Add") { smart.huepar.annotateLastFrame("screen: \(screenNote)"); screenNote = "" }
                            .font(.caption).disabled(screenNote.isEmpty)
                    }
                    Text("\(state.logCount) frames recorded").font(.caption2).foregroundStyle(.secondary)
                    ShareLink(item: smart.huepar.exportLog(), subject: Text("Huepar frame log")) { Label("Export Log", systemImage: "square.and.arrow.up") }
                        .font(.caption).disabled(state.logCount == 0).smartTouchTarget()
                }
            }
        }
        .font(.caption)
    }
}
