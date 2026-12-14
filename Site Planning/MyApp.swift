import SwiftUI
#if os(macOS)
import AppKit
#endif

@main struct MyApp: App {
    #if os(macOS)
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    #endif

    init() {
        // Document apps show an Open panel at launch by default; cancelling it leaves no window,
        // which looks like the app failed to open. Skip the panel and start with a new project
        // instead (see AppDelegate). File > Open… still works as usual.
        UserDefaults.standard.register(defaults: ["NSShowAppCentricOpenPanelInsteadOfUntitledFile": false])
    }

    var body: some Scene {
        // DocumentGroup provides File > New / Open / Save / Save As / Revert, autosave and
        // versions for `.camplan` files.
        DocumentGroup(newDocument: { CamPlanDocument() }) { file in
            // Sign in and a free week or license key come first.
            LicenseGate {
                ContentView(store: file.document.store)
            }
            #if os(macOS)
            .frame(minWidth: 1000, minHeight: 640)
            #endif
        }
        #if os(macOS)
        .defaultSize(width: 1400, height: 900)
        #endif
        .commands {
            ExportCommands()
            #if os(macOS)
            AccountCommands()
            #endif
            #if os(macOS)
            // File › Import from iPhone or iPad: take a photo or scan with Continuity Camera.
            ImportFromDevicesCommands()
            #else
            // iPad hardware keyboard: Delete, Return and Esc on the canvas.
            CanvasKeyCommands()
            #endif
        }
        #if os(macOS)
        Window("Account & License", id: Self.accountWindowID) {
            AccountLicenseView()
        }
        .windowResizability(.contentSize)
        #endif
    }
}

#if os(macOS)
extension MyApp {
    /// The Account & License window (Site Planning › Account & License…).
    static let accountWindowID = "account"
}

struct AccountCommands: Commands {
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        CommandGroup(after: .appInfo) {
            Button("Account & License…") { openWindow(id: MyApp.accountWindowID) }
        }
    }
}

/// Opens a new untitled project at launch when nothing else did — no restored windows and no
/// `.camplan` file double-clicked in Finder — so the app always starts with a workspace.
final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        // Give state restoration and Finder "open file" events a moment to create their windows.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            Self.openNewProjectIfNoWindows()
        }
    }

    /// Clicking the Dock icon with no windows open also starts a new project.
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if !hasVisibleWindows { Self.openNewProjectIfNoWindows() }
        return true
    }

    private static func openNewProjectIfNoWindows() {
        let hasDocumentWindow = NSApp.windows.contains { $0.isVisible && $0.styleMask.contains(.titled) && !($0 is NSPanel) }
        guard !hasDocumentWindow else { return }
        // Same action as File > New (⌘N).
        NSApp.sendAction(#selector(NSDocumentController.newDocument(_:)), to: nil, from: nil)
    }
}

#endif

extension FocusedValues {
    /// The project in the key window, for menu commands.
    @Entry var projectStore: ProjectStore?
}

/// File > Export Installation Package…
struct ExportCommands: Commands {
    @FocusedValue(\.projectStore) private var store

    var body: some Commands {
        CommandGroup(after: .importExport) {
            Button("Export Installation Package…") {
                store?.isExportSheetPresented = true
            }
            .keyboardShortcut("e", modifiers: [.command, .shift])
            .disabled(store == nil)
        }
    }
}

#if !os(macOS)
/// Keyboard shortcuts for an iPad with a hardware keyboard (the Mac uses its own Delete and Esc
/// handling). Text fields handle these keys first, so typing isn't affected.
struct CanvasKeyCommands: Commands {
    @FocusedValue(\.projectStore) private var store

    var body: some Commands {
        CommandGroup(after: .pasteboard) {
            Button("Delete Selection") { store?.deleteSelection() }
                .keyboardShortcut(.delete, modifiers: [])
                .disabled(store?.selection == nil)
            Button("Finish Drawing") { store?.finishDrawingFromKeyboard() }
                .keyboardShortcut(.return, modifiers: [])
                .disabled(!(store?.isDrawingLine ?? false))
            Button("Cancel Drawing") { store?.cancelInProgressDrawing() }
                .keyboardShortcut(.escape, modifiers: [])
                .disabled(!(store?.isDrawingLine ?? false))
        }
    }
}
#endif
