import A1Kit
import SwiftUI
import UniformTypeIdentifiers

// MARK: - Devices (active sessions)

/// Settings › Dispositivos: lists every active session, lets you revoke one or sign out all others.
struct DevicesSettingsView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav

  @State private var sessions: [SessionInfo] = []
  @State private var loading = true
  @State private var error: String?
  @State private var confirmRevokeOthers = false

  var body: some View {
    let otherCount = sessions.filter { !$0.current }.count

    List {
      if loading {
        Section {
          HStack {
            Spacer()
            ProgressView()
            Spacer()
          }
          .listRowBackground(Color.clear)
        }
      } else if let error {
        Section {
          Text(error).foregroundStyle(.red)
          Button("Reintentar") { Task { await load() } }
        }
      } else {
        Section {
          ForEach(sessions) { session in
            let parsed = parseDevice(session.userAgent)
            HStack(spacing: 12) {
              Image(systemName: parsed.symbol)
                .font(.system(size: 18))
                .foregroundStyle(session.current ? Color.accentColor : Color.secondary)
                .frame(width: 28)

              VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                  Text(parsed.title)
                    .font(.body.weight(.medium))
                    .lineLimit(1)
                  if session.current {
                    Text("Este dispositivo")
                      .font(.caption2.weight(.semibold))
                      .padding(.horizontal, 6)
                      .padding(.vertical, 2)
                      .background(Color.accentColor.opacity(0.16), in: Capsule())
                      .foregroundStyle(Color.accentColor)
                  }
                }
                Text("Activo \(relativeDate(session.lastUsedAt)) · inició sesión el \(shortDate(session.createdAt))")
                  .font(.caption)
                  .foregroundStyle(.secondary)
              }

              Spacer(minLength: 4)

              if !session.current {
                Button("Cerrar sesión", role: .destructive) {
                  Task { await revoke(session) }
                }
                .buttonStyle(.borderless)
                .font(.caption.weight(.medium))
              }
            }
            .padding(.vertical, 2)
            .swipeActions(edge: .trailing) {
              if !session.current {
                Button("Cerrar sesión", role: .destructive) {
                  Task { await revoke(session) }
                }
              }
            }
          }
        } header: {
          Text("Sesiones activas")
        } footer: {
          Text(
            otherCount == 0
              ? "No tenés la sesión iniciada en ningún otro lado."
              : "Dónde tenés la sesión iniciada. Cerrá la sesión en lo que no reconozcas."
          )
        }

        if otherCount > 0 {
          Section {
            Button("Cerrar sesión en los demás dispositivos (\(otherCount))", role: .destructive) {
              confirmRevokeOthers = true
            }
          } footer: {
            Text("Los tokens de API siguen funcionando.")
          }
        }
      }
    }
    .a1ListStyle()
    .navigationTitle("Dispositivos")
    .inlineNavigationTitle()
    .refreshable { await load() }
    .task { await load() }
    .confirmationDialog(
      "¿Cerrar sesión en todos los demás dispositivos?",
      isPresented: $confirmRevokeOthers,
      titleVisibility: .visible
    ) {
      Button("Cerrar sesión en los demás", role: .destructive) {
        Task { await revokeOthers() }
      }
      Button("Cancelar", role: .cancel) {}
    } message: {
      Text("Todos los demás navegadores y apps con esta cuenta van a tener que iniciar sesión de nuevo. Los tokens de API siguen funcionando.")
    }
  }

  private func load() async {
    error = nil
    do {
      sessions = try await store.sessions()
    } catch {
      self.error = (error as? LocalizedError)?.errorDescription ?? "No pudimos cargar tus dispositivos."
    }
    loading = false
  }

  private func revoke(_ session: SessionInfo) async {
    do {
      try await store.revokeSession(id: session.id)
      sessions.removeAll { $0.id == session.id }
      nav.show("Se cerró la sesión en \(parseDevice(session.userAgent).title)")
    } catch {
      nav.show((error as? LocalizedError)?.errorDescription ?? "No se pudo cerrar la sesión de ese dispositivo.")
    }
  }

  private func revokeOthers() async {
    do {
      let n = try await store.revokeOtherSessions()
      sessions.removeAll { !$0.current }
      nav.show("Se cerró la sesión en los demás dispositivos (\(n))")
    } catch {
      nav.show((error as? LocalizedError)?.errorDescription ?? "No se pudo cerrar la sesión.")
    }
  }

  private func parseDevice(_ ua: String?) -> (title: String, symbol: String) {
    guard let ua, !ua.isEmpty else { return ("Navegador desconocido", "desktopcomputer") }
    let low = ua.lowercased()
    let isNative = low.contains("a1/") || low.contains("cfnetwork") || low.contains("darwin")
    let browser: String = {
      if isNative { return "App A1" }
      if low.contains("edg/") { return "Edge" }
      if low.contains("firefox/") || low.contains("fxios") { return "Firefox" }
      if low.contains("chrome/") || low.contains("crios") { return "Chrome" }
      if low.contains("safari/") { return "Safari" }
      return "Navegador"
    }()
    let os: String = {
      if low.contains("iphone") { return "iPhone" }
      if low.contains("ipad") { return "iPad" }
      if low.contains("android") { return "Android" }
      if low.contains("mac os") || low.contains("macos") || low.contains("darwin") { return "macOS" }
      if low.contains("windows") { return "Windows" }
      if low.contains("linux") { return "Linux" }
      return ""
    }()
    let symbol: String = {
      if low.contains("iphone") || low.contains("android") { return "iphone" }
      if low.contains("ipad") { return "ipad" }
      return "laptopcomputer"
    }()
    return (os.isEmpty ? browser : "\(browser) en \(os)", symbol)
  }

  private func relativeDate(_ ms: Double) -> String {
    let date = Date(timeIntervalSince1970: ms / 1000)
    let fmt = RelativeDateTimeFormatter()
    fmt.locale = .app
    fmt.unitsStyle = .short
    return fmt.localizedString(for: date, relativeTo: .now)
  }

  private func shortDate(_ ms: Double) -> String {
    Date(timeIntervalSince1970: ms / 1000)
      .formatted(.dateTime.day().month(.abbreviated).year().locale(.app))
  }
}

