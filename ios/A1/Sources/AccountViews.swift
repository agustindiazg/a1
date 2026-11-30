import A1Kit
import SwiftUI

/// The "Perfil" tab (web: the avatar's account drawer, as a page): who you are, then Guardar cuenta
/// (guests), Editar perfil, Contraseña, Configuración, and Cerrar sesión. Settings live only here.
struct ProfileView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav

  var body: some View {
    if let me = store.me {
      List {
        Section {
          HStack(spacing: 14) {
            Avatar(profile: me.profile, size: 60)
            VStack(alignment: .leading, spacing: 2) {
              Text(me.profile.name).font(.title3.weight(.semibold))
              Text(me.guest ? "Cuenta de invitado" : "@\(me.username)").foregroundStyle(.secondary)
            }
          }
          .padding(.vertical, 4)
        }

        if me.guest {
          Section {
            NavigationLink(value: Nav.ProfileRoute.saveAccount) {
              Label("Guardar cuenta", systemImage: "person.crop.circle.badge.checkmark")
                .foregroundStyle(Color.accentColor)
                .fontWeight(.medium)
            }
          } footer: {
            Text("Una cuenta de invitado no tiene contraseña: si cerrás sesión no vas a poder volver a entrar.")
          }
        }

        Section {
          NavigationLink(value: Nav.ProfileRoute.editProfile) { Label("Editar perfil", systemImage: "person") }
          if !me.guest {
            NavigationLink(value: Nav.ProfileRoute.password) { Label("Contraseña", systemImage: "key") }
          }
          NavigationLink(value: Nav.ProfileRoute.settings) { Label("Configuración", systemImage: "gearshape") }
        }

        Section {
          Button(role: .destructive) {
            if me.guest { nav.confirm = .guestSignOut } else { Task { await store.logout() } }
          } label: {
            Label("Cerrar sesión", systemImage: "rectangle.portrait.and.arrow.right")
          }
          .a1PlainListButtons()
          .foregroundStyle(.red)
        }
      }
      .a1ListStyle()
      .navigationTitle("Perfil")
      .navigationDestination(for: Nav.ProfileRoute.self) { route in
        switch route {
        case .saveAccount: SaveAccountView()
        case .editProfile: EditProfileView()
        case .password: PasswordView()
        case .settings: SettingsView()
        }
      }
    }
  }
}

/// Runs an account write and reports the result as an alert. Shared by the profile pages.
private struct AccountForm<Content: View>: View {
  let title: String
  @Binding var message: String?
  @Binding var error: String?
  @ViewBuilder let content: () -> Content

  var body: some View {
    Form(content: content)
      .a1FormStyle()
      .navigationTitle(title)
      .inlineNavigationTitle()
      .alert(message ?? "", isPresented: Binding(get: { message != nil }, set: { if !$0 { message = nil } })) {
        Button("OK", role: .cancel) {}
      }
      .alert("No se pudo guardar", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
        Button("OK", role: .cancel) {}
      } message: {
        Text(error ?? "")
      }
  }
}

@MainActor private func run(
  _ success: String?, message: Binding<String?>, error: Binding<String?>, _ work: @escaping () async throws -> Void
) {
  Task {
    do {
      try await work()
      message.wrappedValue = success
    } catch let e {
      error.wrappedValue = (e as? LocalizedError)?.errorDescription ?? e.localizedDescription
    }
  }
}

struct EditProfileView: View {
  @Environment(AppStore.self) private var store
  @State private var displayName = ""
  @State private var username = ""
  @State private var loaded = false
  @State private var message: String?
  @State private var error: String?

  var body: some View {
    if let me = store.me {
      AccountForm(title: "Editar perfil", message: $message, error: $error) {
        Section {
          TextField("Nombre visible", text: $displayName)
          if me.guest {
            LabeledContent("Usuario", value: "@\(me.username)")
          } else {
            TextField("Usuario", text: $username).noAutocapitalization().autocorrectionDisabled()
          }
        } footer: {
          Text("Las personas con las que compartís listas ven tu nombre y tu usuario.")
        }
        Section {
          Button("Guardar") { save(me) }
            .disabled(displayName == (me.displayName ?? "") && (me.guest || username == me.username))
        }
      }
      .onAppear {
        guard !loaded else { return }
        displayName = me.displayName ?? ""
        username = me.username
        loaded = true
      }
    }
  }

  private func save(_ me: Me) {
    let name = displayName.trimmingCharacters(in: .whitespaces)
    let update = MeUpdate(
      username: !me.guest && username != me.username ? username.trimmingCharacters(in: .whitespaces) : nil,
      displayName: name != (me.displayName ?? "") ? .some(name.isEmpty ? nil : name) : nil
    )
    run("Perfil guardado", message: $message, error: $error) { try await store.updateMe(update) }
  }
}

