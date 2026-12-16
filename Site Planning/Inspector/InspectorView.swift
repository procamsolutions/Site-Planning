import SwiftUI

/// Right column: switches its editor based on the current selection.
struct InspectorView: View {
    var store: ProjectStore

    var body: some View {
        VStack(spacing: 0) {
            if store.smart.isActive {
                SmartMeasurePanel(store: store)
                Divider()
            }
            selectionEditor
        }
    }

    @ViewBuilder private var selectionEditor: some View {
        Group {
            switch store.selection {
            case .camera(let id):
                if let camera = store.binding(for: id, in: \.cameras) {
                    CameraInspector(camera: camera, store: store)
                }
            case .recorder(let id):
                if let recorder = store.binding(for: id, in: \.recorders) {
                    RecorderInspector(recorder: recorder, store: store)
                }
            case .device(let id):
                if let device = store.binding(for: id, in: \.devices) {
                    OfficeDeviceInspector(device: device, store: store)
                }
            case .cable(let id):
                if let cable = store.binding(for: id, in: \.cableRuns) {
                    CableInspector(cable: cable, store: store)
                }
            case .wall where store.selectedWallIDs.count > 1:
                MultiWallInspector(store: store)
            case .wall(let id):
                if let wall = store.binding(for: id, in: \.walls) {
                    WallInspector(wall: wall, store: store)
                }
            case .door(let id):
                if let door = store.binding(for: id, in: \.doors) {
                    DoorInspector(door: door, store: store)
                }
            case .window(let id):
                if let window = store.binding(for: id, in: \.windows) {
                    WindowInspector(window: window, store: store)
                }
            case .photo(let id):
                if let photo = store.binding(for: id, in: \.photos) {
                    PhotoInspector(photo: photo, store: store)
                }
            case nil:
                ContentUnavailableView(
                    "No Selection",
                    systemImage: "cursorarrow.rays",
                    description: Text("Select a camera, office device, recorder, cable, or wall on the canvas or in the sidebar.")
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
}

// MARK: - Shared controls

/// A labeled numeric text field with a trailing unit.
struct NumberField: View {
    let title: String
    @Binding var value: Double
    var unit: String = ""
    var fractionDigits: ClosedRange<Int> = 0...2

    var body: some View {
        LabeledContent(title) {
            HStack(spacing: 4) {
                TextField(title, value: $value, format: .number.precision(.fractionLength(fractionDigits)))
                    .labelsHidden()
                    .multilineTextAlignment(.trailing)
                    .frame(maxWidth: 90)
                if !unit.isEmpty {
                    Text(unit).foregroundStyle(.secondary)
                }
            }
        }
    }
}

/// Text field for an IPv4 address with an inline validity indicator.
struct IPAddressField: View {
    @Binding var address: String

    var body: some View {
        LabeledContent("IP Address") {
            HStack(spacing: 4) {
                TextField("IP Address", text: $address, prompt: Text("192.168.1.64"))
                    .labelsHidden()
                    .font(.body.monospaced())
                if !address.isEmpty {
                    let isValid = NetworkAddressValidator.isValidIPv4(address)
                    Image(systemName: isValid ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                        .foregroundStyle(isValid ? Color.green : Color.orange)
                        .help(isValid ? "Valid IPv4 address" : "Not a valid IPv4 address")
                        .accessibilityLabel(isValid ? "Valid address" : "Invalid address")
                }
            }
        }
    }
}

struct DeleteSelectionButton: View {
    let title: String
    var store: ProjectStore

    var body: some View {
        Button(title, systemImage: "trash", role: .destructive) {
            store.deleteSelection()
        }
    }
}

extension Binding where Value == CGFloat {
    /// Bridges CGFloat model values to Double-based form controls.
    var asDouble: Binding<Double> {
        Binding<Double>(get: { Double(wrappedValue) }, set: { wrappedValue = CGFloat($0) })
    }
}

extension Binding where Value == Int? {
    /// Treats nil as 0 for pickers that use 0 as a "None" tag.
    var zeroAsNil: Binding<Int> {
        Binding<Int>(get: { wrappedValue ?? 0 }, set: { wrappedValue = $0 == 0 ? nil : $0 })
    }
}

#Preview("Inspector – Camera") {
    let store = ProjectStore.preview
    store.selection = store.project.cameras.first.map { .camera($0.id) }
    return InspectorView(store: store)
        .frame(width: 320, height: 900)
}

#Preview("Inspector – Recorder") {
    let store = ProjectStore.preview
    store.selection = store.project.recorders.first.map { .recorder($0.id) }
    return InspectorView(store: store)
        .frame(width: 320, height: 700)
}

#Preview("Inspector – Office Device") {
    let store = ProjectStore.preview
    store.selection = store.project.devices.first.map { .device($0.id) }
    return InspectorView(store: store)
        .frame(width: 320, height: 800)
}

#Preview("Inspector – Empty") {
    InspectorView(store: ProjectStore())
        .frame(width: 320, height: 400)
}
