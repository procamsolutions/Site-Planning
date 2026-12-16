// Reference oracle for the Windows app's compatibility tests. Synthetic data only.
import AppKit
import Foundation
import ImageIO
import MapKit
import UniformTypeIdentifiers

// Fixed IDs keep fixtures stable between runs.
func uid(_ n: Int) -> UUID { UUID(uuidString: String(format: "00000000-0000-4000-8000-%012d", n))! }
let fixedDate = Date(timeIntervalSince1970: 1_790_000_000)

func encoder() -> JSONEncoder {
    let e = JSONEncoder()
    e.outputFormatting = [.sortedKeys]
    e.dateEncodingStrategy = .iso8601
    return e
}

struct Envelope: Encodable {
    var formatVersion = CamPlanFile.currentFormatVersion
    var savedAt = fixedDate
    var project: ProjectModel
}

// MARK: - Synthetic images

func bitmap(width: Int, height: Int) -> CGImage {
    let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    context.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.setStrokeColor(CGColor(red: 0.2, green: 0.2, blue: 0.2, alpha: 1))
    context.setLineWidth(6)
    context.stroke(CGRect(x: width / 10, y: height / 10, width: width * 8 / 10, height: height * 8 / 10))
    return context.makeImage()!
}

func imageData(_ type: UTType, width: Int, height: Int, dpi: Double? = nil) -> Data {
    let output = NSMutableData()
    let destination = CGImageDestinationCreateWithData(output, type.identifier as CFString, 1, nil)!
    var options: [CFString: Any] = [:]
    if let dpi { options = [kCGImagePropertyDPIWidth: dpi, kCGImagePropertyDPIHeight: dpi] }
    CGImageDestinationAddImage(destination, bitmap(width: width, height: height), options as CFDictionary)
    precondition(CGImageDestinationFinalize(destination))
    return output as Data
}

func pdfData(width: CGFloat, height: CGFloat) -> Data {
    let output = NSMutableData()
    var box = CGRect(x: 0, y: 0, width: width, height: height)
    let context = CGContext(consumer: CGDataConsumer(data: output as CFMutableData)!, mediaBox: &box, nil)!
    context.beginPDFPage(nil)
    context.setLineWidth(3)
    context.stroke(box.insetBy(dx: 40, dy: 40))
    context.endPDFPage()
    context.closePDF()
    return output as Data
}

// MARK: - Fixtures

/// The first usable workflow: floor plan, calibration, cameras, recorder, walls, cables.
func basicProject() -> ProjectModel {
    var p = ProjectModel(name: "Fixture Workshop", pixelsPerMeter: 40)
    p.floorPlanImageData = imageData(.png, width: 800, height: 600)
    p.floors = [Floor(id: uid(1), name: "Ground Floor", level: 0)]
    var recorder = RecorderNode(id: uid(10), name: "NVR 1", position: CGPoint(x: 3, y: 3))
    recorder.ipAddress = "192.0.2.10"
    recorder.floorID = uid(1)
    var first = CameraNode(id: uid(20), name: "Camera 1", position: CGPoint(x: 9.5, y: 4.25))
    first.floorID = uid(1)
    first.panDegrees = 135
    first.assignedRecorderID = uid(10)
    first.channelNumber = 1
    first.ipAddress = "192.0.2.21"
    first.coverageAreaLabel = "Loading bay, \"north\""
    var second = CameraNode(id: uid(21), name: "Camera 2", position: CGPoint(x: 15, y: 11))
    second.floorID = uid(1)
    second.panDegrees = -157.5
    second.tiltDegrees = 22.5
    second.mountingHeightMeters = 2.5
    CameraPreset.library[2].apply(to: &second)
    second.focalLengthMM = 6.35
    p.recorders = [recorder]
    p.cameras = [first, second]
    p.walls = [
        WallSegment(id: uid(30), start: CGPoint(x: 2, y: 2), end: CGPoint(x: 18, y: 2), floorID: uid(1)),
        WallSegment(id: uid(31), start: CGPoint(x: 12, y: 2), end: CGPoint(x: 12, y: 8.5), color: .red, floorID: uid(1)),
    ]
    p.cableRuns = [
        CableRun(id: uid(40), recorderID: uid(10), cameraID: uid(20),
                 waypoints: [CGPoint(x: 3, y: 3), CGPoint(x: 3, y: 4.25), CGPoint(x: 9.5, y: 4.25)],
                 verticalRunMeters: 3, floorID: uid(1)),
    ]
    return p
}

