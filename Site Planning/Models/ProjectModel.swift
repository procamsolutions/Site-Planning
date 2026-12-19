import Foundation
import CoreGraphics

nonisolated enum CanvasMode: String, Codable, CaseIterable, Sendable {
    case map
    case floorPlan
    /// An empty grid: walls and equipment are drawn from scratch, with no image or map.
    case blank

    /// How the background is named in reports and exports.
    var displayName: String {
        switch self {
        case .map: "Satellite"
        case .floorPlan: "Floor plan"
        case .blank: "Blank grid"
        }
    }
}

/// A Codable map region (MKCoordinateRegion is not Codable).
nonisolated struct MapRegion: Codable, Hashable, Sendable {
    var centerLatitude: Double
    var centerLongitude: Double
    var latitudeDelta: Double
    var longitudeDelta: Double
}

nonisolated struct GeoCoordinate: Codable, Hashable, Sendable {
    var latitude: Double
    var longitude: Double
}

/// The root document model for a camera layout project.
nonisolated struct ProjectModel: Codable, Hashable, Sendable {
    var name: String = "Untitled Layout"
    var canvasMode: CanvasMode = .floorPlan
    /// The scale a plan has until someone calibrates it.
    static let defaultPixelsPerMeter: Double = 50
    /// Real-world scale: how many canvas/image pixels correspond to one meter.
    var pixelsPerMeter: Double = ProjectModel.defaultPixelsPerMeter
    var mapRegion: MapRegion?
    /// Geographic anchor for the meter grid in map mode: (0, 0) m sits here, +x east, +y south.
    var mapOrigin: GeoCoordinate?
    var floorPlanImageData: Data?
    /// Clockwise rotation of the floor plan on screen, in degrees (the compass shows north).
    var floorPlanRotationDegrees: Double = 0

    var cameras: [CameraNode] = []
    var recorders: [RecorderNode] = []
    /// Printers, IP phones, access points and other networked office equipment.
    var devices: [OfficeDevice] = []
    var cableRuns: [CableRun] = []
    var walls: [WallSegment] = []
    /// Building levels; there is always at least one.
    var floors: [Floor] = [.ground()]
    /// Pictures taken on site, embedded in the project file.
    var photos: [SitePhoto] = []
    /// Doors and openings, each on a wall.
    var doors: [Door] = []
    /// Windows, each on a wall. Saved only when there are some, so files without windows are
    /// unchanged (older apps ignore the key).
    var windows: [WallWindow] = []
    /// Smart Measure readings. Saved only when there are some (and then as format version 2).
    var measurements: [Reading] = []
    /// Smart Measure geometry constraints. Saved only when there are some.
    var constraints: [GeometryConstraint] = []
    /// Guided room surveys in progress. Saved only when there are some.
    var surveys: [Survey] = []

    /// True when the file carries data that a version-1 reader would silently lose.
    var hasMeasurementData: Bool { !measurements.isEmpty || !constraints.isEmpty || !surveys.isEmpty }

    // MARK: Scale calibration

    /// Sets `pixelsPerMeter` from a reference line the user drew over a known real-world distance.
    mutating func calibrateScale(pixelDistance: Double, realDistanceMeters: Double) {
        guard pixelDistance > 0, realDistanceMeters > 0 else { return }
        pixelsPerMeter = pixelDistance / realDistanceMeters
    }

    /// Recalibrates the floor-plan scale and rescales every stored position so items stay
    /// over the same floor-plan pixels (positions are meters, so they must change with the scale).
    mutating func recalibrateKeepingPixelPositions(pixelDistance: Double, realDistanceMeters: Double) {
        let oldScale = pixelsPerMeter
        calibrateScale(pixelDistance: pixelDistance, realDistanceMeters: realDistanceMeters)
        let factor = oldScale / pixelsPerMeter
        guard factor != 1 else { return }

        func scaled(_ point: CGPoint) -> CGPoint { CGPoint(x: point.x * factor, y: point.y * factor) }
        for index in cameras.indices { cameras[index].position = scaled(cameras[index].position) }
        for index in recorders.indices { recorders[index].position = scaled(recorders[index].position) }
        for index in devices.indices { devices[index].position = scaled(devices[index].position) }
        for index in walls.indices {
            walls[index].start = scaled(walls[index].start)
            walls[index].end = scaled(walls[index].end)
        }
        for index in cableRuns.indices { cableRuns[index].waypoints = cableRuns[index].waypoints.map(scaled) }
        for index in photos.indices { photos[index].position = photos[index].position.map(scaled) }
        // Doors and windows are measured along their walls, so they shrink or grow with them.
        for index in doors.indices {
            doors[index].centerOffsetMeters *= factor
            doors[index].widthMeters *= factor
        }
        for index in windows.indices {
            windows[index].centerOffsetMeters *= factor
            windows[index].widthMeters *= factor
        }
        rescaleMeasuredDimensions(by: factor)
    }

    func pixelsToMeters(_ point: CGPoint) -> CGPoint {
        CGPoint(x: point.x / pixelsPerMeter, y: point.y / pixelsPerMeter)
    }

    func metersToPixels(_ point: CGPoint) -> CGPoint {
        CGPoint(x: point.x * pixelsPerMeter, y: point.y * pixelsPerMeter)
    }

    // MARK: Floors

    /// Floors from the top down, as they're listed in the sidebar.
    var floorsTopDown: [Floor] { floors.sorted { $0.level > $1.level } }

    /// The floor items without a floor belong to: the ground floor, else the first one.
    var defaultFloorID: UUID? { (floors.first { $0.level == 0 } ?? floors.first)?.id }

    func floor(id: UUID?) -> Floor? { floors.first { $0.id == id } }

    /// How tall a floor is: its tallest full-height wall, so the floor above sits right on top of
    /// its walls. Floors without full walls use their `heightMeters`.
    func storeyHeight(of floor: Floor) -> Double {
        let defaultID = defaultFloorID
        let tallest = walls
            .filter { $0.kind == .fullWall && ($0.floorID ?? defaultID) == floor.id }
            .map(\.heightMeters)
            .max()
        return tallest ?? floor.heightMeters
    }

    /// Height of a floor's slab above ground level: the heights of the floors between it and the
    /// ground floor added up (negative for basements).
    func elevationMeters(ofFloor floorID: UUID?) -> Double {
        guard let floor = floor(id: floorID ?? defaultFloorID) else { return 0 }
        if floor.level >= 0 {
            return floors.filter { $0.level >= 0 && $0.level < floor.level }.reduce(0) { $0 + storeyHeight(of: $1) }
        }
        return -floors.filter { $0.level < 0 && $0.level >= floor.level }.reduce(0) { $0 + storeyHeight(of: $1) }
    }

    /// Gives every item an explicit floor (files from before floors existed have none), so items
    /// stay on their floor even if the default floor is later deleted.
    mutating func assignMissingFloors() {
        if floors.isEmpty { floors = [.ground()] }
        guard let fallback = defaultFloorID else { return }
        for index in walls.indices where walls[index].floorID == nil { walls[index].floorID = fallback }
        for index in cameras.indices where cameras[index].floorID == nil { cameras[index].floorID = fallback }
        for index in recorders.indices where recorders[index].floorID == nil { recorders[index].floorID = fallback }
        for index in devices.indices where devices[index].floorID == nil { devices[index].floorID = fallback }
        for index in cableRuns.indices where cableRuns[index].floorID == nil { cableRuns[index].floorID = fallback }
        for index in photos.indices where photos[index].position != nil && photos[index].floorID == nil {
            photos[index].floorID = fallback
        }
    }

    /// A copy holding only what's on one floor, for drawing that floor in 2D and 3D.
    func scoped(to floorID: UUID?) -> ProjectModel {
        let fallback = defaultFloorID
        func isOnFloor(_ id: UUID?) -> Bool { (id ?? fallback) == floorID }
        var copy = self
        copy.walls = walls.filter { isOnFloor($0.floorID) }
        copy.cameras = cameras.filter { isOnFloor($0.floorID) }
        copy.recorders = recorders.filter { isOnFloor($0.floorID) }
        copy.devices = devices.filter { isOnFloor($0.floorID) }
        copy.cableRuns = cableRuns.filter { isOnFloor($0.floorID) }
        copy.photos = photos.filter { $0.position != nil && isOnFloor($0.floorID) }
        let wallIDs = Set(copy.walls.map(\.id))
        copy.doors = doors.filter { wallIDs.contains($0.wallID) }
        copy.windows = windows.filter { wallIDs.contains($0.wallID) }
        return copy
    }

    // MARK: Photos

    func photos(of subject: PhotoSubject) -> [SitePhoto] { photos.filter { $0.subject == subject } }

    // MARK: Lookups

    func camera(id: UUID?) -> CameraNode? { id.flatMap { id in cameras.first { $0.id == id } } }
    func recorder(id: UUID?) -> RecorderNode? { id.flatMap { id in recorders.first { $0.id == id } } }
    func device(id: UUID?) -> OfficeDevice? { id.flatMap { id in devices.first { $0.id == id } } }

    /// Name of what's at a cable's far end: its camera or office device, if either is attached.
    func endDeviceName(of run: CableRun) -> String? {
        camera(id: run.cameraID)?.name ?? device(id: run.deviceID)?.name
    }

    func activeCameraCount(for recorder: RecorderNode) -> Int {
        recorder.activeCameraCount(in: cameras)
    }

    func isOverCapacity(_ recorder: RecorderNode) -> Bool {
        recorder.isOverCapacity(in: cameras)
    }

    var totalCableLengthMeters: Double {
        cableRuns.reduce(0) { $0 + $1.totalLengthMeters }
    }

    func cableRuns(forCamera cameraID: UUID) -> [CableRun] {
        cableRuns.filter { $0.cameraID == cameraID }
    }

    func cableRuns(forDevice deviceID: UUID) -> [CableRun] {
        cableRuns.filter { $0.deviceID == deviceID }
    }

    /// Office devices wired to a recorder's rack.
    func devices(wiredTo recorderID: UUID) -> [OfficeDevice] {
        let ids = Set(cableRuns.filter { $0.recorderID == recorderID }.compactMap(\.deviceID))
        return devices.filter { ids.contains($0.id) }
    }

    func cableRuns(forRecorder recorderID: UUID) -> [CableRun] {
        cableRuns.filter { $0.recorderID == recorderID }
    }

    /// Total cable (with slack) between one recorder and one camera.
    func cableLengthMeters(recorderID: UUID, cameraID: UUID) -> Double {
        cableRuns.filter { $0.recorderID == recorderID && $0.cameraID == cameraID }
            .reduce(0) { $0 + $1.totalLengthMeters }
    }

    // MARK: Cable maintenance

    /// Keeps each cable's first/last waypoint attached to its recorder and camera (or office
    /// device) after nodes move. Open (unattached) ends stay where they were drawn.
    mutating func snapCableEndpoints() {
        for index in cableRuns.indices {
            let run = cableRuns[index]
            let start = recorder(id: run.recorderID)?.position
            let end = camera(id: run.cameraID)?.position ?? device(id: run.deviceID)?.position
            guard start != nil || end != nil else { continue }
            var points = run.waypoints
            if points.count < 2 {
                guard let start, let end else { continue }
                points = [start, end]
            } else {
                if let start { points[0] = start }
                if let end { points[points.count - 1] = end }
            }
            if points != run.waypoints { cableRuns[index].waypoints = points }
        }
    }
}

