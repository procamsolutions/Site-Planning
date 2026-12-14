import SwiftUI

struct SiteReportOptions: Equatable {
    var title: String
    var siteAddress = ""
    var preparedBy = ""
    var notes = ""
    var includeCoverage = true
    var generatedAt = Date.now
}

/// Multi-page PDF site report: layout drawing, recorder schedule, camera & network schedule,
/// office device schedule, and cable bill of materials. Pages are SwiftUI views rendered into a vector PDF context.
enum SiteReport {
    /// US Letter, landscape.
    static let pageSize = CGSize(width: 792, height: 612)
    static let margin: CGFloat = 36
    static let rowsPerTablePage = 24
    static let navy = Color(red: 0.08, green: 0.15, blue: 0.25)

    enum Page {
        case layout
        case recorders(ArraySlice<InstallationSchedule.RecorderRow>)
        case cameras(ArraySlice<InstallationSchedule.CameraRow>)
        case devices(ArraySlice<InstallationSchedule.DeviceRow>)
        case cables(ArraySlice<InstallationSchedule.CableRow>, includeTotals: Bool)

        var sectionTitle: String {
            switch self {
            case .layout: "Site Layout"
            case .recorders: "Recorder Schedule"
            case .cameras: "Camera & Network Schedule"
            case .devices: "Office Device Schedule"
            case .cables: "Cable Bill of Materials"
            }
        }
    }

    static func pages(for schedule: InstallationSchedule) -> [Page] {
        var pages: [Page] = [.layout]
        pages += chunks(schedule.recorders).map { .recorders($0) }
        pages += chunks(schedule.cameras).map { .cameras($0) }
        // Only projects with office devices get this section.
        if !schedule.devices.isEmpty {
            pages += chunks(schedule.devices).map { .devices($0) }
        }

        let cableChunks = chunks(schedule.cables)
        for (index, chunk) in cableChunks.enumerated() {
            let isLast = index == cableChunks.count - 1
            // Totals share the last page when there's room for them.
            let totalsFit = chunk.count + schedule.cableTotals.count + 4 <= rowsPerTablePage
            pages.append(.cables(chunk, includeTotals: isLast && totalsFit))
            if isLast && !totalsFit { pages.append(.cables([], includeTotals: true)) }
        }
        return pages
    }

    /// Splits rows into page-sized slices; an empty table still gets one page.
    private static func chunks<T>(_ rows: [T]) -> [ArraySlice<T>] {
        guard !rows.isEmpty else { return [rows[...]] }
        return stride(from: 0, to: rows.count, by: rowsPerTablePage).map {
            rows[$0..<min($0 + rowsPerTablePage, rows.count)]
        }
    }

    @MainActor
    static func makePDF(project: ProjectModel, options: SiteReportOptions, underlay: BlueprintUnderlay?) -> Data {
        let schedule = InstallationSchedule(project: project)
        let pages = pages(for: schedule)
        let data = NSMutableData()
        var mediaBox = CGRect(origin: .zero, size: pageSize)
        let info: [CFString: Any] = [kCGPDFContextTitle: "\(options.title) – Site Report", kCGPDFContextCreator: "Camera Planner"]
        guard let consumer = CGDataConsumer(data: data as CFMutableData),
              let context = CGContext(consumer: consumer, mediaBox: &mediaBox, info as CFDictionary) else { return Data() }

        for (index, page) in pages.enumerated() {
            let view = ReportPageView(
                page: page, pageNumber: index + 1, pageCount: pages.count,
                options: options, project: project, schedule: schedule, underlay: underlay
            )
            .frame(width: pageSize.width, height: pageSize.height)
            .environment(\.colorScheme, .light)

            let renderer = ImageRenderer(content: view)
            renderer.render { _, draw in
                context.beginPDFPage(nil)
                draw(context)
                context.endPDFPage()
            }
        }
        context.closePDF()
        return data as Data
    }
}

// MARK: - Page

