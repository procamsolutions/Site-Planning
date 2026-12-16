import Foundation

/// Huepar S-series Bluetooth laser meter protocol: frames, checksums and decoding. Pure and
/// Foundation-only, so it is testable without Bluetooth. Mirrored by `shared/measure/huepar.ts`;
/// both are checked against `tests/fixtures/smart-measure/huepar-frames.json`.
///
/// SOURCE AND CONFIDENCE. The layout comes from public reverse-engineering notes for the red
/// S120R-BT (s120.supported.systems), derived from the vendor's Android app and Bluetooth captures.
/// The notes contradict themselves about the measurement frame and give no complete example, and
/// the green S120G-BT is not mentioned. So:
///   * Commands and the checksum rule are consistent across the notes and match every command listed.
///   * The measurement layout below is a CANDIDATE. It is accepted only when the header, length,
///     checksum, mode, unit and value range all agree. Anything else is `.unrecognized`, never a reading.
///   * `verifiedModels` is empty until frames captured from a real unit have been checked.
nonisolated enum HueparProtocol {
    static let serviceUUID = "0000AE30-0000-1000-8000-00805F9B34FB"
    static let commandUUID = "0000AE01-0000-1000-8000-00805F9B34FB"   // write without response, <= 20 bytes
    static let dataUUID = "0000AE02-0000-1000-8000-00805F9B34FB"      // notify
    static let statusUUID = "0000AE05-0000-1000-8000-00805F9B34FB"    // indicate
    /// The device advertises as "LDM-S120 xxxx" and does not advertise the service.
    static let namePrefix = "LDM-S120"
    /// Meter models (the `m` field of the version reply) confirmed against real captured frames.
    static let verifiedModels: Set<String> = []

    static let header: UInt8 = 0xF1
    static let measurementFrameLength = 27
    static let minimumMeters = 0.05
    static let maximumMeters = 125.0

    /// `F1 TT SS PP CC`, where CC is the sum of the bytes after F1, modulo 256.
    static func command(_ type: UInt8, _ sub: UInt8, _ param: UInt8) -> [UInt8] {
        let body: [UInt8] = [type, sub, param]
        return [header] + body + [checksum(body)]
    }
    static let measure = command(0x04, 0x01, 0x01)
    static let startContinuous = command(0x01, 0x01, 0x02)
    static let stopContinuous = command(0x04, 0x03, 0x00)
    static let getVersion: [UInt8] = [header, 0x03, 0x03, 0x06]
    static let getMAC: [UInt8] = [header, 0x03, 0x02, 0x05]

    static func checksum<S: Sequence>(_ bytes: S) -> UInt8 where S.Element == UInt8 {
        bytes.reduce(0) { $0 &+ $1 }
    }

    /// True when the last byte is the checksum of the bytes between the header and itself. The live
    /// MAC reply (an info frame, type 03) has one extra byte before its checksum, so info frames
    /// tolerate it. Measurement frames never do: a stricter check there costs nothing.
    static func checksumValid(_ f: [UInt8]) -> Bool {
        guard f.count >= 3, f[0] == header else { return false }
        let last = f[f.count - 1]
        if checksum(f[1..<(f.count - 1)]) == last { return true }
        return f[1] == 0x03 && f.count >= 4 && checksum(f[1..<(f.count - 2)]) == last
    }

    static func hex(_ bytes: [UInt8]) -> String { bytes.map { String(format: "%02X", $0) }.joined(separator: " ") }
    static func bytes(fromHex s: String) -> [UInt8] {
        s.split(whereSeparator: { $0 == " " || $0 == "\n" }).compactMap { UInt8($0, radix: 16) }
    }

    nonisolated enum Mode: String, Sendable { case single, continuous }

    nonisolated enum Frame: Equatable, Sendable {
        /// A distance, as text `MeasurementParser` reads, plus the value in whole millimetres.
        case reading(text: String, millimeters: Int, mode: Mode)
        case error(code: Int, message: String)
        case version(model: String, firmware: String)
        case mac(String)
        /// Not a frame (no header, or the checksum fails).
        case invalid(String)
        /// A well-formed frame this app does not understand. Never turned into a reading.
        case unrecognized(String)
    }

    static func errorMessage(_ code: Int) -> String? {
        switch code {
        case 1: return "Too far"
        case 2: return "Too close"
        case 3: return "Too much ambient light"
        case 4: return "Out of range"
        default: return nil
        }
    }

    static func decode(_ f: [UInt8]) -> Frame {
        guard f.first == header else { return .invalid(hex(f)) }
        guard checksumValid(f) else { return .invalid(hex(f)) }
        guard f.count >= 4 else { return .unrecognized(hex(f)) }
        let type = f[1], sub = f[2]
        switch (type, sub) {
        case (0x02, 0x01), (0x02, 0x04), (0x04, 0x01):
            return decodeMeasurement(f)
        case (0x05, 0x01):
            if f.count == 5, let msg = errorMessage(Int(f[3])) { return .error(code: Int(f[3]), message: msg) }
            return .unrecognized(hex(f))
        case (0x03, 0x00):
            let n = Int(f[3])
            guard n == 12, f.count >= 4 + n, let s = String(bytes: f[4..<(4 + n)], encoding: .ascii),
                  s.allSatisfy({ $0.isHexDigit }) else { return .unrecognized(hex(f)) }
            let lower = s.lowercased()
            let pairs = stride(from: 0, to: 12, by: 2).map { i -> String in
                let a = lower.index(lower.startIndex, offsetBy: i)
                return String(lower[a..<lower.index(a, offsetBy: 2)])
            }
            return .mac(pairs.joined(separator: ":"))
        case (0x03, 0x02):
            // JSON such as {"bv":"V1.2.2","fv":"1.0.07","m":"s120"}, found between its braces.
            guard let open = f.firstIndex(of: UInt8(ascii: "{")), let close = f.lastIndex(of: UInt8(ascii: "}")), open < close,
                  let obj = try? JSONSerialization.jsonObject(with: Data(f[open...close])) as? [String: Any],
                  let model = obj["m"] as? String else { return .unrecognized(hex(f)) }
            return .version(model: model, firmware: obj["fv"] as? String ?? "")
        default:
            return .unrecognized(hex(f))
        }
    }

    /// CANDIDATE layout: `F1 02 01|04 <23-byte record> CC` (or the `F1 04 01` result prefix), with
    /// uint32 big-endian fields. Record: 0-3 third dimension, 4-7 second, 8-11 first, 12-15 main
    /// value, 16-19 attributes, 20 mode (bits 0-4), 21 flags, 22 modestep (0-3) / sign (4) / unit (5-7).
    /// Metric main value is millimetres; unit 5 is imperial: byte 12 1/32 in, 13 inches, 14-15 feet.
    private static func decodeMeasurement(_ f: [UInt8]) -> Frame {
        guard f.count == measurementFrameLength else { return .unrecognized(hex(f)) }
        let r = Array(f[3..<(f.count - 1)])
        let mode = r[20] & 0x1F
        let unit = (r[22] >> 5) & 0x07
        let negative = (r[22] & 0x10) != 0
        guard !negative, mode == 1 || mode == 2 else { return .unrecognized(hex(f)) }
        let kind: Mode = mode == 1 ? .single : .continuous
        let mm: Int
        let text: String
        switch unit {
        case 0:
            let v = (UInt32(r[12]) << 24) | (UInt32(r[13]) << 16) | (UInt32(r[14]) << 8) | UInt32(r[15])
            guard v <= UInt32(maximumMeters * 1000) else { return .unrecognized(hex(f)) }
            mm = Int(v); text = "\(mm) mm"
        case 5:
            let fra = Int(r[12]), inches = Int(r[13]), feet = (Int(r[14]) << 8) | Int(r[15])
            guard fra < 32, inches < 12 else { return .unrecognized(hex(f)) }
            mm = Int(((Double(feet * 12 + inches) + Double(fra) / 32) * 25.4).rounded())
            var frac = ""
            if fra > 0 { var n = fra, d = 32; while n % 2 == 0 { n /= 2; d /= 2 }; frac = " \(n)/\(d)" }
            text = "\(feet)' \(inches)\(frac)\""
        default:
            return .unrecognized(hex(f))
        }
        guard Double(mm) / 1000 >= minimumMeters, Double(mm) / 1000 <= maximumMeters else { return .unrecognized(hex(f)) }
        return .reading(text: text, millimeters: mm, mode: kind)
    }
}

