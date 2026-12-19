import SwiftUI
import SceneKit
import CoreImage
import simd

/// Image (floor plan or satellite snapshot) drawn under the blueprint grid.
struct BlueprintUnderlay: Equatable {
    var id = UUID()
    var image: PlatformImage
    /// Where the image sits on the plan, in meters.
    var planRect: CGRect
    /// Invert to light-on-dark (for paper floor plans) so they read as a blueprint.
    var invertsForBlueprint = false

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.id == rhs.id && lhs.planRect == rhs.planRect }
}

enum BlueprintPalette {
    static let background = PlatformColor(hex: 0x0E1722)
    /// Slab under the grid; slightly lighter than the background so the site reads as a floor.
    static let floor = PlatformColor(hex: 0x1E2E42)
    static let gridMinor = PlatformColor(hex: 0x2E4462)
    static let gridMajor = PlatformColor(hex: 0x47668F)
    static let wallSide = PlatformColor(hex: 0x223042)
    static let wallCap = PlatformColor(hex: 0xE6F2FF)
    static let cyanTrim = PlatformColor(hex: 0x6FD8FF)
    static let fovSector = PlatformColor(hex: 0x3898EC)
    static let lensGlow = PlatformColor(hex: 0x5FE3FF)
    static let cameraBody = PlatformColor(hex: 0xE9EFF6)
    static let pole = PlatformColor(hex: 0x8FA3B8)
    static let rack = PlatformColor(hex: 0x1A2533)
    /// Office devices (printers, phones, access points…).
    static let officeDevice = PlatformColor(hex: 0x3FC8B8)
    static let selection = PlatformColor(hex: 0xFFC94A)
    static let doorLeaf = PlatformColor(hex: 0x9CB9DA)
    static let garageDoor = PlatformColor(hex: 0x7F95B0)
    static let glass = PlatformColor(hex: 0x8FD3FF)
}

/// Render categories. The camera-feed preview only renders `world`, so labels, rings and
/// frustums never appear in the simulated footage.
enum BlueprintCategory {
    static let world = 1 << 0
    static let overlay = 1 << 1
}

/// Owns the SceneKit scene for the 3D blueprint and the camera-feed preview, and rebuilds its
/// content from the project model.
final class BlueprintSceneController {
    static let orbitFieldOfView: Double = 45

    let scene = SCNScene()
    let orbitCameraNode = SCNNode()
    let feedCameraNode = SCNNode()

    private let contentNode = SCNNode()
    private(set) var orbit = OrbitCamera()
    private var hasFramedContent = false
    private var contentBounds = CGRect(x: -15, y: -15, width: 30, height: 30)
    private var labelImageCache: [String: PlatformImage] = [:]
    private var invertedUnderlay: (id: UUID, image: PlatformImage)?
    /// Billboard labels, rescaled with zoom so they stay readable at any distance.
    private var labelNodes: [SCNNode] = []
    private static let labelReferenceDistance = 18.0

    init() {
        scene.background.contents = BlueprintPalette.background

        let camera = SCNCamera()
        camera.fieldOfView = Self.orbitFieldOfView
        camera.projectionDirection = .vertical
        camera.zNear = 0.1
        camera.zFar = 3000
        // HDR bloom gives emissive wall caps and lens glows their soft halo.
        camera.wantsHDR = true
        camera.wantsExposureAdaptation = false
        camera.bloomIntensity = 0.9
        camera.bloomThreshold = 0.75
        camera.bloomBlurRadius = 8
        orbitCameraNode.camera = camera
        scene.rootNode.addChildNode(orbitCameraNode)

        let feedCamera = SCNCamera()
        feedCamera.projectionDirection = .vertical
        feedCamera.zNear = 0.25  // Clips the camera's own housing out of its feed.
        feedCamera.zFar = 2000
        feedCamera.categoryBitMask = BlueprintCategory.world
        feedCameraNode.camera = feedCamera
        scene.rootNode.addChildNode(feedCameraNode)

        let ambient = SCNNode()
        ambient.light = SCNLight()
        ambient.light?.type = .ambient
        ambient.light?.intensity = 380
        ambient.light?.color = PlatformColor(hex: 0xA8C4E8)
        scene.rootNode.addChildNode(ambient)

        // Key + cool fill: wall faces turned toward the key read light slate, faces turned away
        // stay darker — the two-tone extrusion look of the reference blueprint.
        let key = SCNNode()
        key.light = SCNLight()
        key.light?.type = .directional
        key.light?.intensity = 1100
        key.light?.color = PlatformColor(hex: 0xDCE8F7)
        key.eulerAngles = SCNVector3(-0.9, 0.7, 0)
        scene.rootNode.addChildNode(key)

        let fill = SCNNode()
        fill.light = SCNLight()
        fill.light?.type = .directional
        fill.light?.intensity = 350
        fill.light?.color = PlatformColor(hex: 0x7FA3D1)
        fill.eulerAngles = SCNVector3(-0.6, -2.4, 0)
        scene.rootNode.addChildNode(fill)

        scene.rootNode.addChildNode(contentNode)
        applyOrbit()
    }

    // MARK: Orbit camera

    func orbit(deltaYawDegrees: Double, deltaPitchDegrees: Double) {
        orbit.orbit(deltaYawDegrees: deltaYawDegrees, deltaPitchDegrees: deltaPitchDegrees)
        applyOrbit()
    }

    func zoom(by factor: Double) {
        orbit.zoom(by: factor)
        applyOrbit()
    }

    func pan(screenDelta: CGSize, viewHeight: CGFloat) {
        orbit.pan(screenDelta: screenDelta, viewHeight: viewHeight, verticalFOVDegrees: Self.orbitFieldOfView)
        applyOrbit()
    }

    func resetView() {
        orbit = OrbitCamera()
        orbit.frame(contentBounds, verticalFOVDegrees: Self.orbitFieldOfView)
        applyOrbit()
    }

    private func applyOrbit() {
        orbitCameraNode.simdPosition = orbit.eye
        orbitCameraNode.simdLook(at: orbit.target, up: BlueprintGeometry.worldUp, localFront: SIMD3(0, 0, -1))
        if let camera = orbitCameraNode.camera, camera.usesOrthographicProjection {
            // Match the perspective framing at the target so toggling modes doesn't jump.
            camera.orthographicScale = orbit.distance * tan(Self.orbitFieldOfView / 2 * .pi / 180)
        }
        let labelScale = Float(max(1, orbit.distance / Self.labelReferenceDistance))
        for label in labelNodes { label.simdScale = SIMD3(repeating: labelScale) }
    }

