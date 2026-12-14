import SwiftUI
import PDFKit
import UniformTypeIdentifiers

/// CSV and PDF export/import of a recorder's switch and patch-panel port documentation.
///
/// CSV has one row per port: `Device Type, Device Name, Model, PoE, Port, Connected To, Camera`.
/// The PDF is a printable port map; it also carries the same CSV in its metadata, so PDFs this
/// app exported can be imported back. Other PDFs can't be read reliably — import their CSV.
enum PortMapDocument {
    static let csvHeader = ["Device Type", "Device Name", "Model", "PoE", "Port", "Connected To", "Camera", "Patch Panel", "Patch Port", "IP Address", "MAC Address", "Location", "Office Device"]
    /// Prefix of the PDF Subject that carries the port data for re-import.
    private static let pdfDataPrefix = "SitePlanningPortMap:v1:"

    enum ImportError: LocalizedError {
        case unreadable
        case missingColumns
        case noDevices
        case foreignPDF

        var errorDescription: String? {
            switch self {
            case .unreadable: "The file couldn’t be read."
            case .missingColumns: "The CSV needs at least Device Type, Device Name and Port columns."
            case .noDevices: "No switches or patch panels were found in the file."
            case .foreignPDF: "This PDF wasn’t exported by Site Planning, so its port map can’t be read. Import the CSV instead."
            }
        }
    }

    // MARK: CSV

    static func csv(for devices: [RackDevice], cameras: [CameraNode], officeDevices: [OfficeDevice] = []) -> String {
        var lines = [csvHeader]
        for device in devices {
            for (index, port) in device.ports.enumerated() {
                let camera = port.cameraID.flatMap { id in cameras.first { $0.id == id } }
                let officeDevice = port.deviceID.flatMap { id in officeDevices.first { $0.id == id } }
                let panel = port.patchPanelID.flatMap { id in devices.first { $0.id == id } }
                lines.append([
                    device.kind.rawValue, device.name, device.model,
                    device.kind == .networkSwitch ? (device.isPoE ? "Yes" : "No") : "",
                    String(index + 1), port.connection, camera?.name ?? "",
                    panel?.name ?? "", panel == nil ? "" : port.patchPanelPort.map(String.init) ?? "",
                    port.deviceAddress, port.macAddress, port.location, officeDevice?.name ?? "",
                ])
            }
        }
        // UTF-8 BOM and CRLF, like the camera schedule, so Excel and Numbers open it cleanly.
        return "\u{FEFF}" + lines.map { $0.map(InstallationSchedule.csvField).joined(separator: ",") }.joined(separator: "\r\n") + "\r\n"
    }

    /// Reads devices from port-map CSV. Cameras and office devices are linked by name; unknown
    /// names stay as text.
    static func devices(fromCSV text: String, cameras: [CameraNode], officeDevices: [OfficeDevice] = []) throws -> [RackDevice] {
        let rows = parseCSV(text).filter { !$0.allSatisfy(\.isEmpty) }
        guard let header = rows.first?.map({ $0.trimmingCharacters(in: .whitespaces).lowercased() }) else { throw ImportError.noDevices }
        func column(_ name: String) -> Int? { header.firstIndex(of: name.lowercased()) }
        guard let typeColumn = column("Device Type"), let nameColumn = column("Device Name"), let portColumn = column("Port") else {
            throw ImportError.missingColumns
        }
        let modelColumn = column("Model"), poeColumn = column("PoE")
        let connectionColumn = column("Connected To"), cameraColumn = column("Camera"), officeDeviceColumn = column("Office Device")
        let patchPanelColumn = column("Patch Panel"), patchPortColumn = column("Patch Port")
        let addressColumn = column("IP Address"), macColumn = column("MAC Address"), locationColumn = column("Location")

        var devices: [RackDevice] = []
        // Patch links name their panel, which may come later in the file; resolved at the end.
        var patches: [(device: Int, port: Int, panel: String, panelPort: Int)] = []
        for row in rows.dropFirst() {
            func value(_ index: Int?) -> String {
                guard let index, row.indices.contains(index) else { return "" }
                return row[index].trimmingCharacters(in: .whitespaces)
            }
            let kind: RackDeviceKind = value(typeColumn).lowercased().contains("patch") ? .patchPanel : .networkSwitch
            let name = value(nameColumn).isEmpty ? kind.rawValue : value(nameColumn)
            guard let portNumber = Int(value(portColumn)), portNumber >= 1, portNumber <= RackDevice.portCountRange.upperBound else { continue }

            let index: Int
            if let existing = devices.firstIndex(where: { $0.kind == kind && $0.name == name }) {
                index = existing
            } else {
                var device = RackDevice(kind: kind, name: name, portCount: 1)
                device.ports = []
                device.model = value(modelColumn)
                if kind == .networkSwitch { device.isPoE = ["yes", "true", "1", "y"].contains(value(poeColumn).lowercased()) }
                devices.append(device)
                index = devices.count - 1
            }
            if devices[index].ports.count < portNumber {
                devices[index].ports += Array(repeating: RackPort(), count: portNumber - devices[index].ports.count)
            }
            let cameraName = value(cameraColumn), officeDeviceName = value(officeDeviceColumn)
            let cameraID = cameraName.isEmpty ? nil : cameras.first { $0.name == cameraName }?.id
            devices[index].ports[portNumber - 1] = RackPort(
                connection: value(connectionColumn),
                cameraID: cameraID,
                // A port links to one device; a camera link wins.
                deviceID: cameraID != nil || officeDeviceName.isEmpty ? nil : officeDevices.first { $0.name == officeDeviceName }?.id,
                deviceAddress: value(addressColumn),
                macAddress: value(macColumn),
                location: value(locationColumn)
            )
            if kind == .networkSwitch, !value(patchPanelColumn).isEmpty, let panelPort = Int(value(patchPortColumn)), panelPort >= 1 {
                patches.append((index, portNumber - 1, value(patchPanelColumn), panelPort))
            }
        }
        for patch in patches {
            guard let panel = devices.first(where: { $0.kind == .patchPanel && $0.name == patch.panel }) else { continue }
            devices[patch.device].ports[patch.port].patchPanelID = panel.id
            devices[patch.device].ports[patch.port].patchPanelPort = patch.panelPort
        }
        guard !devices.isEmpty else { throw ImportError.noDevices }
        return devices
    }

