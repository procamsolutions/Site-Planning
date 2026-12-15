import SwiftUI

/// Shows the workspace once the app is unlocked; before that, sign-up / sign-in, the email
/// code, and the choice of the free week or a license key. Once the license has worked here,
/// a lapse makes projects read-only instead of hiding them.
struct LicenseGate<Content: View>: View {
    @State private var license = LicenseManager.shared
    @ViewBuilder var content: () -> Content

    var body: some View {
        Group {
            if license.isUnlocked || license.isReadOnly {
                content()
                    .safeAreaInset(edge: .top, spacing: 0) { LicenseBanner(license: license) }
            } else {
                LicenseWelcomeView(license: license)
            }
        }
        .task {
            ProjectStore.editingAllowed = { !LicenseManager.shared.isReadOnly }
            license.startRefreshing()
        }
    }
}

/// Above the workspace: why projects are read-only and how to fix it, or a warning a few days
/// before the license would stop working. Nothing when all is well.
struct LicenseBanner: View {
    var license: LicenseManager
    @State private var enteringKey = false

    var body: some View {
        if let message {
            HStack(spacing: 12) {
                Image(systemName: license.isReadOnly ? "lock.fill" : "clock.badge.exclamationmark")
                VStack(alignment: .leading, spacing: 2) {
                    Text(message)
                    if let error = license.lastError { Text(error).foregroundStyle(.red) }
                }
                Spacer()
                if license.isReadOnly || isTrial {
                    Button("Enter License Key…") { enteringKey = true }
                }
                Link(isTrial ? "Buy a Key…" : "Buy or Renew…", destination: LicenseConfig.purchasePage)
                if !isTrial {
                    Button("Try Again") { Task { await license.retry() } }
                        .disabled(license.isWorking)
                }
            }
            .font(.callout)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .background(license.isReadOnly ? Color.red.opacity(0.12) : Color.orange.opacity(0.14))
            .sheet(isPresented: $enteringKey) {
                if let account = license.account {
                    KeyEntrySheet(license: license, account: account)
                }
            }
            .onChange(of: license.isUnlocked) { _, unlocked in if unlocked { enteringKey = false } }
        }
    }

    private var isTrial: Bool {
        if case .licensed(_, let token) = license.phase { token.isTrial } else { false }
    }

    private var message: String? {
        switch license.phase {
        case .readOnly(_, let reason):
            return "Read-only. \(reason) You can still open, view and export projects."
        case .licensed(_, let token) where license.endsSoon:
            let date = token.expiresAt.formatted(date: .abbreviated, time: .omitted)
            let when = token.isTrial ? "Your free week ends \(date)."
                : license.isOffline ? "Auvren needs to reach the internet by \(date) to keep your license active."
                : "Your license runs out \(date)."
            return "\(when) After that, projects open read-only until it’s renewed."
        default:
            return nil
        }
    }
}

/// Enter a key without leaving the project (from the read-only banner).
private struct KeyEntrySheet: View {
    var license: LicenseManager
    var account: LicenseAccount
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ChooseLicenseForm(license: license, account: account, reason: nil)
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
            }
        }
        .padding(24)
        .frame(width: 480)
    }
}

struct LicenseWelcomeView: View {
    var license: LicenseManager

    var body: some View {
        HStack(spacing: 0) {
            BrandPanel()
                .frame(minWidth: 320, idealWidth: 440, maxWidth: 520)
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Group {
                        switch license.phase {
                        case .signedOut: SignInForm(license: license)
                        case .verifying(let account): VerifyForm(license: license, account: account)
                        case .needsLicense(let account, let reason): ChooseLicenseForm(license: license, account: account, reason: reason)
                        case .licensed, .readOnly: EmptyView()
                        }
                    }
                    if let error = license.lastError {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .foregroundStyle(.red)
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(.red.opacity(0.1), in: RoundedRectangle(cornerRadius: 10))
                    }
                }
                .frame(maxWidth: 440)
                .padding(.horizontal, 40)
                .padding(.vertical, 56)
                .frame(maxWidth: .infinity)
            }
            .background(.background)
        }
        .disabled(license.isWorking)
        .overlay { if license.isWorking { ProgressView().controlSize(.large) } }
        .tint(AuvrenBrand.orange)
    }
}

/// Auvren's colors, from the website.
enum AuvrenBrand {
    static let orange = Color(red: 1.0, green: 0.416, blue: 0.169)   // #FF6A2B
    static let amber = Color(red: 1.0, green: 0.71, blue: 0.278)     // #FFB547
    static let graphite = Color(red: 0.051, green: 0.055, blue: 0.063) // #0D0E10
}

