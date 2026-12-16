import Foundation

/// Reads a typed or device-supplied length. Exact for feet and inches: one foot is 304 800 µm and
/// one inch 25 400 µm, so `12' 4 1/2"` converts with no floating-point drift.
///
/// Accepted: `12' 4 1/2"`, `12'-4½"`, `12 ft 4.5 in`, `148.5"`, `148 1/2 in`, `12.375'`,
/// `3.7719 m`, `377.19 cm`, `3771.9 mm`, and a bare number in the caller's default unit.
/// Rejected: zero, negative, non-finite, over 300 m, anything else.
nonisolated enum MeasurementParser {
    nonisolated enum Unit: String, Sendable { case feet, meters }
    nonisolated enum Failure: String, Error, Sendable { case empty, unreadable, notPositive, tooLarge }

    static let maximumMicrometers: Int64 = 300_000_000

    static func parse(_ raw: String, defaultUnit: Unit = .feet) -> Result<Int64, Failure> {
        var s = raw.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return .failure(.empty) }
        let vulgar: [(String, String)] = [("½", " 1/2"), ("¼", " 1/4"), ("¾", " 3/4"), ("⅛", " 1/8"), ("⅜", " 3/8"), ("⅝", " 5/8"), ("⅞", " 7/8")]
        for (glyph, text) in vulgar { s = s.replacingOccurrences(of: glyph, with: text) }
        s = s.replacingOccurrences(of: "\u{2032}", with: "'").replacingOccurrences(of: "\u{2019}", with: "'")
            .replacingOccurrences(of: "\u{2033}", with: "\"").replacingOccurrences(of: "\u{201D}", with: "\"")
            .replacingOccurrences(of: "''", with: "\"")
        // A single comma with no period is a decimal comma ("3,77 m"); anything else is rejected.
        if s.contains(",") {
            guard s.filter({ $0 == "," }).count == 1, !s.contains(".") else { return .failure(.unreadable) }
            s = s.replacingOccurrences(of: ",", with: ".")
        }
        s = replace(s, #"(?<![a-z])(?:feet|foot|ft)(?![a-z])\.?"#, "'")
        s = replace(s, #"(?<![a-z])(?:inches|inch|in)(?![a-z])\.?"#, "\"")
        s = replace(s, #"\s+"#, " ").trimmingCharacters(in: .whitespaces)

        let num = #"(\d+(?:\.\d+)?|\.\d+)"#
        let frac = #"(\d+/\d+)"#
        var micrometers: Double

        if let m = match(s, "^\(num) ?(mm|cm|m)$") {
            guard let v = Double(m[0]) else { return .failure(.unreadable) }
            micrometers = v * (m[1] == "mm" ? 1_000 : m[1] == "cm" ? 10_000 : 1_000_000)
        } else if let m = match(s, "^\(num)$") {
            guard let v = Double(m[0]) else { return .failure(.unreadable) }
            micrometers = v * (defaultUnit == .feet ? 304_800 : 1_000_000)
        } else if let m = match(s, "^(?:\(num) ?'(?: ?-)?)? ?(?:\(num)(?: \(frac))?|\(frac))? ?\"?$"),
                  !m[0].isEmpty || !m[1].isEmpty || !m[3].isEmpty || !m[2].isEmpty {
            // m = [feet, inches, fraction after inches, bare fraction]
            let feet = Double(m[0]) ?? 0
            var inches = Double(m[1]) ?? 0
            for f in [m[2], m[3]] where !f.isEmpty {
                let parts = f.split(separator: "/")
                guard parts.count == 2, let a = Double(parts[0]), let b = Double(parts[1]), b > 0 else { return .failure(.unreadable) }
                inches += a / b
            }
            micrometers = feet * 304_800 + inches * 25_400
        } else {
            return .failure(.unreadable)
        }

        guard micrometers.isFinite else { return .failure(.unreadable) }
        guard micrometers >= 0.5 else { return .failure(.notPositive) }
        let rounded = Int64(micrometers.rounded())
        guard rounded <= maximumMicrometers else { return .failure(.tooLarge) }
        return .success(rounded)
    }

    /// Feet-and-inches to the nearest 1/16", or millimetres/metres.
    static func format(micrometers: Int64, unit: Unit) -> String {
        switch unit {
        case .meters:
            let mm = Double(micrometers) / 1_000
            return mm >= 1_000 ? String(format: "%.3f m", mm / 1_000) : String(format: "%.0f mm", mm)
        case .feet:
            let sixteenths = Int((Double(micrometers) / 25_400 * 16).rounded())
            let feet = sixteenths / (12 * 16)
            var rem = sixteenths % (12 * 16)
            let whole = rem / 16
            rem %= 16
            var frac = ""
            if rem != 0 {
                var n = rem, d = 16
                while n % 2 == 0 { n /= 2; d /= 2 }
                frac = " \(n)/\(d)"
            }
            let inches = "\(whole)\(frac)\""
            return feet > 0 ? "\(feet)' \(inches)" : inches
        }
    }

    private static func replace(_ s: String, _ pattern: String, _ with: String) -> String {
        s.replacingOccurrences(of: pattern, with: with, options: .regularExpression)
    }

    /// Capture groups of a full match, with unmatched groups as "".
    private static func match(_ s: String, _ pattern: String) -> [String]? {
        guard let re = try? NSRegularExpression(pattern: pattern),
              let m = re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) else { return nil }
        return (1..<m.numberOfRanges).map { i in
            Range(m.range(at: i), in: s).map { String(s[$0]) } ?? ""
        }
    }
}