private struct ReportPageView: View {
    let page: SiteReport.Page
    let pageNumber: Int
    let pageCount: Int
    let options: SiteReportOptions
    let project: ProjectModel
    let schedule: InstallationSchedule
    let underlay: BlueprintUnderlay?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            footer
        }
        .padding(SiteReport.margin)
        .background(Color.white)
        .foregroundStyle(Color.black)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(page.sectionTitle)
                    .font(.system(size: 16, weight: .bold))
                    .foregroundStyle(SiteReport.navy)
                Spacer()
                Text(options.title)
                    .font(.system(size: 10, weight: .semibold))
            }
            Rectangle().fill(SiteReport.navy).frame(height: 1.5)
        }
    }

    private var footer: some View {
        HStack {
            Text("\(options.title) · Generated \(options.generatedAt.formatted(date: .abbreviated, time: .shortened))"
                 + (options.preparedBy.isEmpty ? "" : " · Prepared by \(options.preparedBy)"))
            Spacer()
            Text("Page \(pageNumber) of \(pageCount)")
        }
        .font(.system(size: 7.5))
        .foregroundStyle(Color.gray)
    }

    @ViewBuilder
    private var content: some View {
        switch page {
        case .layout:
            LayoutPageContent(project: project, schedule: schedule, options: options, underlay: underlay)

        case .recorders(let rows):
            ReportTable(
                columns: [
                    .init("Recorder", 120), .init("Type", 34), .init("Model", 90), .init("IP Address", 80),
                    .init("Serial Number", 100), .init("Storage", 48, .trailing), .init("Used", 36, .trailing),
                    .init("Available", 48, .trailing), .init("Cable", 100, .trailing),
                ],
                rows: rows.map { row in
                    [row.name, row.type.rawValue, dash(row.model), dash(row.ipAddress), dash(row.serialNumber),
                     "\(row.storageTB.formatted()) TB", "\(row.channelsUsed)/\(row.channelsTotal)",
                     row.isOverCapacity ? "OVER by \(row.channelsUsed - row.channelsTotal)" : "\(row.channelsAvailable)",
                     LengthFormatting.length(row.cableMeters)]
                },
                emphasizedRows: Set(rows.enumerated().filter { $0.element.isOverCapacity }.map(\.offset)),
                emptyMessage: "No recorders placed."
            )

        case .cameras(let rows):
            VStack(alignment: .leading, spacing: 6) {
                ReportTable(
                    columns: [
                        .init("Recorder", 70), .init("Ch #", 26, .trailing), .init("Camera", 84), .init("Coverage Area", 88),
                        .init("IP Address", 72), .init("Serial Number", 78), .init("Lens / Resolution", 104),
                        .init("Mount", 38, .trailing), .init("HFOV", 36, .trailing), .init("Max ID Distance", 64, .trailing),
                    ],
                    rows: rows.map { row in
                        [dash(row.recorderName ?? ""), row.channel.map(String.init) ?? "—", row.name, dash(row.coverageArea),
                         dash(row.ipAddress), dash(row.serialNumber), "\(row.lensDescription) · \(row.resolution)",
                         LengthFormatting.length(row.mountHeightMeters),
                         "\(row.horizontalFOVDegrees.formatted(.number.precision(.fractionLength(0))))°",
                         LengthFormatting.length(row.maxIdentificationMeters)]
                    },
                    emptyMessage: "No cameras placed."
                )
                Text("Max ID distance: farthest range with ≥ 250 px/m (IEC EN 62676-4 identification) for the lens and sensor.")
                    .font(.system(size: 7))
                    .foregroundStyle(Color.gray)
            }

        case .devices(let rows):
            ReportTable(
                columns: [
                    // Fits the 720 pt content width, like the camera table (each column adds 6 pt padding).
                    .init("Type", 84), .init("Device", 84), .init("Location", 84), .init("IP Address", 70),
                    .init("MAC Address", 84), .init("Serial Number", 70), .init("Jack", 36),
                    .init("Wired To", 64), .init("Cable", 50, .trailing),
                ],
                rows: rows.map { row in
                    [row.type, row.name, dash([row.location, row.floor].filter { !$0.isEmpty }.joined(separator: " · ")),
                     dash(row.ipAddress), dash(row.macAddress), dash(row.serialNumber), dash(row.jack),
                     dash(row.recorderName ?? ""),
                     row.cableMeters.map { LengthFormatting.length($0, fractionDigits: 0) } ?? "—"]
                },
                emptyMessage: "No office devices placed."
            )

        case .cables(let rows, let includeTotals):
            VStack(alignment: .leading, spacing: 14) {
                if !rows.isEmpty || !includeTotals {
                    ReportTable(
                        columns: [
                            .init("#", 24, .trailing), .init("From", 130), .init("To", 130), .init("Type", 70),
                            .init("Routed", 70, .trailing), .init("Slack", 44, .trailing),
                            .init("Total (m)", 70, .trailing), .init("Total (ft)", 70, .trailing),
                        ],
                        rows: rows.map { row in
                            [String(row.number), row.from, row.to, row.type.rawValue,
                             LengthFormatting.length(row.routedMeters),
                             "\(row.slackPercent.formatted())%",
                             row.totalMeters.formatted(.number.precision(.fractionLength(1))),
                             (row.totalMeters * CableRun.metersToFeet).formatted(.number.precision(.fractionLength(0)))]
                        },
                        emptyMessage: "No cable runs routed."
                    )
                }
                if includeTotals {
                    Text("Totals by Cable Type")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(SiteReport.navy)
                    ReportTable(
                        columns: [
                            .init("Cable Type", 120), .init("Runs", 50, .trailing), .init("Total (m)", 90, .trailing),
                            .init("Total (ft)", 90, .trailing), .init("1000 ft Boxes", 90, .trailing),
                        ],
                        rows: schedule.cableTotals.map { total in
                            [total.type.rawValue, String(total.runCount),
                             total.totalMeters.formatted(.number.precision(.fractionLength(1))),
                             total.totalFeet.formatted(.number.precision(.fractionLength(0))), String(total.boxes)]
                        } + (schedule.cableTotals.count > 1 ? [[
                            "All types", String(schedule.cables.count),
                            schedule.totalCableMeters.formatted(.number.precision(.fractionLength(1))),
                            (schedule.totalCableMeters * CableRun.metersToFeet).formatted(.number.precision(.fractionLength(0))), "",
                        ]] : []),
                        emptyMessage: "No cable runs routed."
                    )
                    Text("Lengths include each run's service-loop slack and vertical rise.")
                        .font(.system(size: 7))
                        .foregroundStyle(Color.gray)
                }
            }
        }
    }

    private func dash(_ value: String) -> String { value.isEmpty ? "—" : value }
}

