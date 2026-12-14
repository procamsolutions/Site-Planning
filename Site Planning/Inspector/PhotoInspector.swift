import SwiftUI
import QuickLook
#if os(macOS)
import AppKit
#endif

/// Editor for a site photo: preview, caption, linked device and pin on the plan.
struct PhotoInspector: View {
    @Binding var photo: SitePhoto
    var store: ProjectStore
    /// The full-size photo shown in Quick Look on iPad.
    @State private var previewURL: URL?

    var body: some View {
        Form {
            Section {
                PhotoThumbnail(photo: photo, store: store)
                    .frame(maxWidth: .infinity)
                    .frame(height: 220)
                    .onTapGesture(count: 2) { openInPreview() }
                Button(PlatformInfo.isTouchDevice ? "View Full Size" : "Open in Preview", systemImage: "arrow.up.forward.square") { openInPreview() }
                    .help("Open the full-size photo (or double-click the preview)")
            }

            Section("Photo") {
                TextField("Caption", text: $photo.caption, prompt: Text("NVR rack, east entrance…"))
                LabeledContent("Added") {
                    Text(photo.addedAt, format: .dateTime.month().day().year().hour().minute())
                }
            }

            Section {
                Picker("Device", selection: $photo.subject) {
                    Text("None").tag(PhotoSubject?.none)
                    if !store.project.recorders.isEmpty {
                        Divider()
                        ForEach(store.project.recorders) { recorder in
                            Text(label(recorder.name, floorID: recorder.floorID)).tag(PhotoSubject?.some(.recorder(recorder.id)))
                        }
                    }
                    if !store.project.cameras.isEmpty {
                        Divider()
                        ForEach(store.project.cameras) { camera in
                            Text(label(camera.name, floorID: camera.floorID)).tag(PhotoSubject?.some(.camera(camera.id)))
                        }
                    }
                    if !store.project.devices.isEmpty {
                        Divider()
                        ForEach(store.project.devices) { device in
                            Text(label(device.name, floorID: device.floorID)).tag(PhotoSubject?.some(.device(device.id)))
                        }
                    }
                }
                if let subject = photo.subject {
                    Button("Show Device", systemImage: "scope") { store.reveal(subject) }
                }
            } header: {
                Text("Linked Device")
            } footer: {
                Text("Link a photo of an NVR, camera, office device or its label to that device.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("Location on Plan") {
                if store.pendingPhotoPinID == photo.id {
                    Text(store.statusHint).foregroundStyle(.secondary)
                    Button("Cancel") { store.cancelInProgressDrawing() }
                } else if photo.position != nil {
                    LabeledContent("Floor", value: store.project.floor(id: photo.floorID)?.name ?? "—")
                    HStack {
                        if photo.floorID != store.currentFloorID {
                            Button("Go to Floor") { store.currentFloorID = photo.floorID }
                        }
                        Button("Move Pin") { store.beginPinning(photo.id) }
                        Button("Remove Pin") { store.unpin(photo.id) }
                    }
                } else {
                    Button("Pin on Plan", systemImage: "mappin.and.ellipse") { store.beginPinning(photo.id) }
                        .help("Then click the spot on the current floor where the photo was taken")
                }
            }

            Section {
                DeleteSelectionButton(title: "Delete Photo", store: store)
            }
        }
        .formStyle(.grouped)
        .quickLookPreview($previewURL)
    }

    private func label(_ name: String, floorID: UUID?) -> String {
        store.floorLabel(for: floorID).map { "\(name) · \($0)" } ?? name
    }

    /// Writes the photo to a temporary file and opens it in the default image viewer.
    private func openInPreview() {
        let name = photo.caption.isEmpty ? "Site Photo" : photo.caption.replacingOccurrences(of: "/", with: "-")
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent(photo.id.uuidString, isDirectory: true)
            .appendingPathComponent(name).appendingPathExtension("jpg")
        do {
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try photo.imageData.write(to: url)
            #if os(macOS)
            NSWorkspace.shared.open(url)
            #else
            previewURL = url
            #endif
        } catch {
            store.importErrorMessage = "Couldn’t open the photo: \(error.localizedDescription)"
        }
    }
}

/// Photos linked to a camera, recorder or office device, shown in its inspector.
struct DevicePhotosSection: View {
    let subject: PhotoSubject
    var store: ProjectStore

    var body: some View {
        let photos = store.project.photos(of: subject)
        Section {
            if photos.isEmpty {
                Text("No photos linked").foregroundStyle(.secondary)
            } else {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 72), spacing: 6)], spacing: 6) {
                    ForEach(photos) { photo in
                        PhotoThumbnail(photo: photo, store: store)
                            .frame(height: 54)
                            .contentShape(Rectangle())
                            .onTapGesture { store.selection = .photo(photo.id) }
                            .help(photo.caption.isEmpty ? "Site photo" : photo.caption)
                    }
                }
            }
            AddPhotosButton(store: store, subject: subject)
        } header: {
            Text("Photos")
        } footer: {
            Text(PlatformInfo.isTouchDevice
                 ? "Take Photo saves the picture here, linked to this device."
                 : "With this device selected, File › Import from iPhone › Take Photo links the picture here.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}

/// A site photo's cached preview, scaled to fit.
struct PhotoThumbnail: View {
    let photo: SitePhoto
    var store: ProjectStore

    var body: some View {
        if let image = store.thumbnail(for: photo) {
            Image(platformImage: image)
                .resizable()
                .scaledToFit()
                .clipShape(RoundedRectangle(cornerRadius: 4))
                .accessibilityLabel(photo.caption.isEmpty ? "Site photo" : photo.caption)
        } else {
            RoundedRectangle(cornerRadius: 4)
                .fill(.quaternary)
                .overlay { Image(systemName: "photo").foregroundStyle(.secondary) }
        }
    }
}

extension ProjectStore {
    /// One-line description of a photo's link and pin, e.g. "NVR 1 · Ground Floor".
    func photoSummary(_ photo: SitePhoto) -> String {
        var parts: [String] = []
        switch photo.subject {
        case .camera(let id): parts.append(project.camera(id: id)?.name ?? "Camera")
        case .recorder(let id): parts.append(project.recorder(id: id)?.name ?? "Recorder")
        case .device(let id): parts.append(project.device(id: id)?.name ?? "Device")
        case nil: break
        }
        if photo.position != nil {
            parts.append(project.floor(id: photo.floorID)?.name ?? "Pinned")
        }
        return parts.isEmpty ? "Not linked or pinned" : parts.joined(separator: " · ")
    }

    /// Switches to the device's floor and selects it.
    func reveal(_ subject: PhotoSubject) {
        switch subject {
        case .camera(let id):
            guard let camera = project.camera(id: id) else { return }
            currentFloorID = camera.floorID ?? project.defaultFloorID
            selection = .camera(id)
        case .recorder(let id):
            guard let recorder = project.recorder(id: id) else { return }
            currentFloorID = recorder.floorID ?? project.defaultFloorID
            selection = .recorder(id)
        case .device(let id):
            guard let device = project.device(id: id) else { return }
            currentFloorID = device.floorID ?? project.defaultFloorID
            selection = .device(id)
        }
    }
}

#Preview("Inspector – Photo") {
    let store = ProjectStore.preview
    let data = PlatformImage.symbol("server.rack")?.pngRepresentation ?? Data()
    store.addPhotos([data], linkedTo: store.project.recorders.first.map { .recorder($0.id) })
    return InspectorView(store: store)
        .frame(width: 320, height: 760)
}
