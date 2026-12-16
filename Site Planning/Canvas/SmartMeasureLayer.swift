import SwiftUI

/// Dimension labels, the preview of a pending change, and the ringed target of an armed capture.
/// Labels show on selected walls always, and on every wall while Smart Measure is open, so ordinary
/// drawing stays uncluttered. Status is shown by an icon and a line style as well as color.
struct SmartMeasureLayer: View {
    var store: ProjectStore
    let projection: CanvasProjection

    var body: some View {
        let smart = store.smart
        let walls = store.floorProject.walls
        ZStack {
            if let pending = smart.pending {
                Path { path in
                    for w in pending.proposal.project.walls where pending.proposal.diff.changedWallIDs.contains(w.id) {
                        if let a = projection.toView(w.start), let b = projection.toView(w.end) { path.move(to: a); path.addLine(to: b) }
                    }
                }
                .stroke(Color.accentColor.opacity(0.8), style: StrokeStyle(lineWidth: 3, lineCap: .round, dash: [6, 5]))
            }
            if let session = smart.session {
                Path { path in
                    for id in session.target.ids {
                        guard session.target.kind == "wallLength", let w = walls.first(where: { $0.id == id }),
                              let a = projection.toView(w.start), let b = projection.toView(w.end) else { continue }
                        path.move(to: a); path.addLine(to: b)
                    }
                }
                .stroke(Color.orange.opacity(0.45), style: StrokeStyle(lineWidth: 11, lineCap: .round))
            }
            ForEach(Array(smart.highlight.enumerated()), id: \.offset) { _, p in
                if let v = projection.toView(p) {
                    Circle().strokeBorder(Color.orange, lineWidth: 3).frame(width: 22, height: 22).position(v)
                }
            }
            if smart.highlight.count == 2, let a = projection.toView(smart.highlight[0]), let b = projection.toView(smart.highlight[1]) {
                Path { $0.move(to: a); $0.addLine(to: b) }.stroke(Color.orange, style: StrokeStyle(lineWidth: 2, dash: [5, 4]))
            }
            ForEach(walls.filter { smart.isActive || store.selectedWallIDs.contains($0.id) }) { wall in
                if let a = projection.toView(wall.start), let b = projection.toView(wall.end) {
                    DimensionLabel(text: MeasurementParser.format(micrometers: Int64((wall.lengthMeters * 1e6).rounded()), unit: smart.unit),
                                   state: smart.labelState(for: wall.id))
                        .position(labelPosition(a, b))
                }
            }
        }
        .allowsHitTesting(false)
    }

    private func labelPosition(_ a: CGPoint, _ b: CGPoint) -> CGPoint {
        let mid = CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)
        let dx = b.x - a.x, dy = b.y - a.y, len = max(hypot(dx, dy), 1)
        return CGPoint(x: mid.x + (-dy / len) * 14, y: mid.y + (dx / len) * 14)
    }
}

struct DimensionLabel: View {
    let text: String
    let state: DimensionState

    var body: some View {
        HStack(spacing: 3) {
            if let icon { Image(systemName: icon).font(.system(size: 9, weight: .bold)) }
            Text(text).font(.system(size: 11, weight: .medium).monospacedDigit())
        }
        .padding(.horizontal, 6).padding(.vertical, 2)
        .background(.regularMaterial, in: Capsule())
        .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.7), style: StrokeStyle(lineWidth: 1, dash: dashed ? [3, 2] : [])))
        .foregroundStyle(state == .conflicting ? Color.orange : state == .estimated ? Color.secondary : Color.primary)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(text), \(spoken)")
    }

    private var dashed: Bool { state == .pending || state == .conflicting }
    private var icon: String? {
        switch state {
        case .verified: "checkmark.seal.fill"
        case .locked: "lock.fill"
        case .measured: "ruler"
        case .pending: "clock"
        case .conflicting: "exclamationmark.triangle.fill"
        case .estimated: nil
        }
    }
    private var spoken: String {
        switch state {
        case .estimated: "estimated"; case .measured: "measured"; case .verified: "verified"
        case .locked: "locked"; case .pending: "pending"; case .conflicting: "conflicting"
        }
    }
}