// MARK: - Layout page

private struct LayoutPageContent: View {
    let project: ProjectModel
    let schedule: InstallationSchedule
    let options: SiteReportOptions
    let underlay: BlueprintUnderlay?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 24) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(options.title).font(.system(size: 13, weight: .bold))
                    if !options.siteAddress.isEmpty { Text(options.siteAddress).font(.system(size: 9)) }
                    if !options.notes.isEmpty {
                        Text(options.notes).font(.system(size: 8)).foregroundStyle(Color.gray).lineLimit(3)
                    }
                }
                Spacer()
                summary("Cameras", "\(schedule.cameras.count)")
                summary("Recorders", "\(schedule.recorders.count)")
                if !schedule.devices.isEmpty {
                    summary("Devices", "\(schedule.devices.count)")
                }
                summary("Cable", "\((schedule.totalCableMeters * CableRun.metersToFeet).formatted(.number.precision(.fractionLength(0)))) ft")
                summary("Basis", project.canvasMode == .map ? "Satellite" : "Floor plan")
            }

            SiteLayoutDrawing(project: project, underlay: underlay, includeCoverage: options.includeCoverage)
                .overlay(Rectangle().stroke(Color.gray.opacity(0.5), lineWidth: 0.5))

            HStack(spacing: 14) {
                if options.includeCoverage {
                    ForEach(DORILevel.allCases.reversed(), id: \.self) { level in
                        legendItem(level.rawValue) { RoundedRectangle(cornerRadius: 1).fill(level.color.opacity(0.5)) }
                    }
                }
                Spacer()
                ForEach(CableType.allCases, id: \.self) { type in
                    legendItem(type.rawValue) {
                        Path { $0.move(to: CGPoint(x: 0, y: 4)); $0.addLine(to: CGPoint(x: 16, y: 4)) }
                            .stroke(type.color, style: StrokeStyle(lineWidth: 2, dash: type.dashPattern))
                    }
                }
            }
            .font(.system(size: 7.5))
        }
    }

    private func summary(_ title: String, _ value: String) -> some View {
        VStack(alignment: .trailing, spacing: 1) {
            Text(title.uppercased()).font(.system(size: 6.5, weight: .semibold)).foregroundStyle(Color.gray)
            Text(value).font(.system(size: 12, weight: .bold)).foregroundStyle(SiteReport.navy)
        }
    }

    private func legendItem(_ title: String, @ViewBuilder swatch: () -> some View) -> some View {
        HStack(spacing: 4) {
            swatch().frame(width: 16, height: 8)
            Text(title)
        }
    }
}

/// The plan drawn to fit a rectangle: underlay image, walls, coverage, cables, and labeled
/// cameras and recorders — rendered by the same overlay the canvas uses.
struct SiteLayoutDrawing: View {
    let project: ProjectModel
    let underlay: BlueprintUnderlay?
    let includeCoverage: Bool