/// Every model type, so the codec is exercised end to end.
func fullProject() -> ProjectModel {
    var p = basicProject()
    p.name = "Fixture Full Site"
    p.floorPlanRotationDegrees = -45
    p.floors += [Floor(id: uid(2), name: "Floor 2", level: 1, heightMeters: 3.2), Floor(id: uid(3), name: "Basement", level: -1)]
    p.walls += [
        WallSegment(id: uid(32), start: CGPoint(x: 18, y: 2), end: CGPoint(x: 18, y: 14), kind: .doorway, floorID: uid(1)),
        WallSegment(id: uid(33), start: CGPoint(x: 2, y: 14), end: CGPoint(x: 18, y: 14), kind: .lowFence,
                    heightMeters: 1.1, thicknessMeters: 0.2, floorID: uid(1)),
        WallSegment(id: uid(34), start: CGPoint(x: 2, y: 2), end: CGPoint(x: 18, y: 2), heightMeters: 3.1, floorID: uid(2)),
    ]
    p.doors = [
        Door(id: uid(50), wallID: uid(30), centerOffsetMeters: 4),
        Door(id: uid(51), wallID: uid(30), kind: .double, widthMeters: 1.8, centerOffsetMeters: 9, hingeAtStart: false, opensLeft: false),
        Door(id: uid(52), wallID: uid(31), kind: .garage, widthMeters: 2.7, centerOffsetMeters: 3, heightMeters: 2.6),
        Door(id: uid(53), wallID: uid(32), kind: .opening, widthMeters: 1, centerOffsetMeters: 6),
    ]
    p.windows = [
        WallWindow(id: uid(54), wallID: uid(30), widthMeters: 1.5, centerOffsetMeters: 13),
        WallWindow(id: uid(55), wallID: uid(31), widthMeters: 1, centerOffsetMeters: 4, sillHeightMeters: 1.1, heightMeters: 0.8),
    ]
    p.cameras[0].logins = [DeviceLogin(id: uid(60), role: "Admin", username: "fixture-user", password: "not-a-real-password")]
    p.cameras[0].macAddress = "00:00:5E:00:53:01"
    p.cameras[0].serialNumber = "FIXTURE-SN-1"
    p.cameras[0].color = .blue
    p.cameras[0].bodyStyle = .dome
    p.cameras[0].mount = .wall
    var upstairs = CameraNode(id: uid(22), name: "Camera 10", position: CGPoint(x: 5, y: 5))
    upstairs.floorID = uid(2)
    upstairs.mount = .ceiling
    upstairs.sensorFormat = .custom(widthMM: 6.4, heightMM: 4.8)
    upstairs.resolution = .mp5
    upstairs.maxIRRangeMeters = 0
    p.cameras.append(upstairs)
    p.recorders[0].logins = [DeviceLogin(id: uid(61), role: "Owner", username: "fixture-owner", password: "also-not-real")]
    p.recorders[0].rotationDegrees = 90
    p.recorders[0].rackHeightMeters = 1.8
    var toggle = RackDevice(kind: .networkSwitch, name: "Switch 1", portCount: 8)
    toggle.id = uid(70)
    var panel = RackDevice(kind: .patchPanel, name: "Patch Panel 1", portCount: 8)
    panel.id = uid(71)
    panel.ports[2] = RackPort(connection: "Camera 1", cameraID: uid(20), deviceAddress: "192.0.2.21",
                              macAddress: "00:00:5E:00:53:01", location: "Bay, north corner")
    panel.ports[4] = RackPort(connection: "Front Desk Printer", deviceID: uid(90), deviceAddress: "192.0.2.40")
    toggle.ports[0].patchPanelID = uid(71)
    toggle.ports[0].patchPanelPort = 3
    toggle.ports[7].connection = "Uplink to NVR"
    p.recorders[0].rackDevices = [toggle, panel]
    p.cableRuns += [
        CableRun(id: uid(41), recorderID: nil, cameraID: nil, waypoints: [CGPoint(x: 1, y: 1), CGPoint(x: 4, y: 5)],
                 cableType: .coaxRG59, slackPercentage: 0, color: .purple, floorID: uid(1)),
        CableRun(id: uid(42), recorderID: uid(10), cameraID: uid(22),
                 waypoints: [CGPoint(x: 3, y: 3), CGPoint(x: 5, y: 5)], cableType: .fiber, verticalRunMeters: 6.5, floorID: uid(2)),
    ]
    // Office devices: a printer wired to the NVR, a ceiling access point, and a custom "Other".
    var printer = OfficeDevice(name: "Front Desk Printer", kind: .printer, position: CGPoint(x: 6, y: 8))
    printer.id = uid(90)
    printer.floorID = uid(1)
    printer.locationLabel = "Reception"
    printer.ipAddress = "192.0.2.40"
    printer.macAddress = "00:00:5E:00:53:40"
    printer.jackLabel = "D-104"
    printer.notes = "Toner, \"high yield\""
    var accessPoint = OfficeDevice(name: "Access Point 1", kind: .accessPoint, position: CGPoint(x: 9, y: 9))
    accessPoint.id = uid(91)
    accessPoint.floorID = uid(2)
    var clock = OfficeDevice(name: "Time Clock", kind: .other, position: CGPoint(x: 12, y: 3))
    clock.id = uid(92)
    clock.floorID = uid(1)
    clock.customKindName = "Time Clock"
    clock.ipAddress = "=1+1"
    p.devices = [clock, printer, accessPoint]
    p.cableRuns.append(CableRun(id: uid(43), recorderID: uid(10), deviceID: uid(90),
                                waypoints: [CGPoint(x: 3, y: 3), CGPoint(x: 6, y: 8)], verticalRunMeters: 0.75, floorID: uid(1)))
    let jpeg = SitePhoto.normalizedJPEG(from: imageData(.png, width: 320, height: 240))!
    p.photos = [
        SitePhoto(id: uid(80), imageData: jpeg, caption: "Front gate", addedAt: fixedDate,
                  position: CGPoint(x: 2.5, y: 7), floorID: uid(1), subject: .camera(uid(20))),
        SitePhoto(id: uid(81), imageData: jpeg, addedAt: fixedDate, subject: .recorder(uid(10))),
        SitePhoto(id: uid(82), imageData: jpeg, caption: "Printer label", addedAt: fixedDate, subject: .device(uid(90))),
    ]
    return p
}