extension ProjectModel {
    /// Written out because both coding directions are custom (Swift only synthesizes the keys
    /// when one of them is).
    enum CodingKeys: String, CodingKey {
        case name, canvasMode, pixelsPerMeter, mapRegion, mapOrigin, floorPlanImageData
        case floorPlanRotationDegrees, cameras, recorders, devices, cableRuns, walls, floors, photos, doors, windows
        case measurements, constraints, surveys
    }

    /// Tolerant decoding: keys added in later versions fall back to their defaults.
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // Older builds kept windows in `doors`; they're moved to `windows` here.
        let openings: [DoorOrLegacyWindow] = try c.decode(.doors, default: [])
        self.init(
            name: try c.decode(.name, default: "Untitled Layout"),
            canvasMode: try c.decode(.canvasMode, default: .floorPlan),
            pixelsPerMeter: try c.decode(.pixelsPerMeter, default: ProjectModel.defaultPixelsPerMeter),
            mapRegion: try c.decodeIfPresent(MapRegion.self, forKey: .mapRegion),
            mapOrigin: try c.decodeIfPresent(GeoCoordinate.self, forKey: .mapOrigin),
            floorPlanImageData: try c.decodeIfPresent(Data.self, forKey: .floorPlanImageData),
            floorPlanRotationDegrees: try c.decode(.floorPlanRotationDegrees, default: 0),
            cameras: try c.decode(.cameras, default: []),
            recorders: try c.decode(.recorders, default: []),
            devices: try c.decode(.devices, default: []),
            cableRuns: try c.decode(.cableRuns, default: []),
            walls: try c.decode(.walls, default: []),
            floors: try c.decode(.floors, default: [.ground()]),
            photos: try c.decode(.photos, default: []),
            doors: openings.compactMap { if case .door(let door) = $0 { door } else { nil } },
            windows: try c.decode(.windows, default: [])
                + openings.compactMap { if case .window(let window) = $0 { window } else { nil } },
            measurements: try c.decode(.measurements, default: []),
            constraints: try c.decode(.constraints, default: []),
            surveys: try c.decode(.surveys, default: [])
        )
    }

    /// Same keys as the synthesized encoding, except `windows` is left out when empty so files
    /// without windows stay exactly as before.
    nonisolated func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(name, forKey: .name)
        try c.encode(canvasMode, forKey: .canvasMode)
        try c.encode(pixelsPerMeter, forKey: .pixelsPerMeter)
        try c.encodeIfPresent(mapRegion, forKey: .mapRegion)
        try c.encodeIfPresent(mapOrigin, forKey: .mapOrigin)
        try c.encodeIfPresent(floorPlanImageData, forKey: .floorPlanImageData)
        try c.encode(floorPlanRotationDegrees, forKey: .floorPlanRotationDegrees)
        try c.encode(cameras, forKey: .cameras)
        try c.encode(recorders, forKey: .recorders)
        try c.encode(devices, forKey: .devices)
        try c.encode(cableRuns, forKey: .cableRuns)
        try c.encode(walls, forKey: .walls)
        try c.encode(floors, forKey: .floors)
        try c.encode(photos, forKey: .photos)
        try c.encode(doors, forKey: .doors)
        if !windows.isEmpty { try c.encode(windows, forKey: .windows) }
        if !measurements.isEmpty { try c.encode(measurements, forKey: .measurements) }
        if !constraints.isEmpty { try c.encode(constraints, forKey: .constraints) }
        if !surveys.isEmpty { try c.encode(surveys, forKey: .surveys) }
    }
}

