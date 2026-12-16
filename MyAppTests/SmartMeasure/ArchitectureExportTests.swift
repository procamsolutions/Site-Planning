import Testing
import Foundation
@testable import Site_Planning

@Suite("Smart Measure: architecture exports")
@MainActor
struct ArchitectureExportTests {
    private func measuredRoom() -> (ProjectModel, [WallSegment]) {
        var (p, w) = SM.rectangle(10 * SM.ft, 8 * SM.ft)
        p.constraints = []
        p.floors[0].id = SM.floor                       // the floor these walls are on
        p.doors = [Door(wallID: w[0].id, centerOffsetMeters: 1.5)]
        p.windows = [WallWindow(wallID: w[1].id, centerOffsetMeters: 1)]
        var typed = Reading(floorID: SM.floor, rawText: "14'", valueMicrometers: 4_267_200)
        typed.target = MeasurementTarget(kind: "wallLength", ids: [w[0].id])
        typed.status = MeasurementStatus.verified
        typed.capturedAt = 1_000
        var loose = Reading(floorID: SM.floor, rawText: "9'", valueMicrometers: 2_743_200)
        loose.capturedAt = 2_000
        p.measurements = [typed, loose]
        return (p, w)
    }

    /// The same RFC 4180 reader the Windows tests use, so the two platforms can be compared row for row.
    private func table(_ csv: String) -> [[String]] {
        var rows: [[String]] = [], row: [String] = [], field = "", quoted = false
        let chars = Array(csv.replacingOccurrences(of: "\u{FEFF}", with: ""))
        var i = 0
        while i < chars.count {
            let c = chars[i]
            if quoted {
                if c == "\"" { if i + 1 < chars.count, chars[i + 1] == "\"" { field.append("\""); i += 1 } else { quoted = false } } else { field.append(c) }
            } else if c == "\"" { quoted = true }
            else if c == "," { row.append(field); field = "" }
            else if c == "\r\n" || c == "\n" { row.append(field); rows.append(row); row = []; field = "" }
            else { field.append(c) }
            i += 1
        }
        return rows
    }

    @Test func roomScheduleHasAreaWallLengthsStatusAndWhatIsMissing() {
        let (p, _) = measuredRoom()
        let csv = ArchitectureExports.roomScheduleCSV(p, unit: .feet)
        #expect(csv.hasPrefix("\u{FEFF}") && csv.contains("\r\n"))
        let rows = table(csv)
        #expect(rows[0] == ["Floor", "Room", "Area", "Perimeter", "Ceiling Height", "Walls", "Walls Measured", "Shape"])
        #expect(rows.count == 2)
        guard rows.count == 2 else { return }
        #expect(rows[1][1] == "Room 1")
        #expect(rows[1][2].hasSuffix("sq ft"))
        #expect(rows[1][5].contains("North 10' 0\" (verified)"))   // the plan's length, with the status of its reading
        #expect(rows[1][6] == "1 of 4")
    }

    @Test func openingScheduleListsDoorsAndWindows() {
        let (p, _) = measuredRoom()
        let rows = table(ArchitectureExports.openingScheduleCSV(p, unit: .feet))
        #expect(rows[0] == ["Type", "Floor", "Wall", "Width", "Height", "Sill Height", "Center From Wall Start", "Status"])
        #expect(rows.dropFirst().map { $0[0] }.sorted() == ["Door", "Window"])
        #expect(rows.first { $0[0] == "Door" }?[5] == "")
        #expect(rows.first { $0[0] == "Window" }?[5] != "")
        #expect(rows.first { $0[0] == "Window" }?[2].hasPrefix("Room 1 ") == true)
    }

    @Test func measurementReportKeepsRawTextExactValueStatusAndInbox() {
        let (p, _) = measuredRoom()
        let rows = table(ArchitectureExports.measurementReportCSV(p, unit: .feet))
        let typed = rows.first { $0[3] == "14'" }
        #expect(typed?[4] == "14' 0\"")
        #expect(typed?[5] == "4.267200")
        #expect(typed?[9] == "verified")
        #expect(typed?[2].hasPrefix("Wall length, Room 1 ") == true)
        #expect(rows.first { $0[3] == "9'" }?[2] == "Unassigned (inbox)")
        #expect(ArchitectureExports.measurementReportCSV(p, unit: .meters).contains("4.267 m"))
        #expect(table(ArchitectureExports.measurementReportCSV(ProjectModel())).count == 1)
    }

    @Test func derivedStatusAndSpreadsheetSafety() {
        var (p, w) = measuredRoom()
        #expect(ArchitectureExports.dimensionStatus(in: p, wall: w[0].id) == .verified)
        #expect(ArchitectureExports.dimensionStatus(in: p, wall: w[1].id) == .estimated)
        p.floors[0].name = "=HYPERLINK(\"x\")"
        #expect(ArchitectureExports.roomScheduleCSV(p).contains("'=HYPERLINK"))
    }
}
