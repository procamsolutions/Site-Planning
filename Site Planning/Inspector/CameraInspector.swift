import SwiftUI

struct CameraInspector: View {
    @Binding var camera: CameraNode
    var store: ProjectStore

    enum Tab: String, CaseIterable, Identifiable {
        case optics = "Optics & Position"
        case network = "Network & Location"
        var id: Self { self }
    }

    @State private var tab: Tab = .optics

    var body: some View {
        VStack(spacing: 0) {
            feedPreview

            Picker("Section", selection: $tab) {
                ForEach(Tab.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .padding([.horizontal, .top], 12)

            Form {
                switch tab {
                case .optics: opticsAndPosition
                case .network: networkAndLocation
                }

                DevicePhotosSection(subject: .camera(camera.id), store: store)

                Section {
                    DeleteSelectionButton(title: "Delete Camera", store: store)
                }
            }
            .formStyle(.grouped)
        }
    }

    // MARK: Camera feed

    @ViewBuilder
    private var feedPreview: some View {
        VStack(spacing: 8) {
            Toggle(isOn: Binding(
                get: { store.isCameraFeedPreviewActive },
                set: { store.isCameraFeedPreviewActive = $0 }
            )) {
                Label("Preview Camera Feed", systemImage: store.isCameraFeedPreviewActive ? "video.fill" : "video")
                    .frame(maxWidth: .infinity)
            }
            .toggleStyle(.button)
            .controlSize(.large)
            .help("Render the view from this camera's exact position, yaw, tilt and field of view")

            if store.isCameraFeedPreviewActive {
                CameraFeedPreview(store: store, camera: camera)
            }
        }
        .padding([.horizontal, .top], 12)
    }

    // MARK: Optics & Position

    @ViewBuilder
    private var opticsAndPosition: some View {
        Section {
            // Short label so preset names aren't truncated in the narrow inspector.
            Picker("Preset", selection: cameraPresetBinding) {
                Text("Custom").tag(String?.none)
                Divider()
                ForEach(CameraPreset.library) { preset in
                    Text(preset.name).tag(String?.some(preset.id))
                }
            }
        } header: {
            Text("Hardware Preset")
        } footer: {
            Text("Presets fill in style, lens, sensor, resolution and IR range. All fields stay editable.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }

        Section {
            Picker("Style", selection: $camera.bodyStyle) {
                ForEach(CameraBodyStyle.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            Picker("Mount", selection: Binding(
                get: { camera.mount },
                set: { mount in
                    camera.mount = mount
                    // A ceiling mount hangs from the ceiling, so move the camera up to it.
                    if mount == .ceiling { camera.mountingHeightMeters = store.ceilingMountHeight(onFloor: camera.floorID) }
                }
            )) {
                ForEach(CameraMount.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            LabeledContent("3D Color") {
                PlanColorControl(title: "Camera Color", color: $camera.color, automaticColor: Color(platformColor: BlueprintPalette.cameraBody))
            }
        } header: {
            Text("Housing")
        } footer: {
            Text(PlatformInfo.isTouchDevice
                 ? "Shape and color of the camera in 3D. Cameras dropped near a wall mount on it."
                 : "Shape and color of the camera in 3D. Cameras dropped near a wall mount on it (hold ⌥ to place freely).")
                .font(.caption)
                .foregroundStyle(.secondary)
        }

        Section("Lens & Sensor") {
            if let range = camera.lensRangeMM {
                LabeledContent("Varifocal Zoom") {
                    HStack {
                        Slider(value: $camera.focalLengthMM, in: range.minMM...range.maxMM)
                        Text("\(camera.focalLengthMM, format: .number.precision(.fractionLength(1))) mm")
                            .monospacedDigit()
                            .frame(width: 56, alignment: .trailing)
                    }
                }
                .help("Lens range \(range.label)")
                Button("Treat as Fixed Lens", systemImage: "lock") { camera.lensRangeMM = nil }
            } else {
                Picker("Focal Length", selection: focalPresetBinding) {
                    ForEach(FocalLengthPresets.millimeters, id: \.self) { focal in
                        Text("\(focal, format: .number.precision(.fractionLength(1))) mm").tag(focal)
                    }
                    Text("Custom").tag(-1.0)
                }
            }
            NumberField(title: "Custom Focal", value: $camera.focalLengthMM, unit: "mm")
            Picker("Sensor Size", selection: $camera.sensorFormat) {
                ForEach(options(SensorFormat.presets, including: camera.sensorFormat), id: \.self) { sensor in
                    Text(sensor.name).tag(sensor)
                }
            }
            Picker("Resolution", selection: $camera.resolution) {
                ForEach(options(CameraResolution.presets, including: camera.resolution), id: \.self) { resolution in
                    Text(resolution.name).tag(resolution)
                }
            }
        }

        Section("Position") {
            NumberField(title: "X", value: $camera.position.x.asDouble, unit: "m")
            NumberField(title: "Y", value: $camera.position.y.asDouble, unit: "m")
            NumberField(title: "Mount Height", value: $camera.mountingHeightMeters, unit: "m")
            angleRow("Yaw", value: $camera.panDegrees, range: -180...180)
            angleRow("Tilt", value: $camera.tiltDegrees, range: 0...90)
            NumberField(title: "Max Range (IR)", value: $camera.maxIRRangeMeters, unit: "m", fractionDigits: 0...1)
        }

        Section("Field of View") {
            let fov = camera.fieldOfView
            LabeledContent("Horizontal", value: degrees(fov.horizontalDegrees))
            LabeledContent("Vertical", value: degrees(fov.verticalDegrees))
            LabeledContent("Diagonal", value: degrees(fov.diagonalDegrees))
            let blind = CoverageGeometry.nearBlindRadius(
                mountHeightMeters: camera.mountingHeightMeters,
                tiltDegrees: camera.tiltDegrees,
                verticalFOVDegrees: fov.verticalDegrees
            )
            LabeledContent("Ground Blind Zone", value: LengthFormatting.metersAndFeet(blind))
                .help("Ground closer than this to the camera's base is below the bottom of the view")
        }

        Section("DORI Distances") {
            let dori = camera.doriDistances
            ForEach(DORILevel.allCases.reversed(), id: \.self) { level in
                LabeledContent {
                    Text(LengthFormatting.metersAndFeet(dori.distance(for: level)))
                        .monospacedDigit()
                } label: {
                    Label {
                        Text(level.rawValue)
                    } icon: {
                        RoundedRectangle(cornerRadius: 2).fill(level.color).frame(width: 10, height: 10)
                    }
                }
                .help("\(level.rawValue) requires ≥ \(level.pixelsPerMeter.formatted()) px/m (\(level.pixelsPerFoot.formatted(.number.precision(.fractionLength(0)))) px/ft)")
            }
            if camera.maxIRRangeMeters > 0, camera.maxIRRangeMeters < dori.detection {
                Text("Cone is capped at the \(camera.maxIRRangeMeters.formatted()) m max range.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    // MARK: Network & Location

    @ViewBuilder
    private var networkAndLocation: some View {
        Section("Identity") {
            TextField("Camera Name", text: $camera.name)
            TextField("Coverage Area", text: $camera.coverageAreaLabel, prompt: Text("North Gate"))
        }

        Section("Network & Hardware") {
            IPAddressField(address: $camera.ipAddress)
            TextField("MAC Address", text: $camera.macAddress, prompt: Text("00:11:22:33:44:55"))
            TextField("Serial Number", text: $camera.serialNumber)
            TextField("Model Number", text: $camera.modelNumber)
        }

        DeviceLoginsSection(logins: $camera.logins)

        Section("Recording") {
            Picker("Assigned NVR", selection: $camera.assignedRecorderID) {
                Text("None").tag(UUID?.none)
                // Recorders on every floor; an NVR is often in the basement or a different level.
                ForEach(store.project.recorders) { recorder in
                    Text(store.floorLabel(for: recorder.floorID).map { "\(recorder.name) · \($0)" } ?? recorder.name)
                        .tag(UUID?.some(recorder.id))
                }
            }
            if let recorder = camera.assignedRecorderID.flatMap(store.project.recorder(id:)) {
                Picker("Channel", selection: $camera.channelNumber.zeroAsNil) {
                    Text("None").tag(0)
                    ForEach(1...max(1, recorder.totalChannels), id: \.self) { channel in
                        Text("CH \(channel)").tag(channel)
                    }
                }
            }
        }

        Section("Cable Run") {
            let runs = store.project.cableRuns(forCamera: camera.id)
            if runs.isEmpty {
                Text("Not wired — use Route Cable from a recorder to this camera.")
                    .foregroundStyle(.secondary)
            }
            ForEach(runs) { run in
                Button {
                    store.selection = .cable(run.id)
                } label: {
                    LabeledContent {
                        Text(LengthFormatting.metersAndFeet(run.totalLengthMeters)).monospacedDigit()
                    } label: {
                        Label(
                            "\(run.cableType.rawValue) from \(store.project.recorder(id: run.recorderID)?.name ?? "recorder")",
                            systemImage: "cable.connector"
                        )
                    }
                }
                .buttonStyle(.plain)
            }
        }
    }

    // MARK: Helpers

    private func angleRow(_ title: String, value: Binding<Double>, range: ClosedRange<Double>) -> some View {
        LabeledContent(title) {
            HStack {
                Slider(value: value, in: range)
                Text("\(value.wrappedValue, format: .number.precision(.fractionLength(0)))°")
                    .monospacedDigit()
                    .frame(width: 40, alignment: .trailing)
            }
        }
    }

    /// The preset whose optics the camera currently matches; choosing one applies it.
    private var cameraPresetBinding: Binding<String?> {
        Binding(
            get: { CameraPreset.matching(camera)?.id },
            set: { id in
                guard let preset = CameraPreset.library.first(where: { $0.id == id }) else { return }
                preset.apply(to: &camera)
            }
        )
    }

    /// Maps the focal length to a preset tag, or -1 for "Custom".
    private var focalPresetBinding: Binding<Double> {
        Binding(
            get: { FocalLengthPresets.millimeters.contains(camera.focalLengthMM) ? camera.focalLengthMM : -1 },
            set: { if $0 > 0 { camera.focalLengthMM = $0 } }
        )
    }

    /// Presets plus the current value if it's a custom one, so the picker always has a match.
    private func options<T: Hashable>(_ presets: [T], including current: T) -> [T] {
        presets.contains(current) ? presets : presets + [current]
    }

    private func degrees(_ value: Double) -> String {
        "\(value.formatted(.number.precision(.fractionLength(1))))°"
    }
}
