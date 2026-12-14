import SceneKit
import simd

/// Builds a recognizable 3D model of an office device for the blueprint: a printer on its
/// cabinet, a desk phone with handset and keypad, a workstation desk with monitor and tower,
/// a ceiling access point, a wall-mounted TV, and so on.
///
/// Models are built in a local frame where +y is up and +z is the device's front. Wall-mounted
/// devices sit flush on the face of the nearest full wall and face away from it; other devices
/// stand at their plan position and, when near a wall, turn their back to it.
enum OfficeDeviceModel {
    /// How a device is installed, which decides its support and where it sits.
    enum Mount: Equatable {
        case wall, ceiling, surface
    }

    struct Built {
        let node: SCNNode
        /// Where the device's label goes (just above the model).
        let labelAnchor: SIMD3<Float>
        /// True when a wall-mounted device found a wall to hang on.
        let isOnWall: Bool
    }

    static func mount(for device: OfficeDevice) -> Mount {
        switch device.kind {
        case .accessPoint: .ceiling
        case .speaker: device.mountingHeightMeters >= 2.3 ? .ceiling : .wall
        case .accessControl, .intercom, .display, .networkSwitch: .wall
        default: .surface
        }
    }

    /// The model, in floor coordinates (the returned node sits at the floor's origin).
    static func build(_ device: OfficeDevice, walls: [WallSegment], selected: Bool) -> Built {
        let mount = mount(for: device)
        let h = Float(max(device.mountingHeightMeters, 0))
        let wall = mount == .ceiling ? nil
            : nearestWallFace(to: device.position, walls: walls, within: mount == .wall ? 1.2 : 0.8)

        let root = SCNNode()
        let rig = SCNNode()
        let origin = mount == .wall ? (wall?.face ?? device.position) : device.position
        rig.simdPosition = BlueprintGeometry.scenePoint(origin)
        if let wall {
            // Local +z (the front) maps to (sin θ, 0, cos θ); point it along the wall's outward normal.
            rig.simdOrientation = simd_quatf(angle: Float(atan2(wall.normal.dx, wall.normal.dy)), axis: SIMD3(0, 1, 0))
        }
        root.addChildNode(rig)

        let m = Materials(selected: selected)
        let onWall = mount == .wall && wall != nil
        let top: Float
        switch device.kind {
        case .printer: top = printer(rig, h, m)
        case .ipPhone: top = phone(rig, h, m)
        case .workstation: top = workstation(rig, h, m)
        case .accessPoint: top = accessPoint(rig, h, m)
        case .networkSwitch: top = networkSwitch(rig, h, m, onWall: onWall)
        case .router: top = router(rig, h, m)
        case .modem: top = modem(rig, h, m)
        case .accessControl: top = cardReader(rig, h, m, onWall: onWall)
        case .intercom: top = intercom(rig, h, m, onWall: onWall)
        case .display: top = display(rig, h, m, onWall: onWall)
        case .speaker: top = mount == .ceiling ? ceilingSpeaker(rig, h, m) : wallSpeaker(rig, h, m, onWall: onWall)
        case .server: top = serverCabinet(rig, h, m)
        case .ups: top = ups(rig, h, m)
        case .kiosk: top = kiosk(rig, h, m)
        case .posTerminal: top = posTerminal(rig, h, m)
        case .other: top = genericDevice(rig, h, m)
        }

        // Floor ring marks the device's spot on the plan, like the cameras' rings.
        let ringColor = selected ? BlueprintPalette.selection : BlueprintPalette.officeDevice.withAlphaComponent(0.7)
        let ring = SCNNode(geometry: SCNTorus(ringRadius: selected ? 0.4 : 0.3, pipeRadius: 0.01))
        ring.geometry?.materials = [constant(ringColor)]
        ring.simdPosition = BlueprintGeometry.scenePoint(device.position, height: 0.01)
        ring.categoryBitMask = BlueprintCategory.overlay
        root.addChildNode(ring)

        return Built(node: root, labelAnchor: rig.simdPosition + SIMD3(0, top + 0.3, 0), isOnWall: onWall)
    }