// MARK: - API Tokens

/// Settings › Tokens de API: create scoped/expiring Bearer tokens, copy once (token / MCP / curl), and revoke.
struct ApiTokensSettingsView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav

  private enum ExpiryOption: String, CaseIterable, Identifiable {
    case days30 = "30"
    case days90 = "90"
    case never = "never"

    var id: String { rawValue }
    var label: String {
      switch self {
      case .days30: "30 días"
      case .days90: "90 días"
      case .never: "Nunca"
      }
    }
    var days: Int? {
      switch self {
      case .days30: 30
      case .days90: 90
      case .never: nil
      }
    }
  }

  @State private var tokens: [ApiToken] = []
  @State private var loading = true
  @State private var name = ""
  @State private var preset: TokenScopePreset = .tasks
  @State private var expiry: ExpiryOption = .days90
  @State private var createdSecret: String?
  @State private var busy = false
  @State private var error: String?
  @State private var pendingRevoke: ApiToken?

  var body: some View {
    let nowMs = Date.now.timeIntervalSince1970 * 1000

    Form {
      Section {
        TextField("Nombre (ej. Claude, Raycast, CLI)", text: $name)
        Picker("Permisos", selection: $preset) {
          Text("Solo lectura").tag(TokenScopePreset.read)
          Text("Tareas").tag(TokenScopePreset.tasks)
          Text("Acceso completo").tag(TokenScopePreset.full)
        }
        Picker("Vencimiento", selection: $expiry) {
          ForEach(ExpiryOption.allCases) { opt in
            Text(opt.label).tag(opt)
          }
        }
        Button {
          Task { await createToken() }
        } label: {
          HStack {
            Text("Crear token")
            Spacer()
            if busy { ProgressView() }
          }
        }
        .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty)
      } header: {
        Text("Nuevo token")
      } footer: {
        Text(presetDescription)
      }

      if let secret = createdSecret {
        Section {
          VStack(alignment: .leading, spacing: 8) {
            Text("Copiá tu token nuevo ahora. No se va a volver a mostrar:")
              .font(.caption.weight(.medium))
            Text(secret)
              .font(.system(.caption, design: .monospaced))
              .textSelection(.enabled)
              .padding(8)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: 8))
          }
          .padding(.vertical, 2)

          Button {
            Pasteboard.copy(secret)
            nav.show("Token copiado")
          } label: {
            Label("Copiar token", systemImage: "doc.on.doc")
          }
          Button {
            Pasteboard.copy(mcpConfig(for: secret))
            nav.show("Config MCP copiada")
          } label: {
            Label("Copiar config MCP", systemImage: "cpu")
          }
          Button {
            Pasteboard.copy(curlExample(for: secret))
            nav.show("Ejemplo de curl copiado")
          } label: {
            Label("Copiar ejemplo de curl", systemImage: "terminal")
          }
        } header: {
          Text("Token creado")
        }
      }

      if let error {
        Section {
          Text(error).foregroundStyle(.red)
        }
      }

      Section("Tokens activos · \(tokens.count)") {
        if loading {
          HStack {
            Spacer()
            ProgressView()
            Spacer()
          }
        } else if tokens.isEmpty {
          Text("Todavía no hay tokens de API.")
            .foregroundStyle(.secondary)
        } else {
          ForEach(tokens) { tok in
            let expired = tok.expiresAt.map { $0 <= nowMs } ?? false
            HStack(alignment: .top, spacing: 10) {
              VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                  Text(tok.name).font(.body.weight(.medium))
                  if expired {
                    Text("Vencido")
                      .font(.caption2.weight(.semibold))
                      .padding(.horizontal, 6)
                      .padding(.vertical, 2)
                      .background(Color.red.opacity(0.14), in: Capsule())
                      .foregroundStyle(.red)
                  }
                }
                Text(tokenMetaLine(tok, expired: expired))
                  .font(.caption)
                  .foregroundStyle(.secondary)
                HStack(spacing: 4) {
                  ForEach(tok.scopes, id: \.self) { scope in
                    Text(scope)
                      .font(.system(size: 10.5, design: .monospaced))
                      .padding(.horizontal, 6)
                      .padding(.vertical, 2)
                      .background(Color.a1TertiaryFill, in: Capsule())
                      .foregroundStyle(.secondary)
                  }
                }
              }
              Spacer(minLength: 4)
              Button(role: .destructive) {
                pendingRevoke = tok
              } label: {
                Image(systemName: "trash")
                  .foregroundStyle(.red)
                  .frame(width: 28, height: 28)
              }
              .buttonStyle(.borderless)
              .accessibilityLabel("Revocar \(tok.name)")
            }
            .padding(.vertical, 2)
            .swipeActions(edge: .trailing) {
              Button("Revocar", role: .destructive) {
                pendingRevoke = tok
              }
            }
          }
        }
      }
    }
    .a1FormStyle()
    .navigationTitle("Tokens de API")
    .inlineNavigationTitle()
    .task { await load() }
    .confirmationDialog(
      pendingRevoke.map { "¿Revocar “\($0.name)”?" } ?? "",
      isPresented: Binding(get: { pendingRevoke != nil }, set: { if !$0 { pendingRevoke = nil } }),
      titleVisibility: .visible
    ) {
      if let tok = pendingRevoke {
        Button("Revocar token", role: .destructive) {
          Task { await revoke(tok) }
        }
      }
      Button("Cancelar", role: .cancel) {}
    } message: {
      Text("Cualquier CLI, script de Raycast o Atajo que use este token va a dejar de funcionar enseguida.")
    }
  }

  private var presetDescription: String {
    switch preset {
    case .read: "Ver tus listas, tareas y actualizaciones en vivo."
    case .tasks: "Recomendado para asistentes. Ver todo y crear, editar, completar o eliminar tareas."
    case .full: "Gestionar tareas, listas y uso compartido. La configuración de cuenta sigue requiriendo sesión."
    }
  }

  private func load() async {
    error = nil
    do {
      tokens = try await store.apiTokens()
    } catch {
      self.error = (error as? LocalizedError)?.errorDescription ?? "No pudimos cargar los tokens."
    }
    loading = false
  }

  private func createToken() async {
    let trimmed = name.trimmingCharacters(in: .whitespaces)
    guard !trimmed.isEmpty else { return }
    busy = true
    error = nil
    do {
      let created = try await store.createApiToken(name: trimmed, scopes: preset.scopes, expiresInDays: expiry.days)
      tokens.insert(created.token, at: 0)
      createdSecret = created.secret
      name = ""
      nav.show("Token “\(created.token.name)” creado")
    } catch {
      self.error = (error as? LocalizedError)?.errorDescription ?? "No pudimos crear el token."
    }
    busy = false
  }

  private func revoke(_ tok: ApiToken) async {
    do {
      try await store.revokeApiToken(id: tok.id)
      tokens.removeAll { $0.id == tok.id }
      nav.show("“\(tok.name)” revocado")
    } catch {
      self.error = (error as? LocalizedError)?.errorDescription ?? "No pudimos revocar el token."
    }
  }

  private func tokenMetaLine(_ tok: ApiToken, expired: Bool) -> String {
    let used = tok.lastUsedAt.map { "Último uso: \(shortDate($0))" } ?? "Nunca usado"
    let exp: String = {
      guard let ts = tok.expiresAt else { return "Sin vencimiento" }
      return expired ? "Venció el \(shortDate(ts))" : "Vence el \(shortDate(ts))"
    }()
    return "\(tok.prefix)… · \(used) · \(exp)"
  }

  private func shortDate(_ ms: Double) -> String {
    Date(timeIntervalSince1970: ms / 1000)
      .formatted(.dateTime.day().month(.abbreviated).year().locale(.app))
  }

  private func originString() -> String {
    store.api.baseURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
  }

  private func curlExample(for secret: String) -> String {
    "curl -H \"Authorization: Bearer \(secret)\" \(originString())/api/state"
  }

  private func mcpConfig(for secret: String) -> String {
    """
    {
      "mcpServers": {
        "a1-todo": {
          "type": "http",
          "url": "\(originString())/mcp",
          "headers": {
            "Authorization": "Bearer \(secret)"
          }
        }
      }
    }
    """
  }
}

