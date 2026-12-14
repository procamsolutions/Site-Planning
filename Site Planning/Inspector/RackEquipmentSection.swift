import SwiftUI
import UniformTypeIdentifiers

/// Network switches and patch panels in a recorder's rack, with what's connected to each port.
struct RackEquipmentSection: View {
    @Binding var recorder: RecorderNode
    var store: ProjectStore

    /// Result of the last import or export, shown under the buttons.
    @State private var message: (text: String, isError: Bool)?
    @State private var pendingFile: ExportedFile?
    @State private var isImporting = false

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
                Button("Import…", systemImage: "square.and.arrow.down") { isImporting = true }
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
        .fileExporter(file: $pendingFile) { result in
            switch result {
            case .success(let url): message = ("Saved \(url.lastPathComponent)", false)
            case .failure(let error):
                if (error as? CocoaError)?.code != .userCancelled { message = (error.localizedDescription, true) }
            }
        }
        .fileImporter(isPresented: $isImporting, allowedContentTypes: [.commaSeparatedText, .pdf, .plainText]) { result in
            switch result {
            case .success(let url): importPortMap(from: url)
            case .failure(let error): message = (error.localizedDescription, true)
            }
        }

        ForEach($recorder.rackDevices) { $device in
            RackDeviceSection(device: $device, rack: $recorder.rackDevices, store: store) {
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
        let csv = PortMapDocument.csv(for: recorder.rackDevices, cameras: store.project.cameras, officeDevices: store.project.devices)
        save(Data(csv.utf8), type: .commaSeparatedText)
    }

    private func exportPDF() {
        let pdf = PortMapDocument.pdf(
            for: recorder.rackDevices, recorderName: recorder.name.isEmpty ? "Recorder" : recorder.name,
            projectName: store.project.name, cameras: store.project.cameras, officeDevices: store.project.devices
        )
        save(pdf, type: .pdf)
    }

    private func save(_ data: Data, type: UTType) {
        pendingFile = ExportedFile(data: data, contentType: type,
                                   filename: "\(fileBaseName).\(type.preferredFilenameExtension ?? "dat")")
    }

    private func importPortMap(from url: URL) {
        let didAccess = url.startAccessingSecurityScopedResource()
        defer { if didAccess { url.stopAccessingSecurityScopedResource() } }
        do {
            let imported = try PortMapDocument.devices(fromFileAt: url, cameras: store.project.cameras, officeDevices: store.project.devices)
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
    @Binding var rack: [RackDevice]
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
                    if device.kind == .networkSwitch {
                        SwitchPortRow(number: index + 1, port: $device.ports[index], device: device, rack: $rack)
                    } else {
                        PatchPanelPortRow(number: index + 1, port: $device.ports[index], device: device, rack: $rack, store: store)
                    }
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

/// A switch port: the patch panel port it's patched to, and a note for anything else plugged in.
private struct SwitchPortRow: View {
    let number: Int
    @Binding var port: RackPort
    let device: RackDevice
    @Binding var rack: [RackDevice]

    private var patchPanels: [RackDevice] { rack.filter { $0.kind == .patchPanel } }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                PortNumber(number: number)
                patchMenu
                Spacer(minLength: 0)
            }
            TextField("Note", text: $port.connection, prompt: Text("Other device, e.g. Uplink"))
                .padding(.leading, 30)
        }
        .padding(.vertical, 2)
    }

    /// Picks the patch panel port this switch port is patched to.
    private var patchMenu: some View {
        Menu {
            Button("Not Patched") {
                port.patchPanelID = nil
                port.patchPanelPort = nil
            }
            if patchPanels.isEmpty {
                Divider()
                Text("Add a patch panel to this rack first")
            }
            ForEach(patchPanels) { panel in
                Menu(panel.name.isEmpty ? panel.kind.rawValue : panel.name) {
                    ForEach(1...max(1, panel.portCount), id: \.self) { panelPort in
                        Button(portTitle(panel: panel, port: panelPort)) {
                            rack.patch(switchID: device.id, switchPort: number, toPanel: panel.id, port: panelPort)
                        }
                    }
                }
            }
        } label: {
            Label(rack.patchLabel(for: port).map { "Patch Panel Port: \($0)" } ?? "Patch Panel Port: Not patched",
                  systemImage: "cable.connector")
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .help("Pick the patch panel port this switch port is patched to")
    }

    /// "Port 12 · Lobby Dome", noting ports already patched from another switch port.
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

/// A patch panel port: the switch port feeding it, and the device it's wired to.
private struct PatchPanelPortRow: View {
    let number: Int
    @Binding var port: RackPort
    let device: RackDevice
    @Binding var rack: [RackDevice]
    var store: ProjectStore

    private var switches: [RackDevice] { rack.filter { $0.kind == .networkSwitch } }

    var body: some View {
        let linked = linkedDetails
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                PortNumber(number: number)
                switchMenu
                Spacer(minLength: 0)
                linkMenu(linked)
            }
            Group {
                TextField("Device", text: $port.connection, prompt: Text(linked?.name ?? "e.g. Lobby Dome"))
                TextField("IP Address", text: $port.deviceAddress, prompt: Text(linked?.ipAddress.nilIfEmpty ?? "e.g. 192.168.1.20"))
                    .autocorrectionDisabled()
                TextField("MAC Address", text: $port.macAddress, prompt: Text(linked?.macAddress.nilIfEmpty ?? "e.g. 00:11:22:33:44:55"))
                    .autocorrectionDisabled()
                TextField("Location", text: $port.location, prompt: Text(linked?.location.nilIfEmpty ?? "e.g. Warehouse, NE corner"))
            }
            .padding(.leading, 30)
        }
        .padding(.vertical, 2)
    }

    /// Links this panel port to a switch port; the link is the same one set from the switch.
    private var switchMenu: some View {
        let feed = rack.switchPort(patchedTo: device.id, port: number)
        return Menu {
            Button("Not Linked") { rack.unpatch(panel: device.id, port: number) }
            if switches.isEmpty {
                Divider()
                Text("Add a switch to this rack first")
            }
            ForEach(switches) { networkSwitch in
                Menu(networkSwitch.name.isEmpty ? networkSwitch.kind.rawValue : networkSwitch.name) {
                    ForEach(1...max(1, networkSwitch.portCount), id: \.self) { switchPort in
                        Button(switchPortTitle(networkSwitch, port: switchPort, current: feed)) {
                            rack.patch(switchID: networkSwitch.id, switchPort: switchPort, toPanel: device.id, port: number)
                        }
                    }
                }
            }
        } label: {
            Label(feed.map { "Switch Port: \($0.device.name) · \($0.port)" } ?? "Switch Port: Not linked",
                  systemImage: "arrow.left.arrow.right")
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .help("The switch port patched to this panel port")
    }

    private func switchPortTitle(_ networkSwitch: RackDevice, port switchPort: Int, current: (device: RackDevice, port: Int)?) -> String {
        var title = "Port \(switchPort)"
        if networkSwitch.ports.indices.contains(switchPort - 1), let patch = rack.patchLabel(for: networkSwitch.ports[switchPort - 1]) {
            title += " (patched to \(patch))"
        }
        if current?.device.id == networkSwitch.id && current?.port == switchPort { title = "✓ " + title }
        return title
    }

    /// The details of the camera or office device this port is linked to, if any.
    private var linkedDetails: (name: String, ipAddress: String, macAddress: String, location: String, systemImage: String)? {
        if let camera = port.cameraID.flatMap(store.project.camera(id:)) {
            return (camera.name, camera.ipAddress, camera.macAddress, camera.coverageAreaLabel, "video.fill")
        }
        if let device = port.deviceID.flatMap(store.project.device(id:)) {
            return (device.name, device.ipAddress, device.macAddress, device.locationLabel, device.kind.systemImage)
        }
        return nil
    }

    /// Links a project camera or office device; fills in its name, address, MAC and location
    /// where those are blank. A port links to one of them at a time.
    private func linkMenu(_ linked: (name: String, ipAddress: String, macAddress: String, location: String, systemImage: String)?) -> some View {
        Menu {
            Button("Not Linked") {
                port.cameraID = nil
                port.deviceID = nil
            }
            if !store.project.cameras.isEmpty {
                Section("Cameras") {
                    ForEach(store.project.cameras) { camera in
                        Button(camera.name) {
                            port.cameraID = camera.id
                            port.deviceID = nil
                            fillBlanks(name: camera.name, ipAddress: camera.ipAddress, macAddress: camera.macAddress, location: camera.coverageAreaLabel)
                        }
                    }
                }
            }
            if !store.project.devices.isEmpty {
                Section("Office Devices") {
                    ForEach(store.project.devices) { device in
                        Button(device.name) {
                            port.deviceID = device.id
                            port.cameraID = nil
                            fillBlanks(name: device.name, ipAddress: device.ipAddress, macAddress: device.macAddress, location: device.locationLabel)
                        }
                    }
                }
            }
        } label: {
            Image(systemName: linked?.systemImage ?? "link")
        }
        .menuStyle(.borderlessButton)
        .fixedSize()
        .help(linked.map { "Linked to \($0.name)" } ?? "Link this port to a camera or office device and fill in its details")
    }

    private func fillBlanks(name: String, ipAddress: String, macAddress: String, location: String) {
        if port.connection.isEmpty { port.connection = name }
        if port.deviceAddress.isEmpty { port.deviceAddress = ipAddress }
        if port.macAddress.isEmpty { port.macAddress = macAddress }
        if port.location.isEmpty { port.location = location }
    }
}

private struct PortNumber: View {
    let number: Int

    var body: some View {
        Text("\(number)")
            .font(.callout.monospacedDigit().weight(.semibold))
            .foregroundStyle(.secondary)
            .frame(width: 24, alignment: .trailing)
    }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
