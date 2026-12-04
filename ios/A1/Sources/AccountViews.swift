import A1Kit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The "Perfil" tab (web: Settings & account): who you are, Guardar cuenta (guests),
/// Editar perfil, Contraseña, Dispositivos, Tokens de API, Configuración, and Cerrar sesión.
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
              Label {
                Text("Guardar cuenta")
                  .foregroundStyle(.primary)
                  .fontWeight(.medium)
              } icon: {
                Image(systemName: "person.crop.circle.badge.checkmark")
                  .foregroundStyle(Color.accentColor)
              }
            }
          } footer: {
            Text("Una cuenta de invitado no tiene contraseña: si cerrás sesión no vas a poder volver a entrar.")
          }
        }

        Section {
          NavigationLink(value: Nav.ProfileRoute.editProfile) {
            Label { Text("Editar perfil").foregroundStyle(.primary) } icon: { Image(systemName: "person") }
          }
          if !me.guest {
            NavigationLink(value: Nav.ProfileRoute.password) {
              Label { Text("Contraseña").foregroundStyle(.primary) } icon: { Image(systemName: "key") }
            }
          }
          NavigationLink(value: Nav.ProfileRoute.devices) {
            Label { Text("Dispositivos").foregroundStyle(.primary) } icon: { Image(systemName: "laptopcomputer.and.iphone") }
          }
          NavigationLink(value: Nav.ProfileRoute.aiAssistants) {
            Label { Text("Asistentes de IA").foregroundStyle(.primary) } icon: { Image(systemName: "sparkles") }
          }
          NavigationLink(value: Nav.ProfileRoute.apiTokens) {
            Label { Text("Tokens de API").foregroundStyle(.primary) } icon: { Image(systemName: "key.horizontal") }
          }
          NavigationLink(value: Nav.ProfileRoute.settings) {
            Label { Text("Configuración").foregroundStyle(.primary) } icon: { Image(systemName: "gearshape") }
          }
        }

        if me.isSuperAdmin {
          Section {
            Button { nav.admin = true } label: {
              Label { Text("Administración").foregroundStyle(.primary) } icon: { Image(systemName: "chart.bar.xaxis") }
            }
            .a1PlainListButtons()
            .accessibilityIdentifier("open-admin")
          } footer: {
            Text("Métricas del producto y gestión de cuentas.")
          }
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
        case .devices: DevicesSettingsView()
        case .aiAssistants: AiAssistantsSettingsView()
        case .apiTokens: ApiTokensSettingsView()
        case .shortcuts: KeyboardShortcutsView()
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
  @State private var pickedPhoto: PhotosPickerItem?
  @State private var photoBusy = false
  @State private var message: String?
  @State private var error: String?

  var body: some View {
    if let me = store.me {
      AccountForm(title: "Editar perfil", message: $message, error: $error) {
        Section {
          HStack(spacing: 14) {
            Avatar(profile: me.profile, size: 56)
            VStack(alignment: .leading, spacing: 6) {
              PhotosPicker(selection: $pickedPhoto, matching: .images) {
                Text(me.avatarVersion == nil ? "Agregar foto" : "Cambiar foto")
                  .font(.subheadline.weight(.medium))
              }
              .disabled(photoBusy)

              if me.avatarVersion != nil {
                Button("Quitar foto", role: .destructive) {
                  removePhoto()
                }
                .font(.caption)
                .buttonStyle(.borderless)
                .disabled(photoBusy)
              }
            }
            Spacer()
            if photoBusy { ProgressView() }
          }
          .padding(.vertical, 4)
        } header: {
          Text("Foto")
        } footer: {
          Text("Se recorta automáticamente en un cuadrado para mostrarla a las personas con las que compartís proyectos.")
        }

        Section {
          TextField("Nombre visible", text: $displayName)
          if me.guest {
            LabeledContent("Usuario", value: "@\(me.username)")
          } else {
            TextField("Usuario", text: $username).noAutocapitalization().autocorrectionDisabled()
          }
        } footer: {
          Text("Las personas con las que compartís proyectos ven tu nombre y tu usuario.")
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
      .onChange(of: pickedPhoto) { _, item in
        guard let item else { return }
        Task { await uploadPhoto(item) }
      }
    }
  }

  private func uploadPhoto(_ item: PhotosPickerItem) async {
    photoBusy = true
    defer {
      photoBusy = false
      pickedPhoto = nil
    }
    do {
      guard let raw = try await item.loadTransferable(type: Data.self),
            let jpeg = AvatarImage.prepareJPEG(from: raw) else {
        error = "No pudimos procesar esa imagen. Probá con otro archivo."
        return
      }
      try await store.uploadAvatar(data: jpeg, contentType: "image/jpeg")
      message = "Foto actualizada"
    } catch let e {
      error = (e as? LocalizedError)?.errorDescription ?? "No pudimos guardar tu foto. Probá de nuevo."
    }
  }

  private func removePhoto() {
    photoBusy = true
    Task {
      defer { photoBusy = false }
      do {
        try await store.removeAvatar()
        message = "Foto quitada"
      } catch let e {
        error = (e as? LocalizedError)?.errorDescription ?? "No pudimos quitar tu foto."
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
  @State private var fields = GuestAccountFields.Values()
  @State private var message: String?
  @State private var error: String?

  var body: some View {
    AccountForm(title: "Guardar cuenta", message: $message, error: $error) {
      GuestAccountFields(values: $fields, onSubmit: save)
      Section {
        Button("Guardar cuenta", action: save)
          .disabled(!fields.isValid)
      }
    }
  }

  private func save() {
    guard fields.isValid else { return }
    run("Cuenta guardada", message: $message, error: $error) {
      try await store.upgradeGuest(username: fields.cleanUsername, password: fields.password, email: fields.cleanEmail)
      nav.profilePath = []
    }
  }
}

/// Username, password and optional email that turn the guest into a regular account. Shared by
/// Perfil → Guardar cuenta and the guest onboarding (web: GuestUpgradeForm).
struct GuestAccountFields: View {
  struct Values {
    var username = ""
    var password = ""
    var email = ""

    var cleanUsername: String { username.trimmingCharacters(in: .whitespaces) }
    var cleanEmail: String? {
      let email = email.trimmingCharacters(in: .whitespaces)
      return email.isEmpty ? nil : email
    }
    /// The server's own checks (taken, reserved `guest_` prefix…) come back as errors on save.
    var isValid: Bool { !cleanUsername.isEmpty && password.count >= 8 }
  }

  @Binding var values: Values
  var onSubmit: () -> Void = {}
  @FocusState private var focus: Field?

  private enum Field { case username, password, email }

  var body: some View {
    Section {
      TextField("Usuario", text: $values.username)
        .noAutocapitalization()
        .autocorrectionDisabled()
        .textContentType(.username)
        .focused($focus, equals: .username)
        .submitLabel(.next)
        .onSubmit { focus = .password }
        .accessibilityIdentifier("account.username")
      SecureField("Contraseña (mínimo 8 caracteres)", text: $values.password)
        .textContentType(.newPassword)
        .focused($focus, equals: .password)
        .submitLabel(.next)
        .onSubmit { focus = .email }
        .accessibilityIdentifier("account.password")
      TextField("Correo electrónico (opcional)", text: $values.email)
        .noAutocapitalization()
        .autocorrectionDisabled()
        .textContentType(.emailAddress)
        #if os(iOS)
        .keyboardType(.emailAddress)
        #endif
        .focused($focus, equals: .email)
        .submitLabel(.done)
        .onSubmit(onSubmit)
        .accessibilityIdentifier("account.email")
    } footer: {
      Text("Tus proyectos, tareas y proyectos compartidos quedan igual. El correo es opcional y privado.")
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
        Text("Al menos 8 caracteres. Se cerrará la sesión en tus otros dispositivos; los tokens de API siguen funcionando.")
      }
      Section {
        Button("Cambiar contraseña") {
          Task {
            do {
              let revoked = try await store.changePassword(current: current, new: new)
              current = ""; new = ""
              message = revoked > 0
                ? "Contraseña cambiada. Se cerró la sesión en tus otros dispositivos (\(revoked))."
                : "Contraseña cambiada"
            } catch let e {
              error = (e as? LocalizedError)?.errorDescription ?? e.localizedDescription
            }
          }
        }
        .disabled(current.isEmpty || new.count < 8)
      }
    }
  }
}

/// Full native parity with the web's /settings: Cuenta (email + password), Preferencias (theme, density,
/// completed tasks, start view), Dispositivos, Tokens de API, Ayuda y versión, and Zona de peligro (export + delete).
struct SettingsView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @AppStorage("a1.theme") private var themeRaw = AppTheme.system.rawValue
  @AppStorage("a1.density") private var densityRaw = AppDensity.comfortable.rawValue
  @AppStorage(ProjectNotesStyle.defaultKey) private var defaultNotesStyleRaw = ProjectNotesStyle.list.rawValue

  @State private var emailDraft = ""
  @State private var emailLoaded = false
  @State private var message: String?
  @State private var error: String?
  @State private var exporting = false
  @State private var exportDoc: AccountExportDocument?
  @State private var showExporter = false
  @State private var deleting = false

  var body: some View {
    if let me = store.me {
      AccountForm(title: "Configuración", message: $message, error: $error) {
        // MARK: Cuenta
        if !me.guest {
          Section {
            TextField("nombre@ejemplo.com", text: $emailDraft)
              .noAutocapitalization()
              .autocorrectionDisabled()
              .textContentType(.emailAddress)
              #if os(iOS)
              .keyboardType(.emailAddress)
              #endif
            Button("Guardar correo") {
              let clean = emailDraft.trimmingCharacters(in: .whitespaces)
              run("Correo guardado", message: $message, error: $error) {
                try await store.updateMe(MeUpdate(email: .some(clean.isEmpty ? nil : clean)))
              }
            }
            .disabled(emailDraft.trimmingCharacters(in: .whitespaces) == (me.email ?? ""))

            NavigationLink(value: Nav.ProfileRoute.password) {
              Label { Text("Cambiar contraseña").foregroundStyle(.primary) } icon: { Image(systemName: "key") }
            }
          } header: {
            Text("Cuenta")
          } footer: {
            Text("El correo es opcional y privado: nunca se muestra a otras personas.")
          }
        }

        // MARK: Preferencias
        Section {
          Picker("Tema", selection: $themeRaw) {
            ForEach(AppTheme.allCases) { theme in
              Text(theme.label).tag(theme.rawValue)
            }
          }
          Picker("Densidad", selection: $densityRaw) {
            ForEach(AppDensity.allCases) { density in
              Text(density.label).tag(density.rawValue)
            }
          }
          Picker("Notas en proyectos", selection: $defaultNotesStyleRaw) {
            ForEach(ProjectNotesStyle.allCases) { style in
              Text(style.label).tag(style.rawValue)
            }
          }
          Picker("Tareas completadas", selection: Binding(
            get: { me.defaultCompleted },
            set: { mode in run(nil, message: $message, error: $error) { try await store.updateMe(MeUpdate(defaultCompleted: mode)) } }
          )) {
            ForEach(CompletedMode.allCases, id: \.self) { Text($0.shortLabel).tag($0) }
          }
          Picker("Abrir al iniciar", selection: Binding(
            get: { me.startView },
            set: { view in run(nil, message: $message, error: $error) { try await store.updateMe(MeUpdate(startView: view)) } }
          )) {
            Text("Último proyecto").tag(StartView.last)
            Text("Hoy").tag(StartView.today)
            Text("Próximos").tag(StartView.upcoming)
            Text("Asignadas a mí").tag(StartView.assigned)
          }
          Button("Personalizar Inicio…") { nav.sheet = .customizeHome }
        } header: {
          Text("Preferencias")
        } footer: {
          Text("Tareas completadas y Abrir al iniciar se sincronizan en todos tus dispositivos. Tema, Densidad, Notas en proyectos e Inicio son locales de este dispositivo.")
        }

        // MARK: Seguridad y acceso
        Section("Seguridad y acceso") {
          NavigationLink(value: Nav.ProfileRoute.devices) {
            Label { Text("Dispositivos").foregroundStyle(.primary) } icon: { Image(systemName: "laptopcomputer.and.iphone") }
          }
          NavigationLink(value: Nav.ProfileRoute.aiAssistants) {
            Label { Text("Asistentes de IA").foregroundStyle(.primary) } icon: { Image(systemName: "sparkles") }
          }
          NavigationLink(value: Nav.ProfileRoute.apiTokens) {
            Label { Text("Tokens de API").foregroundStyle(.primary) } icon: { Image(systemName: "key.horizontal") }
          }
        }

        // MARK: Ayuda y versión
        Section("Ayuda") {
          #if os(macOS)
          NavigationLink(value: Nav.ProfileRoute.shortcuts) {
            Label { Text("Atajos de teclado").foregroundStyle(.primary) } icon: { Image(systemName: "keyboard") }
          }
          #endif
          LabeledContent("Versión de la app", value: appVersionLabel)
        }

        // MARK: Zona de peligro
        Section {
          Button {
            Task { await prepareExport() }
          } label: {
            HStack {
              Label { Text("Exportar datos (JSON)").foregroundStyle(.primary) } icon: { Image(systemName: "square.and.arrow.up") }
              Spacer()
              if exporting { ProgressView() }
            }
          }
          .disabled(exporting)

          Button(role: .destructive) {
            deleting = true
          } label: {
            Label("Eliminar cuenta…", systemImage: "trash")
          }
          .foregroundStyle(.red)
        } header: {
          Text("Zona de peligro")
        } footer: {
          Text("La exportación incluye tu perfil, proyectos, tareas y nombres de tokens (nunca contraseñas ni secretos).")
        }
      }
      .onAppear {
        guard !emailLoaded else { return }
        emailDraft = me.email ?? ""
        emailLoaded = true
      }
      .onChange(of: me.email) { _, updated in
        emailDraft = updated ?? ""
      }
      .sheet(isPresented: $deleting) { DeleteAccountSheet() }
      .fileExporter(
        isPresented: $showExporter,
        document: exportDoc,
        contentType: .json,
        defaultFilename: exportFilename
      ) { result in
        switch result {
        case .success:
          nav.show("Datos exportados")
        case let .failure(err):
          if (err as NSError).code != NSUserCancelledError {
            error = err.localizedDescription
          }
        }
      }
    }
  }

  private var appVersionLabel: String {
    let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.1.0"
    let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "1"
    return "\(short) (\(build))"
  }

  private var exportFilename: String {
    "a1-todo-export-\(DueDates.today())"
  }

  private func prepareExport() async {
    exporting = true
    defer { exporting = false }
    do {
      let data = try await store.exportAccount()
      exportDoc = AccountExportDocument(data: data)
      showExporter = true
    } catch let e {
      error = (e as? LocalizedError)?.errorDescription ?? "No se pudieron exportar tus datos. Probá de nuevo."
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
              ForEach(preview.transfers, id: \.projectId) { Text("“\($0.projectName)” → \($0.to.name)") }
            }
          }
          if !preview.deletes.isEmpty {
            Section("Se eliminan") {
              ForEach(preview.deletes, id: \.projectId) { d in
                Text("“\(d.projectName)” · \(d.taskCount) \(d.taskCount == 1 ? "tarea" : "tareas")")
              }
            }
          }
          if !preview.leaves.isEmpty {
            Section("Salís de") { ForEach(preview.leaves, id: \.projectId) { Text("“\($0.projectName)”") } }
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
