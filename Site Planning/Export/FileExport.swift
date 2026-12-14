import SwiftUI
import UniformTypeIdentifiers

/// Bytes waiting to be saved through the system's save dialog (a Save panel on the Mac, the
/// Files browser on iPad).
struct ExportedFile: Identifiable {
    let id = UUID()
    var data: Data
    var contentType: UTType
    var filename: String

    init(data: Data, contentType: UTType, filename: String) {
        self.data = data
        self.contentType = contentType
        // Slashes and colons aren't allowed in file names on either platform.
        self.filename = filename.replacingOccurrences(of: "/", with: "-").replacingOccurrences(of: ":", with: "-")
    }
}

/// Wraps raw bytes so `fileExporter` can write them.
struct DataFileDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.data] }
    static var writableContentTypes: [UTType] { [.pdf, .commaSeparatedText, .data] }

    var data: Data

    init(data: Data) { self.data = data }

    init(configuration: ReadConfiguration) throws {
        data = configuration.file.regularFileContents ?? Data()
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

extension View {
    /// Presents the save dialog whenever `file` is set, and clears it when the dialog closes.
    func fileExporter(file: Binding<ExportedFile?>, onCompletion: @escaping (Result<URL, any Error>) -> Void) -> some View {
        fileExporter(
            isPresented: Binding(get: { file.wrappedValue != nil }, set: { if !$0 { file.wrappedValue = nil } }),
            document: file.wrappedValue.map { DataFileDocument(data: $0.data) },
            contentType: file.wrappedValue?.contentType ?? .data,
            defaultFilename: file.wrappedValue?.filename
        ) { result in
            file.wrappedValue = nil
            onCompletion(result)
        }
    }
}
