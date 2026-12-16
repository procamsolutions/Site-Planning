import Testing
import Foundation
@testable import Site_Planning

@Suite("Smart Measure: unit parsing")
struct MeasurementParserTests {
    @Test("Every spelling of 12 ft 4½ in is the same integer value")
    func equivalentSpellings() {
        let spellings = ["12' 4 1/2\"", "12'-4½\"", "12 ft 4.5 in", "148.5\"", "148 1/2 in", "12.375'", "12.375 ft",
                         "3.7719 m", "377.19 cm", "3771.9 mm", "12ft 4.5in", "12′ 4½″"]
        for s in spellings {
            #expect(MeasurementParser.parse(s) == .success(3_771_900), "\(s)")
        }
    }

    @Test func bareNumbersUseTheDefaultUnit() {
        #expect(MeasurementParser.parse("14", defaultUnit: .feet) == .success(4_267_200))
        #expect(MeasurementParser.parse("4", defaultUnit: .meters) == .success(4_000_000))
        #expect(MeasurementParser.parse("3,77 m") == .success(3_770_000))
    }

    @Test func rejectsBadInput() {
        #expect(MeasurementParser.parse("") == .failure(.empty))
        #expect(MeasurementParser.parse("0") == .failure(.notPositive))
        #expect(MeasurementParser.parse("-3") == .failure(.unreadable))
        #expect(MeasurementParser.parse("abc") == .failure(.unreadable))
        #expect(MeasurementParser.parse("1e3") == .failure(.unreadable))
        #expect(MeasurementParser.parse("nan") == .failure(.unreadable))
        #expect(MeasurementParser.parse("999 m") == .failure(.tooLarge))
        #expect(MeasurementParser.parse("1.2.3") == .failure(.unreadable))
    }

    @Test func formatsFeetAndInchesToSixteenths() {
        #expect(MeasurementParser.format(micrometers: 3_771_900, unit: .feet) == "12' 4 1/2\"")
        #expect(MeasurementParser.format(micrometers: 3_048_000, unit: .feet) == "10' 0\"")
        #expect(MeasurementParser.format(micrometers: 3_771_900, unit: .meters) == "3.772 m")
    }

    @Test("Formatting then parsing is stable for every 1/16 inch")
    func roundTripIsStable() {
        for n in 1...5000 {
            let v = Int64((Double(n) * 1587.5).rounded())
            let text = MeasurementParser.format(micrometers: v, unit: .feet)
            guard case .success(let back) = MeasurementParser.parse(text) else { Issue.record("unparseable \(text)"); return }
            #expect(MeasurementParser.format(micrometers: back, unit: .feet) == text)
        }
    }

    // MARK: The fixtures the Windows tests read too

    /// `windows-app/tests/fixtures/smart-measure/parse-cases.json`: one list of inputs and exact
    /// answers, read by both apps, so the two parsers can never drift apart.
    private struct SharedFixture: Decodable {
        struct Case: Decodable { let input: String; let unit: String; let micrometers: Int64?; let failure: String? }
        struct Format: Decodable { let micrometers: Int64; let unit: String; let text: String }
        let cases: [Case]
        let formats: [Format]
    }

    private static func sharedFixture(file: String = #filePath) throws -> SharedFixture {
        var url = URL(fileURLWithPath: file)
        for _ in 0..<3 { url.deleteLastPathComponent() }          // MeasurementParserTests.swift → SmartMeasure → MyAppTests → repo
        url.appendPathComponent("windows-app/tests/fixtures/smart-measure/parse-cases.json")
        return try JSONDecoder().decode(SharedFixture.self, from: Data(contentsOf: url))
    }

    private func unit(_ name: String) -> MeasurementParser.Unit { name == "meters" ? .meters : .feet }

    @Test("Every case in the shared fixture parses to the same answer as on Windows")
    func sharedParseCases() throws {
        let fixture = try Self.sharedFixture()
        #expect(fixture.cases.count > 20)
        for c in fixture.cases {
            let result = MeasurementParser.parse(c.input, defaultUnit: unit(c.unit))
            if let micrometers = c.micrometers {
                #expect(result == .success(micrometers), "\(c.input)")
            } else {
                #expect(result == .failure(MeasurementParser.Failure(rawValue: c.failure ?? "") ?? .unreadable), "\(c.input)")
            }
        }
    }

    @Test("Every format in the shared fixture is written the same way as on Windows")
    func sharedFormatCases() throws {
        for f in try Self.sharedFixture().formats {
            #expect(MeasurementParser.format(micrometers: f.micrometers, unit: unit(f.unit)) == f.text)
        }
    }
}
