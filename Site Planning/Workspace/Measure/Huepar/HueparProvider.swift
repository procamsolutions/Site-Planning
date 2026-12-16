import Foundation

nonisolated struct HueparPeripheral: Hashable, Sendable, Identifiable {
    var id: String
    var name: String
}

nonisolated enum HueparTransportState: Sendable { case ready, off, unauthorized, unsupported }

/// What the provider needs from Bluetooth. `CoreBluetoothHueparTransport` is the real one; tests
/// use a fake, so nothing here needs a radio.
nonisolated protocol HueparTransport: AnyObject {
    var onState: ((HueparTransportState) -> Void)? { get set }
    var onFound: ((HueparPeripheral) -> Void)? { get set }
    /// True once the meter's service is found and notifications are on; false when the link drops.
    var onLink: ((Bool) -> Void)? { get set }
    var onFailure: ((String) -> Void)? { get set }
    var onBytes: (([UInt8]) -> Void)? { get set }
    func startScan()
    func stopScan()
    func connect(_ id: String)
    func disconnect()
    func write(_ bytes: [UInt8])
}

/// Everything the panel shows about the meter, in one value.
nonisolated struct HueparPanelState: Equatable, Sendable {
    var status: ProviderStatus = .disconnected
    var devices: [HueparPeripheral] = []
    var connectedName: String?
    var model: String?
    var firmware: String?
    /// The last thing worth telling the user: a meter error, or data we could not read.
    var notice: String?
    /// The value of the last reading, for comparing against the meter's own screen.
    var lastText: String?
    var recording = false
    var logCount = 0
    /// True once real frames from this model have been checked against the decoder.
    var verified = false
}

