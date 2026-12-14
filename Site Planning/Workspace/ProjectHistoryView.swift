import SwiftUI

/// Toolbar button showing who created and changed the project, newest first.
struct ProjectHistoryButton: View {
    var store: ProjectStore
    @State private var isPresented = false

    var body: some View {
        Button("History", systemImage: "clock.arrow.circlepath") { isPresented = true }
            .help("Who created and changed this project")
            .popover(isPresented: $isPresented, arrowEdge: .bottom) {
                ProjectHistoryList(activity: store.activity)
                    .frame(width: 380, height: 420)
            }
    }
}

struct ProjectHistoryList: View {
    var activity: [ProjectActivity]

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Project History").font(.headline).padding()
            Divider()
            if activity.isEmpty {
                ContentUnavailableView("No Changes Yet", systemImage: "clock",
                                       description: Text("Changes appear here with the name and employee ID of whoever made them."))
            } else {
                List(activity.reversed()) { entry in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack {
                            Text(entry.name).fontWeight(.semibold)
                            Text(entry.employeeID).font(.caption.monospaced()).foregroundStyle(.secondary)
                            Spacer()
                            Text(entry.at, format: .dateTime.month(.abbreviated).day().hour().minute())
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Text(entry.summary).font(.callout)
                    }
                    .padding(.vertical, 2)
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }
}
