import Testing
import Foundation
@testable import Site_Planning

/// A transport with no radio: tests push events in and read what the provider wrote.
final class FakeHueparTransport: HueparTransport {
    var onState: ((HueparTransportState) -> Void)?
    var onFound: ((HueparPeripheral) -> Void)?
    var onLink: ((Bool) -> Void)?
    var onFailure: ((String) -> Void)?
    var onBytes: (([UInt8]) -> Void)?
    var scans = 0, stops = 0, connects: [String] = [], disconnects = 0
    var writes: [[UInt8]] = []
    func startScan() { scans += 1 }
    func stopScan() { stops += 1 }
    func connect(_ id: String) { connects.append(id) }
    func disconnect() { disconnects += 1 }
    func write(_ bytes: [UInt8]) { writes.append(bytes) }
    func deliver(_ hex: String) { onBytes?(HueparProtocol.bytes(fromHex: hex)) }
}

private let meter = HueparPeripheral(id: "A", name: "LDM-S120 faca")
/// Synthetic frames from the shared fixture's layout (not captured from a real meter).
private let single3771 = "F1 02 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 0E BB 00 00 00 00 01 00 00 CD"
private let continuous3771: String = {
    var b = HueparProtocol.bytes(fromHex: single3771)
    b[2] = 0x04; b[3 + 20] = 2
    b[b.count - 1] = HueparProtocol.checksum(b[1..<(b.count - 1)])
    return HueparProtocol.hex(b)
}()
private let versionReply: String = {
    let js = Array(#"{"bv":"V1.2.2","fv":"1.0.07","m":"s120"}"#.utf8)
    var b: [UInt8] = [0xF1, 0x03, 0x02, UInt8(js.count)] + js
    b.append(HueparProtocol.checksum(b[1...]))
    return HueparProtocol.hex(b)
}()

@Suite("Huepar: provider")
@MainActor
struct HueparProviderTests {
    private func make() -> (HueparBLEProvider, FakeHueparTransport, Collected) {
        let fake = FakeHueparTransport()
        let p = HueparBLEProvider(transport: fake)
        let sink = Collected()
        p.onEvent = { sink.events.append($0) }
        p.schedule = { _, _ in }          // delayed work is driven by hand
        sink.keep = p
        return (p, fake, sink)
    }
    /// Collects events and keeps the provider alive (the transport only holds it weakly).
    final class Collected { var events: [MeasurementEvent] = []; var keep: AnyObject? }

    private func connected() -> (HueparBLEProvider, FakeHueparTransport, Collected) {
        let (p, fake, sink) = make()
        p.connect(); fake.onFound?(meter); p.select(meter); fake.onLink?(true)
        return (p, fake, sink)
    }

    @Test("Connecting scans, lists the meter, connects, then asks for its version")
    func connectFlow() {
        let (p, fake, _) = make()
        p.connect()
        #expect(p.status == .connecting && fake.scans == 1)
        fake.onFound?(meter); fake.onFound?(meter)
        #expect(p.state.devices == [meter])                    // listed once
        p.select(meter)
        #expect(fake.connects == ["A"] && fake.stops == 1)
        fake.onLink?(true)
        #expect(p.status == .connected && p.state.connectedName == "LDM-S120 faca")
        #expect(fake.writes == [HueparProtocol.getVersion])
        var t = 10.0
        p.now = { t }
        fake.deliver(versionReply)
        t += 1
        p.flushPending()                                        // the reply's length is not fixed, so it ends on a pause
        #expect(p.state.model == "s120" && p.state.firmware == "1.0.07")
        #expect(!p.state.verified)                              // nothing is verified until a real unit is checked
    }

    @Test("A reading from the meter becomes a laser event with exact millimetres")
    func readingBecomesEvent() {
        let (_, fake, sink) = connected()
        fake.deliver(single3771)
        guard let e = sink.events.first else { Issue.record("no event"); return }
        #expect(sink.events.count == 1 && e.providerID == "huepar" && e.rawText == "3771 mm")
        #expect(e.method == "laser" && e.deviceName == "LDM-S120 faca")
    }

    @Test("A frame split across notifications still arrives once")
    func splitFrame() {
        let (_, fake, sink) = connected()
        let bytes = HueparProtocol.bytes(fromHex: single3771)
        fake.onBytes?(Array(bytes[..<20])); fake.onBytes?(Array(bytes[20...]))
        #expect(sink.events.count == 1)
    }

    @Test("Continuous-mode values only update the display, never a wall")
    func continuousIgnored() {
        let (p, fake, sink) = connected()
        fake.deliver(continuous3771)
        #expect(sink.events.isEmpty && p.state.lastText == "3771 mm" && p.state.notice != nil)
    }

    @Test("Meter errors and unreadable data are shown, never read as distances")
    func errorsAndUnknowns() {
        let (p, fake, sink) = connected()
        var t = 50.0
        p.now = { t }
        fake.deliver("F1 05 01 01 07")
        t += 1
        p.flushPending()
        #expect(p.state.notice == "Meter: Too far (error 1)")
        fake.deliver("F1 02 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 0E BB 00 00 00 00 03 00 00 CF")   // area mode
        #expect(sink.events.isEmpty)
        var junk = HueparProtocol.bytes(fromHex: single3771); junk[10] ^= 0xFF
        fake.onBytes?(junk)
        #expect(sink.events.isEmpty)
    }

    @Test("Measure sends the documented command only while connected")
    func measureCommand() {
        let (p, fake, _) = make()
        p.measure()
        #expect(fake.writes.isEmpty)
        p.connect(); fake.onFound?(meter); p.select(meter); fake.onLink?(true)
        p.measure()
        #expect(fake.writes.last == [0xF1, 0x04, 0x01, 0x01, 0x06])
    }

    @Test("Bluetooth off or not allowed is reported plainly")
    func bluetoothUnavailable() {
        let (p, fake, _) = make()
        p.connect(); fake.onState?(.off)
        if case .unavailable(let why) = p.status { #expect(why.contains("turned off")) } else { Issue.record("expected unavailable") }
        p.connect(); fake.onState?(.unauthorized)
        if case .unavailable(let why) = p.status { #expect(why.contains("not allowed")) } else { Issue.record("expected unavailable") }
    }

    @Test("A dropped link reconnects once, then stops instead of looping")
    func reconnectIsBounded() {
        let (p, fake, _) = connected()
        var t = 100.0
        p.now = { t }
        fake.onLink?(false)
        #expect(p.status == .connecting && fake.connects == ["A", "A"])
        fake.onLink?(true); t += 1
        fake.onLink?(false)
        #expect(fake.connects.count == 3)
        fake.onLink?(true); t += 1
        fake.onLink?(false)
        if case .unavailable = p.status {} else { Issue.record("expected unavailable after repeated drops, got \(p.status)") }
        #expect(fake.connects.count == 3)
    }

    @Test("Deliberate disconnect does not reconnect")
    func disconnectIsFinal() {
        let (p, fake, _) = connected()
        p.disconnect()
        fake.onLink?(false)
        #expect(p.status == .disconnected && fake.connects == ["A"] && fake.disconnects == 1)
    }

    @Test("A single meter found while scanning is connected automatically")
    func autoConnect() {
        let fake = FakeHueparTransport()
        let p = HueparBLEProvider(transport: fake)
        var scheduled: [@Sendable () -> Void] = []
        p.schedule = { _, work in scheduled.append(work) }
        p.connect(); fake.onFound?(meter)
        scheduled.first?()
        #expect(fake.connects == ["A"])
        // With two meters in range the user chooses.
        let fake2 = FakeHueparTransport(); let p2 = HueparBLEProvider(transport: fake2)
        var s2: [@Sendable () -> Void] = []
        p2.schedule = { _, work in s2.append(work) }
        p2.connect(); fake2.onFound?(meter); fake2.onFound?(HueparPeripheral(id: "B", name: "LDM-S120 beef"))
        s2.first?()
        #expect(fake2.connects.isEmpty)
    }

    @Test("Recording keeps the raw frames and the decoder's reading of each")
    func recording() {
        let (p, fake, _) = connected()
        p.setRecording(true)
        p.measure()
        fake.deliver(single3771)
        p.annotateLastFrame("screen: 3.771 m")
        let text = p.exportLog()
        #expect(text.contains("TX  F1 04 01 01 06") && text.contains("RX  F1 02 01") && text.contains("screen: 3.771 m"))
        #expect(p.state.logCount == 2)
    }

    @Test("A reading from the meter is applied to the armed wall through the real pipeline")
    func endToEnd() {
        var project = ProjectModel()
        let floor = project.floors[0].id
        var walls = SM.polygon([(0, 0), (3, 0), (3, 2), (0, 2)])
        for i in walls.indices { walls[i].floorID = floor }
        project.walls = walls
        let store = ProjectStore(project: project)
        let fake = FakeHueparTransport()
        let model = SmartMeasureModel(hueparTransport: fake)
        model.store = store
        model.huepar.schedule = { _, _ in }
        model.connectHuepar(); fake.onFound?(meter); model.selectHuepar(meter); fake.onLink?(true)
        #expect(model.hueparState.status == .connected)
        model.anchor = .start
        model.arm(MeasurementTarget(kind: "wallLength", ids: [walls[0].id]))
        fake.deliver(single3771)                                  // 3771 mm
        let w = store.project.walls.first { $0.id == walls[0].id }!
        #expect(abs(w.lengthMeters - 3.771) < 1e-6)
        let m = store.project.measurements
        #expect(m.count == 1 && m[0].source == MeasurementSource.huepar && m[0].method == "laser" && m[0].rawText == "3771 mm")
    }
}
