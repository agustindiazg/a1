import A1Kit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The "Perfil" tab (web: Settings & account), and Perfil in the Mac and iPad sidebar: who you are, Guardar
/// cuenta (guests), Editar perfil, Contraseña, Dispositivos, Asistentes de IA, Tokens de API, Configuración,
/// Administración and Cerrar sesión, grouped like the system's Settings.
struct ProfileView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav

  var body: some View {
    if let me = store.me {
      container {
        Section {
          header(me)
        }

        if me.guest {
          Section {
            NavigationLink(value: Nav.ProfileRoute.saveAccount) {
              ProfileRowLabel("Guardar cuenta", systemImage: "person.crop.circle.badge.checkmark", tint: .accentColor)
                .fontWeight(.medium)
            }
          } footer: {
            Text("Una cuenta de invitado no tiene contraseña: si cerrás sesión no vas a poder volver a entrar.")
          }
        }

        Section("Cuenta") {
          NavigationLink(value: Nav.ProfileRoute.editProfile) {
            ProfileRowLabel("Editar perfil", systemImage: "person.fill", tint: .blue)
          }
          if !me.guest {
            NavigationLink(value: Nav.ProfileRoute.password) {
              ProfileRowLabel("Contraseña", systemImage: "key.fill", tint: .gray)
            }
          }
          NavigationLink(value: Nav.ProfileRoute.devices) {
            ProfileRowLabel("Dispositivos", systemImage: "laptopcomputer.and.iphone", tint: .indigo)
          }
        }

        Section {
          NavigationLink(value: Nav.ProfileRoute.aiAssistants) {
            ProfileRowLabel("Asistentes de IA", systemImage: "sparkles", tint: .purple)
          }
          NavigationLink(value: Nav.ProfileRoute.apiTokens) {
            ProfileRowLabel("Tokens de API", systemImage: "chevron.left.forwardslash.chevron.right", tint: .teal)
          }
        } header: {
          Text("Conexiones")
        } footer: {
          Text("Conectá Claude, ChatGPT, Codex o Cursor para que lean y editen tus tareas y notas.")
        }

        Section("App") {
          NavigationLink(value: Nav.ProfileRoute.settings) {
            ProfileRowLabel("Configuración", systemImage: "gearshape.fill", tint: .gray)
          }
          #if os(macOS)
          NavigationLink(value: Nav.ProfileRoute.shortcuts) {
            ProfileRowLabel("Atajos de teclado", systemImage: "keyboard.fill", tint: .gray)
          }
          #endif
        }

        if me.isSuperAdmin {
          Section {
            Button { nav.admin = true } label: {
              ProfileActionRow {
                ProfileRowLabel("Administración", systemImage: "chart.bar.xaxis", tint: .orange)
              }
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("open-admin")
          } footer: {
            Text("Métricas del producto y gestión de cuentas.")
          }
        }

        Section {
          Button(role: .destructive) {
            if me.guest { nav.confirm = .guestSignOut } else { Task { await store.logout() } }
          } label: {
            ProfileActionRow(chevron: false) {
              ProfileRowLabel(
                "Cerrar sesión", systemImage: "rectangle.portrait.and.arrow.right", tint: .red, destructive: true
              )
              .foregroundStyle(.red)
            }
          }
          .buttonStyle(.plain)
        }
      }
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
        case .calendar:
          #if os(iOS)
          CalendarSettingsView()
          #else
          EmptyView()
          #endif
        }
      }
    }
  }

  /// Mac: Form's grouped cards, like System Settings. iPhone and iPad: an inset grouped list.
  @ViewBuilder private func container<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
    #if os(macOS)
    Form { content() }
      .formStyle(.grouped)
    #else
    List { content() }
      .listStyle(.insetGrouped)
    #endif
  }

  /// Who you are: photo, name, @username, private email, and how much is in the account.
  @ViewBuilder private func header(_ me: Me) -> some View {
    let projects = store.orderedProjects.count
    let open = store.allOpenTasks.count
    let summary = "\(projects) \(projects == 1 ? "proyecto" : "proyectos") · \(open) \(open == 1 ? "tarea abierta" : "tareas abiertas")"
    #if os(macOS)
    VStack(spacing: 10) {
      Button { nav.showProfile(.editProfile) } label: {
        Avatar(profile: me.profile, size: 84)
          .overlay(Circle().strokeBorder(Color.primary.opacity(0.08)))
      }
      .buttonStyle(.plain)
      .help("Editar perfil")
      VStack(spacing: 3) {
        Text(me.profile.name).font(.title2.weight(.bold))
        Text(me.guest ? "Cuenta de invitado" : "@\(me.username)").foregroundStyle(.secondary)
        if let email = me.email, !email.isEmpty {
          Label(email, systemImage: "lock.fill")
            .labelStyle(TrailingIconLabelStyle())
            .font(.callout)
            .foregroundStyle(.secondary)
            .help("Privado: nadie más lo ve")
        }
      }
      Text(summary)
        .font(.caption.weight(.medium))
        .foregroundStyle(.secondary)
        .padding(.horizontal, 10)
        .padding(.vertical, 4)
        .background(Color.a1TertiaryFill, in: Capsule())
        .padding(.top, 2)
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 14)
    .textSelection(.enabled)
    #else
    HStack(spacing: 14) {
      Avatar(profile: me.profile, size: 60)
      VStack(alignment: .leading, spacing: 2) {
        Text(me.profile.name).font(.title3.weight(.semibold))
        Text(me.guest ? "Cuenta de invitado" : "@\(me.username)").foregroundStyle(.secondary)
        Text(summary).font(.caption).foregroundStyle(.secondary).padding(.top, 2)
      }
    }
    .padding(.vertical, 4)
    #endif
  }
}