    /// RFC 4180 parsing: quoted fields with doubled quotes, commas and line breaks; CRLF or LF.
    static func parseCSV(_ text: String) -> [[String]] {
        var rows: [[String]] = [], row: [String] = [], field = ""
        var inQuotes = false
        var characters = text.hasPrefix("\u{FEFF}") ? Substring(text.dropFirst()) : Substring(text)
        while let character = characters.popFirst() {
            if inQuotes {
                if character == "\"" {
                    if characters.first == "\"" { field.append("\""); characters.removeFirst() } else { inQuotes = false }
                } else {
                    field.append(character)
                }
            } else {
                switch character {
                case "\"": inQuotes = true
                case ",": row.append(field); field = ""
                case "\r\n", "\n", "\r": row.append(field); rows.append(row); row = []; field = ""
                default: field.append(character)
                }
            }
        }
        if !field.isEmpty || !row.isEmpty { row.append(field); rows.append(row) }
        return rows
    }

    // MARK: Import

    /// Devices from a port-map CSV, or a PDF exported by this app.
    static func devices(fromFileAt url: URL, cameras: [CameraNode], officeDevices: [OfficeDevice] = []) throws -> [RackDevice] {
        let didAccess = url.startAccessingSecurityScopedResource()
        defer { if didAccess { url.stopAccessingSecurityScopedResource() } }
        if UTType(filenameExtension: url.pathExtension)?.conforms(to: .pdf) == true {
            guard let document = PDFDocument(url: url) else { throw ImportError.unreadable }
            guard let subject = document.documentAttributes?[PDFDocumentAttribute.subjectAttribute] as? String,
                  subject.hasPrefix(pdfDataPrefix),
                  let data = Data(base64Encoded: String(subject.dropFirst(pdfDataPrefix.count))),
                  let csv = String(data: data, encoding: .utf8) else { throw ImportError.foreignPDF }
            return try devices(fromCSV: csv, cameras: cameras, officeDevices: officeDevices)
        }
        guard let data = try? Data(contentsOf: url) else { throw ImportError.unreadable }
        guard let text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1) else { throw ImportError.unreadable }
        return try devices(fromCSV: text, cameras: cameras, officeDevices: officeDevices)
    }

    /// Imported devices replace existing ones with the same type and name; the rest are added.
    static func merge(_ imported: [RackDevice], into existing: [RackDevice]) -> [RackDevice] {
        var result = existing
        var renamedIDs: [UUID: UUID] = [:]
        for var device in imported {
            if let index = result.firstIndex(where: { $0.kind == device.kind && $0.name == device.name }) {
                renamedIDs[device.id] = result[index].id
                device.id = result[index].id
                result[index] = device
            } else {
                result.append(device)
            }
        }
        // Keep imported patch links pointing at the panels they now replace.
        for deviceIndex in result.indices {
            for portIndex in result[deviceIndex].ports.indices {
                if let id = result[deviceIndex].ports[portIndex].patchPanelID, let renamed = renamedIDs[id] {
                    result[deviceIndex].ports[portIndex].patchPanelID = renamed
                }
            }
        }
        return result
    }

    // MARK: PDF

    /// A printable port map (US Letter), one table per device, paginated.
    @MainActor
    static func pdf(for devices: [RackDevice], recorderName: String, projectName: String, cameras: [CameraNode], officeDevices: [OfficeDevice] = []) -> Data {
        let pageSize = CGSize(width: 612, height: 792)
        var lines: [PortMapLine] = []
        for device in devices {
            lines.append(.device(device))
            for (index, port) in device.ports.enumerated() {
                let number = index + 1
                if device.kind == .networkSwitch {
                    lines.append(.port(device.kind, cells: ["\(number)", devices.patchLabel(for: port) ?? "—", port.connection]))
                } else {
                    let linkedName = port.cameraID.flatMap { id in cameras.first { $0.id == id } }?.name
                        ?? port.deviceID.flatMap { id in officeDevices.first { $0.id == id } }?.name
                    let feed = devices.switchPort(patchedTo: device.id, port: number)
                    lines.append(.port(device.kind, cells: [
                        "\(number)", port.connection.isEmpty ? (linkedName ?? "—") : port.connection,
                        feed.map { "\($0.device.name) · \($0.port)" } ?? "",
                        port.deviceAddress, port.macAddress, port.location,
                    ]))
                }
            }
            lines.append(.spacer)
        }
        let linesPerPage = 34
        let pages = stride(from: 0, to: max(lines.count, 1), by: linesPerPage).map { Array(lines[$0..<min($0 + linesPerPage, lines.count)]) }

        let data = NSMutableData()
        var mediaBox = CGRect(origin: .zero, size: pageSize)
        let csvData = Data(csv(for: devices, cameras: cameras, officeDevices: officeDevices).utf8)
        let info: [CFString: Any] = [
            kCGPDFContextTitle: "\(recorderName) – Network Port Map",
            kCGPDFContextCreator: "Site Planning",
            kCGPDFContextSubject: pdfDataPrefix + csvData.base64EncodedString(),
        ]
        guard let consumer = CGDataConsumer(data: data as CFMutableData),
              let context = CGContext(consumer: consumer, mediaBox: &mediaBox, info as CFDictionary) else { return Data() }
        for (index, pageLines) in pages.enumerated() {
            let page = PortMapPage(
                title: "\(recorderName) – Network Port Map", subtitle: projectName,
                lines: pageLines, pageNumber: index + 1, pageCount: pages.count
            )
            .frame(width: pageSize.width, height: pageSize.height)
            let renderer = ImageRenderer(content: page)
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

private enum PortMapLine {
    case device(RackDevice)
    case port(RackDeviceKind, cells: [String])
    case spacer
}

private struct PortMapPage: View {
    let title: String
    let subtitle: String
    let lines: [PortMapLine]
    let pageNumber: Int
    let pageCount: Int

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title).font(.system(size: 16, weight: .bold))
            Text(subtitle).font(.system(size: 10)).foregroundStyle(.secondary)
                .padding(.bottom, 12)
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                switch line {
                case .device(let device):
                    HStack {
                        Text(device.name).font(.system(size: 12, weight: .semibold))
                        Text([
                            device.kind.rawValue, device.model,
                            "\(device.portCount) ports",
                            device.kind == .networkSwitch && device.isPoE ? "PoE" : "",
                        ].filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                    }
                    .frame(height: 20, alignment: .bottom)
                    HStack(spacing: 0) {
                        ForEach(Array(PortMapPage.columns(for: device.kind).enumerated()), id: \.offset) { _, column in
                            cell(column.title, width: column.width, bold: true)
                        }
                    }
                    .background(Color(white: 0.9))
                case .port(let kind, let cells):
                    HStack(spacing: 0) {
                        ForEach(Array(zip(PortMapPage.columns(for: kind), cells).enumerated()), id: \.offset) { _, pair in
                            cell(pair.1, width: pair.0.width)
                        }
                    }
                    .overlay(alignment: .bottom) { Rectangle().fill(Color(white: 0.85)).frame(height: 0.5) }
                case .spacer:
                    Color.clear.frame(height: 10)
                }
            }
            Spacer(minLength: 0)
            Text("Page \(pageNumber) of \(pageCount)")
                .font(.system(size: 9))
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .trailing)
        }
        .foregroundStyle(.black)
        .padding(48)
        .background(.white)
    }

    /// Table columns (title, width) for a device's ports; each kind's widths total 516 pt.
    static func columns(for kind: RackDeviceKind) -> [(title: String, width: CGFloat)] {
        switch kind {
        case .networkSwitch:
            [("Port", 36), ("Patch Panel Port", 170), ("Note", 310)]
        case .patchPanel:
            [("Port", 30), ("Device", 130), ("Switch Port", 80), ("IP Address", 80), ("MAC Address", 98), ("Location", 98)]
        }
    }

    private func cell(_ text: String, width: CGFloat, bold: Bool = false) -> some View {
        Text(text)
            .font(.system(size: 10, weight: bold ? .semibold : .regular))
            .lineLimit(1)
            .padding(.horizontal, 4)
            .frame(width: width, height: 16, alignment: .leading)
    }
}