    // MARK: Camera feed

    /// Places the feed camera exactly at a camera's lens with its yaw, pitch and FOV.
    func configureFeed(for camera: CameraNode, floorElevation: Double = 0) {
        let basis = BlueprintGeometry.cameraBasis(panDegrees: camera.panDegrees, tiltDegrees: camera.tiltDegrees)
        let lens = BlueprintGeometry.lensPosition(of: camera) + SIMD3(0, Float(floorElevation), 0)
        feedCameraNode.simdPosition = lens
        feedCameraNode.simdLook(at: lens + basis.forward, up: BlueprintGeometry.worldUp, localFront: SIMD3(0, 0, -1))
        // Vertical FOV here plus a sensor-shaped viewport gives the exact horizontal FOV too.
        feedCameraNode.camera?.fieldOfView = camera.fieldOfView.verticalDegrees
    }

    // MARK: Building

    /// Rebuilds the scene. Every floor is drawn at its elevation so the building stacks up; the
    /// current floor is solid and selectable, the others faded.
    func update(project: ProjectModel, currentFloorID: UUID?, options: BlueprintOptions, underlay: BlueprintUnderlay?, selection: CanvasSelection?) {
        let currentFloorID = currentFloorID ?? project.defaultFloorID
        let currentElevation = project.elevationMeters(ofFloor: currentFloorID)
        contentBounds = BlueprintGeometry.planBounds(of: project, including: underlay?.planRect)
        if !hasFramedContent {
            orbit.frame(contentBounds, verticalFOVDegrees: Self.orbitFieldOfView)
            hasFramedContent = true
        }
        orbitCameraNode.camera?.usesOrthographicProjection = options.isometric
        applyOrbit()

        if case .camera(let id) = selection, let camera = project.camera(id: id) {
            configureFeed(for: camera, floorElevation: project.elevationMeters(ofFloor: camera.floorID))
        }

        contentNode.childNodes.forEach { $0.removeFromParentNode() }
        labelNodes.removeAll()
        // The ground stays at street level while editing upper floors so they stack above it; on a
        // basement it drops to that level. Floors beneath it are hidden under the ground.
        let groundElevation = min(currentElevation, 0)
        if let underlay, options.underlayOpacity > 0 {
            // Satellite imagery is the ground. A floor-plan drawing stays with the ground floor too,
            // so adding floors builds upward from it instead of lifting the drawing with them.
            let node = underlayNode(underlay, opacity: options.underlayOpacity)
            if underlay.invertsForBlueprint { node.simdPosition.y += Float(groundElevation) }
            contentNode.addChildNode(node)
        }
        let slab = SCNNode()
        slab.simdPosition.y = Float(groundElevation)
        slab.addChildNode(floorNode(bounds: contentBounds))
        slab.addChildNode(gridNode(bounds: contentBounds))
        contentNode.addChildNode(slab)

        for floor in project.floors {
            let isCurrent = floor.id == currentFloorID
            let level = SCNNode()
            level.simdPosition.y = Float(project.elevationMeters(ofFloor: floor.id))
            buildFloor(project.scoped(to: floor.id), in: project, into: level, isCurrent: isCurrent, options: options, selection: selection)
            if options.solidFloors {
                // Outside the faded container, so every level's slab stays fully opaque.
                let walls = project.scoped(to: floor.id).walls
                if let slab = slabNode(walls: walls, fallback: isCurrent ? contentBounds : nil) {
                    slab.simdPosition.y += level.simdPosition.y
                    if level.simdPosition.y < Float(groundElevation) - 0.01 { slab.renderingOrder = -30 }
                    contentNode.addChildNode(slab)
                }
            }
            if !isCurrent {
                level.opacity = 0.6
                // Only the current floor's items can be picked.
                level.enumerateHierarchy { node, _ in node.name = nil }
                if level.simdPosition.y < Float(groundElevation) - 0.01 {
                    // Drawn before the opaque ground so it covers them, the way soil hides a basement.
                    level.enumerateHierarchy { node, _ in node.renderingOrder = -30 }
                }
            }
            contentNode.addChildNode(level)
        }
        applyOrbit()  // Sizes the freshly built labels for the current zoom.
    }

    private func buildFloor(_ floor: ProjectModel, in project: ProjectModel, into parent: SCNNode, isCurrent: Bool, options: BlueprintOptions, selection: CanvasSelection?) {
        for wall in floor.walls {
            parent.addChildNode(wallNode(wall, doors: floor.doors(onWall: wall.id), windows: floor.windows(onWall: wall.id)))
        }
        if isCurrent {
            // Cameras see through doorways and openings.
            let coverageWalls = floor.wallsForCoverage
            for camera in floor.cameras {
                parent.addChildNode(coverageNode(for: camera, walls: coverageWalls, options: options))
            }
        }
        if options.showWiring {
            let ceiling = floor.walls.map(\.heightMeters).max().map { max($0 - 0.2, 2.2) } ?? BlueprintGeometry.defaultCeilingHeight
            for run in floor.cableRuns {
                let cameraHeight = project.camera(id: run.cameraID)?.mountingHeightMeters
                    ?? project.device(id: run.deviceID)?.mountingHeightMeters ?? ceiling
                let rackHeight = project.recorders.first { $0.id == run.recorderID }?.rackHeightMeters ?? BlueprintGeometry.rackHeight
                parent.addChildNode(cableNode(run, cameraHeight: cameraHeight, rackHeight: rackHeight, ceiling: ceiling, elevated: options.elevatedCableRouting))
            }
        }
        let showLabels = options.showLabels && isCurrent
        for recorder in floor.recorders {
            parent.addChildNode(recorderNode(
                recorder, activeCount: project.activeCameraCount(for: recorder),
                selected: isCurrent && selection == .recorder(recorder.id), showLabel: showLabels
            ))
        }
        for camera in floor.cameras {
            parent.addChildNode(cameraNode(camera, walls: floor.walls, selected: isCurrent && selection == .camera(camera.id), showLabel: showLabels))
        }
        for device in floor.devices {
            parent.addChildNode(officeDeviceNode(device, walls: floor.walls, selected: isCurrent && selection == .device(device.id), showLabel: showLabels))
        }
    }

