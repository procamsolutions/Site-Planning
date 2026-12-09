import SwiftUI
import AppKit

/// User accounts on a camera or recorder. The count field sets how many login slots there are.
struct DeviceLoginsSection: View {
    @Binding var logins: [DeviceLogin]
    /// Default role for the first slot, e.g. "Admin".
    var firstRole = "Admin"

    var body: some View {
        Section {
            LabeledContent("Number of Logins") {
                HStack(spacing: 6) {
                    TextField("Number of Logins", value: count, format: .number)
                        .labelsHidden()
                        .multilineTextAlignment(.trailing)
                        .frame(width: 50)
                    Stepper("Number of Logins", value: count, in: DeviceLogin.countRange)
                        .labelsHidden()
                }
            }
            ForEach($logins) { $login in
                let number = (logins.firstIndex { $0.id == login.id } ?? 0) + 1
                LoginRow(number: number, login: $login) {
                    logins.removeAll { $0.id == login.id }
                }
            }
        } header: {
            Text("User Logins")
        } footer: {
            Text("Saved in the project file, so share it only with people who should have these logins.")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private var count: Binding<Int> {
        Binding(
            get: { logins.loginCount },
            set: { newValue in
                let wasEmpty = logins.isEmpty
                logins.loginCount = newValue
                if wasEmpty, !logins.isEmpty, logins[0].role.isEmpty { logins[0].role = firstRole }
            }
        )
    }
}

/// One login: role, username and a password that's hidden until revealed.
private struct LoginRow: View {
    let number: Int
    @Binding var login: DeviceLogin
    let onDelete: () -> Void

    @State private var showsPassword = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Login \(number)")
                    .font(.callout.weight(.semibold))
                Spacer()
                Button("Remove Login \(number)", systemImage: "minus.circle", role: .destructive, action: onDelete)
                    .labelStyle(.iconOnly)
                    .buttonStyle(.borderless)
                    .help("Remove this login")
            }
            TextField("Role", text: $login.role, prompt: Text("Admin, Owner, Viewer…"))
            TextField("Username", text: $login.username, prompt: Text("admin"))
                .textContentType(.username)
                .autocorrectionDisabled()
            HStack(spacing: 6) {
                Group {
                    if showsPassword {
                        TextField("Password", text: $login.password)
                    } else {
                        SecureField("Password", text: $login.password)
                    }
                }
                .textContentType(.password)
                .autocorrectionDisabled()
                Button(showsPassword ? "Hide Password" : "Show Password",
                       systemImage: showsPassword ? "eye.slash" : "eye") { showsPassword.toggle() }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.borderless)
                    .help(showsPassword ? "Hide password" : "Show password")
                Button("Copy Password", systemImage: "doc.on.doc") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(login.password, forType: .string)
                }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
                .disabled(login.password.isEmpty)
                .help("Copy password")
            }
        }
        .padding(.vertical, 2)
    }
}