/// Joins notification chunks into frames. A measurement frame is longer than the 20-byte BLE
/// payload, so it arrives in pieces. Bytes before a header are dropped. A frame whose length is
/// known completes at that length; any other completes after `idleGap` seconds without more bytes.
nonisolated struct HueparFrameAssembler: Sendable {
    var idleGap = 0.05
    var maxBuffered = 64
    private(set) var buffer: [UInt8] = []
    private var lastInput = 0.0

    private func expectedLength() -> Int? {
        guard buffer.count >= 3, buffer[0] == HueparProtocol.header else { return nil }
        switch (buffer[1], buffer[2]) {
        case (0x02, 0x01), (0x02, 0x04), (0x04, 0x01): return HueparProtocol.measurementFrameLength
        default: return nil
        }
    }

    mutating func feed(_ chunk: [UInt8], at time: Double) -> [[UInt8]] {
        var out = flushIfIdle(at: time)
        for byte in chunk {
            if buffer.isEmpty && byte != HueparProtocol.header { continue }
            buffer.append(byte)
            if let need = expectedLength(), buffer.count >= need {
                out.append(Array(buffer.prefix(need))); buffer.removeFirst(need)
            } else if buffer.count > maxBuffered {
                buffer.removeAll()
            }
        }
        lastInput = time
        return out
    }

    /// Call from a timer, or the next `feed`: emits what is buffered once input has paused.
    mutating func flushIfIdle(at time: Double) -> [[UInt8]] {
        guard !buffer.isEmpty, time - lastInput >= idleGap else { return [] }
        defer { buffer.removeAll() }
        return [buffer]
    }
}

/// Timestamped raw traffic, for checking the decoder against a real meter. Exported as plain text.
nonisolated struct HueparFrameLog: Sendable {
    nonisolated struct Entry: Sendable { var time: Double; var direction: String; var hex: String; var note: String }
    private(set) var entries: [Entry] = []
    var limit = 500

    mutating func record(_ direction: String, _ bytes: [UInt8], at time: Double, note: String = "") {
        entries.append(Entry(time: time, direction: direction, hex: HueparProtocol.hex(bytes), note: note))
        if entries.count > limit { entries.removeFirst(entries.count - limit) }
    }
    mutating func annotateLast(_ note: String) { if !entries.isEmpty { entries[entries.count - 1].note = note } }
    mutating func clear() { entries.removeAll() }

    func export(model: String?) -> String {
        var s = "Huepar frame log\nmodel: \(model ?? "unknown")\nlayout: candidate (unverified)\n\n"
        let start = entries.first?.time ?? 0
        for e in entries { s += String(format: "%8.3f  %@  %@", e.time - start, e.direction, e.hex) + (e.note.isEmpty ? "" : "   // \(e.note)") + "\n" }
        return s
    }
}
