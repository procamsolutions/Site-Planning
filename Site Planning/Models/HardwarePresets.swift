import Foundation

/// A common real-world camera configuration that fills in lens, sensor, resolution and IR.
/// Applying a preset never locks fields; everything stays editable afterwards.
nonisolated struct CameraPreset: Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    var bodyStyle: CameraBodyStyle
    var focalLengthMM: Double
    /// Zoom range for varifocal models; `focalLengthMM` is the starting (widest) setting.
    var lensRange: LensRange?
    var sensorFormat: SensorFormat
    var resolution: CameraResolution
    var maxIRRangeMeters: Double

    func apply(to camera: inout CameraNode) {
        camera.focalLengthMM = focalLengthMM
        camera.lensRangeMM = lensRange
        camera.sensorFormat = sensorFormat
        camera.resolution = resolution
        camera.maxIRRangeMeters = maxIRRangeMeters
        camera.bodyStyle = bodyStyle
    }

    /// Whether the camera's optics still match this preset (focal may move within a zoom range).
    func matches(_ camera: CameraNode) -> Bool {
        let focalMatches = lensRange.map { camera.focalLengthMM >= $0.minMM && camera.focalLengthMM <= $0.maxMM }
            ?? (camera.focalLengthMM == focalLengthMM)
        return focalMatches && camera.lensRangeMM == lensRange && camera.sensorFormat == sensorFormat
            && camera.resolution == resolution && camera.maxIRRangeMeters == maxIRRangeMeters
    }

    static let library: [CameraPreset] = [
        CameraPreset(id: "dome-2.8-4k", name: "2.8mm Wide Dome 4K", bodyStyle: .dome,
                     focalLengthMM: 2.8, sensorFormat: .oneOverOnePointEight, resolution: .uhd4K, maxIRRangeMeters: 30),
        CameraPreset(id: "turret-4-4mp", name: "4mm Turret 4MP", bodyStyle: .turret,
                     focalLengthMM: 4, sensorFormat: .oneOverTwoPointSeven, resolution: .mp4, maxIRRangeMeters: 40),
        CameraPreset(id: "bullet-varifocal-4mp", name: "2.8–12mm Varifocal Bullet 4MP", bodyStyle: .bullet,
                     focalLengthMM: 2.8, lensRange: LensRange(minMM: 2.8, maxMM: 12),
                     sensorFormat: .oneOverTwoPointSeven, resolution: .mp4, maxIRRangeMeters: 50),
        CameraPreset(id: "bullet-6-longrange-4k", name: "6mm Long-Range Bullet 4K", bodyStyle: .bullet,
                     focalLengthMM: 6, sensorFormat: .oneOverOnePointEight, resolution: .uhd4K, maxIRRangeMeters: 60),
        CameraPreset(id: "turret-2.8-1080p", name: "2.8mm Turret 1080p", bodyStyle: .turret,
                     focalLengthMM: 2.8, sensorFormat: .oneOverTwoPointEight, resolution: .p1080, maxIRRangeMeters: 30),
    ]

    static func matching(_ camera: CameraNode) -> CameraPreset? {
        library.first { $0.matches(camera) }
    }
}

/// A common recorder configuration.
nonisolated struct RecorderPreset: Identifiable, Hashable, Sendable {
    var id: String
    var name: String
    var recorderType: RecorderType
    var totalChannels: Int
    var storageCapacityTB: Double

    func apply(to recorder: inout RecorderNode) {
        recorder.recorderType = recorderType
        recorder.totalChannels = totalChannels
        recorder.storageCapacityTB = storageCapacityTB
    }

    func matches(_ recorder: RecorderNode) -> Bool {
        recorder.recorderType == recorderType && recorder.totalChannels == totalChannels
            && recorder.storageCapacityTB == storageCapacityTB
    }

    static let library: [RecorderPreset] = [
        RecorderPreset(id: "nvr-4-poe-2tb", name: "4-Ch PoE NVR · 2 TB", recorderType: .nvr, totalChannels: 4, storageCapacityTB: 2),
        RecorderPreset(id: "nvr-8-poe-4tb", name: "8-Ch PoE NVR · 4 TB", recorderType: .nvr, totalChannels: 8, storageCapacityTB: 4),
        RecorderPreset(id: "nvr-16-8tb", name: "16-Ch NVR · 8 TB", recorderType: .nvr, totalChannels: 16, storageCapacityTB: 8),
        RecorderPreset(id: "nvr-32-rack-16tb", name: "32-Ch Rack NVR · 16 TB", recorderType: .nvr, totalChannels: 32, storageCapacityTB: 16),
        RecorderPreset(id: "dvr-16-4tb", name: "16-Ch HD-TVI DVR · 4 TB", recorderType: .dvr, totalChannels: 16, storageCapacityTB: 4),
    ]

    static func matching(_ recorder: RecorderNode) -> RecorderPreset? {
        library.first { $0.matches(recorder) }
    }
}