    var body: some View {
        GeometryReader { geometry in
            let bounds = BlueprintGeometry.planBounds(of: project, including: underlay?.planRect, margin: 2)
            let scale = min(geometry.size.width / bounds.width, geometry.size.height / bounds.height)
            let origin = CGPoint(
                x: (geometry.size.width - bounds.width * scale) / 2 - bounds.minX * scale,
                y: (geometry.size.height - bounds.height * scale) / 2 - bounds.minY * scale
            )
            let projection = CanvasProjection(
                toView: { CGPoint(x: origin.x + $0.x * scale, y: origin.y + $0.y * scale) },
                toMeters: { CGPoint(x: ($0.x - origin.x) / scale, y: ($0.y - origin.y) / scale) }
            )

            ZStack(alignment: .topLeading) {
                Color(white: 0.97)
                if let underlay {
                    Image(platformImage: underlay.image)
                        .resizable()
                        .interpolation(.high)
                        .frame(width: underlay.planRect.width * scale, height: underlay.planRect.height * scale)
                        .position(projection.toView(CGPoint(x: underlay.planRect.midX, y: underlay.planRect.midY)) ?? .zero)
                }
                PlanOverlayView(store: renderStore, projection: projection, acceptsCanvasClicks: false)
            }
            .overlay(alignment: .bottomLeading) {
                ScaleBar(pointsPerMeter: scale).padding(8)
            }
            .clipped()
        }
    }

    /// A throwaway store so the overlay renders without the live selection or tool state.
    private var renderStore: ProjectStore {
        let store = ProjectStore(project: project)
        store.showCoverage = includeCoverage
        return store
    }
}

/// A metric/imperial scale bar with a round length near 100 points.
private struct ScaleBar: View {
    let pointsPerMeter: CGFloat

    var body: some View {
        // A round number in the display unit, e.g. 50 ft (15.2 m) or 20 m (66 ft).
        let feet = LengthFormatting.system == .feet
        let displayLength = Self.niceLength(near: LengthFormatting.toDisplay(100 / pointsPerMeter))
        let meters = LengthFormatting.fromDisplay(displayLength)
        let width = CGFloat(meters) * pointsPerMeter
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 0) {
                Rectangle().fill(Color.black).frame(width: width / 2, height: 4)
                Rectangle().fill(Color.white).frame(width: width / 2, height: 4)
            }
            .overlay(Rectangle().stroke(Color.black, lineWidth: 0.5))
            Text(feet
                 ? "\(displayLength.formatted()) ft (\(meters.formatted(.number.precision(.fractionLength(1)))) m)"
                 : "\(meters.formatted()) m (\((meters * CableRun.metersToFeet).formatted(.number.precision(.fractionLength(0)))) ft)")
                .font(.system(size: 7, weight: .semibold))
        }
        .padding(4)
        .background(Color.white.opacity(0.85))
    }

    /// 1, 2 or 5 × 10ⁿ meters closest to `target`.
    static func niceLength(near target: Double) -> Double {
        guard target > 0, target.isFinite else { return 1 }
        let exponent = floor(log10(target))
        let base = pow(10, exponent)
        return [1.0, 2, 5, 10].map { $0 * base }.min { abs($0 - target) < abs($1 - target) } ?? base
    }
}

// MARK: - Table

struct ReportColumn {
    var title: String
    var width: CGFloat
    var alignment: Alignment

    init(_ title: String, _ width: CGFloat, _ alignment: Alignment = .leading) {
        self.title = title
        self.width = width
        self.alignment = alignment
    }
}

struct ReportTable: View {
    let columns: [ReportColumn]
    let rows: [[String]]
    var emphasizedRows: Set<Int> = []
    var emptyMessage = "No data."

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            row(columns.map(\.title))
                .font(.system(size: 7.5, weight: .semibold))
                .foregroundStyle(Color.white)
                .background(SiteReport.navy)
            if rows.isEmpty {
                Text(emptyMessage)
                    .font(.system(size: 8))
                    .foregroundStyle(Color.gray)
                    .padding(6)
            }
            ForEach(rows.indices, id: \.self) { index in
                row(rows[index])
                    .font(.system(size: 8))
                    .foregroundStyle(emphasizedRows.contains(index) ? Color.red : Color.black)
                    .background(index.isMultiple(of: 2) ? Color.clear : Color(white: 0.94))
            }
        }
        .overlay(Rectangle().stroke(Color.gray.opacity(0.4), lineWidth: 0.5))
        .fixedSize()
    }

    private func row(_ values: [String]) -> some View {
        HStack(spacing: 0) {
            ForEach(columns.indices, id: \.self) { index in
                Text(index < values.count ? values[index] : "")
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(width: columns[index].width, alignment: columns[index].alignment)
                    .padding(.horizontal, 3)
            }
        }
        .padding(.vertical, 3.5)
    }
}
