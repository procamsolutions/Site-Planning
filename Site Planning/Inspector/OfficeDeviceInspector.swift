import SwiftUI

/// Editor for a printer, IP phone, access point or other office device.
struct OfficeDeviceInspector: View {
    @Binding var device: OfficeDevice
    var store: ProjectStore

    var body: some View {
        Form {
            Section("Device") {
                TextField("Name", text: $device.name, prompt: Text("Front Desk Printer"))
                OfficeDeviceKindPicker(title: "Type", selection: Binding(
                    get: { device.kind },
                    set: { kind in
                        // Keep a typed height; only follow the type's default while it's untouched.
                        if device.mountingHeightMeters == device.kind.defaultMountingHeightMeters {
                            device.mountingHeightMeters = kind.defaultMountingHeightMeters
                        }
                        device.kind = kind
                    }
                ))
                if device.kind == .other {
                    TextField("Custom Type", text: $device.customKindName, prompt: Text("Time Clock, Badge Printer…"))
                }
                TextField("Location", text: $device.locationLabel, prompt: Text("Reception"))
            }

            Section("Placement") {
                LengthField(title: "X", meters: $device.position.x.asDouble)
                LengthField(title: "Y", meters: $device.position.y.asDouble)
                LengthField(title: "Mount Height", meters: $device.mountingHeightMeters)
            }

            Section("Network & Hardware") {
                IPAddressField(address: $device.ipAddress)
                TextField("MAC Address", text: $device.macAddress, prompt: Text("00:11:22:33:44:55"))
                    .autocorrectionDisabled()
                TextField("Serial Number", text: $device.serialNumber)
                TextField("Model Number", text: $device.modelNumber)
                TextField("Wall Jack", text: $device.jackLabel, prompt: Text("D-104"))
            }

            DeviceLoginsSection(logins: $device.logins)

            cableSection

            Section("Notes") {
                TextField("Notes", text: $device.notes, prompt: Text("Toner model, extension number, VLAN…"), axis: .vertical)
                    .lineLimit(2...6)
                    .labelsHidden()
            }

            DevicePhotosSection(subject: .device(device.id), store: store)

            Section {
                DeleteSelectionButton(title: "Delete Device", store: store)
            }
        }
        .formStyle(.grouped)
    }

    @ViewBuilder
    private var cableSection: some View {
        Section("Cable Run") {
            let runs = store.project.cableRuns(forDevice: device.id)
            if runs.isEmpty {
                Text("Not wired — use Route Cable from a recorder to this device.")
                    .foregroundStyle(.secondary)
            }
            ForEach(runs) { run in
                Button {
                    store.selection = .cable(run.id)
                } label: {
                    LabeledContent {
                        Text(LengthFormatting.length(run.totalLengthMeters)).monospacedDigit()
                    } label: {
                        Label(
                            "\(run.cableType.rawValue) from \(store.project.recorder(id: run.recorderID)?.name ?? "open end")",
                            systemImage: "cable.connector"
                        )
                    }
                }
                .buttonStyle(.plain)
            }
        }
    }
}

/// Device type picker, grouped into Office, Network, Security & AV and Other.
struct OfficeDeviceKindPicker: View {
    let title: String
    @Binding var selection: OfficeDeviceKind

    var body: some View {
        Picker(title, selection: $selection) {
            ForEach(OfficeDeviceKind.groups, id: \.title) { group in
                Section(group.title) {
                    ForEach(group.kinds, id: \.self) { kind in
                        Label(kind.title, systemImage: kind.systemImage).tag(kind)
                    }
                }
            }
        }
    }
}

#Preview("Office Device Inspector") {
    @Previewable @State var store = ProjectStore.preview
    let id = store.project.devices.first?.id ?? UUID()
    if let device = store.binding(for: id, in: \.devices) {
        OfficeDeviceInspector(device: device, store: store)
            .frame(width: 320, height: 800)
    }
}
