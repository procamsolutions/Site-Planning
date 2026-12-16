import Testing
import Foundation
@testable import Site_Planning

/// Reads `windows-app/tests/fixtures/smart-measure/huepar-frames.json`, the file the Windows tests
/// read too. Measurement frames in it are synthetic (built from the documented layout), so these
/// tests prove the decoder follows that layout, not that a real meter sends it.
@Suite("Huepar: protocol")
struct HueparProtocolTests {
    private struct Fixture: Decodable {
        struct Command: Decodable { var name: String; var bytes: String }
        struct Checksum: Decodable { var hex: String; var ok: Bool }
        struct Expect: Decodable {
            var kind: String
            var text: String?; var millimeters: Int?; var mode: String?
            var code: Int?; var message: String?
            var value: String?; var model: String?; var firmware: String?
        }
        struct Case: Decodable { var name: String; var hex: String; var expect: Expect }
        struct Chunk: Decodable { var t: Double; var hex: String }
        struct Stream: Decodable { var name: String; var chunks: [Chunk]; var frames: [String] }
        var commands: [Command]; var checksums: [Checksum]; var decode: [Case]; var streams: [Stream]
    }

    private static func fixture(file: String = #filePath) throws -> Fixture {
        var url = URL(fileURLWithPath: file)
        for _ in 0..<3 { url.deleteLastPathComponent() }
        url.appendPathComponent("windows-app/tests/fixtures/smart-measure/huepar-frames.json")
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    @Test("Commands are built with the documented checksum")
    func commands() throws {
        let f = try Self.fixture()
        let built: [String: [UInt8]] = ["measure": HueparProtocol.measure, "startContinuous": HueparProtocol.startContinuous,
                                        "stopContinuous": HueparProtocol.stopContinuous, "getMAC": HueparProtocol.getMAC,
                                        "getVersion": HueparProtocol.getVersion]
        #expect(f.commands.count == built.count)
        for c in f.commands { #expect(built[c.name] == HueparProtocol.bytes(fromHex: c.bytes), "\(c.name)") }
        #expect(HueparProtocol.measure == [0xF1, 0x04, 0x01, 0x01, 0x06])
        #expect(HueparProtocol.measure.count <= 20)
    }

    @Test("Checksum validation")
    func checksums() throws {
        for c in try Self.fixture().checksums { #expect(HueparProtocol.checksumValid(HueparProtocol.bytes(fromHex: c.hex)) == c.ok, "\(c.hex)") }
    }

    @Test("Every frame in the shared fixture decodes the same as on Windows")
    func decodeFixture() throws {
        let f = try Self.fixture()
        #expect(f.decode.count > 15)
        for c in f.decode {
            let got = HueparProtocol.decode(HueparProtocol.bytes(fromHex: c.hex))
            let e = c.expect
            switch (e.kind, got) {
            case ("reading", .reading(let text, let mm, let mode)):
                #expect(text == e.text && mm == e.millimeters && mode.rawValue == e.mode, "\(c.name): \(got)")
            case ("error", .error(let code, let message)):
                #expect(code == e.code && message == e.message, "\(c.name)")
            case ("mac", .mac(let v)): #expect(v == e.value, "\(c.name)")
            case ("version", .version(let model, let fw)): #expect(model == e.model && fw == e.firmware, "\(c.name)")
            case ("invalid", .invalid), ("unrecognized", .unrecognized): break
            default: Issue.record("\(c.name): expected \(e.kind), got \(got)")
            }
        }
    }

    @Test("Frames from chunked notifications are assembled as in the shared fixture")
    func streams() throws {
        for s in try Self.fixture().streams {
            var a = HueparFrameAssembler()
            var frames: [String] = []
            for c in s.chunks {
                let bytes = HueparProtocol.bytes(fromHex: c.hex)
                let out = bytes.isEmpty ? a.flushIfIdle(at: c.t) : a.feed(bytes, at: c.t)
                frames += out.map(HueparProtocol.hex)
            }
            frames += a.flushIfIdle(at: (s.chunks.last?.t ?? 0) + 1).map(HueparProtocol.hex)
            #expect(frames == s.frames, "\(s.name)")
        }
    }

    @Test("A garbled stream never produces a reading")
    func garbageNeverReads() {
        var rng = SystemRandomNumberGenerator()
        var a = HueparFrameAssembler()
        var t = 0.0
        for _ in 0..<300 {
            let chunk = (0..<Int.random(in: 1...20, using: &rng)).map { _ in UInt8.random(in: 0...255, using: &rng) }
            t += 0.01
            for f in a.feed(chunk, at: t) {
                if case .reading = HueparProtocol.decode(f) { Issue.record("reading from noise: \(HueparProtocol.hex(f))") }
            }
        }
    }

    @Test("A corrupted checksum or length is never a reading")
    func corruptionRejected() throws {
        let good = try #require(try Self.fixture().decode.first { $0.name == "metric single 3771 mm" })
        let frame = HueparProtocol.bytes(fromHex: good.hex)
        #expect({ if case .reading = HueparProtocol.decode(frame) { return true } else { return false } }())
        for i in 1..<frame.count {
            var bad = frame; bad[i] ^= 0x01
            if case .reading = HueparProtocol.decode(bad) { Issue.record("flipped byte \(i) still read") }
        }
        #expect({ if case .reading = HueparProtocol.decode(Array(frame.dropLast(2))) { return false } else { return true } }())
    }

    @Test("A decoded reading goes through the production pipeline as exact millimetres")
    func readingReachesParser() {
        let f = HueparProtocol.decode(HueparProtocol.bytes(fromHex: "F1 02 01 00 00 00 00 00 00 00 00 00 00 00 00 00 00 0E BB 00 00 00 00 01 00 00 CD"))
        guard case .reading(let text, _, _) = f else { Issue.record("not a reading: \(f)"); return }
        #expect(MeasurementParser.parse(text) == .success(3771 * 1000))
        #expect(MeasurementParser.parse("12' 4 1/2\"") == .success(3_771_900))
    }

    @Test("The frame log keeps a bounded, exportable record")
    func log() {
        var log = HueparFrameLog(); log.limit = 3
        for i in 0..<5 { log.record("RX", [0xF1, UInt8(i)], at: Double(i)) }
        log.annotateLast("screen showed 3.771 m")
        #expect(log.entries.count == 3)
        let text = log.export(model: "s120")
        #expect(text.contains("F1 04") && text.contains("screen showed 3.771 m") && text.contains("unverified"))
    }

    @Test("No model is claimed as verified until real frames are checked")
    func nothingVerifiedYet() { #expect(HueparProtocol.verifiedModels.isEmpty) }
}