/// The left side of the welcome screen: the mark, a line about the app and what it does.
private struct BrandPanel: View {
    var body: some View {
        ZStack(alignment: .topLeading) {
            AuvrenBrand.graphite
            // Two soft glows in the brand colors.
            RadialGradient(colors: [AuvrenBrand.orange.opacity(0.45), .clear], center: .bottomLeading, startRadius: 10, endRadius: 520)
            RadialGradient(colors: [AuvrenBrand.amber.opacity(0.22), .clear], center: .topTrailing, startRadius: 10, endRadius: 420)
            VStack(alignment: .leading, spacing: 28) {
                HStack(spacing: 10) {
                    AuvrenMark().frame(width: 34, height: 34)
                    Text("AUVREN").font(.system(size: 17, weight: .semibold)).tracking(4)
                }
                Spacer()
                VStack(alignment: .leading, spacing: 10) {
                    Text("Your installation, before the first cable.")
                        .font(.system(size: 30, weight: .bold))
                        .fixedSize(horizontal: false, vertical: true)
                    Text("CCTV planning for installers")
                        .font(.title3)
                        .foregroundStyle(.white.opacity(0.65))
                }
                VStack(alignment: .leading, spacing: 12) {
                    feature("viewfinder", "Camera coverage and DORI ranges")
                    feature("cable.connector", "Cable routes and equipment documentation")
                    feature("cube", "3D walk-through from any floor plan")
                    feature("doc.richtext", "PDF and CSV installation packages")
                }
                Spacer()
                Text("7 days free · then monthly or yearly")
                    .font(.callout)
                    .foregroundStyle(.white.opacity(0.55))
            }
            .padding(40)
        }
        .foregroundStyle(.white)
        .environment(\.colorScheme, .dark)
    }

    private func feature(_ symbol: String, _ text: String) -> some View {
        Label {
            Text(text).foregroundStyle(.white.opacity(0.85))
        } icon: {
            Image(systemName: symbol).foregroundStyle(AuvrenBrand.amber).frame(width: 22)
        }
    }
}

/// The Auvren mark: two view planes meeting at one apex, crossed by a horizon line.
struct AuvrenMark: View {
    var body: some View {
        Canvas { context, size in
            let s = min(size.width, size.height) / 32
            func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x * s, y: y * s) }
            var right = Path(); right.move(to: p(16, 4.5)); right.addLine(to: p(27, 27)); right.addLine(to: p(20.8, 27)); right.addLine(to: p(16, 16.6)); right.closeSubpath()
            var left = Path(); left.move(to: p(16, 4.5)); left.addLine(to: p(5, 27)); left.addLine(to: p(11.2, 27)); left.addLine(to: p(16, 16.6)); left.closeSubpath()
            context.fill(right, with: .color(AuvrenBrand.orange))
            context.fill(left, with: .color(AuvrenBrand.amber.opacity(0.92)))
            var horizon = Path(); horizon.move(to: p(8.6, 21.1)); horizon.addLine(to: p(23.4, 21.1))
            context.stroke(horizon, with: .color(.white), style: StrokeStyle(lineWidth: 2.2 * s, lineCap: .round))
        }
        .accessibilityHidden(true)
    }
}

/// A large text field with a label above it.
private struct LabeledField<Field: View>: View {
    let title: String
    @ViewBuilder var field: () -> Field
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.callout.weight(.medium)).foregroundStyle(.secondary)
            field()
                .textFieldStyle(.plain)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(.quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 9))
                .overlay(RoundedRectangle(cornerRadius: 9).stroke(.quaternary))
        }
    }
}

private struct SignInForm: View {
    var license: LicenseManager
    @State private var creating = true
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            VStack(alignment: .leading, spacing: 6) {
                Text(creating ? "Create your account" : "Welcome back").font(.system(size: 26, weight: .bold))
                Text(creating
                     ? "Start your free week. Your name and employee ID appear next to the changes you make in projects."
                     : "Sign in with the email your license key is assigned to.")
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Picker("", selection: $creating) {
                Text("Create Account").tag(true)
                Text("Sign In").tag(false)
            }
            .pickerStyle(.segmented)
            .labelsHidden()

            if creating {
                LabeledField(title: "Name") { TextField("Your full name", text: $name).textContentType(.name) }
            }
            LabeledField(title: "Email") {
                TextField("Your work email", text: $email)
                    .textContentType(.emailAddress)
                    #if os(iOS)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    #endif
                    .autocorrectionDisabled()
            }
            LabeledField(title: "Password") {
                SecureField(creating ? "At least 10 characters" : "Your password", text: $password)
                    .textContentType(creating ? .newPassword : .password)
            }

            Button { submit() } label: {
                Text(creating ? "Create Account" : "Sign In").frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .keyboardShortcut(.defaultAction)
            .disabled(email.isEmpty || password.isEmpty || (creating && name.isEmpty))

            if !creating {
                Link("Forgot your password?", destination: LicenseConfig.accountPage).font(.callout)
            }
        }
    }