/// A Perfil row. Mac: a white symbol on a colored rounded square (System Settings style). iPhone and iPad: a
/// plain accent-colored symbol, like the rows in Búsqueda (red when destructive).
struct ProfileRowLabel: View {
  let title: String
  let systemImage: String
  let tint: Color
  let destructive: Bool

  init(_ title: String, systemImage: String, tint: Color, destructive: Bool = false) {
    self.title = title
    self.systemImage = systemImage
    self.tint = tint
    self.destructive = destructive
  }

  var body: some View {
    #if os(macOS)
    Label {
      Text(title)
    } icon: {
      Image(systemName: systemImage)
        .font(.system(size: 11, weight: .semibold))
        .foregroundStyle(.white)
        .frame(width: 22, height: 22)
        .background(tint.gradient, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
    #else
    HStack(spacing: 12) {
      Image(systemName: systemImage.replacingOccurrences(of: ".fill", with: ""))
        .font(.body)
        .foregroundStyle(destructive ? Color.red : Color.accentColor)
        .frame(width: 28)
      Text(title)
        .foregroundStyle(destructive ? Color.red : Color.primary)
    }
    #endif
  }
}

/// A full-width tappable row for buttons in Perfil (so they line up with the navigation rows).
private struct ProfileActionRow<Content: View>: View {
  var chevron = true
  @ViewBuilder let content: () -> Content

  var body: some View {
    HStack {
      content()
      Spacer(minLength: 0)
      #if os(macOS)
      if chevron {
        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
      }
      #endif
    }
    .foregroundStyle(.primary)
    .contentShape(Rectangle())
  }
}

private struct TrailingIconLabelStyle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: 5) {
      configuration.title
      configuration.icon.font(.caption2)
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

/// A form's main button. iPhone and iPad: a button row of its own. Mac: a prominent button at the trailing edge,
/// below the fields (Return presses it), like the system's own settings panes.
struct FormSubmitSection: View {
  let title: String
  var disabled = false
  let action: () -> Void

  init(_ title: String, disabled: Bool = false, action: @escaping () -> Void) {
    self.title = title
    self.disabled = disabled
    self.action = action
  }

  var body: some View {
    #if os(macOS)
    // Only a footer: no empty card around the button.
    Section {
    } footer: {
      HStack {
        Spacer()
        Button(title, action: action)
          .buttonStyle(.borderedProminent)
          .keyboardShortcut(.defaultAction)
          .disabled(disabled)
      }
    }
    #else
    Section {
      Button(title, action: action).disabled(disabled)
    }
    #endif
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
          TextField("Nombre visible", text: $displayName, prompt: a1Prompt("Nombre visible", mac: "Cómo te ven los demás"))
          if me.guest {
            LabeledContent("Usuario", value: "@\(me.username)")
          } else {
            TextField("Usuario", text: $username, prompt: a1Prompt("Usuario", mac: "usuario")).noAutocapitalization().autocorrectionDisabled()
          }
        } footer: {
          Text("Las personas con las que compartís proyectos ven tu nombre y tu usuario.")
        }

