import SwiftUI
#if os(macOS)
import AppKit
#endif
import UniformTypeIdentifiers

/// File > Export Installation Package…: PDF site report and CSV camera and device schedules.
struct ExportPackageSheet: View {
    var store: ProjectStore

    @Environment(\.dismiss) private var dismiss
    @State private var options: SiteReportOptions
    @State private var isExporting = false
    @State private var lastExportURL: URL?
    @State private var errorMessage: String?
    /// The CSV or PDF waiting for the save dialog.
    @State private var pendingFile: ExportedFile?

    init(store: ProjectStore) {
        self.store = store
        _options = State(initialValue: SiteReportOptions(title: store.project.name))
    }

    var body: some View {
        let schedule = InstallationSchedule(project: store.project)

        VStack(alignment: .leading, spacing: 0) {
            Text("Export Installation Package")
                .font(.title2.weight(.semibold))
                .padding([.horizontal, .top], 20)

            Form {
                Section("Site Report") {
                    TextField("Project Title", text: $options.title)
                    TextField("Site Address", text: $options.siteAddress)
                    TextField("Prepared By", text: $options.preparedBy)
                    TextField("Notes", text: $options.notes, axis: .vertical)
                        .lineLimit(2...4)
                    Toggle("Include coverage cones on the layout", isOn: $options.includeCoverage)
                }

                Section("Contents") {
                    LabeledContent("Site layout", value: store.project.canvasMode == .map ? "Satellite basemap" : store.project.canvasMode.displayName)
                    LabeledContent("Recorder schedule", value: "\(schedule.recorders.count) recorders")
                    LabeledContent("Camera & network schedule", value: "\(schedule.cameras.count) cameras")
                    LabeledContent("Office device schedule", value: "\(schedule.devices.count) devices")
                    LabeledContent("Cable bill of materials") {
                        Text("\(schedule.cables.count) runs · \(LengthFormatting.length(schedule.totalCableMeters))")
                    }
                }
            }
            .formStyle(.grouped)

            if let errorMessage {
                Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.red)
                    .padding(.horizontal, 20)
            } else if let lastExportURL {
                HStack {
                    Label("Saved \(lastExportURL.lastPathComponent)", systemImage: "checkmark.circle.fill")
                        .foregroundStyle(.green)
                    #if os(macOS)
                    Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([lastExportURL]) }
                        .buttonStyle(.link)
                    #endif
                }
                .padding(.horizontal, 20)
            }

            HStack {
                if isExporting { ProgressView().controlSize(.small) }
                Spacer()
                Button("Done") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Menu("Export CSV…") {
                    Button("Camera Schedule…") { exportCSV(schedule) }
                    Button("Office Device Schedule…") { exportDeviceCSV(schedule) }
                        .disabled(schedule.devices.isEmpty)
                    Divider()
                    Button("Room Schedule…") { exportArchitecture("Room Schedule", ArchitectureExports.roomScheduleCSV(store.project, unit: displayUnit)) }
                        .disabled(store.project.walls.isEmpty)
                    Button("Door and Window Schedule…") { exportArchitecture("Door and Window Schedule", ArchitectureExports.openingScheduleCSV(store.project, unit: displayUnit)) }
                        .disabled(store.project.doors.isEmpty && store.project.windows.isEmpty)
                    Button("Measurement Report…") { exportArchitecture("Measurement Report", ArchitectureExports.measurementReportCSV(store.project, unit: displayUnit)) }
                        .disabled(store.project.measurements.isEmpty)
                }
                .fixedSize()
                .help("Camera or office device IP / serial schedule for Numbers or Excel")
                Button("Export PDF…") { Task { await exportPDF() } }
                    .keyboardShortcut(.defaultAction)
            }
            .disabled(isExporting)
            .padding(20)
        }
        // Tall enough to show both the report fields and the Contents summary without scrolling.
        .frame(width: 540, height: 640)
        .fileExporter(file: $pendingFile) { result in
            switch result {
            case .success(let url):
                lastExportURL = url
                errorMessage = nil
            case .failure(let error):
                if (error as? CocoaError)?.code != .userCancelled { errorMessage = error.localizedDescription }
            }
        }
    }

    // MARK: Exports

    private func exportCSV(_ schedule: InstallationSchedule) {
        pendingFile = ExportedFile(data: Data(schedule.cameraCSV().utf8), contentType: .commaSeparatedText,
                                   filename: "\(options.title) Camera Schedule.csv")
    }

    private var displayUnit: MeasurementParser.Unit { LengthFormatting.system == .feet ? .feet : .meters }

    private func exportArchitecture(_ name: String, _ csv: String) {
        pendingFile = ExportedFile(data: Data(csv.utf8), contentType: .commaSeparatedText, filename: "\(options.title) \(name).csv")
    }

    private func exportDeviceCSV(_ schedule: InstallationSchedule) {
        pendingFile = ExportedFile(data: Data(schedule.deviceCSV().utf8), contentType: .commaSeparatedText,
                                   filename: "\(options.title) Office Device Schedule.csv")
    }

    private func exportPDF() async {
        isExporting = true
        defer { isExporting = false }

        var reportOptions = options
        reportOptions.generatedAt = .now
        let data = SiteReport.makePDF(project: store.project, options: reportOptions, underlay: await layoutUnderlay())
        pendingFile = ExportedFile(data: data, contentType: .pdf, filename: "\(options.title) Site Report.pdf")
    }

    /// The floor plan, or a fresh satellite snapshot of the site in map mode.
    private func layoutUnderlay() async -> BlueprintUnderlay? {
        switch store.project.canvasMode {
        case .floorPlan:
            guard let image = store.floorPlanImage, store.project.pixelsPerMeter > 0 else { return nil }
            let ppm = CGFloat(store.project.pixelsPerMeter)
            return BlueprintUnderlay(
                image: image,
                planRect: CGRect(x: 0, y: 0, width: store.floorPlanPixelSize.width / ppm, height: store.floorPlanPixelSize.height / ppm)
            )
        case .blank:
            return nil
        case .map:
            guard let origin = store.project.mapOrigin else { return nil }
            let bounds = BlueprintGeometry.planBounds(of: store.project, margin: 4)
            // Without network the report still exports, just without imagery.
            return try? await MapUnderlayLoader.satelliteUnderlay(origin: origin, planRect: bounds, longestSidePoints: 3000)
        }
    }
}

#Preview("Export Sheet") {
    ExportPackageSheet(store: .preview)
}