/// On-disk `.camplan` format: a versioned JSON envelope around `ProjectModel`.
/// The floor-plan image is embedded (base64), so a single file is fully portable.
nonisolated enum CamPlanFile {
    /// Highest version this build reads. Version 2 adds `measurements` / `constraints`.
    static let currentFormatVersion = 2
    /// Files without Smart Measure data are still written as version 1, byte-for-byte as before,
    /// and a version-1 app refuses a version-2 file rather than dropping its measurements.
    static func formatVersion(for project: ProjectModel) -> Int { project.hasMeasurementData ? 2 : 1 }

    private struct Envelope: Codable {
        var formatVersion: Int
        var savedAt: Date
        var project: ProjectModel
    }

    static func encode(_ project: ProjectModel) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        encoder.dateEncodingStrategy = .iso8601
        return try encoder.encode(Envelope(formatVersion: formatVersion(for: project), savedAt: .now, project: project))
    }

    static func decode(_ data: Data) throws -> ProjectModel {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        let envelope = try decoder.decode(Envelope.self, from: data)
        guard envelope.formatVersion <= currentFormatVersion else {
            throw CocoaError(.fileReadUnsupportedScheme, userInfo: [
                NSLocalizedDescriptionKey: "This project was saved by a newer version of the app.",
            ])
        }
        return envelope.project
    }
}