        FormSubmitSection("Guardar", disabled: displayName == (me.displayName ?? "") && (me.guest || username == me.username)) {
          save(me)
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
      FormSubmitSection("Guardar cuenta", disabled: !fields.isValid, action: save)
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
      TextField("Usuario", text: $values.username, prompt: Text("Usuario"))
        .noAutocapitalization()
        .autocorrectionDisabled()
        .textContentType(.username)
        .focused($focus, equals: .username)
        .submitLabel(.next)
        .onSubmit { focus = .password }
        .accessibilityIdentifier("account.username")
      SecureField("Contraseña", text: $values.password, prompt: a1Prompt("Contraseña (mínimo 8 caracteres)", mac: "Mínimo 8 caracteres"))
        .textContentType(.newPassword)
        .focused($focus, equals: .password)
        .submitLabel(.next)
        .onSubmit { focus = .email }
        .accessibilityIdentifier("account.password")
      TextField("Correo electrónico", text: $values.email, prompt: a1Prompt("Correo electrónico (opcional)", mac: "Opcional"))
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
        SecureField("Contraseña actual", text: $current, prompt: a1Prompt("Contraseña actual", mac: "Requerida")).textContentType(.password)
        SecureField("Contraseña nueva", text: $new, prompt: a1Prompt("Contraseña nueva", mac: "Mínimo 8 caracteres")).textContentType(.newPassword)
      } footer: {
        Text("Al menos 8 caracteres. Se cerrará la sesión en tus otros dispositivos; los tokens de API siguen funcionando.")
      }
      FormSubmitSection("Cambiar contraseña", disabled: current.isEmpty || new.count < 8) {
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
            TextField("Correo", text: $emailDraft, prompt: Text("nombre@ejemplo.com"))
              .noAutocapitalization()
              .autocorrectionDisabled()
              .textContentType(.emailAddress)
              #if os(iOS)
              .keyboardType(.emailAddress)
              #endif
              .onSubmit { if emailChanged(me) { saveEmail() } }
            #if os(macOS)
            // Only once there's something to save, at the trailing edge like the system's settings.
            if emailChanged(me) {
              HStack {
                Spacer()
                Button("Guardar correo", action: saveEmail).buttonStyle(.borderedProminent)
              }
            }
            #else
            Button("Guardar correo", action: saveEmail)
              .disabled(!emailChanged(me))
            #endif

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
          #if os(iOS)
          Button("Personalizar Inicio…") { nav.sheet = .customizeHome }
          #endif
        } header: {
          Text("Preferencias")
        } footer: {
          #if os(macOS)
          Text("Tareas completadas y Abrir al iniciar se sincronizan en todos tus dispositivos. Tema, Densidad y Notas en proyectos son locales de esta Mac.")
          #else
          Text("Tareas completadas y Abrir al iniciar se sincronizan en todos tus dispositivos. Tema, Densidad, Notas en proyectos e Inicio son locales de este dispositivo.")
          #endif
        }

        #if os(iOS)
        // MARK: Calendario (the device's calendars in Plan)
        Section {
          NavigationLink(value: Nav.ProfileRoute.calendar) {
            LabeledContent {
              Text(CalendarAgenda.shared.isOn ? "Activado" : "Desactivado")
            } label: {
              Label { Text("Calendario").foregroundStyle(.primary) } icon: { Image(systemName: "calendar") }
            }
          }
          .accessibilityIdentifier("settings.calendar")
        } footer: {
          Text("Tus eventos de Google, iCloud u otras cuentas del iPhone, en el calendario de Próximos.")
        }
        #endif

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

  private func emailChanged(_ me: Me) -> Bool {
    emailDraft.trimmingCharacters(in: .whitespaces) != (me.email ?? "")
  }

  private func saveEmail() {
    let clean = emailDraft.trimmingCharacters(in: .whitespaces)
    run("Correo guardado", message: $message, error: $error) {
      try await store.updateMe(MeUpdate(email: .some(clean.isEmpty ? nil : clean)))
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
              SecureField("Contraseña", text: $password, prompt: a1Prompt("Contraseña", mac: "Para confirmar")).textContentType(.password)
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
