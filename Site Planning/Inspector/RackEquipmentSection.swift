import SwiftUI
import AppKit
import UniformTypeIdentifiers

/// Network switches and patch panels in a recorder's rack, with what's connected to each port.
struct RackEquipmentSection: View {
    @Binding var recorder: RecorderNode
    var store: ProjectStore

    /// Result of the last import or export, shown under the buttons.
    @State private var message: (text: String, isError: Bool)?

    var body: some View {
        Section {
            if recorder.rackDevices.isEmpty {
                Text("No switches or patch panels").foregroundStyle(.secondary)
            }
            HStack {
                Button("Add Switch", systemImage: "network") { add(.networkSwitch, ports: 16) }
                    .help("Add a network switch")
                Button("Add Patch Panel", systemImage: "rectangle.grid.1x2") { add(.patchPanel, ports: 24) }
            }
            HStack {
                Menu("Export", systemImage: "square.and.arrow.up") {
                    Button("Port Map as CSV…") { exportCSV() }
                    Button("Port Map as PDF…") { exportPDF() }
                }
                .disabled(recorder.rackDevices.isEmpty)
                .fixedSize()
                Button("Import…", systemImage: "square.and.arrow.down") { importPortMap() }
                    .help("Import a port-map CSV, or a PDF exported by this app")
            }
            if let message {
                Text(message.text)
                    .font(.caption)
                    .foregroundStyle(message.isError ? Color.red : Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } header: {
            Text("Network Equipment")
        } footer: {
            Text("Document each port of the rack's switches and patch panels. Imported devices replace ones with the same name.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }

        ForEach($recorder.rackDevices) { $device in
            RackDeviceSection(device: $device, rack: recorder.rackDevices, store: store) {
                recorder.rackDevices.removeAll { $0.id == device.id }
            }
        }
    }

    // MARK: Import & export

    private var fileBaseName: String {
        "\(recorder.name.isEmpty ? "Recorder" : recorder.name) Port Map"
            .replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
    }

    private func exportCSV() {
        let csv = PortMapDocument.csv(for: recorder.rackDevices, cameras: store.project.cameras)
        save(Data(csv.utf8), type: .commaSeparatedText)
    }

    private func exportPDF() {
        let pdf = PortMapDocument.pdf(
            for: recorder.rackDevices, recorderName: recorder.name.isEmpty ? "Recorder" : recorder.name,
            projectName: store.project.name, cameras: store.project.cameras
        )
        save(pdf, type: .pdf)
    }

    private func save(_ data: Data, type: UTType) {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [type]
        panel.canCreateDirectories = true
        panel.nameFieldStringValue = fileBaseName
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            try data.write(to: url, options: .atomic)
            message = ("Saved \(url.lastPathComponent)", false)
        } catch {
            message = (error.localizedDescription, true)
        }
    }

    private func importPortMap() {
        let panel = NSOpenPanel()
        panel.allowedContentTypes = [.commaSeparatedText, .pdf, .plainText]
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        do {
            let imported = try PortMapDocument.devices(fromFileAt: url, cameras: store.project.cameras)
            recorder.rackDevices = PortMapDocument.merge(imported, into: recorder.rackDevices)
            let count = imported.count
            message = ("Imported \(count) \(count == 1 ? "device" : "devices") from \(url.lastPathComponent)", false)
        } catch {
            message = (error.localizedDescription, true)
        }
    }

    private func add(_ kind: RackDeviceKind, ports: Int) {
        let number = recorder.rackDevices.count { $0.kind == kind } + 1
        let name = kind == .networkSwitch ? "Switch \(number)" : "Patch Panel \(number)"
        recorder.rackDevices.append(RackDevice(kind: kind, name: name, portCount: ports))
    }
}

/// One switch or patch panel: its details, port count, and a row per port.
private struct RackDeviceSection: View {
    @Binding var device: RackDevice
    /// Every device in the same rack, for patching switch ports to patch panels.
    let rack: [RackDevice]
    var store: ProjectStore
    let onDelete: () -> Void

    @State private var showsPorts = true

    var body: some View {
        Section {
            TextField("Name", text: $device.name)
            TextField("Model", text: $device.model, prompt: Text(device.kind == .networkSwitch ? "e.g. 16-port PoE+" : "e.g. Cat6 24-port"))
            if device.kind == .networkSwitch {
                Toggle("PoE", isOn: $device.isPoE)
            }
            LabeledContent("Ports") {
                HStack(spacing: 6) {
                    TextField("Ports", value: $device.portCount, format: .number)
                        .labelsHidden()
                        .multilineTextAlignment(.trailing)
                        .frame(width: 50)
                    Stepper("Ports", value: $device.portCount, in: RackDevice.portCountRange)
                        .labelsHidden()
                }
            }
            DisclosureGroup(isExpanded: $showsPorts) {
                ForEach(device.ports.indices, id: \.self) { index in
                    PortRow(number: index + 1, port: $device.ports[index], device: device, rack: rack, store: store)
                }
            } label: {
                Text("Port Map · \(device.usedPortCount) of \(device.portCount) used")
            }
            Button("Remove \(device.kind.rawValue)", systemImage: "trash", role: .destructive, action: onDelete)
        } header: {
            Label(device.name.isEmpty ? device.kind.rawValue : device.name,
                  systemImage: device.kind == .networkSwitch ? "network" : "rectangle.grid.1x2")
        }
    }
}

/// One port: what it's connected to, optionally linked to a camera. Switch ports also pick the
/// patch panel port they're patched to; patch panel ports show which switch port feeds them.
private struct PortRow: View {
    let number: Int
    @Binding var port: RackPort
    let device: RackDevice
    let rack: [RackDevice]
    var store: ProjectStore

    private var patchPanels: [RackDevice] { rack.filter { $0.kind == .patchPanel } }

    var body: some View {
        let camera = port.cameraID.flatMap(store.project.camera(id:))
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text("\(number)")
                    .font(.callout.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .frame(width: 24, alignment: .trailing)
                TextField("Port \(number)", text: $port.connection, prompt: Text(prompt(camera: camera)))
                    .labelsHidden()
                    .help(device.kind == .patchPanel ? "Type the device plugged into this patch panel port" : "What's plugged into this switch port")
                cameraMenu(camera)
            }
            if device.kind == .networkSwitch {
                patchMenu
                    .padding(.leading, 30)
            } else if let feed = rack.switchPort(patchedTo: device.id, port: number) {
                Label("\(feed.device.name) · port \(feed.port)", systemImage: "arrow.left.arrow.right")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .padding(.leading, 30)
            }
        }
    }

    private func prompt(camera: CameraNode?) -> String {
        if let camera { return camera.name }
        return device.kind == .patchPanel ? "Connected device" : "Not connected"
    }

    private func cameraMenu(_ camera: CameraNode?) -> some View {
        Menu {
            Button("No Camera") { port.cameraID = nil }
            if !store.project.cameras.isEmpty { Divider() }
            ForEach(store.project.cameras) { camera in
                Button(camera.name) {
                    port.cameraID = camera.id
                    if port.connection.isEmpty { port.connection = camera.name }
                }
            }
        } label: {
            Image(systemName: camera == nil ? "video" : "video.fill")
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .help(camera.map { "Linked to \($0.name)" } ?? "Link this port to a camera")
    }

    /// "Patch Panel ▸ port" picker for a switch port.
    private var patchMenu: some View {
        Menu {
            Button("Not Patched") {
                port.patchPanelID = nil
                port.patchPanelPort = nil
            }
            if patchPanels.isEmpty {
                Text("Add a patch panel to this rack first")
            }
            ForEach(patchPanels) { panel in
                Menu(panel.name.isEmpty ? panel.kind.rawValue : panel.name) {
                    ForEach(1...max(1, panel.portCount), id: \.self) { panelPort in
                        Button(portTitle(panel: panel, port: panelPort)) {
                            port.patchPanelID = panel.id
                            port.patchPanelPort = panelPort
                        }
                    }
                }
            }
        } label: {
            Label(rack.patchLabel(for: port).map { "Patched to \($0)" } ?? "Patch Panel Port…", systemImage: "cable.connector")
                .font(.caption)
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .help("Pick the patch panel port this switch port is patched to")
    }

    /// "12 · Lobby Cam", noting ports already patched from another switch port.
    private func portTitle(panel: RackDevice, port panelPort: Int) -> String {
        var title = "Port \(panelPort)"
        let connection = panel.ports.indices.contains(panelPort - 1) ? panel.ports[panelPort - 1].connection : ""
        if !connection.isEmpty { title += " · \(connection)" }
        if let feed = rack.switchPort(patchedTo: panel.id, port: panelPort),
           !(feed.device.id == device.id && feed.port == number) {
            title += " (in use: \(feed.device.name) \(feed.port))"
        }
        if port.patchPanelID == panel.id && port.patchPanelPort == panelPort { title = "✓ " + title }
        return title
    }
}