    /// Resolves a hit-tested node to the plan item it belongs to.
    static func selection(for node: SCNNode) -> CanvasSelection? {
        var current: SCNNode? = node
        while let candidate = current {
            if let name = candidate.name, let separator = name.firstIndex(of: ":"),
               let id = UUID(uuidString: String(name[name.index(after: separator)...])) {
                switch name[..<separator] {
                case "camera": return .camera(id)
                case "recorder": return .recorder(id)
                case "device": return .device(id)
                case "wall": return .wall(id)
                case "cable": return .cable(id)
                case "door": return .door(id)
                case "window": return .window(id)
                default: break
                }
            }
            current = candidate.parent
        }
        return nil
    }

    // MARK: Floor

    private func underlayNode(_ underlay: BlueprintUnderlay, opacity: Double) -> SCNNode {
        let plane = SCNPlane(width: underlay.planRect.width, height: underlay.planRect.height)
        let material = constantMaterial(.white)
        material.diffuse.contents = underlay.invertsForBlueprint ? invertedImage(for: underlay) : underlay.image
        // Cool tint keeps the imagery in the blueprint palette.
        material.multiply.contents = PlatformColor(hex: underlay.invertsForBlueprint ? 0x8FC3F0 : 0x9DB8DD)
        material.transparency = CGFloat(opacity)
        material.writesToDepthBuffer = false
        plane.materials = [material]
        let node = SCNNode(geometry: plane)
        node.eulerAngles.x = -.pi / 2  // Lay flat; the image's top edge faces -z (plan "up").
        node.simdPosition = BlueprintGeometry.scenePoint(CGPoint(x: underlay.planRect.midX, y: underlay.planRect.midY), height: -0.01)
        node.renderingOrder = -10
        return node
    }

    /// White paper → dark, dark linework → light. Cached per underlay.
    private func invertedImage(for underlay: BlueprintUnderlay) -> PlatformImage {
        if let cached = invertedUnderlay, cached.id == underlay.id { return cached.image }
        guard let source = underlay.image.cgImageValue,
              let filter = CIFilter(name: "CIColorInvert") else { return underlay.image }
        let input = CIImage(cgImage: source)
        filter.setValue(input, forKey: kCIInputImageKey)
        guard let output = filter.outputImage,
              let cgImage = CIContext().createCGImage(output, from: output.extent) else { return underlay.image }
        let image = PlatformImage.make(cgImage: cgImage, size: underlay.image.size)
        invertedUnderlay = (underlay.id, image)
        return image
    }

    /// The floor slab the grid sits on, sized to the grid.
    private func floorNode(bounds: CGRect) -> SCNNode {
        let minX = floor(bounds.minX), maxX = ceil(bounds.maxX)
        let minY = floor(bounds.minY), maxY = ceil(bounds.maxY)
        let plane = SCNPlane(width: maxX - minX, height: maxY - minY)
        let material = constantMaterial(BlueprintPalette.floor)
        material.writesToDepthBuffer = false
        plane.materials = [material]
        let node = SCNNode(geometry: plane)
        node.eulerAngles.x = -.pi / 2
        node.simdPosition = BlueprintGeometry.scenePoint(CGPoint(x: (minX + maxX) / 2, y: (minY + maxY) / 2), height: -0.02)
        node.renderingOrder = -20
        return node
    }

    /// An opaque floor slab shaped like the outline of a level's walls. Without a closed outline it
    /// covers the walls' bounds (padded by 1 m), or `fallback` when the level has no walls. Its top
    /// sits just under the level's floor so the grid stays visible.
    private func slabNode(walls: [WallSegment], fallback: CGRect?) -> SCNNode? {
        let thickness: CGFloat = 0.2
        let outlines = FloorOutline.polygons(walls: walls)
        if !outlines.isEmpty {
            let path = PlatformBezierPath()
            #if os(macOS)
            path.windingRule = .nonZero
            #else
            path.usesEvenOddFillRule = false
            #endif
            for outline in outlines {
                path.move(to: outline[0])
                outline.dropFirst().forEach { path.line(to: $0) }
                path.close()
            }
            let shape = SCNShape(path: path, extrusionDepth: thickness)
            shape.materials = [litMaterial(BlueprintPalette.floor.scaled(by: 1.25))]
            let node = SCNNode(geometry: shape)
            // The path's (x, y) is plan (x, y); tipping it over maps plan y onto the scene's z.
            node.eulerAngles.x = .pi / 2
            node.simdPosition.y = Float(-0.04 - Double(thickness) / 2)
            node.name = "slab"
            return node
        }
        let points = walls.flatMap { [$0.start, $0.end] }
        var bounds: CGRect
        if let first = points.first {
            bounds = points.dropFirst().reduce(CGRect(origin: first, size: .zero)) { $0.union(CGRect(origin: $1, size: .zero)) }
            bounds = bounds.insetBy(dx: -1, dy: -1)
        } else if let fallback {
            bounds = fallback
        } else {
            return nil
        }
        let box = SCNBox(width: bounds.width, height: thickness, length: bounds.height, chamferRadius: 0)
        box.materials = [litMaterial(BlueprintPalette.floor.scaled(by: 1.25))]
        let node = SCNNode(geometry: box)
        node.simdPosition = BlueprintGeometry.scenePoint(CGPoint(x: bounds.midX, y: bounds.midY), height: -0.04 - Double(thickness) / 2)
        return node
    }