    // MARK: Wall placement

    /// The point on the face of the nearest full wall within `limit` meters, and the face's
    /// outward direction (toward the device).
    static func nearestWallFace(to p: CGPoint, walls: [WallSegment], within limit: CGFloat) -> (face: CGPoint, normal: CGVector)? {
        var best: (face: CGPoint, normal: CGVector, distance: CGFloat)?
        for wall in walls where wall.kind == .fullWall {
            let dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y
            let lengthSquared = dx * dx + dy * dy
            guard lengthSquared > 0 else { continue }
            let t = min(max(((p.x - wall.start.x) * dx + (p.y - wall.start.y) * dy) / lengthSquared, 0), 1)
            let foot = CGPoint(x: wall.start.x + dx * t, y: wall.start.y + dy * t)
            let distance = hypot(p.x - foot.x, p.y - foot.y)
            guard distance < limit, distance < (best?.distance ?? .infinity) else { continue }
            let normal: CGVector
            if distance > 0.001 {
                normal = CGVector(dx: (p.x - foot.x) / distance, dy: (p.y - foot.y) / distance)
            } else {
                // Placed right on the wall line: pick one side.
                let length = lengthSquared.squareRoot()
                normal = CGVector(dx: -dy / length, dy: dx / length)
            }
            let half = CGFloat(wall.thicknessMeters / 2)
            best = (CGPoint(x: foot.x + normal.dx * half, y: foot.y + normal.dy * half), normal, distance)
        }
        return best.map { ($0.face, $0.normal) }
    }

    // MARK: Devices

    /// Printer on a low cabinet: paper drawer, output slot, scanner lid and a lit control panel.
    private static func printer(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        if h > 0.05 { box(p, 0.5, h, 0.46, [0, h / 2, 0], m.support(0x3A4656)) }
        box(p, 0.46, 0.26, 0.42, [0, h + 0.13, 0], m.body(0xDCE3EA), chamfer: 0.01)
        box(p, 0.47, 0.05, 0.43, [0, h + 0.285, 0], m.body(0xEEF2F6), chamfer: 0.01)
        box(p, 0.42, 0.075, 0.01, [0, h + 0.055, 0.212], m.part(0xB9C3CE))   // paper drawer
        box(p, 0.34, 0.035, 0.01, [0, h + 0.19, 0.212], m.part(0x1E242C))    // output slot
        let panel = box(p, 0.15, 0.02, 0.08, [0.13, h + 0.32, 0.17], m.part(0x2A323D))
        panel.simdOrientation = simd_quatf(angle: 0.45, axis: SIMD3(1, 0, 0))
        box(panel, 0.1, 0.004, 0.05, [-0.015, 0.011, 0], m.glow(0x4FA8F0))
        return h + 0.34
    }

    /// Desk phone: sloped body with screen and keypad, handset on the left.
    private static func phone(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        table(p, top: h, w: 0.45, d: 0.35, m.support(0x3E4E63))
        box(p, 0.2, 0.035, 0.2, [0, h + 0.0175, 0], m.body(0x2A323D), chamfer: 0.008)
        let face = box(p, 0.2, 0.025, 0.19, [0, h + 0.06, 0], m.body(0x2A323D), chamfer: 0.008)
        face.simdOrientation = simd_quatf(angle: 0.45, axis: SIMD3(1, 0, 0))   // front edge lower
        box(face, 0.09, 0.004, 0.055, [0.03, 0.014, -0.045], m.glow(0x6FC3F5))  // screen
        for row in 0..<4 {
            for column in 0..<3 {
                box(face, 0.018, 0.005, 0.012,
                    [0.005 + Float(column) * 0.025, 0.014, 0.01 + Float(row) * 0.019], m.part(0xB9C3CE))
            }
        }
        let handset = SCNNode(geometry: SCNCapsule(capRadius: 0.022, height: 0.2))
        handset.geometry?.materials = [m.body(0x232A33)]
        handset.simdPosition = SIMD3(-0.07, 0.028, 0)
        handset.simdOrientation = simd_quatf(angle: .pi / 2, axis: SIMD3(1, 0, 0))
        face.addChildNode(handset)
        return h + 0.14
    }

