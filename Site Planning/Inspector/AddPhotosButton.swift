import SwiftUI
import PhotosUI
#if !os(macOS)
import UIKit
#endif

/// "Add Photos…": files on the Mac; on iPad also the camera and the photo library. New photos are
/// linked to `subject` (a camera, recorder or office device) when given.
struct AddPhotosButton: View {
    var store: ProjectStore
    var subject: PhotoSubject?

    #if !os(macOS)
    @State private var libraryItems: [PhotosPickerItem] = []
    @State private var isLibraryPresented = false
    @State private var isCameraPresented = false
    #endif

    var body: some View {
        #if os(macOS)
        Button("Add Photos…", systemImage: "photo.badge.plus") {
            store.presentPhotoImporter(linkedTo: subject)
        }
        .help("Add photos; if a camera, device or recorder is selected they're linked to it")
        #else
        Menu("Add Photos…", systemImage: "photo.badge.plus") {
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button("Take Photo", systemImage: "camera") { isCameraPresented = true }
            }
            Button("Photo Library", systemImage: "photo.on.rectangle") { isLibraryPresented = true }
            Button("Files…", systemImage: "folder") { store.presentPhotoImporter(linkedTo: subject) }
        }
        .photosPicker(isPresented: $isLibraryPresented, selection: $libraryItems, matching: .images)
        .onChange(of: libraryItems) { _, items in
            guard !items.isEmpty else { return }
            libraryItems = []
            Task { await importLibraryItems(items) }
        }
        .fullScreenCover(isPresented: $isCameraPresented) {
            CameraCaptureView { data in
                isCameraPresented = false
                if let data { store.addPhotos([data], linkedTo: subject) }
            }
            .ignoresSafeArea()
        }
        #endif
    }

    #if !os(macOS)
    private func importLibraryItems(_ items: [PhotosPickerItem]) async {
        var images: [Data] = []
        for item in items {
            if let data = try? await item.loadTransferable(type: Data.self) { images.append(data) }
        }
        let failed = store.addPhotos(images, linkedTo: subject) + (items.count - images.count)
        if failed > 0 {
            store.importErrorMessage = failed == 1 ? "One photo couldn’t be read." : "\(failed) photos couldn’t be read."
        }
    }
    #endif
}

#if !os(macOS)
/// The system camera, returning the photo as JPEG data (or `nil` if cancelled).
private struct CameraCaptureView: UIViewControllerRepresentable {
    var onFinish: (Data?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(onFinish: onFinish) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.cameraCaptureMode = .photo
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {
        context.coordinator.onFinish = onFinish
    }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        var onFinish: (Data?) -> Void

        init(onFinish: @escaping (Data?) -> Void) { self.onFinish = onFinish }

        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            let image = info[.originalImage] as? UIImage
            onFinish(image?.jpegData(compressionQuality: 0.9))
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            onFinish(nil)
        }
    }
}
#endif