/// Huepar S-series laser meter over Bluetooth. Frames are decoded by `HueparProtocol`; a reading
/// becomes a `MeasurementEvent` and goes through the same pipeline as every other source, so the
/// capture-session rules (armed, same floor, target still exists) apply unchanged.
///
/// Only single readings are emitted. A meter left in continuous mode streams values while it is
/// aimed; those only update `lastText`, never a wall. Nothing the decoder does not recognise is
/// ever turned into a reading.
nonisolated final class HueparBLEProvider: MeasurementProvider {
    let id = MeasurementSource.huepar.rawValue
    let displayName = "Huepar laser (S120-BT)"
    let capabilities: Set<ProviderCapability> = [.nativeBLE, .laser]
    let isSimulated = false
    var status: ProviderStatus { state.status }
    var onEvent: ((MeasurementEvent) -> Void)?
    var onStatus: ((ProviderStatus) -> Void)?
    /// Called after any change to `state`.
    var onChange: ((HueparPanelState) -> Void)?

    private(set) var state = HueparPanelState()
    private(set) var log = HueparFrameLog()
    var now: () -> Double = { Date().timeIntervalSince1970 }
    /// How delayed work runs; tests replace this to run it at once.
    var schedule: (Double, @escaping @Sendable () -> Void) -> Void = { delay, work in DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work) }
    /// Connects by itself when exactly one meter turns up within this many seconds of scanning.
    var autoConnectDelay = 1.2

    private let transport: HueparTransport
    private var assembler = HueparFrameAssembler()
    private var target: HueparPeripheral?
    private var scanning = false
    private var linked = false
    private var reconnectTimes: [Double] = []
    private var lastUnrecognizedNotice = -100.0

    init(transport: HueparTransport) {
        self.transport = transport
        transport.onState = { [weak self] s in self?.transportState(s) }
        transport.onFound = { [weak self] p in self?.found(p) }
        transport.onLink = { [weak self] up in self?.link(up) }
        transport.onFailure = { [weak self] why in self?.fail(why) }
        transport.onBytes = { [weak self] bytes in self?.receive(bytes) }
        state.verified = false
    }

    // MARK: Connecting

    func connect() {
        guard !linked else { return }
        state.devices = []; state.notice = nil
        scanning = true
        set(.connecting)
        transport.startScan()
        let started = now()
        schedule(autoConnectDelay) { [weak self] in
            guard let self, self.scanning, self.target == nil, self.state.devices.count == 1, self.now() >= started else { return }
            self.select(self.state.devices[0])
        }
    }

    func select(_ device: HueparPeripheral) {
        scanning = false
        target = device
        transport.stopScan()
        set(.connecting)
        transport.connect(device.id)
    }

    func disconnect() {
        scanning = false; target = nil; linked = false
        transport.stopScan(); transport.disconnect()
        state.connectedName = nil
        set(.disconnected)
    }

    /// Takes one reading, as if the meter's button had been pressed.
    func measure() {
        guard linked else { return }
        send(HueparProtocol.measure, note: "measure")
    }

    // MARK: Recording

    func setRecording(_ on: Bool) {
        state.recording = on
        if on { log.clear() }
        publish()
    }
    func annotateLastFrame(_ note: String) { log.annotateLast(note); publish() }
    func exportLog() -> String { log.export(model: state.model) }

    // MARK: Transport events

    private func transportState(_ s: HueparTransportState) {
        switch s {
        case .ready: break
        case .off: scanning = false; set(.unavailable("Bluetooth is turned off. Turn it on to connect the meter."))
        case .unauthorized: scanning = false; set(.unavailable("Bluetooth access is not allowed for this app. Allow it in the system's Privacy settings."))
        case .unsupported: scanning = false; set(.unavailable("This device has no Bluetooth."))
        }
    }

    private func found(_ p: HueparPeripheral) {
        guard scanning, !state.devices.contains(where: { $0.id == p.id }) else { return }
        state.devices.append(p)
        publish()
    }

    private func link(_ up: Bool) {
        if up {
            linked = true
            state.connectedName = target?.name
            assembler = HueparFrameAssembler()
            set(.connected)
            send(HueparProtocol.getVersion, note: "version")
            return
        }
        let wasLinked = linked
        linked = false
        guard wasLinked, let device = target else { set(.disconnected); return }
        // One automatic retry if the link drops, but never a tight loop.
        let t = now()
        reconnectTimes = reconnectTimes.filter { t - $0 < 10 }
        if reconnectTimes.count < 2 {
            reconnectTimes.append(t)
            set(.connecting)
            transport.connect(device.id)
        } else {
            state.connectedName = nil
            set(.unavailable("Lost the connection to the meter."))
        }
    }

    private func fail(_ why: String) {
        linked = false; scanning = false
        set(.unavailable(why))
    }

    private func send(_ bytes: [UInt8], note: String) {
        if state.recording { log.record("TX", bytes, at: now(), note: note); state.logCount = log.entries.count }
        transport.write(bytes)
    }

    private func receive(_ bytes: [UInt8]) {
        let t = now()
        if state.recording { log.record("RX", bytes, at: t) }
        handle(assembler.feed(bytes, at: t))
        schedule(assembler.idleGap + 0.01) { [weak self] in self?.flushPending() }
        publish()
    }

    /// Emits a partial frame once input has paused. Scheduled after every notification.
    func flushPending() { handle(assembler.flushIfIdle(at: now())) }

    private func handle(_ frames: [[UInt8]]) {
        for frame in frames {
            let decoded = HueparProtocol.decode(frame)
            if state.recording { log.annotateLast("\(describe(decoded))") }
            switch decoded {
            case .reading(let text, _, let mode):
                state.lastText = text
                if mode == .single {
                    onEvent?(MeasurementEvent(providerID: id, rawText: text, receivedAt: now(), method: "laser", deviceName: state.connectedName))
                } else {
                    state.notice = "The meter is in continuous mode. Switch it to single measurement to capture."
                }
            case .error(let code, let message):
                state.notice = "Meter: \(message) (error \(code))"
            case .version(let model, let firmware):
                state.model = model; state.firmware = firmware
                state.verified = HueparProtocol.verifiedModels.contains(model)
            case .mac, .invalid:
                break
            case .unrecognized:
                if now() - lastUnrecognizedNotice > 5 {
                    lastUnrecognizedNotice = now()
                    state.notice = "The meter sent data this app can't read yet. Turn on “Record raw frames” to help add support."
                }
            }
        }
        publish()
    }

    private func describe(_ f: HueparProtocol.Frame) -> String {
        switch f {
        case .reading(let text, _, let mode): return "reading \(text) (\(mode.rawValue))"
        case .error(let code, let message): return "error \(code): \(message)"
        case .version(let model, let fw): return "version \(model) \(fw)"
        case .mac(let m): return "mac \(m)"
        case .invalid: return "invalid"
        case .unrecognized: return "unrecognized"
        }
    }

    private func set(_ s: ProviderStatus) {
        let changed = state.status != s
        state.status = s
        publish()
        if changed { onStatus?(s) }
    }
    private func publish() { state.logCount = log.entries.count; onChange?(state) }
}
