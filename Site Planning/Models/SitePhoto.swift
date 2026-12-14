import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

/// The device a site photo documents.
nonisolated enum PhotoSubject: Codable, Hashable, Sendable {
    case camera(UUID)
    case recorder(UUID)
    case device(UUID)
}

/// A picture taken on site, stored inside the project file. It can be pinned to a spot on a
/// floor's plan, linked to a camera, recorder or office device, or both.
nonisolated struct SitePhoto: Identifiable, Codable, Hashable, Sendable {
    var id: UUID = UUID()
    /// JPEG data (see `normalizedJPEG(from:)`).
    var imageData: Data
    var caption: String = ""
    var addedAt: Date = .now
    /// Pin location on the plan, in meters; `nil` when the photo isn't pinned.
    var position: CGPoint?
    /// Floor the pin is on.
    var floorID: UUID?
    var subject: PhotoSubject?

    /// Longest side kept when importing, so a project full of phone photos stays a sensible size.
    static let maxPixelSize = 2560

    /// Re-encodes any image as an upright JPEG no larger than `maxPixelSize` on its longest side.
    /// Returns `nil` if the data isn't a readable image.
    static func normalizedJPEG(from data: Data) -> Data? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              CGImageSourceGetCount(source) > 0 else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,  // Apply EXIF orientation.
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return jpegData(image, quality: 0.8)
    }

    /// A small upright preview of `imageData`.
    func thumbnail(maxPixelSize: Int) -> CGImage? {
        guard let source = CGImageSourceCreateWithData(imageData as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    private static func jpegData(_ image: CGImage, quality: Double) -> Data? {
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return output as Data
    }
}

extension SitePhoto {
    /// Tolerant decoding: only the image is required.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            id: try c.decode(.id, default: UUID()),
            imageData: try c.decode(Data.self, forKey: .imageData),
            caption: try c.decode(.caption, default: ""),
            addedAt: try c.decode(.addedAt, default: .now),
            position: try c.decodeIfPresent(CGPoint.self, forKey: .position),
            floorID: try c.decodeIfPresent(UUID.self, forKey: .floorID),
            subject: try c.decodeIfPresent(PhotoSubject.self, forKey: .subject)
        )
    }
}