func satelliteProject() -> ProjectModel {
    var p = basicProject()
    p.name = "Fixture Satellite"
    p.canvasMode = .map
    p.floorPlanImageData = nil
    p.mapOrigin = GeoCoordinate(latitude: 40.0, longitude: -73.5)
    p.mapRegion = MapRegion(centerLatitude: 40.0, centerLongitude: -73.5, latitudeDelta: 0.002, longitudeDelta: 0.003)
    return p
}

func pdfPlanProject() -> ProjectModel {
    var p = basicProject()
    p.name = "Fixture PDF Plan"
    p.floorPlanImageData = pdfData(width: 792, height: 612)
    return p
}

// MARK: - Reference values

func xy(_ p: CGPoint) -> [Double] { [Double(p.x), Double(p.y)] }

func referenceValues() -> [String: Any] {
    var optics: [[String: Any]] = []
    for sensor in SensorFormat.presets {
        for focal in [2.8, 4, 6.35, 8, 12] {
            for resolution in CameraResolution.presets {
                let fov = CameraOpticsCalculator.fieldOfView(sensor: sensor, focalLengthMM: focal)
                let dori = CameraOpticsCalculator.doriDistances(sensor: sensor, focalLengthMM: focal, resolution: resolution)
                optics.append([
                    "sensor": ["name": sensor.name, "widthMM": sensor.widthMM, "heightMM": sensor.heightMM],
                    "focal": focal,
                    "resolution": ["name": resolution.name, "horizontalPixels": resolution.horizontalPixels,
                                   "verticalPixels": resolution.verticalPixels],
                    "fov": [fov.horizontalDegrees, fov.verticalDegrees, fov.diagonalDegrees],
                    "dori": [dori.detection, dori.observation, dori.recognition, dori.identification],
                ])
            }
        }
    }

    let full = fullProject()
    let ground = full.scoped(to: uid(1))
    let walls = ground.wallsForCoverage
    let coverage: [[String: Any]] = ground.cameras.map { camera in
        [
            "camera": camera.id.uuidString,
            "polygons": CoverageGeometry.coverage(for: camera, walls: walls).map { polygon in
                ["level": polygon.band.level.rawValue, "inner": polygon.band.innerRadius, "outer": polygon.band.outerRadius,
                 "points": polygon.points.map(xy)] as [String: Any]
            },
            "outline": CoverageGeometry.unoccludedOutline(for: camera).map(xy),
        ]
    }

    var snaps: [[String: Any]] = []
    for point in [CGPoint(x: 10, y: 3.7), CGPoint(x: -4, y: -4.2), CGPoint(x: 3, y: -9), CGPoint(x: -7, y: 0.1), .zero,
                  CGPoint(x: cos(-2.5 * .pi / 4), y: sin(-2.5 * .pi / 4))] {
        snaps.append(["point": xy(point), "snapped": xy(RouteGeometry.snap(point, from: .zero))])
    }

    let doors: [[String: Any]] = full.doors.map { door in
        let wall = full.walls.first { $0.id == door.wallID }!
        let geometry = DoorGeometry(door: door, wall: wall)!
        let leaves = geometry.leaves(for: door)
        return [
            "door": door.id.uuidString, "jambStart": xy(geometry.jambStart), "jambEnd": xy(geometry.jambEnd),
            "swingNormal": xy(geometry.swingNormal),
            "leaves": leaves.map { [xy($0.hinge), xy($0.tip), xy($0.closedTip)] },
            "arcs": leaves.map { DoorGeometry.swingArc(hinge: $0.hinge, tip: $0.tip, closedTip: $0.closedTip, steps: 4).map(xy) },
        ]
    }

    let outlineWalls = [(0.0, 0.0, 10.0, 0.0), (10, 0, 10, 4), (10, 4, 4, 4), (4, 4, 4, 8), (4, 8, 0, 8), (0, 8, 0, 0),
                        (4, 0, 4, 4), (20, 0, 24, 0), (24, 0, 24, 4), (24, 4, 20, 0), (30, 0, 35, 0)]
        .map { WallSegment(start: CGPoint(x: $0.0, y: $0.1), end: CGPoint(x: $0.2, y: $0.3)) }

    let origin = GeoCoordinate(latitude: 40, longitude: -73.5)
    var mercator: [[String: Any]] = []
    for (lat, lon) in [(40.0, -73.5), (-33.9, 151.2), (64.1, -21.9), (0.0, 0.0)] {
        let o = MKMapPoint(CLLocationCoordinate2D(latitude: lat, longitude: lon))
        let k = MKMetersPerMapPointAtLatitude(lat)
        let offsets = [CGPoint(x: 100, y: 0), CGPoint(x: 0, y: 250), CGPoint(x: -80, y: -40)]
        mercator.append([
            "origin": ["latitude": lat, "longitude": lon], "mapPoint": [o.x, o.y], "metersPerMapPoint": k,
            "points": offsets.map { m -> [String: Any] in
                let c = MKMapPoint(x: o.x + Double(m.x) / k, y: o.y + Double(m.y) / k).coordinate
                return ["meters": xy(m), "latitude": c.latitude, "longitude": c.longitude]
            },
        ])
    }
    _ = origin

    var fixed: [[String: Any]] = []
    for value in [0.0, 0.5, 1.5, 2.5, -0.5, -0.3, 0.125, 0.375, 1.005, 2.675, 157.5, -157.5, 6.35, 99.995, 1234567.8915, 3.84, 0.05] {
        for digits in 0...3 { fixed.append(["value": value, "digits": digits, "text": String(format: "%.\(digits)f", value)]) }
    }

    let names = ["Camera 10", "camera 2", "Camera 2", "Camera 1", "Gate", "gate", "Éntrée", "Entry", "Zone-3", "Zone 3", "Zone 12", "_spare", "10 East", "2 West"]
    let sortedNames = names.sorted { $0.localizedStandardCompare($1) == .orderedAscending }

    let schedules: [String: Any] = Dictionary(uniqueKeysWithValues: [("basic", basicProject()), ("full", fullProject())].map { name, project in
        let schedule = InstallationSchedule(project: project)
        return (name, [
            "cameraCSV": schedule.cameraCSV(),
            "deviceCSV": schedule.deviceCSV(),
            "cables": schedule.cables.map { ["from": $0.from, "to": $0.to, "routed": $0.routedMeters, "total": $0.totalMeters] as [String: Any] },
            "totals": schedule.cableTotals.map { ["type": $0.type.rawValue, "meters": $0.totalMeters, "boxes": $0.boxes] as [String: Any] },
            "recorderCable": schedule.recorders.map(\.cableMeters),
        ] as [String: Any])
    })

    // 3D blueprint math, from BlueprintGeometry.swift.
    func v(_ p: SIMD3<Float>) -> [Double] { [Double(p.x), Double(p.y), Double(p.z)] }
    var bases: [[String: Any]] = []
    for (pan, tilt) in [(0.0, 0.0), (90, 30), (-135, 60), (45, 90), (200, -20), (10, 120)] {
        let b = BlueprintGeometry.cameraBasis(panDegrees: pan, tiltDegrees: tilt)
        bases.append(["pan": pan, "tilt": tilt, "forward": v(b.forward), "right": v(b.right), "up": v(b.up)])
    }
    let frustums = full.cameras.map { camera -> [String: Any] in
        ["camera": camera.id.uuidString,
         "near": BlueprintGeometry.frustumCorners(for: camera, maxDistance: 8).map(v),
         "far": BlueprintGeometry.frustumCorners(for: camera, maxDistance: 200).map(v)]
    }
    var paths: [[String: Any]] = []
    for run in full.cableRuns {
        for (elevated, cameraHeight) in [(true, 3.0), (false, 3.0), (true, 2.6)] {
            paths.append(["cable": run.id.uuidString, "elevated": elevated, "cameraHeight": cameraHeight, "ceiling": 2.6, "rack": 1.2,
                          "path": BlueprintGeometry.cablePath(for: run, cameraHeight: cameraHeight, ceilingHeight: 2.6, elevated: elevated, rackHeight: 1.2).map(v)])
        }
    }
    var orbitCamera = OrbitCamera()
    var orbitSteps: [[String: Any]] = []
    func record(_ step: String) {
        orbitSteps.append(["step": step, "target": v(orbitCamera.target), "yaw": orbitCamera.yawDegrees,
                           "pitch": orbitCamera.pitchDegrees, "distance": orbitCamera.distance, "eye": v(orbitCamera.eye)])
    }
    record("start")
    orbitCamera.frame(CGRect(x: -3, y: 2, width: 40, height: 25), verticalFOVDegrees: 45); record("frame")
    orbitCamera.orbit(deltaYawDegrees: 300, deltaPitchDegrees: 80); record("orbit")
    orbitCamera.orbit(deltaYawDegrees: -500, deltaPitchDegrees: -200); record("orbit-back")
    orbitCamera.pan(screenDelta: CGSize(width: 120, height: -45), viewHeight: 640, verticalFOVDegrees: 45); record("pan")
    orbitCamera.zoom(by: 1000); record("zoom-in")
    orbitCamera.zoom(by: 0.0001); record("zoom-out")
    orbitCamera.zoom(by: -1); record("zoom-ignored")

    let rack = full.recorders[0].rackDevices
    return [
        "optics": optics,
        "coverage": coverage,
        "snaps": snaps,
        "midpoint": xy(RouteGeometry.midpoint(of: [.zero, CGPoint(x: 4, y: 0), CGPoint(x: 4, y: 10)])!),
        "doors": doors,
        "coverageWalls": walls.map { [xy($0.start), xy($0.end)] },
        "elevations": full.floors.map { ["id": $0.id.uuidString, "storey": full.storeyHeight(of: $0), "elevation": full.elevationMeters(ofFloor: $0.id)] as [String: Any] },
        "outlines": FloorOutline.polygons(walls: outlineWalls).map { $0.map(xy) },
        "outlineWalls": outlineWalls.map { [xy($0.start), xy($0.end)] },
        "mercator": mercator,
        "formatFixed": fixed,
        "names": names,
        "sortedNames": sortedNames,
        "schedules": schedules,
        "portMapCSV": PortMapDocument.csv(for: rack, cameras: full.cameras, officeDevices: full.devices),
        "blueprint": ["bases": bases, "frustums": frustums, "paths": paths, "orbit": orbitSteps] as [String: Any],
        "bounds": { () -> [Double] in
            let r = BlueprintGeometry.planBounds(of: full, margin: 2)
            return [r.minX, r.minY, r.width, r.height].map(Double.init)
        }(),
    ]
}

