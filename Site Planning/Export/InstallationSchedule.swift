import Foundation

/// Tabular installation data derived from a project. The PDF site report and the CSV
/// export both read from this, so their numbers always agree.
nonisolated struct InstallationSchedule: Sendable {
    struct RecorderRow: Hashable, Sendable {
        var name: String
        var type: RecorderType
        var model: String
        var ipAddress: String
        var serialNumber: String
        var storageTB: Double
        var channelsUsed: Int
        var channelsTotal: Int
        var cableMeters: Double

        var channelsAvailable: Int { max(0, channelsTotal - channelsUsed) }
        var isOverCapacity: Bool { channelsUsed > channelsTotal }
    }

    struct CameraRow: Hashable, Sendable {
        var recorderName: String?
        var channel: Int?
        var name: String
        var coverageArea: String
        var ipAddress: String
        var macAddress: String
        var serialNumber: String
        var modelNumber: String
        var focalLengthMM: Double
        var lensRange: LensRange?
        var sensor: String
        var resolution: String
        var mountHeightMeters: Double
        var yawDegrees: Double
        var tiltDegrees: Double
        var horizontalFOVDegrees: Double
        var maxIdentificationMeters: Double
        var cableType: CableType?
        var cableMeters: Double?

        var lensDescription: String {
            let focal = "\(focalLengthMM.formatted(.number.precision(.fractionLength(0...1)))) mm"
            guard let lensRange else { return focal }
            return "\(lensRange.label) @ \(focal)"
        }
    }

    struct DeviceRow: Hashable, Sendable {
        var type: String
        var name: String
        var location: String
        var floor: String
        var ipAddress: String
        var macAddress: String
        var serialNumber: String
        var modelNumber: String
        var jack: String
        var recorderName: String?
        var cableType: CableType?
        var cableMeters: Double?
        var notes: String
    }

    struct CableRow: Hashable, Sendable {
        var number: Int
        var from: String
        var to: String
        var type: CableType
        var routedMeters: Double
        var slackPercent: Double
        var totalMeters: Double
    }

    struct CableTotal: Hashable, Sendable {
        static let boxLengthFeet = 1000.0

        var type: CableType
        var runCount: Int
        var totalMeters: Double

        var totalFeet: Double { totalMeters * CableRun.metersToFeet }
        /// Standard 1000 ft pull boxes needed.
        var boxes: Int { Int((totalFeet / Self.boxLengthFeet).rounded(.up)) }
    }

    var recorders: [RecorderRow]
    var cameras: [CameraRow]
    var devices: [DeviceRow]
    var cables: [CableRow]
    var cableTotals: [CableTotal]

    var totalCableMeters: Double { cableTotals.reduce(0) { $0 + $1.totalMeters } }

    init(project: ProjectModel) {
        recorders = project.recorders.map { recorder in
            RecorderRow(
                name: recorder.name, type: recorder.recorderType, model: recorder.modelNumber,
                ipAddress: recorder.ipAddress, serialNumber: recorder.serialNumber,
                storageTB: recorder.storageCapacityTB,
                channelsUsed: project.activeCameraCount(for: recorder), channelsTotal: recorder.totalChannels,
                cableMeters: project.cableRuns(forRecorder: recorder.id).reduce(0) { $0 + $1.totalLengthMeters }
            )
        }

        // Cameras grouped by recorder (in project order), then by channel; unassigned last.
        let recorderOrder = Dictionary(uniqueKeysWithValues: project.recorders.enumerated().map { ($1.id, $0) })
        let sortedCameras = project.cameras.sorted { a, b in
            let ra = a.assignedRecorderID.flatMap { recorderOrder[$0] } ?? .max
            let rb = b.assignedRecorderID.flatMap { recorderOrder[$0] } ?? .max
            if ra != rb { return ra < rb }
            let ca = a.channelNumber ?? .max, cb = b.channelNumber ?? .max
            if ca != cb { return ca < cb }
            return a.name.localizedStandardCompare(b.name) == .orderedAscending
        }
        cameras = sortedCameras.map { camera in
            let run = project.cableRuns(forCamera: camera.id).first
            return CameraRow(
                recorderName: camera.assignedRecorderID.flatMap(project.recorder(id:))?.name,
                channel: camera.channelNumber,
                name: camera.name, coverageArea: camera.coverageAreaLabel,
                ipAddress: camera.ipAddress, macAddress: camera.macAddress,
                serialNumber: camera.serialNumber, modelNumber: camera.modelNumber,
                focalLengthMM: camera.focalLengthMM, lensRange: camera.lensRangeMM,
                sensor: camera.sensorFormat.name, resolution: camera.resolution.name,
                mountHeightMeters: camera.mountingHeightMeters,
                yawDegrees: camera.panDegrees, tiltDegrees: camera.tiltDegrees,
                horizontalFOVDegrees: camera.fieldOfView.horizontalDegrees,
                maxIdentificationMeters: camera.doriDistances.identification,
                cableType: run?.cableType, cableMeters: run?.totalLengthMeters
            )
        }

        // Office devices grouped by type (in picker order), then by name.
        let kindOrder = Dictionary(uniqueKeysWithValues: OfficeDeviceKind.allCases.enumerated().map { ($1, $0) })
        let sortedDevices = project.devices.sorted { a, b in
            if a.kind != b.kind { return kindOrder[a.kind, default: 0] < kindOrder[b.kind, default: 0] }
            return a.name.localizedStandardCompare(b.name) == .orderedAscending
        }
        let showsFloors = project.floors.count > 1
        devices = sortedDevices.map { device in
            let run = project.cableRuns(forDevice: device.id).first
            return DeviceRow(
                type: device.kindTitle, name: device.name, location: device.locationLabel,
                floor: showsFloors ? project.floor(id: device.floorID ?? project.defaultFloorID)?.name ?? "" : "",
                ipAddress: device.ipAddress, macAddress: device.macAddress,
                serialNumber: device.serialNumber, modelNumber: device.modelNumber, jack: device.jackLabel,
                recorderName: run.flatMap { project.recorder(id: $0.recorderID)?.name },
                cableType: run?.cableType, cableMeters: run?.totalLengthMeters,
                notes: device.notes
            )
        }

        cables = project.cableRuns.enumerated().map { index, run in
            CableRow(
                number: index + 1,
                from: project.recorder(id: run.recorderID)?.name ?? "—",
                to: project.endDeviceName(of: run) ?? "—",
                type: run.cableType, routedMeters: run.routedLengthMeters,
                slackPercent: run.slackPercentage, totalMeters: run.totalLengthMeters
            )
        }

        cableTotals = CableType.allCases.compactMap { type in
            let runs = project.cableRuns.filter { $0.cableType == type }
            guard !runs.isEmpty else { return nil }
            return CableTotal(type: type, runCount: runs.count, totalMeters: runs.reduce(0) { $0 + $1.totalLengthMeters })
        }
    }

    // MARK: CSV

    static let cameraCSVHeader = [
        "Recorder", "Channel", "Camera Name", "Coverage Area", "IP Address", "MAC Address",
        "Serial Number", "Model Number", "Lens", "Sensor", "Resolution", "Mount Height (ft)",
        "Yaw (°)", "Tilt (°)", "HFOV (°)", "Max ID Distance (ft)", "Cable Type", "Cable Length (ft)",
    ]

    /// Camera / IP / serial schedule as RFC 4180 CSV (CRLF line endings, UTF-8 with BOM so
    /// Excel detects the encoding; Numbers handles it too).
    func cameraCSV() -> String {
        func number(_ value: Double, digits: Int = 1) -> String {
            // Locale-independent decimal point so spreadsheets parse numbers consistently.
            String(format: "%.\(digits)f", value)
        }
        let rows = cameras.map { row in
            [
                row.recorderName ?? "", row.channel.map(String.init) ?? "", row.name, row.coverageArea,
                row.ipAddress, row.macAddress, row.serialNumber, row.modelNumber, row.lensDescription,
                row.sensor, row.resolution, number(row.mountHeightMeters * CableRun.metersToFeet, digits: 1),
                number(row.yawDegrees, digits: 0), number(row.tiltDegrees, digits: 0),
                number(row.horizontalFOVDegrees), number(row.maxIdentificationMeters * CableRun.metersToFeet),
                row.cableType?.rawValue ?? "", row.cableMeters.map { number($0 * CableRun.metersToFeet, digits: 0) } ?? "",
            ]
        }
        let lines = ([Self.cameraCSVHeader] + rows).map { $0.map(Self.csvField).joined(separator: ",") }
        return "\u{FEFF}" + lines.joined(separator: "\r\n") + "\r\n"
    }

    static let deviceCSVHeader = [
        "Type", "Device Name", "Location", "Floor", "IP Address", "MAC Address", "Serial Number",
        "Model Number", "Wall Jack", "Wired To", "Cable Type", "Cable Length (ft)", "Notes",
    ]

    /// Office device / IP / serial schedule, in the same CSV format as the camera schedule.
    func deviceCSV() -> String {
        let rows = devices.map { row in
            [
                row.type, row.name, row.location, row.floor, row.ipAddress, row.macAddress,
                row.serialNumber, row.modelNumber, row.jack, row.recorderName ?? "",
                row.cableType?.rawValue ?? "",
                row.cableMeters.map { String(format: "%.0f", $0 * CableRun.metersToFeet) } ?? "",
                row.notes,
            ]
        }
        let lines = ([Self.deviceCSVHeader] + rows).map { $0.map(Self.csvField).joined(separator: ",") }
        return "\u{FEFF}" + lines.joined(separator: "\r\n") + "\r\n"
    }

    /// Quotes a field when it contains a comma, quote, or line break; doubles embedded quotes.
    static func csvField(_ value: String) -> String {
        guard value.contains(where: { $0 == "," || $0 == "\"" || $0 == "\n" || $0 == "\r" }) else { return value }
        return "\"" + value.replacingOccurrences(of: "\"", with: "\"\"") + "\""
    }
}
