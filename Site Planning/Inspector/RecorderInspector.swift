import SwiftUI

struct RecorderInspector: View {
    @Binding var recorder: RecorderNode
    var store: ProjectStore

    /// Turns the rack in quarter turns, keeping the angle within 0–359°.
    private func rotate(by degrees: Double) {
        let turned = (recorder.rotationDegrees + degrees).truncatingRemainder(dividingBy: 360)
        recorder.rotationDegrees = turned < 0 ? turned + 360 : turned
    }

    var body: some View {
        let linkedCameras = store.project.cameras.filter { $0.assignedRecorderID == recorder.id }

        Form {
            Section {
                // Short label so preset names aren't truncated in the narrow inspector.
                Picker("Preset", selection: Binding<String?>(
                    get: { RecorderPreset.matching(recorder)?.id },
                    set: { id in
                        guard let preset = RecorderPreset.library.first(where: { $0.id == id }) else { return }
                        preset.apply(to: &recorder)
                    }
                )) {
                    Text("Custom").tag(String?.none)
                    Divider()
                    ForEach(RecorderPreset.library) { preset in
                        Text(preset.name).tag(String?.some(preset.id))
                    }
                }
            } header: {
                Text("Hardware Preset")
            } footer: {
                Text("Presets fill in type, channels and storage. All fields stay editable.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Recorder") {
                TextField("Name", text: $recorder.name, prompt: Text("Main Rack NVR"))
                Picker("Type", selection: $recorder.recorderType) {
                    ForEach(RecorderType.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
            }

            Section("Placement") {
                NumberField(title: "X", value: $recorder.position.x.asDouble, unit: "m")
                NumberField(title: "Y", value: $recorder.position.y.asDouble, unit: "m")
                VStack(alignment: .leading, spacing: 2) {
                    LabeledContent("Rotation") {
                        HStack(spacing: 6) {
                            Text("\(recorder.rotationDegrees, format: .number.precision(.fractionLength(0)))°")
                                .monospacedDigit()
                            Button("Rotate Left 90°", systemImage: "rotate.left") { rotate(by: -90) }
                            Button("Rotate Right 90°", systemImage: "rotate.right") { rotate(by: 90) }
                        }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.borderless)
                    }
                    Slider(value: $recorder.rotationDegrees, in: 0...359, step: 1)
                        .labelsHidden()
                        .accessibilityLabel("Rotation")
                }
            }

            Section {
                SliderRow(title: "Width", value: $recorder.rackWidthMeters, range: RecorderNode.rackWidthRange, step: 0.05)
                SliderRow(title: "Height", value: $recorder.rackHeightMeters, range: RecorderNode.rackHeightRange, step: 0.05)
            } header: {
                Text("3D Size")
            } footer: {
                Text("Drag the sliders to see the rack change in the 3D view.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Capacity") {
                Picker("Channels", selection: $recorder.totalChannels) {
                    ForEach(options(RecorderNode.channelPresets, including: recorder.totalChannels), id: \.self) {
                        Text("\($0) Ch").tag($0)
                    }
                }
                // Typed rather than picked: installed storage rarely matches a fixed list.
                NumberField(title: "Storage", value: $recorder.storageCapacityTB, unit: "TB")
                LabeledContent("Active Cameras") {
                    ChannelBadge(active: linkedCameras.count, total: recorder.totalChannels)
                }
                if linkedCameras.count > recorder.totalChannels {
                    Label("Over capacity by \(linkedCameras.count - recorder.totalChannels) channels", systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                }
            }

            Section("Network & Hardware") {
                IPAddressField(address: $recorder.ipAddress)
                TextField("Serial Number", text: $recorder.serialNumber)
                TextField("Model Number", text: $recorder.modelNumber)
            }

            DeviceLoginsSection(logins: $recorder.logins)

            Section("Connected Cameras") {
                if linkedCameras.isEmpty {
                    Text("No cameras linked").foregroundStyle(.secondary)
                }
                ForEach(linkedCameras.sorted { ($0.channelNumber ?? .max) < ($1.channelNumber ?? .max) }) { camera in
                    let cableMeters = store.project.cableLengthMeters(recorderID: recorder.id, cameraID: camera.id)
                    Button {
                        store.selection = .camera(camera.id)
                    } label: {
                        LabeledContent {
                            Text(cableMeters > 0 ? LengthFormatting.metersAndFeet(cableMeters) : "Not wired")
                                .monospacedDigit()
                                .foregroundStyle(cableMeters > 0 ? Color.secondary : Color.orange)
                        } label: {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(camera.name)
                                Text(camera.channelNumber.map { "CH \($0)" } ?? "No channel")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                }
                let totalCable = store.project.cableRuns(forRecorder: recorder.id).reduce(0) { $0 + $1.totalLengthMeters }
                LabeledContent("Total Cable") {
                    Text(LengthFormatting.metersAndFeet(totalCable))
                        .monospacedDigit()
                        .fontWeight(.semibold)
                }
            }

            RackEquipmentSection(recorder: $recorder, store: store)

            DevicePhotosSection(subject: .recorder(recorder.id), store: store)

            Section {
                DeleteSelectionButton(title: "Delete Recorder", store: store)
            }
        }
        .formStyle(.grouped)
    }

    private func options<T: Hashable>(_ presets: [T], including current: T) -> [T] {
        presets.contains(current) ? presets : presets + [current]
    }
}