// MARK: - Commands

func write(_ data: Data, to path: String) throws {
    let url = URL(fileURLWithPath: path)
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: url)
}

let args = CommandLine.arguments
do {
    switch args.count > 1 ? args[1] : "" {
    case "fixtures":
        for (name, project) in [("basic", basicProject()), ("full", fullProject()), ("satellite", satelliteProject()), ("pdf-plan", pdfPlanProject())] {
            try write(try encoder().encode(Envelope(project: project)), to: "\(args[2])/apple-\(name).camplan")
        }
        for (name, data) in [("plan.png", imageData(.png, width: 800, height: 600)), ("plan-300dpi.png", imageData(.png, width: 800, height: 600, dpi: 300)),
                             ("plan.jpg", imageData(.jpeg, width: 1024, height: 768, dpi: 150)), ("plan.pdf", pdfData(width: 792, height: 612))] {
            try write(data, to: "\(args[2])/images/\(name)")
        }
    case "reference":
        try write(try JSONSerialization.data(withJSONObject: referenceValues(), options: [.prettyPrinted, .sortedKeys]), to: args[2])
    case "canon":
        // Exactly what the Apple app holds after opening the file.
        var project = try CamPlanFile.decode(try Data(contentsOf: URL(fileURLWithPath: args[2])))
        project.assignMissingFloors()
        FileHandle.standardOutput.write(try encoder().encode(project))
    case "image-size":
        // Mirrors the macOS branch of `PlatformImage.load` (Workspace/Platform.swift).
        let image = NSImage(data: try Data(contentsOf: URL(fileURLWithPath: args[2])))!
        if let bitmap = image.representations.first as? NSBitmapImageRep {
            print("\(bitmap.pixelsWide) \(bitmap.pixelsHigh)")
        } else {
            print("\(Int(image.size.width)) \(Int(image.size.height))")
        }
    case "camera-csv":
        let project = try CamPlanFile.decode(try Data(contentsOf: URL(fileURLWithPath: args[2])))
        FileHandle.standardOutput.write(Data(InstallationSchedule(project: project).cameraCSV().utf8))
    case "device-csv":
        let project = try CamPlanFile.decode(try Data(contentsOf: URL(fileURLWithPath: args[2])))
        FileHandle.standardOutput.write(Data(InstallationSchedule(project: project).deviceCSV().utf8))
    case "portmap-import":
        let project = try CamPlanFile.decode(try Data(contentsOf: URL(fileURLWithPath: args[3])))
        let devices = try PortMapDocument.devices(fromFileAt: URL(fileURLWithPath: args[2]), cameras: project.cameras,
                                                  officeDevices: project.devices)
        FileHandle.standardOutput.write(Data(PortMapDocument.csv(for: devices, cameras: project.cameras, officeDevices: project.devices).utf8))
    case "portmap-pdf":
        let project = try CamPlanFile.decode(try Data(contentsOf: URL(fileURLWithPath: args[2])))
        let recorder = project.recorders.first { !$0.rackDevices.isEmpty }!
        try MainActor.assumeIsolated {
            PortMapDocument.pdf(for: recorder.rackDevices, recorderName: recorder.name,
                                projectName: project.name, cameras: project.cameras, officeDevices: project.devices)
        }.write(to: URL(fileURLWithPath: args[3]))
    default:
        FileHandle.standardError.write(Data("usage: oracle fixtures|reference|canon|image-size|camera-csv|device-csv|portmap-import|portmap-pdf\n".utf8))
        exit(2)
    }
} catch {
    FileHandle.standardError.write(Data("error: \(error.localizedDescription)\n".utf8))
    exit(1)
}