struct SaveAccountView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var username = ""
  @State private var password = ""
  @State private var message: String?
  @State private var error: String?

  var body: some View {
    AccountForm(title: "Guardar cuenta", message: $message, error: $error) {
      Section {
        TextField("Usuario", text: $username).noAutocapitalization().autocorrectionDisabled()
          .textContentType(.username)
        SecureField("Contraseña (mínimo 8 caracteres)", text: $password).textContentType(.newPassword)
      } footer: {
        Text("Tus listas, tareas y las listas compartidas quedan igual.")
      }
      Section {
        Button("Guardar cuenta") {
          run("Cuenta guardada", message: $message, error: $error) {
            try await store.upgradeGuest(username: username, password: password)
            nav.profilePath = []
          }
        }
        .disabled(username.isEmpty || password.count < 8)
      }
    }
  }
}

struct PasswordView: View {
  @Environment(AppStore.self) private var store
  @State private var current = ""
  @State private var new = ""
  @State private var message: String?
  @State private var error: String?

  var body: some View {
    AccountForm(title: "Contraseña", message: $message, error: $error) {
      Section {
        SecureField("Contraseña actual", text: $current).textContentType(.password)
        SecureField("Contraseña nueva", text: $new).textContentType(.newPassword)
      } footer: {
        Text("Al menos 8 caracteres. Se cerrará la sesión en tus otros dispositivos.")
      }
      Section {
        Button("Cambiar contraseña") {
          run("Contraseña cambiada", message: $message, error: $error) {
            try await store.changePassword(current: current, new: new)
            current = ""; new = ""
          }
        }
        .disabled(current.isEmpty || new.count < 8)
      }
    }
  }
}

/// Native subset of the web's /settings: Preferencias and Zona de peligro (delete account, which the
/// App Store requires in-app). Reached only from the Perfil tab.
struct SettingsView: View {
  @Environment(AppStore.self) private var store
  @State private var message: String?
  @State private var error: String?
  @State private var deleting = false

  var body: some View {
    if let me = store.me {
      AccountForm(title: "Configuración", message: $message, error: $error) {
        Section("Preferencias") {
          Picker("Tareas completadas", selection: Binding(
            get: { me.defaultCompleted },
            set: { mode in run(nil, message: $message, error: $error) { try await store.updateMe(MeUpdate(defaultCompleted: mode)) } }
          )) {
            ForEach(CompletedMode.allCases, id: \.self) { Text($0.label).tag($0) }
          }
          Picker("Abrir al iniciar", selection: Binding(
            get: { me.startView },
            set: { view in run(nil, message: $message, error: $error) { try await store.updateMe(MeUpdate(startView: view)) } }
          )) {
            Text("Última lista").tag(StartView.last)
            Text("Hoy").tag(StartView.today)
            Text("Próximos").tag(StartView.upcoming)
            Text("Asignadas a mí").tag(StartView.assigned)
          }
        }
        Section {
          Button("Eliminar cuenta…", role: .destructive) { deleting = true }
        } header: {
          Text("Zona de peligro")
        } footer: {
          Text("Exportar datos, dispositivos, notificaciones y tokens de API están en la versión web.")
        }
      }
      .sheet(isPresented: $deleting) { DeleteAccountSheet() }
    }
  }
}

/// Shows exactly what deleting the account does (GET /api/me/deletion-preview), then deletes it.
struct DeleteAccountSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  @State private var preview: DeletionPreview?
  @State private var password = ""
  @State private var error: String?
  @State private var busy = false

  var body: some View {
    NavigationStack {
      Form {
        if let preview {
          if !preview.transfers.isEmpty {
            Section("Pasan a otra persona") {
              ForEach(preview.transfers, id: \.listId) { Text("“\($0.listName)” → \($0.to.name)") }
            }
          }
          if !preview.deletes.isEmpty {
            Section("Se eliminan") {
              ForEach(preview.deletes, id: \.listId) { d in
                Text("“\(d.listName)” · \(d.taskCount) \(d.taskCount == 1 ? "tarea" : "tareas")")
              }
            }
          }
          if !preview.leaves.isEmpty {
            Section("Salís de") { ForEach(preview.leaves, id: \.listId) { Text("“\($0.listName)”") } }
          }
          Section {
            if store.me?.guest == false {
              SecureField("Contraseña", text: $password).textContentType(.password)
            }
            Button("Eliminar mi cuenta", role: .destructive) { delete(preview) }
              .disabled(busy || (store.me?.guest == false && password.isEmpty))
          } footer: {
            if let error { Text(error).foregroundStyle(.red) } else { Text("Esto no se puede deshacer.") }
          }
        } else {
          ProgressView()
        }
      }
      .a1SheetFrame(minWidth: 420, minHeight: 340)
      .navigationTitle("Eliminar cuenta")
      .inlineNavigationTitle()
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancelar", role: .cancel) { dismiss() } } }
      .task {
        do { preview = try await store.api.deletionPreview() } catch { self.error = error.localizedDescription }
      }
    }
  }

  private func delete(_ preview: DeletionPreview) {
    busy = true
    Task {
      do {
        try await store.deleteAccount(password: store.me?.guest == true ? nil : password, planToken: preview.planToken)
      } catch {
        self.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        busy = false
      }
    }
  }
}