    /// Desk with a monitor, keyboard and mouse, and a tower PC on the floor beside it.
    private static func workstation(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        table(p, top: h, w: 1.2, d: 0.6, m.support(0x3E4E63))
        box(p, 0.22, 0.012, 0.16, [0, h + 0.006, -0.17], m.body(0x2A323D))          // monitor foot
        box(p, 0.045, 0.2, 0.03, [0, h + 0.11, -0.2], m.body(0x2A323D))             // neck
        box(p, 0.58, 0.35, 0.03, [0, h + 0.32, -0.17], m.body(0x161B22), chamfer: 0.006)
        box(p, 0.55, 0.32, 0.004, [0, h + 0.32, -0.154], m.glow(0x2F6FA8))          // screen
        box(p, 0.44, 0.018, 0.14, [0, h + 0.009, 0.1], m.body(0x2A323D), chamfer: 0.004)
        box(p, 0.41, 0.004, 0.11, [0, h + 0.019, 0.1], m.part(0x59636F))            // keys
        box(p, 0.06, 0.025, 0.1, [0.32, h + 0.0125, 0.1], m.body(0x2A323D), chamfer: 0.012)
        // Tower beside the desk.
        let towerX: Float = h > 0.3 ? 0.4 : 0.75
        box(p, 0.2, 0.44, 0.45, [towerX, 0.22, -0.05], m.body(0x232A33), chamfer: 0.008)
        box(p, 0.012, 0.012, 0.004, [towerX, 0.39, 0.177], m.glow(0x5FE3FF))
        return h + 0.5
    }

    /// Ceiling access point: a flat white puck on a small mounting plate, with a status ring.
    private static func accessPoint(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        cylinder(p, 0.045, 0.02, [0, h + 0.01, 0], m.part(0x8FA3B8))
        cylinder(p, 0.11, 0.035, [0, h - 0.0175, 0], m.body(0xE9EFF6))
        let ring = SCNNode(geometry: SCNTorus(ringRadius: 0.07, pipeRadius: 0.004))
        ring.geometry?.materials = [m.glow(0x3FC8B8)]
        ring.simdPosition = SIMD3(0, h - 0.036, 0)
        p.addChildNode(ring)
        cylinder(p, 0.014, 0.003, [0, h + 0.001, 0], m.glow(0x3FC8B8))   // logo light, visible from above
        return h + 0.02
    }

    /// 1U switch with two rows of ports, on a wall bracket or a two-post rack.
    private static func networkSwitch(_ p: SCNNode, _ h: Float, _ m: Materials, onWall: Bool) -> Float {
        let rail = m.support(0x4A5A6E)
        let frontZ: Float
        let top: Float
        if onWall {
            box(p, 0.52, 0.3, 0.01, [0, h, 0.005], rail)                       // back plate
            for side: Float in [-1, 1] {
                box(p, 0.01, 0.3, 0.32, [side * 0.255, h, 0.16], rail)
            }
            frontZ = 0.31
            top = h + 0.15
        } else {
            let postHeight = h + 0.3
            for side: Float in [-1, 1] {
                box(p, 0.03, postHeight, 0.06, [side * 0.25, postHeight / 2, 0], rail)
                box(p, 0.08, 0.02, 0.4, [side * 0.25, 0.01, 0], rail)
            }
            frontZ = 0.15
            top = postHeight
        }
        box(p, 0.44, 0.044, 0.3, [0, h, frontZ - 0.15], m.body(0x2A323D))
        for row in 0..<2 {
            for port in 0..<12 {
                let x = -0.17 + Float(port) * 0.024 + Float(port / 6) * 0.01
                box(p, 0.016, 0.012, 0.004, [x, h + 0.008 - Float(row) * 0.016, frontZ + 0.001], m.part(0x0B0E12))
            }
        }
        for led in 0..<4 {
            box(p, 0.006, 0.006, 0.004, [0.17 + Float(led) * 0.012, h + 0.008, frontZ + 0.001], m.glow(0x4CE38A))
        }
        return top
    }