    /// 1 m grid with brighter 5 m major lines.
    private func gridNode(bounds: CGRect) -> SCNNode {
        let minX = Int(floor(bounds.minX)), maxX = Int(ceil(bounds.maxX))
        let minY = Int(floor(bounds.minY)), maxY = Int(ceil(bounds.maxY))
        var minor: [(SIMD3<Float>, SIMD3<Float>)] = []
        var major: [(SIMD3<Float>, SIMD3<Float>)] = []
        for x in minX...maxX {
            let segment = (SIMD3<Float>(Float(x), 0.002, Float(minY)), SIMD3<Float>(Float(x), 0.002, Float(maxY)))
            if x % 5 == 0 { major.append(segment) } else { minor.append(segment) }
        }
        for y in minY...maxY {
            let segment = (SIMD3<Float>(Float(minX), 0.002, Float(y)), SIMD3<Float>(Float(maxX), 0.002, Float(y)))
            if y % 5 == 0 { major.append(segment) } else { minor.append(segment) }
        }
        let node = SCNNode()
        node.addChildNode(lineNode(minor, color: BlueprintPalette.gridMinor))
        node.addChildNode(lineNode(major, color: BlueprintPalette.gridMajor))
        return node
    }

    // MARK: Walls

    private func wallNode(_ wall: WallSegment, doors: [Door] = [], windows: [WallWindow] = []) -> SCNNode {
        let node = SCNNode()
        node.name = "wall:\(wall.id.uuidString)"
        let length = wall.lengthMeters
        guard length > 0.01 else { return node }

        switch wall.kind {
        case .fullWall, .lowFence:
            let isFence = wall.kind == .lowFence
            let height = isFence ? min(wall.heightMeters, 2.8) / 2 : wall.heightMeters
            // The wall's own thickness (just kept from vanishing), so thickness edits show in 3D.
            let thickness = max(wall.thicknessMeters, 0.02)
            let side = litMaterial(BlueprintPalette.wallSide)
            let capColor = isFence ? BlueprintPalette.cyanTrim : BlueprintPalette.wallCap
            let cap = constantMaterial(capColor)
            let trimMaterial = constantMaterial(capColor.withAlphaComponent(0.9))

            /// A solid block of wall from `a` to `b` between two heights, with a glowing top edge.
            func addBlock(_ a: CGPoint, _ b: CGPoint, bottom: Double, top: Double) {
                // SCNBox material order: front, right, back, left, top, bottom.
                if let block = box(from: a, to: b, bottom: bottom, top: top, thickness: thickness, materials: [side, side, side, side, cap, side]) {
                    node.addChildNode(block)
                }
                if let trim = box(from: a, to: b, bottom: top - 0.0125, top: top + 0.0125, thickness: thickness + 0.02, lengthPadding: 0.01, materials: [trimMaterial]) {
                    node.addChildNode(trim)
                }
            }

            // Wall left standing around the doors and windows, plus a header over each opening.
            for piece in wall.pieces(cutBy: doors, windows: windows) { addBlock(piece.start, piece.end, bottom: 0, top: height) }
            for window in windows {
                guard let geometry = WindowGeometry(window: window, wall: wall) else { continue }
                // Wall under the sill and over the head, with the glass between.
                let sill = min(max(window.sillHeightMeters, 0), height)
                let head = min(max(window.headHeightMeters, sill), height)
                if sill > 0.02 { addBlock(geometry.jambStart, geometry.jambEnd, bottom: 0, top: sill) }
                if height > head + 0.02 { addBlock(geometry.jambStart, geometry.jambEnd, bottom: head, top: height) }
                if head > sill + 0.02 { node.addChildNode(windowNode(window, geometry: geometry, sill: sill, head: head)) }
            }
            for door in doors {
                guard let geometry = DoorGeometry(door: door, wall: wall) else { continue }
                // The door's own height (its inspector slider), up to the wall's set height. A low
                // fence is drawn shorter than that, so a gate in it can stand taller than the fence.
                let doorHeight = min(door.effectiveHeightMeters, wall.heightMeters)
                if height > doorHeight + 0.02 { addBlock(geometry.jambStart, geometry.jambEnd, bottom: doorHeight, top: height) }
                node.addChildNode(doorNode(door, geometry: geometry, height: doorHeight))
            }

        case .doorway:
            // Bold dashed threshold on the floor (flat strips, not hairlines); never occludes.
            let angle = Float(atan2(-Double(wall.end.y - wall.start.y), Double(wall.end.x - wall.start.x)))
            let dash = 0.35, gap = 0.22
            let material = constantMaterial(BlueprintPalette.wallCap)
            var offset = 0.0
            while offset < length {
                let dashLength = min(dash, length - offset)
                let t = (offset + dashLength / 2) / length
                let center = CGPoint(x: wall.start.x + (wall.end.x - wall.start.x) * t,
                                     y: wall.start.y + (wall.end.y - wall.start.y) * t)
                let strip = SCNBox(width: dashLength, height: 0.006, length: 0.07, chamferRadius: 0)
                strip.materials = [material]
                let stripNode = SCNNode(geometry: strip)
                stripNode.simdPosition = BlueprintGeometry.scenePoint(center, height: 0.012)
                stripNode.eulerAngles.y = SCNFloat(angle)
                node.addChildNode(stripNode)
                offset += dash + gap
            }
            // Doors placed on a doorway still stand in it, at their own height.
            for door in doors {
                guard let geometry = DoorGeometry(door: door, wall: wall) else { continue }
                node.addChildNode(doorNode(door, geometry: geometry, height: min(door.effectiveHeightMeters, wall.heightMeters)))
            }
        }
        return node
    }

    /// The door itself: hinged leaves standing open on their swing side, or a closed garage panel.
    private func doorNode(_ door: Door, geometry: DoorGeometry, height: Double) -> SCNNode {
        let node = SCNNode()
        node.name = "door:\(door.id.uuidString)"
        switch door.kind {
        case .single, .double:
            let leafMaterial = litMaterial(BlueprintPalette.doorLeaf)
            for leaf in geometry.leaves(for: door) {
                if let panel = box(from: leaf.hinge, to: leaf.tip, bottom: 0.02, top: height - 0.02, thickness: 0.04, materials: [leafMaterial]) {
                    node.addChildNode(panel)
                }
            }
        case .garage:
            let panelMaterial = litMaterial(BlueprintPalette.garageDoor)
            if let panel = box(from: geometry.jambStart, to: geometry.jambEnd, bottom: 0, top: height, thickness: 0.06, materials: [panelMaterial]) {
                node.addChildNode(panel)
            }
            // Horizontal section lines across the panel.
            let lineMaterial = constantMaterial(BlueprintPalette.wallCap.withAlphaComponent(0.6))
            for section in 1..<4 {
                let y = height * Double(section) / 4
                if let line = box(from: geometry.jambStart, to: geometry.jambEnd, bottom: y - 0.01, top: y + 0.01, thickness: 0.07, materials: [lineMaterial]) {
                    node.addChildNode(line)
                }
            }
        case .opening:
            break
        }
        return node
    }