// MARK: - Keyboard shortcuts

struct KeyboardShortcutsView: View {
  private struct Item: Identifiable {
    let id = UUID()
    let keys: String
    let label: String
  }

  private let navItems = [
    Item(keys: "⌘ F", label: "Buscar"),
    Item(keys: "⌘ 1", label: "Hoy"),
    Item(keys: "⌘ 2", label: "Próximos"),
    Item(keys: "⌘ 3", label: "Asignadas a mí"),
    Item(keys: "⌘ ,", label: "Perfil y configuración"),
  ]

  private let taskItems = [
    Item(keys: "⌘ N", label: "Nueva tarea"),
    Item(keys: "⇧ ⌘ N", label: "Nueva lista"),
    Item(keys: "Esc", label: "Cerrar panel de detalles"),
    Item(keys: "⌘ R", label: "Actualizar"),
  ]

  var body: some View {
    List {
      Section("Navegación") {
        ForEach(navItems) { item in shortcutRow(item) }
      }
      Section("Tareas y listas") {
        ForEach(taskItems) { item in shortcutRow(item) }
      }
    }
    .a1ListStyle()
    .navigationTitle("Atajos de teclado")
    .inlineNavigationTitle()
  }

  private func shortcutRow(_ item: Item) -> some View {
    HStack {
      Text(item.label)
      Spacer()
      Text(item.keys)
        .font(.system(.caption, design: .monospaced).weight(.medium))
        .foregroundStyle(.secondary)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: 6))
    }
  }
}

// MARK: - JSON export document

struct AccountExportDocument: FileDocument {
  static var readableContentTypes: [UTType] { [.json] }
  var data: Data

  init(data: Data) {
    self.data = data
  }

  init(configuration: ReadConfiguration) throws {
    self.data = configuration.file.regularFileContents ?? Data()
  }

  func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
    FileWrapper(regularFileWithContents: data)
  }
}