    /// Small router: flat box with front lights and two antennas.
    private static func router(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        cabinet(p, top: h, w: 0.45, d: 0.35, m.support(0x3A4656))
        box(p, 0.3, 0.045, 0.2, [0, h + 0.0225, 0], m.body(0x232A33), chamfer: 0.008)
        for led in 0..<5 {
            box(p, 0.008, 0.006, 0.004, [-0.1 + Float(led) * 0.03, h + 0.03, 0.101], m.glow(0x4CE38A))
        }
        for side: Float in [-1, 1] {
            let antenna = cylinder(p, 0.007, 0.18, [side * 0.12, h + 0.13, -0.09], m.body(0x232A33))
            antenna.simdOrientation = simd_quatf(angle: -side * 0.2, axis: SIMD3(0, 0, 1))
        }
        return h + 0.24
    }

    /// Upright cable modem on its foot, with a column of lights on the front edge.
    private static func modem(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        cabinet(p, top: h, w: 0.4, d: 0.3, m.support(0x3A4656))
        box(p, 0.1, 0.012, 0.15, [0, h + 0.006, 0], m.body(0xDCE3EA))
        box(p, 0.055, 0.22, 0.17, [0, h + 0.122, 0], m.body(0xE9EFF6), chamfer: 0.01)
        for led in 0..<4 {
            box(p, 0.008, 0.008, 0.004, [0, h + 0.18 - Float(led) * 0.025, 0.086], m.glow(0x5FE3FF))
        }
        return h + 0.24
    }

    /// Slim card reader: dark plate, keypad and a green status light.
    private static func cardReader(_ p: SCNNode, _ h: Float, _ m: Materials, onWall: Bool) -> Float {
        let back: Float = onWall ? 0 : post(p, to: h + 0.08, m)
        box(p, 0.05, 0.13, 0.022, [0, h, back + 0.011], m.body(0x20262E), chamfer: 0.006)
        box(p, 0.036, 0.045, 0.003, [0, h - 0.035, back + 0.023], m.part(0x59636F))
        let light = cylinder(p, 0.014, 0.003, [0, h + 0.03, back + 0.023], m.glow(0x4CE38A))
        light.simdOrientation = simd_quatf(angle: .pi / 2, axis: SIMD3(1, 0, 0))
        return h + 0.07
    }

    /// Door station: metal plate with camera, speaker grille and a lit call button.
    private static func intercom(_ p: SCNNode, _ h: Float, _ m: Materials, onWall: Bool) -> Float {
        let back: Float = onWall ? 0 : post(p, to: h + 0.12, m)
        box(p, 0.13, 0.22, 0.03, [0, h, back + 0.015], m.body(0xA9B4C0), chamfer: 0.008)
        let lens = SCNNode(geometry: SCNSphere(radius: 0.012))
        lens.geometry?.materials = [m.part(0x0B0E12)]
        lens.simdPosition = SIMD3(0, h + 0.075, back + 0.03)
        p.addChildNode(lens)
        for (radius, y, material) in [(Float(0.035), Float(0.015), m.part(0x2A323D)), (0.018, -0.06, m.glow(0x3FC8B8))] {
            let disc = cylinder(p, radius, 0.005, [0, h + y, back + 0.032], material)
            disc.simdOrientation = simd_quatf(angle: .pi / 2, axis: SIMD3(1, 0, 0))
        }
        return h + 0.11
    }

