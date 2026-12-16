import Foundation

nonisolated enum ProviderCapability: String, Hashable, Sendable { case keyboardCapture, nativeBLE, battery, history, laser, tape }

nonisolated enum ProviderStatus: Hashable, Sendable {
    case disconnected, connecting, connected
    /// Not usable here, with the reason to show.
    case unavailable(String)
}

/// A source of readings. Providers know nothing about walls or geometry: they emit
/// `MeasurementEvent`s, which all go through `MeasurementPipeline`.
nonisolated protocol MeasurementProvider: AnyObject {
    var id: String { get }
    var displayName: String { get }
    var capabilities: Set<ProviderCapability> { get }
    var status: ProviderStatus { get }
    /// True for providers whose readings do not come from a physical device.
    var isSimulated: Bool { get }
    var onEvent: ((MeasurementEvent) -> Void)? { get set }
    var onStatus: ((ProviderStatus) -> Void)? { get set }
    func connect()
    func disconnect()
}

/// Splits characters typed by a keyboard-emulating device into complete readings.
/// Used only while the dedicated capture field has focus, so it never touches app shortcuts.
/// A reading ends at a configured delimiter or after `idleGap` seconds of silence. The T1R's actual
/// keyboard-mode output has not been verified; this accepts anything `MeasurementParser` does.
nonisolated struct KeyboardCaptureBuffer: Sendable {
    var delimiters: Set<Character> = ["\n", "\r", "\t", ";"]
    var idleGap: Double = 0.4
    private(set) var pending = ""
    private var lastInput: Double = 0

    mutating func feed(_ text: String, at time: Double) -> [String] {
        var out: [String] = []
        if let flushed = flushIfIdle(at: time) { out.append(flushed) }
        for ch in text {
            if delimiters.contains(ch) {
                let r = pending.trimmingCharacters(in: .whitespaces)
                if !r.isEmpty { out.append(r) }
                pending = ""
            } else { pending.append(ch) }
        }
        lastInput = time
        return out
    }

    /// Call from a timer: emits the pending reading once input has paused.
    mutating func flushIfIdle(at time: Double) -> String? {
        guard !pending.isEmpty, time - lastInput >= idleGap else { return nil }
        let r = pending.trimmingCharacters(in: .whitespaces)
        pending = ""
        return r.isEmpty ? nil : r
    }
}

nonisolated final class KeyboardMeasurementProvider: MeasurementProvider {
    let id = "keyboard"
    let displayName = "Bluetooth keyboard / typed"
    let capabilities: Set<ProviderCapability> = [.keyboardCapture]
    let isSimulated = false
    private(set) var status: ProviderStatus = .connected
    var onEvent: ((MeasurementEvent) -> Void)?
    var onStatus: ((ProviderStatus) -> Void)?
    var buffer = KeyboardCaptureBuffer()
    var now: () -> Double = { Date().timeIntervalSince1970 }

    func connect() { status = .connected; onStatus?(status) }
    func disconnect() { status = .disconnected; onStatus?(status) }

    /// Feed characters from the focused capture field.
    func receive(_ text: String) { for r in buffer.feed(text, at: now()) { emit(r) } }
    func tick() { if let r = buffer.flushIfIdle(at: now()) { emit(r) } }
    private func emit(_ raw: String) { onEvent?(MeasurementEvent(providerID: id, rawText: raw, receivedAt: now(), method: "unknown")) }
}

/// Scripted device for development and tests. It emits real events into the production pipeline
/// and always presents itself as simulated.
nonisolated final class SimulatedMeasurementProvider: MeasurementProvider {
    nonisolated enum Step: Sendable {
        case reading(String, method: OpenTag)
        case wait(Double)
        case disconnect, reconnect, connectError
    }
    let id = "simulated"
    let displayName = "Simulated device (not real hardware)"
    let capabilities: Set<ProviderCapability> = [.tape, .laser, .keyboardCapture]
    let isSimulated = true
    private(set) var status: ProviderStatus = .disconnected
    var onEvent: ((MeasurementEvent) -> Void)?
    var onStatus: ((ProviderStatus) -> Void)?
    var now: () -> Double = { Date().timeIntervalSince1970 }
    /// How delayed steps are run; tests replace this to run them immediately.
    var schedule: (Double, @escaping @Sendable () -> Void) -> Void = { delay, work in DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work) }

    func connect() { setStatus(.connected) }
    func disconnect() { setStatus(.disconnected) }

    func emit(_ raw: String, method: OpenTag = "tape") {
        guard status == .connected else { return }
        onEvent?(MeasurementEvent(providerID: id, rawText: raw, receivedAt: now(), method: method, deviceName: "Simulated"))
    }

    func play(_ steps: [Step]) {
        var elapsed = 0.0
        for step in steps {
            if case .wait(let s) = step { elapsed += s; continue }
            let run: @Sendable () -> Void = { [weak self] in
                switch step {
                case .reading(let raw, let method): self?.emit(raw, method: method)
                case .disconnect: self?.setStatus(.disconnected)
                case .reconnect: self?.setStatus(.connected)
                case .connectError: self?.setStatus(.unavailable("Connection failed"))
                case .wait: break
                }
            }
            if elapsed == 0 { run() } else { schedule(elapsed, run) }
        }
    }

    /// Named scenarios used by the Developer panel and by tests.
    static func scenario(_ name: String) -> [Step] {
        switch name {
        case "valid": return [.reading("12' 4 1/2\"", method: "tape")]
        case "metric": return [.reading("3771.9 mm", method: "laser")]
        case "invalid": return [.reading("abc", method: "tape"), .reading("-5", method: "tape")]
        case "duplicate": return [.reading("10'", method: "tape"), .reading("10'", method: "tape")]
        case "burst": return (1...8).map { .reading("\(8 + $0)'", method: "tape") }
        case "delayed": return [.wait(2), .reading("9' 6\"", method: "laser")]
        case "disconnect": return [.reading("10'", method: "tape"), .disconnect, .reading("11'", method: "tape"), .reconnect, .reading("12'", method: "tape")]
        case "unsupported": return [.reading("0xFF 0x03", method: "unknown")]
        case "connectError": return [.connectError]
        default: return []
        }
    }

    private func setStatus(_ s: ProviderStatus) { status = s; onStatus?(s) }
}

/// REEKON T1R native Bluetooth. Not implemented: REEKON's SDK and BLE protocol are provided on
/// request (the manufacturer's support pages describe an access form), and no service UUIDs, payload
/// layout or T1R keyboard-mode output format have been verified. Nothing here talks to Bluetooth,
/// requests permission, or guesses a protocol.
///
/// To finish this provider you need: (1) SDK/BLE protocol access from REEKON, (2) the service and
/// characteristic UUIDs and measurement payload layout, (3) the unit's reference-point offsets,
/// (4) a T1R to verify against. Until then use keyboard mode (`KeyboardMeasurementProvider`).
/// Published accuracy figures are marked preliminary by the manufacturer and are not used here.
nonisolated final class ReekonMeasurementProvider: MeasurementProvider {
    let id = "reekon"
    let displayName = "REEKON T1R"
    let capabilities: Set<ProviderCapability> = []
    let isSimulated = false
    let status: ProviderStatus = .unavailable("Native connection needs REEKON SDK access. Use the device's Keyboard Mode with the capture field.")
    var onEvent: ((MeasurementEvent) -> Void)?
    var onStatus: ((ProviderStatus) -> Void)?
    func connect() { onStatus?(status) }
    func disconnect() {}
}
