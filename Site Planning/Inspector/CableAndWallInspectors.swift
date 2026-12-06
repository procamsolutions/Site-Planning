import SwiftUI

struct CableInspector: View {
    @Binding var cable: CableRun
    var store: ProjectStore

    var body: some View {
        Form {
            Section("Route") {
                LabeledContent("From", value: store.project.recorder(id: cable.recorderID)?.name ?? "Missing recorder")
                LabeledContent("To", value: store.project.camera(id: cable.cameraID)?.name ?? "Missing camera")
                Picker("Cable Type", selection: $cable.cableType) {
                    ForEach(CableType.allCases, id: \.self) { type in
                        Label(type.rawValue, systemImage: "circle.fill")
                            .foregroundStyle(type.color)
                            .tag(type)
                    }
                }
                LabeledContent("Color") {
                    PlanColorControl(title: "Cable Color", color: $cable.color,
                                     automaticColor: cable.cableType.color, automaticTitle: "Type Color")
                }
                LabeledContent("Bends", value: "\(max(0, cable.waypoints.count - 2))")
                Button("Remove Bends", systemImage: "line.diagonal") {
                    if let first = cable.waypoints.first, let last = cable.waypoints.last {
                        cable.waypoints = [first, last]
                    }
                }
                .disabled(cable.waypoints.count <= 2)
            }

            Section("Length") {
                NumberField(title: "Vertical Run", value: $cable.verticalRunMeters, unit: "m")
                NumberField(title: "Service Slack", value: $cable.slackPercentage, unit: "%", fractionDigits: 0...1)
                LabeledContent("Routed", value: "\(cable.routedLengthMeters.formatted(.number.precision(.fractionLength(1)))) m")
                LabeledContent("Total") {
                    Text("\(cable.totalLengthMeters.formatted(.number.precision(.fractionLength(1)))) m · \(cable.totalLengthFeet.formatted(.number.precision(.fractionLength(0)))) ft")
                        .fontWeight(.semibold)
                }
            }

            Section {
                DeleteSelectionButton(title: "Delete Cable", store: store)
            }
        }
        .formStyle(.grouped)
    }
}

struct WallInspector: View {
    @Binding var wall: WallSegment
    var store: ProjectStore

    var body: some View {
        Form {
            Section("Type") {
                Picker("Wall Type", selection: $wall.kind) {
                    ForEach(WallKind.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                Text(wall.kind.occludesView ? "Blocks camera coverage." : "Cameras see through or over it.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                LabeledContent("Color") {
                    PlanColorControl(title: "Wall Color", color: $wall.color,
                                     automaticColor: WallSegment.automaticColor(for: store.project.canvasMode, kind: wall.kind).color)
                }
            }

            Section("Endpoints") {
                NumberField(title: "Start X", value: $wall.start.x.asDouble, unit: "m")
                NumberField(title: "Start Y", value: $wall.start.y.asDouble, unit: "m")
                NumberField(title: "End X", value: $wall.end.x.asDouble, unit: "m")
                NumberField(title: "End Y", value: $wall.end.y.asDouble, unit: "m")
                LabeledContent("Length", value: "\(wall.lengthMeters.formatted(.number.precision(.fractionLength(2)))) m")
            }

            Section("Dimensions") {
                NumberField(title: "Height", value: $wall.heightMeters, unit: "m")
                NumberField(title: "Thickness", value: $wall.thicknessMeters, unit: "m")
            }

            Section {
                DeleteSelectionButton(title: "Delete Wall", store: store)
            }
        }
        .formStyle(.grouped)
    }
}
