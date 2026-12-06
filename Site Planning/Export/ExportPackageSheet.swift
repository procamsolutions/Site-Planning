import SwiftUI
import AppKit
import UniformTypeIdentifiers

/// File > Export Installation Package…: PDF site report and CSV camera schedule.
struct ExportPackageSheet: View {
    var store: ProjectStore

    @Environment(\.dismiss) private var dismiss
    @State private var options: SiteReportOptions
    @State private var isExporting = false
    @State private var lastExportURL: URL?
    @State private var errorMessage: String?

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
                    LabeledContent("Site layout", value: store.project.canvasMode == .map ? "Satellite basemap" : "Floor plan")
                    LabeledContent("Recorder schedule", value: "\(schedule.recorders.count) recorders")
                    LabeledContent("Camera & network schedule", value: "\(schedule.cameras.count) cameras")
                    LabeledContent("Cable bill of materials") {
                        Text("\(schedule.cables.count) runs · \(LengthFormatting.metersAndFeet(schedule.totalCableMeters))")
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
                    Button("Show in Finder") { NSWorkspace.shared.activateFileViewerSelecting([lastExportURL]) }
                        .buttonStyle(.link)
                }
                .padding(.horizontal, 20)
            }

            HStack {
                if isExporting { ProgressView().controlSize(.small) }
                Spacer()
                Button("Done") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button("Export CSV…") { exportCSV(schedule) }
                    .help("Camera / IP / serial schedule for Numbers or Excel")
                Button("Export PDF…") { Task { await exportPDF() } }
                    .keyboardShortcut(.defaultAction)
            }
            .disabled(isExporting)
            .padding(20)
        }
        // Tall enough to show both the report fields and the Contents summary without scrolling.
        .frame(width: 540, height: 640)
    }

    // MARK: Exports

    private func exportCSV(_ schedule: InstallationSchedule) {
        guard let url = chooseDestination(type: .commaSeparatedText, name: "\(options.title) Camera Schedule.csv") else { return }
        write(Data(schedule.cameraCSV().utf8), to: url)
    }

    private func exportPDF() async {
        guard let url = chooseDestination(type: .pdf, name: "\(options.title) Site Report.pdf") else { return }
        isExporting = true
        defer { isExporting = false }

        var reportOptions = options
        reportOptions.generatedAt = .now
        let data = SiteReport.makePDF(project: store.project, options: reportOptions, underlay: await layoutUnderlay())
        write(data, to: url)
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
        case .map:
            guard let origin = store.project.mapOrigin else { return nil }
            let bounds = BlueprintGeometry.planBounds(of: store.project, margin: 4)
            // Without network the report still exports, just without imagery.
            return try? await MapUnderlayLoader.satelliteUnderlay(origin: origin, planRect: bounds, longestSidePoints: 3000)
        }
    }

    private func chooseDestination(type: UTType, name: String) -> URL? {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [type]
        panel.canCreateDirectories = true
        panel.nameFieldStringValue = name.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
        return panel.runModal() == .OK ? panel.url : nil
    }

    private func write(_ data: Data, to url: URL) {
        do {
            try data.write(to: url, options: .atomic)
            lastExportURL = url
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}

#Preview("Export Sheet") {
    ExportPackageSheet(store: .preview)
}