    /// A window's glass pane, between its sill and head.
    private func windowNode(_ window: WallWindow, geometry: WindowGeometry, sill: Double, head: Double) -> SCNNode {
        let node = SCNNode()
        node.name = "window:\(window.id.uuidString)"
        let glass = litMaterial(BlueprintPalette.glass)
        glass.transparency = 0.35
        glass.isDoubleSided = true
        if let pane = box(from: geometry.jambStart, to: geometry.jambEnd, bottom: sill, top: head, thickness: 0.02, materials: [glass]) {
            pane.renderingOrder = 10  // After the opaque walls, so the walls show through it.
            node.addChildNode(pane)
        }
        let frame = constantMaterial(BlueprintPalette.cyanTrim.withAlphaComponent(0.9))
        for height in [sill, head] {
            if let bar = box(from: geometry.jambStart, to: geometry.jambEnd, bottom: height - 0.0125, top: height + 0.0125, thickness: 0.05, materials: [frame]) {
                node.addChildNode(bar)
            }
        }
        if window.isDouble {
            // Center mullion splitting the two units.
            let mid = CGPoint(x: (geometry.jambStart.x + geometry.jambEnd.x) / 2, y: (geometry.jambStart.y + geometry.jambEnd.y) / 2)
            let dx = geometry.jambEnd.x - geometry.jambStart.x, dy = geometry.jambEnd.y - geometry.jambStart.y
            let length = max(hypot(dx, dy), 0.001)
            let half = 0.025 / length
            let a = CGPoint(x: mid.x - dx * half, y: mid.y - dy * half)
            let b = CGPoint(x: mid.x + dx * half, y: mid.y + dy * half)
            if let mullion = box(from: a, to: b, bottom: sill, top: head, thickness: 0.05, materials: [frame]) {
                node.addChildNode(mullion)
            }
        }
        return node
    }

