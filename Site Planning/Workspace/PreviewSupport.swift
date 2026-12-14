// Not wrapped in `#if DEBUG`: #Preview blocks are compiled in Release builds too, and they
// reference this sample data.
import SwiftUI

extension ProjectStore {
    /// A populated sample project with a generated floor plan, for SwiftUI previews.
    static var preview: ProjectStore {
        var project = ProjectModel(name: "Warehouse Sample", canvasMode: .floorPlan, pixelsPerMeter: 50)
        project.floorPlanImageData = sampleFloorPlanPNG()

        let nvr = RecorderNode(name: "Main Rack NVR", position: CGPoint(x: 3, y: 3), ipAddress: "192.168.1.10", totalChannels: 8)
        var cameras = [
            CameraNode(name: "Cam 1", coverageAreaLabel: "Front Driveway", position: CGPoint(x: 22, y: 2),
                       panDegrees: 135, focalLengthMM: 2.8, ipAddress: "192.168.1.64"),
            CameraNode(name: "Cam 2", coverageAreaLabel: "Loading Bay", position: CGPoint(x: 22, y: 14),
                       panDegrees: 200, focalLengthMM: 4, resolution: .mp4, ipAddress: "192.168.1.65"),
            CameraNode(name: "Cam 3", coverageAreaLabel: "Office Hall", position: CGPoint(x: 8, y: 13),
                       panDegrees: -60, focalLengthMM: 6, ipAddress: "192.168.1.300"),
        ]
        for index in cameras.indices.prefix(2) {
            cameras[index].assignedRecorderID = nvr.id
            cameras[index].channelNumber = index + 1
        }

        var printer = OfficeDevice(name: "Office Printer", kind: .printer, position: CGPoint(x: 5, y: 12))
        printer.locationLabel = "Front Office"
        printer.ipAddress = "192.168.1.120"
        var phone = OfficeDevice(name: "Reception Phone", kind: .ipPhone, position: CGPoint(x: 2, y: 8))
        phone.ipAddress = "192.168.1.150"
        let accessPoint = OfficeDevice(name: "Access Point 1", kind: .accessPoint, position: CGPoint(x: 17, y: 6))

        project.recorders = [nvr]
        project.cameras = cameras
        project.devices = [printer, phone, accessPoint]
        project.walls = [
            WallSegment(start: CGPoint(x: 12, y: 0), end: CGPoint(x: 12, y: 8)),
            WallSegment(start: CGPoint(x: 12, y: 8), end: CGPoint(x: 12, y: 10), kind: .doorway),
            WallSegment(start: CGPoint(x: 0, y: 10), end: CGPoint(x: 9, y: 10)),
            WallSegment(start: CGPoint(x: 15, y: 16), end: CGPoint(x: 24, y: 16), kind: .lowFence),
        ]
        project.cableRuns = [
            CableRun(recorderID: nvr.id, cameraID: cameras[0].id,
                     waypoints: [nvr.position, CGPoint(x: 3, y: 1), CGPoint(x: 22, y: 1), cameras[0].position],
                     verticalRunMeters: 3),
            CableRun(recorderID: nvr.id, cameraID: cameras[1].id,
                     waypoints: [nvr.position, CGPoint(x: 3, y: 15), cameras[1].position],
                     cableType: .cat5e, verticalRunMeters: 3),
            CableRun(recorderID: nvr.id, deviceID: printer.id,
                     waypoints: [nvr.position, CGPoint(x: 5, y: 3), printer.position],
                     verticalRunMeters: printer.mountingHeightMeters),
        ]
        return ProjectStore(project: project)
    }

    /// A simple 24 × 16 m building outline at 50 px/m.
    private static func sampleFloorPlanPNG() -> Data? {
        let plan = Canvas { context, size in
            context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.white))
            let grid = Path { path in
                for x in stride(from: 0, through: size.width, by: 50) {
                    path.move(to: CGPoint(x: x, y: 0))
                    path.addLine(to: CGPoint(x: x, y: size.height))
                }
                for y in stride(from: 0, through: size.height, by: 50) {
                    path.move(to: CGPoint(x: 0, y: y))
                    path.addLine(to: CGPoint(x: size.width, y: y))
                }
            }
            context.stroke(grid, with: .color(.gray.opacity(0.15)), lineWidth: 1)
            context.stroke(Path(CGRect(x: 10, y: 10, width: size.width - 20, height: size.height - 20)),
                           with: .color(.black), lineWidth: 8)
            let rooms = Path { path in
                path.move(to: CGPoint(x: 600, y: 10))
                path.addLine(to: CGPoint(x: 600, y: 500))
                path.move(to: CGPoint(x: 10, y: 500))
                path.addLine(to: CGPoint(x: 450, y: 500))
            }
            context.stroke(rooms, with: .color(.black), lineWidth: 5)
        }
        .frame(width: 1200, height: 800)

        let renderer = ImageRenderer(content: plan)
        renderer.scale = 1
        guard let cgImage = renderer.cgImage else { return nil }
        return PlatformImage.make(cgImage: cgImage, size: CGSize(width: cgImage.width, height: cgImage.height)).pngRepresentation
    }
}
