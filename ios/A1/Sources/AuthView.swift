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
  @FocusState private var focus: Field?

  enum Mode { case signIn, signUp }
  enum Field { case username, password }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField("Usuario", text: $username)
            .textContentType(.username)
            .noAutocapitalization()
            .autocorrectionDisabled()
            .focused($focus, equals: .username)
            .submitLabel(.next)
            .onSubmit { focus = .password }
          SecureField("Contraseña", text: $password)
            .textContentType(mode == .signIn ? .password : .newPassword)
            .focused($focus, equals: .password)
            .submitLabel(.go)
            .onSubmit(submit)
        } footer: {
          if let error {
            Text(error).foregroundStyle(.red)
          } else if mode == .signUp {
            Text("Mínimo 8 caracteres.")
          }
        }

        Section {
          Button(action: submit) {
            HStack {
              Text(mode == .signIn ? "Iniciar sesión" : "Crear cuenta")
              Spacer()
              if busy { ProgressView() }
            }
          }
          .disabled(busy || username.isEmpty || password.isEmpty)

          Button(mode == .signIn ? "¿No tenés cuenta? Crear una" : "Ya tengo cuenta") {
            mode = mode == .signIn ? .signUp : .signIn
            error = nil
          }
        }

        Section {
          Button("Probar como invitado", action: guest)
            .disabled(busy)
        } footer: {
          Text("Crea una cuenta temporal con algunas tareas de ejemplo. Podés guardarla después.")
        }
      }
      .a1FormStyle()
      #if os(macOS)
      .frame(maxWidth: 420)
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      #endif
      .navigationTitle("A1")
    }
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
