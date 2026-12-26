import A1Kit
import SwiftUI

struct AuthView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var mode: Mode = .signIn
  @State private var username = ""
  @State private var password = ""
  @State private var busy = false
  @State private var error: String?
  /// "¿Olvidaste tu contraseña?" shows only once the server says it can email reset links.
  @State private var resetEnabled = false
  @FocusState private var focus: Field?

  enum Mode { case signIn, signUp }
  enum Field { case username, password }

  var body: some View {
    GeometryReader { geo in
      ScrollView {
        VStack(spacing: 28) {
          header
          VStack(spacing: 12) {
            fields
            if let error {
              Text(error)
                .font(.footnote)
                .foregroundStyle(.red)
                .frame(maxWidth: .infinity, alignment: .leading)
                .transition(.opacity)
            }
            primaryButton
            if mode == .signIn && resetEnabled { forgotLink }
          }
          orDivider
          guestButton
          modeToggle
        }
        .frame(maxWidth: 360)
        .padding(.horizontal, 24)
        .padding(.vertical, 32)
        // Centered vertically when it fits, scrolls when the keyboard or a small window squeezes it.
        .frame(maxWidth: .infinity, minHeight: geo.size.height)
      }
      .scrollBounceBehavior(.basedOnSize)
      #if os(iOS)
      .scrollDismissesKeyboard(.interactively)
      #endif
    }
    .background(Color.a1GroupedBackground.ignoresSafeArea())
    .animation(.smooth(duration: 0.2), value: mode)
    .animation(.smooth(duration: 0.2), value: error)
    .disabled(busy)
    .task { resetEnabled = await store.api.passwordResetEnabled() }
  }

  private var header: some View {
    VStack(spacing: 14) {
      Image("AppMark")
        .resizable()
        .frame(width: 64, height: 64)
        .clipShape(RoundedRectangle(cornerRadius: 15, style: .continuous))
        .shadow(color: .black.opacity(0.12), radius: 8, y: 3)
        .accessibilityHidden(true)
      VStack(spacing: 6) {
        Text(mode == .signIn ? "Te damos la bienvenida" : "Creá tu cuenta")
          .font(.title.bold())
          .accessibilityAddTraits(.isHeader)
          .contentTransition(.opacity)
        Text("Proyectos compartidos que se actualizan en vivo en cada dispositivo.")
          .font(.callout)
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
      }
      .multilineTextAlignment(.center)
    }
  }

  /// Username and password stacked in one rounded group, like the system's own sign-in sheets.
  private var fields: some View {
    VStack(spacing: 0) {
      TextField("Usuario", text: $username)
        .textContentType(.username)
        .noAutocapitalization()
        .autocorrectionDisabled()
        .focused($focus, equals: .username)
        .submitLabel(.next)
        .onSubmit { focus = .password }
        .authFieldPadding()
      Divider().padding(.leading, 16)
      SecureField("Contraseña", text: $password)
        .textContentType(mode == .signIn ? .password : .newPassword)
        .focused($focus, equals: .password)
        .submitLabel(.go)
        .onSubmit(submit)
        .authFieldPadding()
    }
    .textFieldStyle(.plain)
    .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(.separator.opacity(0.6)))
    .overlay(alignment: .bottomLeading) {
      if mode == .signUp, error == nil {
        Text("Mínimo 8 caracteres.")
          .font(.footnote)
          .foregroundStyle(.secondary)
          .padding(.leading, 4)
          .offset(y: 22)
          .transition(.opacity)
      }
    }
    .padding(.bottom, mode == .signUp && error == nil ? 22 : 0)
  }

  private var primaryButton: some View {
    Button(action: submit) {
      Text(mode == .signIn ? "Iniciar sesión" : "Crear cuenta")
        .fontWeight(.semibold)
        .frame(maxWidth: .infinity)
        .overlay(alignment: .trailing) {
          if busy { ProgressView().controlSize(.small).accessibilityHidden(true) }
        }
    }
    .buttonStyle(.glassProminent)
    .controlSize(.large)
    .keyboardShortcut(.defaultAction)
    .disabled(username.isEmpty || password.isEmpty)
  }

  /// Opens the web page that emails a reset link; the link itself opens in the browser too.
  private var forgotLink: some View {
    Link("¿Olvidaste tu contraseña?", destination: A1App.serverURL.appending(path: "forgot-password"))
      .font(.footnote)
      .foregroundStyle(.secondary)
      .accessibilityIdentifier("auth.forgotPassword")
  }

  private var orDivider: some View {
    HStack(spacing: 12) {
      Rectangle().fill(.separator).frame(height: 1)
      Text("o").font(.footnote).foregroundStyle(.secondary)
      Rectangle().fill(.separator).frame(height: 1)
    }
    .accessibilityHidden(true)
  }

  private var guestButton: some View {
    VStack(spacing: 8) {
      Button(action: guest) {
        Label("Probar como invitado", systemImage: "person.crop.circle.badge.plus")
          .frame(maxWidth: .infinity)
      }
      .buttonStyle(.glass)
      .controlSize(.large)
      Text("Sin registro. Te damos una cuenta temporal con tareas de ejemplo, y la podés guardar después.")
        .font(.footnote)
        .foregroundStyle(.secondary)
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
    }
  }

  private var modeToggle: some View {
    Button {
      mode = mode == .signIn ? .signUp : .signIn
      error = nil
    } label: {
      (Text(mode == .signIn ? "¿Primera vez acá? " : "¿Ya tenés una cuenta? ").foregroundStyle(.secondary)
        + Text(mode == .signIn ? "Crear cuenta" : "Iniciar sesión").fontWeight(.semibold).foregroundStyle(.tint))
        .font(.subheadline)
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("auth.toggleMode")
  }

  private func submit() {
    guard !busy, !username.isEmpty, !password.isEmpty else { return }
    run {
      if mode == .signIn {
        try await store.login(username: username.trimmingCharacters(in: .whitespaces), password: password)
      } else {
        try await store.signup(username: username.trimmingCharacters(in: .whitespaces), password: password)
      }
    }
  }

  private func guest() {
    // Set before signing in, so the app never flashes before the welcome takes its place.
    nav.guestOnboarding = true
    run {
      do {
        try await store.continueAsGuest()
      } catch {
        nav.guestOnboarding = false
        throw error
      }
    }
  }

  private func run(_ work: @escaping () async throws -> Void) {
    busy = true
    error = nil
    Task {
      do { try await work() } catch {
        self.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
      }
      busy = false
    }
  }
}

private extension View {
  func authFieldPadding() -> some View {
    padding(.horizontal, 16).frame(minHeight: 50)
  }
}