    /// 55" flat screen on a wall bracket, or on a floor stand away from walls.
    private static func display(_ p: SCNNode, _ h: Float, _ m: Materials, onWall: Bool) -> Float {
        let back: Float
        if onWall {
            box(p, 0.3, 0.2, 0.05, [0, h, 0.025], m.support(0x4A5A6E))
            back = 0.05
        } else {
            box(p, 0.7, 0.03, 0.45, [0, 0.015, 0], m.support(0x2A323D))
            box(p, 0.08, h, 0.06, [0, h / 2, 0], m.support(0x2A323D))
            back = 0.03
        }
        box(p, 1.24, 0.72, 0.035, [0, h, back + 0.0175], m.body(0x161B22), chamfer: 0.006)
        box(p, 1.2, 0.68, 0.004, [0, h, back + 0.036], m.glow(0x2E6FB0))
        return h + 0.36
    }

    /// Round ceiling speaker: white trim ring around a perforated grille, flush with the ceiling.
    /// The grille shows on both faces so it reads from the usual top-down view too.
    private static func ceilingSpeaker(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        cylinder(p, 0.125, 0.02, [0, h - 0.01, 0], m.body(0xE9EFF6))
        for y: Float in [0.001, -0.021] {
            cylinder(p, 0.1, 0.002, [0, h + y, 0], m.part(0xAEB8C4))
            for radius: Float in [0.035, 0.07] {
                let ring = SCNNode(geometry: SCNTorus(ringRadius: CGFloat(radius), pipeRadius: 0.003))
                ring.geometry?.materials = [m.part(0x7F8C9A)]
                ring.simdPosition = SIMD3(0, h + y, 0)
                p.addChildNode(ring)
            }
        }
        return h + 0.02
    }

    /// Box speaker with woofer and tweeter, on a wall bracket or a stand.
    private static func wallSpeaker(_ p: SCNNode, _ h: Float, _ m: Materials, onWall: Bool) -> Float {
        let back: Float
        if onWall {
            box(p, 0.04, 0.04, 0.05, [0, h, 0.025], m.support(0x8FA3B8))
            back = 0.05
        } else {
            cylinder(p, 0.2, 0.02, [0, 0.01, 0], m.support(0x2A323D))
            cylinder(p, 0.018, h - 0.14, [0, (h - 0.14) / 2, 0], m.support(0x8FA3B8))
            back = -0.08
        }
        box(p, 0.18, 0.28, 0.16, [0, h, back + 0.08], m.body(0x232A33), chamfer: 0.01)
        for (radius, y) in [(Float(0.06), Float(-0.05)), (0.022, 0.08)] {
            let driver = cylinder(p, radius, 0.006, [0, h + y, back + 0.162], m.part(0x0B0E12))
            driver.simdOrientation = simd_quatf(angle: .pi / 2, axis: SIMD3(1, 0, 0))
        }
        return h + 0.14
    }

    /// Server cabinet with a smoked glass door and lit servers inside.
    private static func serverCabinet(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        let height = max(h + 0.3, 0.6)
        let frame = m.body(0x1C232D)
        box(p, 0.6, 0.05, 0.8, [0, 0.025, 0], frame)
        box(p, 0.6, 0.02, 0.8, [0, height - 0.01, 0], frame)
        for side: Float in [-1, 1] {
            box(p, 0.02, height, 0.8, [side * 0.29, height / 2, 0], frame)
        }
        box(p, 0.56, height, 0.02, [0, height / 2, -0.39], frame)
        let count = max(Int((height - 0.2) / 0.12), 1)
        for index in 0..<count {
            let y = 0.12 + Float(index) * 0.11
            box(p, 0.48, 0.085, 0.7, [0, y, -0.01], m.part(0x39434F))
            box(p, 0.012, 0.012, 0.004, [0.2, y, 0.341], m.glow(0x5FE3FF))
            box(p, 0.012, 0.012, 0.004, [0.17, y, 0.341], m.glow(0x4CE38A))
        }
        let glass = SCNMaterial()
        glass.lightingModel = .blinn
        glass.diffuse.contents = PlatformColor(hex: 0x2A3A4E)
        glass.transparency = 0.35
        box(p, 0.56, height - 0.07, 0.01, [0, height / 2, 0.395], glass)
        return height
    }