    /// A box running from `a` to `b` on the plan, between two heights.
    private func box(from a: CGPoint, to b: CGPoint, bottom: Double, top: Double, thickness: Double,
                     lengthPadding: Double = 0, materials: [SCNMaterial]) -> SCNNode? {
        let length = Double(hypot(b.x - a.x, b.y - a.y))
        guard length > 0.005, top > bottom else { return nil }
        let geometry = SCNBox(width: length + lengthPadding, height: top - bottom, length: thickness, chamferRadius: 0)
        geometry.materials = materials
        let node = SCNNode(geometry: geometry)
        node.simdPosition = BlueprintGeometry.scenePoint(CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2), height: (bottom + top) / 2)
        node.eulerAngles.y = SCNFloat(atan2(-Double(b.y - a.y), Double(b.x - a.x)))
        return node
    }

    // MARK: Coverage

    private func coverageNode(for camera: CameraNode, walls: [WallSegment], options: BlueprintOptions) -> SCNNode {
        let node = SCNNode()
        let bands = CoverageGeometry.bands(for: camera)
        guard let first = bands.first, let last = bands.last,
              let visibility = CoverageGeometry.visibility(for: camera, walls: walls, maxRange: last.outerRadius) else { return node }

        // Ground sector: additive blending so overlapping cameras brighten naturally.
        let arcs = visibility.arcs(inner: first.innerRadius, outer: last.outerRadius)
        if let sector = sectorGeometry(inner: arcs.inner, outer: arcs.outer, height: 0.01) {
            let material = constantMaterial(BlueprintPalette.fovSector.scaled(by: 0.25))
            material.blendMode = .add
            material.writesToDepthBuffer = false
            material.isDoubleSided = true
            sector.materials = [material]
            let sectorNode = SCNNode(geometry: sector)
            sectorNode.renderingOrder = 5
            node.addChildNode(sectorNode)
        }

        if options.showRangeRings {
            var ringSegments: [(SIMD3<Float>, SIMD3<Float>)] = []
            for band in bands {
                for strip in visibility.ringSegments(radius: band.outerRadius) {
                    ringSegments += pairs(strip.map { BlueprintGeometry.scenePoint($0, height: 0.015) })
                }
            }
            // Radial center line out to where the view along the yaw is blocked or ends.
            let pan = camera.panDegrees * .pi / 180
            let centerReach = min(last.outerRadius, visibility.reach(atAngle: pan))
            let centerEnd = CoverageGeometry.point(from: camera.position, angle: pan, distance: centerReach)
            ringSegments.append((BlueprintGeometry.scenePoint(camera.position, height: 0.015), BlueprintGeometry.scenePoint(centerEnd, height: 0.015)))
            let rings = lineNode(ringSegments, color: BlueprintPalette.wallCap.withAlphaComponent(0.35))
            rings.categoryBitMask = BlueprintCategory.overlay
            node.addChildNode(rings)
        }

        if options.showFrustums {
            node.addChildNode(frustumNode(for: camera, maxDistance: last.outerRadius))
        }
        return node
    }

    private func frustumNode(for camera: CameraNode, maxDistance: Double) -> SCNNode {
        let lens = BlueprintGeometry.lensPosition(of: camera)
        let corners = BlueprintGeometry.frustumCorners(for: camera, maxDistance: maxDistance)
        var edges = corners.map { (lens, $0) }
        edges += zip(corners, corners.dropFirst() + [corners[0]]).map { ($0, $1) }
        let node = lineNode(edges, color: BlueprintPalette.lensGlow.withAlphaComponent(0.4))

        var vertices = [lens]
        vertices += corners
        let indices: [Int32] = [0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 1]
        let faces = SCNGeometry(
            sources: [SCNGeometrySource(vertices: vertices.map(SCNVector3.init))],
            elements: [SCNGeometryElement(indices: indices, primitiveType: .triangles)]
        )
        let material = constantMaterial(BlueprintPalette.lensGlow.scaled(by: 0.08))
        material.blendMode = .add
        material.writesToDepthBuffer = false
        material.isDoubleSided = true
        faces.materials = [material]
        node.addChildNode(SCNNode(geometry: faces))
        node.categoryBitMask = BlueprintCategory.overlay
        node.childNodes.forEach { $0.categoryBitMask = BlueprintCategory.overlay }
        return node
    }

    /// Triangle strip between matching inner/outer arc points.
    private func sectorGeometry(inner: [CGPoint], outer: [CGPoint], height: Double) -> SCNGeometry? {
        guard inner.count == outer.count, inner.count >= 2 else { return nil }
        var vertices: [SCNVector3] = []
        for (a, b) in zip(inner, outer) {
            vertices.append(SCNVector3(BlueprintGeometry.scenePoint(a, height: height)))
            vertices.append(SCNVector3(BlueprintGeometry.scenePoint(b, height: height)))
        }
        var indices: [Int32] = []
        for i in 0..<(inner.count - 1) {
            let a = Int32(2 * i)
            indices += [a, a + 1, a + 3, a, a + 3, a + 2]
        }
        return SCNGeometry(sources: [SCNGeometrySource(vertices: vertices)],
                           elements: [SCNGeometryElement(indices: indices, primitiveType: .triangles)])
    }

    // MARK: Cables

    private func cableNode(_ run: CableRun, cameraHeight: Double, rackHeight: Double, ceiling: Double, elevated: Bool) -> SCNNode {
        let node = SCNNode()
        node.name = "cable:\(run.id.uuidString)"
        let path = BlueprintGeometry.cablePath(for: run, cameraHeight: cameraHeight, ceilingHeight: ceiling, elevated: elevated, rackHeight: rackHeight)
        let color = run.color?.platformColor ?? PlatformColor(run.cableType.color)
        let material = SCNMaterial()
        material.lightingModel = .blinn
        material.diffuse.contents = color
        material.emission.contents = color.scaled(by: 0.45)
        material.specular.contents = PlatformColor.white
        let radius: CGFloat = 0.03
        for (a, b) in zip(path, path.dropFirst()) {
            if let segment = cylinder(from: a, to: b, radius: radius, material: material) { node.addChildNode(segment) }
        }
        for point in path {
            let joint = SCNNode(geometry: SCNSphere(radius: radius * 1.15))
            joint.geometry?.materials = [material]
            joint.simdPosition = point
            node.addChildNode(joint)
        }
        return node
    }

    private func cylinder(from a: SIMD3<Float>, to b: SIMD3<Float>, radius: CGFloat, material: SCNMaterial) -> SCNNode? {
        var direction = b - a
        let length = simd_length(direction)
        guard length > 1e-4 else { return nil }
        direction /= length
        // A cylinder is symmetric, so flip downward segments to avoid the antiparallel rotation case.
        if simd_dot(direction, BlueprintGeometry.worldUp) < 0 { direction = -direction }
        let geometry = SCNCylinder(radius: radius, height: CGFloat(length))
        geometry.radialSegmentCount = 12
        geometry.materials = [material]
        let node = SCNNode(geometry: geometry)
        node.simdPosition = (a + b) / 2
        node.simdOrientation = simd_quatf(from: BlueprintGeometry.worldUp, to: direction)
        return node
    }

    // MARK: Cameras & recorders

    private func cameraNode(_ camera: CameraNode, walls: [WallSegment], selected: Bool, showLabel: Bool) -> SCNNode {
        let node = SCNNode()
        node.name = "camera:\(camera.id.uuidString)"
        let height = max(camera.mountingHeightMeters, 0.3)
        let lens = BlueprintGeometry.scenePoint(camera.position, height: height)
        let basis = BlueprintGeometry.cameraBasis(panDegrees: camera.panDegrees, tiltDegrees: camera.tiltDegrees)
        let bodyColor = selected ? BlueprintPalette.selection : camera.color.map { PlatformColor($0.color) } ?? BlueprintPalette.cameraBody
        let bodyMaterial = litMaterial(bodyColor)
        let supportMaterial = litMaterial(BlueprintPalette.pole)

        // Support: pole from the ground, arm from the wall, or drop rod from the ceiling.
        switch camera.mount {
        case .pole:
            let pole = SCNNode(geometry: SCNCylinder(radius: 0.03, height: height))
            pole.geometry?.materials = [supportMaterial]
            pole.simdPosition = BlueprintGeometry.scenePoint(camera.position, height: height / 2)
            node.addChildNode(pole)
        case .wall:
            let anchor = wallAnchor(for: camera, walls: walls, height: height)
                ?? lens - simd_normalize(SIMD3(basis.forward.x, 0, basis.forward.z)) * 0.2
            if let arm = cylinder(from: anchor, to: lens, radius: 0.022, material: supportMaterial) { node.addChildNode(arm) }
            let plateDirection = simd_length(lens - anchor) > 0.001 ? simd_normalize(lens - anchor) : SIMD3<Float>(0, 0, 1)
            if let plate = cylinder(from: anchor, to: anchor + plateDirection * 0.02, radius: 0.07, material: supportMaterial) {
                node.addChildNode(plate)
            }
        case .ceiling:
            let top = lens + SIMD3(0, Float(ProjectStore.ceilingDropRodMeters), 0)
            if let rod = cylinder(from: lens, to: top, radius: 0.02, material: supportMaterial) { node.addChildNode(rod) }
            if let plate = cylinder(from: top, to: top + SIMD3(0, 0.02, 0), radius: 0.08, material: supportMaterial) {
                node.addChildNode(plate)
            }
        }

        // Housing, built facing -z and aimed with look(at:) along the camera's yaw and tilt.
        let rig = SCNNode()
        rig.simdPosition = lens
        rig.simdLook(at: lens + basis.forward, up: BlueprintGeometry.worldUp, localFront: SIMD3(0, 0, -1))
        switch camera.bodyStyle {
        case .bullet:
            let body = SCNNode(geometry: SCNCylinder(radius: 0.06, height: 0.28))
            body.geometry?.materials = [bodyMaterial]
            body.eulerAngles.x = .pi / 2
            body.position.z = -0.04
            rig.addChildNode(body)
            let hood = SCNNode(geometry: SCNBox(width: 0.15, height: 0.018, length: 0.32, chamferRadius: 0.006))
            hood.geometry?.materials = [bodyMaterial]
            hood.position = SCNVector3(0, 0.07, -0.06)
            rig.addChildNode(hood)
            addLens(to: rig, at: -0.185, radius: 0.038)
        case .turret:
            // Eyeball on a flat base ring.
            let ball = SCNNode(geometry: SCNSphere(radius: 0.07))
            ball.geometry?.materials = [bodyMaterial]
            rig.addChildNode(ball)
            let base = SCNNode(geometry: SCNCylinder(radius: 0.095, height: 0.035))
            base.geometry?.materials = [bodyMaterial]
            base.simdPosition = lens + SIMD3(0, 0.07, 0)
            node.addChildNode(base)
            addLens(to: rig, at: -0.068, radius: 0.032)
        case .dome:
            // Flat base with a smoked half-sphere bubble hanging under it; the lens inside aims.
            let base = SCNNode(geometry: SCNCylinder(radius: 0.12, height: 0.04))
            base.geometry?.materials = [bodyMaterial]
            base.simdPosition = lens + SIMD3(0, 0.06, 0)
            node.addChildNode(base)
            let bubbleMaterial = litMaterial(PlatformColor(white: 0.42, alpha: 1))
            bubbleMaterial.transparency = 0.6
            let bubble = SCNNode(geometry: SCNSphere(radius: 0.105))
            bubble.geometry?.materials = [bubbleMaterial]
            bubble.simdPosition = lens + SIMD3(0, 0.04, 0)
            bubble.simdScale = SIMD3(1, 0.7, 1)
            node.addChildNode(bubble)
            addLens(to: rig, at: -0.05, radius: 0.028)
        }
        node.addChildNode(rig)

        // Floor marker: ring and center dot under the camera, as in the reference blueprint.
        let ringColor = selected ? BlueprintPalette.selection : BlueprintPalette.wallCap.withAlphaComponent(0.55)
        let ring = SCNNode(geometry: SCNTorus(ringRadius: selected ? 0.7 : 0.55, pipeRadius: 0.012))
        ring.geometry?.materials = [constantMaterial(ringColor)]
        ring.simdPosition = BlueprintGeometry.scenePoint(camera.position, height: 0.01)
        ring.categoryBitMask = BlueprintCategory.overlay
        node.addChildNode(ring)
        let dot = SCNNode(geometry: SCNCylinder(radius: 0.06, height: 0.004))
        dot.geometry?.materials = [constantMaterial(ringColor)]
        dot.simdPosition = BlueprintGeometry.scenePoint(camera.position, height: 0.01)
        dot.categoryBitMask = BlueprintCategory.overlay
        node.addChildNode(dot)

        if showLabel {
            var lines = [camera.name]
            if !camera.coverageAreaLabel.isEmpty { lines.append(camera.coverageAreaLabel) }
            lines.append(camera.ipAddress.isEmpty ? "No IP" : camera.ipAddress)
            node.addChildNode(labelNode(lines: lines, at: BlueprintGeometry.scenePoint(camera.position, height: height + 0.75)))
        }
        return node
    }

    /// Lens disc and its additive glow, `distance` along the rig's -z.
    private func addLens(to rig: SCNNode, at distance: CGFloat, radius: CGFloat) {
        let lensDisc = SCNNode(geometry: SCNCylinder(radius: radius, height: 0.01))
        lensDisc.geometry?.materials = [constantMaterial(BlueprintPalette.lensGlow)]
        lensDisc.eulerAngles.x = .pi / 2
        lensDisc.position.z = SCNFloat(distance)
        rig.addChildNode(lensDisc)

        let glow = SCNNode(geometry: SCNSphere(radius: radius * 1.3))
        let glowMaterial = constantMaterial(BlueprintPalette.lensGlow.scaled(by: 0.5))
        glowMaterial.blendMode = .add
        glowMaterial.writesToDepthBuffer = false
        glow.geometry?.materials = [glowMaterial]
        glow.position.z = SCNFloat(distance - 0.015)
        rig.addChildNode(glow)
    }

    /// The point on the nearest full wall's face that a wall-mounted camera's arm attaches to.
    private func wallAnchor(for camera: CameraNode, walls: [WallSegment], height: Double) -> SIMD3<Float>? {
        var best: (point: CGPoint, distance: CGFloat)?
        for wall in walls where wall.kind == .fullWall {
            let dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y
            let lengthSquared = dx * dx + dy * dy
            guard lengthSquared > 0 else { continue }
            let p = camera.position
            let t = min(max(((p.x - wall.start.x) * dx + (p.y - wall.start.y) * dy) / lengthSquared, 0), 1)
            let foot = CGPoint(x: wall.start.x + dx * t, y: wall.start.y + dy * t)
            let distance = hypot(p.x - foot.x, p.y - foot.y)
            // Point on the wall face, toward the camera.
            let half = CGFloat(wall.thicknessMeters / 2)
            let face = distance > 0.0001
                ? CGPoint(x: foot.x + (p.x - foot.x) / distance * half, y: foot.y + (p.y - foot.y) / distance * half)
                : foot
            if distance < 0.8, distance < (best?.distance ?? .infinity) { best = (face, distance) }
        }
        return best.map { BlueprintGeometry.scenePoint($0.point, height: height) }
    }

    private func recorderNode(_ recorder: RecorderNode, activeCount: Int, selected: Bool, showLabel: Bool) -> SCNNode {
        let node = SCNNode()
        node.name = "recorder:\(recorder.id.uuidString)"
        let height = recorder.rackHeightMeters
        let width = recorder.rackWidthMeters
        let depth = 0.6
        node.simdPosition = BlueprintGeometry.scenePoint(recorder.position)
        // Everything but the label turns with the rack; at 0° its front faces plan +y.
        let body = SCNNode()
        body.eulerAngles.y = SCNFloat(-recorder.rotationDegrees * .pi / 180)
        node.addChildNode(body)

        let rack = SCNNode(geometry: SCNBox(width: width, height: height, length: depth, chamferRadius: min(0.03, width / 10, height / 10)))
        rack.geometry?.materials = [litMaterial(selected ? BlueprintPalette.selection.scaled(by: 0.6) : BlueprintPalette.rack)]
        rack.simdPosition = SIMD3(0, Float(height / 2), 0)
        body.addChildNode(rack)

        // Equipment bays on the front face, spaced to fit the rack's height.
        let bayCount = max(1, min(8, Int(height / 0.3)))
        for index in 0..<bayCount {
            let bay = SCNNode(geometry: SCNBox(width: width * 0.83, height: 0.02, length: 0.01, chamferRadius: 0))
            bay.geometry?.materials = [constantMaterial(BlueprintPalette.cyanTrim.withAlphaComponent(0.6))]
            bay.simdPosition = SIMD3(0, Float(height * (Double(index) + 0.75) / Double(bayCount + 1)), Float(depth / 2 + 0.005))
            body.addChildNode(bay)
        }

        let ledColor: PlatformColor = activeCount > recorder.totalChannels ? .systemRed
            : activeCount == recorder.totalChannels ? .systemOrange : .systemGreen
        let led = SCNNode(geometry: SCNSphere(radius: 0.035))
        led.geometry?.materials = [constantMaterial(ledColor)]
        led.simdPosition = SIMD3(Float(width / 2 - 0.08), Float(max(height - 0.1, height / 2)), Float(depth / 2 + 0.01))
        body.addChildNode(led)

        if showLabel {
            let lines = [
                recorder.name,
                recorder.ipAddress.isEmpty ? "No IP" : recorder.ipAddress,
                "\(activeCount)/\(recorder.totalChannels) Ch · \(recorder.storageCapacityTB.formatted()) TB",
            ]
            node.addChildNode(labelNode(lines: lines, at: SIMD3(0, Float(height + 0.7), 0)))
        }
        return node
    }

    /// An office device: a small box at its mount height on a thin stand, with a label.
    private func officeDeviceNode(_ device: OfficeDevice, walls: [WallSegment], selected: Bool, showLabel: Bool) -> SCNNode {
        // Each kind gets its own model (printer, phone, wall TV, ceiling access point…).
        let model = OfficeDeviceModel.build(device, walls: walls, selected: selected)
        let node = model.node
        node.name = "device:\(device.id.uuidString)"
        if showLabel {
            let lines = [device.name, device.kindTitle, device.ipAddress.isEmpty ? "No IP" : device.ipAddress]
            node.addChildNode(labelNode(lines: lines, at: model.labelAnchor))
        }
        return node
    }

    // MARK: Labels

    /// A camera-facing label rendered from SwiftUI. Labels draw on top of geometry and are
    /// excluded from the camera-feed preview.
    private func labelNode(lines: [String], at position: SIMD3<Float>) -> SCNNode {
        let key = lines.joined(separator: "\n")
        let image = labelImageCache[key] ?? {
            let renderer = ImageRenderer(content: BlueprintLabel(lines: lines))
            renderer.scale = 3
            let image = renderer.platformImage ?? PlatformImage()
            labelImageCache[key] = image
            return image
        }()

        let metersPerPoint: CGFloat = 0.011
        let plane = SCNPlane(width: image.size.width * metersPerPoint, height: image.size.height * metersPerPoint)
        let material = constantMaterial(.white)
        material.diffuse.contents = image
        material.readsFromDepthBuffer = false
        material.writesToDepthBuffer = false
        plane.materials = [material]

        let node = SCNNode(geometry: plane)
        node.simdPosition = position
        // Anchor at the bottom edge so labels grow upward when scaled with zoom, instead of
        // sliding down over the camera or rack they describe.
        node.simdPivot = simd_float4x4(translation: SIMD3(0, -Float(plane.height) / 2, 0))
        node.constraints = [SCNBillboardConstraint()]
        node.renderingOrder = 100
        node.categoryBitMask = BlueprintCategory.overlay
        labelNodes.append(node)
        return node
    }

    // MARK: Helpers

    private func lineNode(_ segments: [(SIMD3<Float>, SIMD3<Float>)], color: PlatformColor) -> SCNNode {
        guard !segments.isEmpty else { return SCNNode() }
        var vertices: [SCNVector3] = []
        vertices.reserveCapacity(segments.count * 2)
        for (a, b) in segments {
            vertices.append(SCNVector3(a))
            vertices.append(SCNVector3(b))
        }
        let indices = (0..<Int32(vertices.count)).map { $0 }
        let geometry = SCNGeometry(sources: [SCNGeometrySource(vertices: vertices)],
                                   elements: [SCNGeometryElement(indices: indices, primitiveType: .line)])
        let material = constantMaterial(color)
        material.writesToDepthBuffer = false
        geometry.materials = [material]
        let node = SCNNode(geometry: geometry)
        node.renderingOrder = 2
        return node
    }

    private func pairs(_ points: [SIMD3<Float>]) -> [(SIMD3<Float>, SIMD3<Float>)] {
        Array(zip(points, points.dropFirst()))
    }

    private func constantMaterial(_ color: PlatformColor) -> SCNMaterial {
        let material = SCNMaterial()
        material.lightingModel = .constant
        material.diffuse.contents = color
        return material
    }

    private func litMaterial(_ color: PlatformColor) -> SCNMaterial {
        let material = SCNMaterial()
        material.lightingModel = .blinn
        material.diffuse.contents = color
        material.specular.contents = PlatformColor(white: 0.25, alpha: 1)
        // A little self-illumination keeps faces turned away from both lights from going black.
        material.emission.contents = color.scaled(by: 0.35)
        return material
    }
}

extension simd_float4x4 {
    init(translation t: SIMD3<Float>) {
        self = matrix_identity_float4x4
        columns.3 = SIMD4(t.x, t.y, t.z, 1)
    }
}

/// SwiftUI view rendered into 3D billboard labels.
private struct BlueprintLabel: View {
    let lines: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
                Text(line)
                    .font(index == 0 ? .system(size: 12, weight: .semibold) : .system(size: 10, design: index == lines.count - 1 ? .monospaced : .default))
                    .foregroundStyle(Color(platformColor: index == 0 ? BlueprintPalette.wallCap : BlueprintPalette.cyanTrim))
            }
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 4)
        .background(Color(platformColor: BlueprintPalette.background).opacity(0.85), in: RoundedRectangle(cornerRadius: 5))
        .overlay(RoundedRectangle(cornerRadius: 5).stroke(Color(platformColor: BlueprintPalette.cyanTrim).opacity(0.6), lineWidth: 1))
        .fixedSize()
    }
}

