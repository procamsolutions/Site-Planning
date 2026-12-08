import SwiftUI

/// Network switches and patch panels in a recorder's rack, with what's connected to each port.
struct RackEquipmentSection: View {
    @Binding var recorder: RecorderNode
    var store: ProjectStore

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
        } header: {
            Text("Network Equipment")
        } footer: {
            Text("Document each port of the rack's switches and patch panels.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }

        ForEach($recorder.rackDevices) { $device in
            RackDeviceSection(device: $device, store: store) {
                recorder.rackDevices.removeAll { $0.id == device.id }
            }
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
                    PortRow(number: index + 1, port: $device.ports[index], store: store)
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

/// "Port N: [connected to…] [camera]" — free text, optionally linked to one of the project's cameras.
private struct PortRow: View {
    let number: Int
    @Binding var port: RackPort
    var store: ProjectStore

    var body: some View {
        let camera = port.cameraID.flatMap(store.project.camera(id:))
        HStack(spacing: 6) {
            Text("\(number)")
                .font(.callout.monospacedDigit())
                .foregroundStyle(.secondary)
                .frame(width: 24, alignment: .trailing)
            TextField("Port \(number)", text: $port.connection, prompt: Text(camera?.name ?? "Not connected"))
                .labelsHidden()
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
    }
}