    private func submit() {
        Task {
            if creating { await license.signUp(name: name, email: email, password: password) }
            else { await license.signIn(email: email, password: password) }
            password = ""
        }
    }
}

private struct VerifyForm: View {
    var license: LicenseManager
    var account: LicenseAccount
    @State private var code = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Image(systemName: "envelope.badge.fill").font(.system(size: 34)).foregroundStyle(.tint)
            Text("Check your email").font(.system(size: 26, weight: .bold))
            Text("We sent a 6-digit code to \(account.email). Enter it to verify your email address.")
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            LabeledField(title: "6-digit code") {
                TextField("000000", text: $code)
                    .textContentType(.oneTimeCode)
                    .font(.system(size: 22, weight: .semibold, design: .monospaced))
            }
            Button { Task { await license.verify(code: code) } } label: { Text("Verify Email").frame(maxWidth: .infinity) }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .keyboardShortcut(.defaultAction)
                .disabled(code.count < 6)
            HStack {
                Button("Send a New Code") { Task { await license.resendCode() } }
                Spacer()
                Button("Use a Different Account") { Task { await license.signOut() } }
            }
            .buttonStyle(.link)
        }
    }
}

private struct ChooseLicenseForm: View {
    var license: LicenseManager
    var account: LicenseAccount
    var reason: String?
    @State private var key = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Welcome, \(account.name)").font(.system(size: 26, weight: .bold))
                Text("\(account.email) · Employee ID \(account.employeeID)")
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }

            if let reason {
                Label(reason, systemImage: "info.circle.fill")
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
                    .fixedSize(horizontal: false, vertical: true)
            }

            OptionCard {
                VStack(alignment: .leading, spacing: 10) {
                    Label("Try it free for 7 days", systemImage: "gift.fill").font(.headline)
                    Text("One free week per person and per computer. No key or card needed.")
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Button("Start Free Week") { Task { await license.startTrial() } }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.large)
                }
            }

            OptionCard {
                VStack(alignment: .leading, spacing: 10) {
                    Label("Enter a license key", systemImage: "key.fill").font(.headline)
                    Text("Monthly and yearly keys look like AUV-M-… or AUV-Y-…. A key works only for the email it’s assigned to.")
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    TextField("AUV-Y-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX", text: $key)
                        .font(.body.monospaced())
                        .textFieldStyle(.plain)
                        .padding(10)
                        .background(.quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
                        .autocorrectionDisabled()
                    HStack {
                        Button("Activate") { Task { await license.activate(key: key) } }
                            .buttonStyle(.borderedProminent)
                            .disabled(key.trimmingCharacters(in: .whitespaces).count < 20)
                        Spacer()
                        Link("Buy a Key", destination: LicenseConfig.purchasePage)
                        Link("Manage Keys", destination: LicenseConfig.accountPage)
                    }
                }
            }

            Button("Sign Out") { Task { await license.signOut() } }
                .buttonStyle(.link)
        }
    }
}

/// A rounded card for one way to get going.
private struct OptionCard<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        content()
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(18)
            .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).stroke(.quaternary))
    }
}

/// Account › Account & License…: who's signed in, the plan, and moving the key off this computer.
struct AccountLicenseView: View {
    @State private var license = LicenseManager.shared
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Account & License").font(.title2.bold())
            if let account = license.account {
                Grid(alignment: .leading, verticalSpacing: 8) {
                    GridRow { Text("Name").foregroundStyle(.secondary); Text(account.name) }
                    GridRow { Text("Email").foregroundStyle(.secondary); Text(account.email) }
                    GridRow { Text("Employee ID").foregroundStyle(.secondary); Text(account.employeeID).monospaced().textSelection(.enabled) }
                    if let plan = license.phase.planDescription {
                        GridRow { Text("License").foregroundStyle(.secondary); Text(plan) }
                    }
                }
            }
            if let error = license.lastError { Text(error).foregroundStyle(.red) }
            HStack {
                if license.licenseKey != nil {
                    Button("Deactivate This Computer") { Task { await license.deactivate() } }
                        .help("Frees this computer’s place on your key so you can use it on another one")
                }
                Link("Manage Keys…", destination: LicenseConfig.accountPage)
                Spacer()
                Button("Sign Out") { Task { await license.signOut(); dismiss() } }
                Button("Done") { dismiss() }.keyboardShortcut(.defaultAction)
            }
        }
        .padding(24)
        .frame(minWidth: 460)
        .disabled(license.isWorking)
    }
}