    /// Tower UPS with a small display and power button; on a shelf if mounted up high.
    private static func ups(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        let base = max(h - 0.2, 0)
        table(p, top: base, w: 0.35, d: 0.55, m.support(0x3E4E63))
        box(p, 0.16, 0.4, 0.45, [0, base + 0.2, 0], m.body(0x1E242C), chamfer: 0.01)
        box(p, 0.07, 0.035, 0.004, [0, base + 0.32, 0.226], m.glow(0x6FC3F5))
        let button = cylinder(p, 0.01, 0.004, [0, base + 0.26, 0.226], m.glow(0x4CE38A))
        button.simdOrientation = simd_quatf(angle: .pi / 2, axis: SIMD3(1, 0, 0))
        return base + 0.4
    }

    /// Freestanding digital-signage totem with a portrait screen.
    private static func kiosk(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        let height = max(h, 1.0)
        box(p, 0.5, 0.04, 0.4, [0, 0.02, 0], m.support(0x2A323D))
        box(p, 0.56, height - 0.04, 0.07, [0, 0.04 + (height - 0.04) / 2, 0], m.body(0x20262E), chamfer: 0.01)
        let screenHeight = min(0.9, height * 0.55)
        box(p, 0.5, screenHeight, 0.004, [0, height - 0.06 - screenHeight / 2, 0.036], m.glow(0x2F6FA8))
        return height
    }

    /// Checkout terminal on a counter: tilted touch screen and a card reader.
    private static func posTerminal(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        table(p, top: h, w: 0.6, d: 0.4, m.support(0x3E4E63))
        box(p, 0.14, 0.03, 0.14, [0, h + 0.015, -0.05], m.body(0x232A33))
        box(p, 0.04, 0.1, 0.03, [0, h + 0.08, -0.07], m.body(0x232A33))
        let screen = box(p, 0.3, 0.21, 0.025, [0, h + 0.2, -0.06], m.body(0x161B22), chamfer: 0.005)
        screen.simdOrientation = simd_quatf(angle: -0.3, axis: SIMD3(1, 0, 0))   // tipped back
        box(screen, 0.28, 0.19, 0.004, [0, 0, 0.0135], m.glow(0x4FA8F0))
        box(p, 0.08, 0.025, 0.15, [0.2, h + 0.0125, 0.08], m.body(0x232A33), chamfer: 0.006)
        box(p, 0.06, 0.004, 0.07, [0.2, h + 0.027, 0.1], m.part(0x59636F))
        box(p, 0.05, 0.004, 0.03, [0.2, h + 0.027, 0.04], m.glow(0x6FC3F5))
        return h + 0.32
    }

    /// Anything else: a rounded box with a status light.
    private static func genericDevice(_ p: SCNNode, _ h: Float, _ m: Materials) -> Float {
        cabinet(p, top: h, w: 0.4, d: 0.35, m.support(0x3A4656))
        box(p, 0.25, 0.18, 0.2, [0, h + 0.09, 0], m.body(0x3FC8B8), chamfer: 0.02)
        box(p, 0.012, 0.012, 0.004, [0.09, h + 0.14, 0.101], m.glow(0x4CE38A))
        return h + 0.18
    }

    // MARK: Supports

    /// A small table or desk whose top is at `top` (skipped for devices on the floor).
    private static func table(_ p: SCNNode, top: Float, w: Float, d: Float, _ material: SCNMaterial) {
        guard top > 0.08 else { return }
        box(p, w, 0.03, d, [0, top - 0.015, 0], material)
        let legHeight = top - 0.03
        for x: Float in [-1, 1] {
            for z: Float in [-1, 1] {
                box(p, 0.035, legHeight, 0.035, [x * (w / 2 - 0.03), legHeight / 2, z * (d / 2 - 0.03)], material)
            }
        }
    }

    /// A closed low cabinet or credenza whose top is at `top` (for network gear and other
    /// small boxes that usually sit on a shelf rather than a desk).
    private static func cabinet(_ p: SCNNode, top: Float, w: Float, d: Float, _ material: SCNMaterial) {
        guard top > 0.08 else { return }
        box(p, w, top, d, [0, top / 2, 0], material, chamfer: 0.006)
    }

    /// A pedestal post for a wall device with no wall nearby. Returns the post's front face.
    private static func post(_ p: SCNNode, to height: Float, _ m: Materials) -> Float {
        box(p, 0.25, 0.02, 0.25, [0, 0.01, 0], m.support(0x2A323D))
        box(p, 0.08, height, 0.08, [0, height / 2, 0], m.support(0x4A5A6E))
        return 0.04
    }

    // MARK: Geometry

    @discardableResult
    private static func box(_ parent: SCNNode, _ w: Float, _ h: Float, _ d: Float, _ center: SIMD3<Float>,
                            _ material: SCNMaterial, chamfer: Float = 0.003) -> SCNNode {
        let geometry = SCNBox(width: CGFloat(w), height: CGFloat(h), length: CGFloat(d),
                              chamferRadius: CGFloat(min(chamfer, min(w, h, d) / 2)))
        geometry.materials = [material]
        let node = SCNNode(geometry: geometry)
        node.simdPosition = center
        parent.addChildNode(node)
        return node
    }

    /// A vertical cylinder centered on `center`.
    @discardableResult
    private static func cylinder(_ parent: SCNNode, _ radius: Float, _ height: Float, _ center: SIMD3<Float>,
                                 _ material: SCNMaterial) -> SCNNode {
        let geometry = SCNCylinder(radius: CGFloat(radius), height: CGFloat(max(height, 0.001)))
        geometry.radialSegmentCount = 24
        geometry.materials = [material]
        let node = SCNNode(geometry: geometry)
        node.simdPosition = center
        parent.addChildNode(node)
        return node
    }

    private static func constant(_ color: PlatformColor) -> SCNMaterial {
        let material = SCNMaterial()
        material.lightingModel = .constant
        material.diffuse.contents = color
        return material
    }

    /// Shared materials. The device's main housing turns the selection color when selected;
    /// supports, details and lit screens keep their own colors.
    private struct Materials {
        let selected: Bool

        func body(_ hex: UInt32) -> SCNMaterial {
            OfficeDeviceModel.lit(selected ? BlueprintPalette.selection : PlatformColor(hex: hex))
        }
        func part(_ hex: UInt32) -> SCNMaterial { OfficeDeviceModel.lit(PlatformColor(hex: hex)) }
        func support(_ hex: UInt32) -> SCNMaterial { OfficeDeviceModel.lit(PlatformColor(hex: hex)) }
        func glow(_ hex: UInt32) -> SCNMaterial { OfficeDeviceModel.constant(PlatformColor(hex: hex)) }
    }

    private static func lit(_ color: PlatformColor) -> SCNMaterial {
        let material = SCNMaterial()
        material.lightingModel = .blinn
        material.diffuse.contents = color
        material.specular.contents = PlatformColor(white: 0.3, alpha: 1)
        // Same fill as the rest of the blueprint so faces away from the lights don't go black.
        material.emission.contents = color.scaled(by: 0.3)
        return material
    }
}
