import A1Kit
import SwiftUI
import UniformTypeIdentifiers

// MARK: - Devices (active sessions)

/// Settings › Dispositivos: projects every active session, lets you revoke one or sign out all others.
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

// MARK: - AI Assistants (MCP + OAuth)

/// Settings › Asistentes de IA: remote MCP URLs, step-by-step guide, and connected OAuth apps.
struct AiAssistantsSettingsView: View {
  private enum GuideClient: String, CaseIterable, Identifiable {
    case claude, codex, chatgpt, cursor
    var id: String { rawValue }
    var label: String {
      switch self {
      case .claude: "Claude"
      case .codex: "Codex"
      case .chatgpt: "ChatGPT"
      case .cursor: "Cursor"
      }
    }
    var steps: [String] {
      switch self {
      case .claude:
        [
          "Copiá la URL MCP de arriba.",
          "Abrí Plugins en la barra lateral izquierda de Claude (o Configuración → Plugins → Browse plugins), entrá a Connectors y tocá + → Add custom connector.",
          "Pegá la URL (dejá vacíos Client ID y Client Secret) y tocá Connect: se va a abrir A1 Todo para aprobar permisos y elegir proyectos.",
          "En un chat, tocá + → Connectors para activar A1 Todo si no se habilita solo.",
        ]
      case .codex:
        [
          "Copiá la URL MCP de arriba.",
          "Abrí Settings → Plugins → Add y elegí servidor remoto Streamable HTTP / URL (no STDIO / Command to launch).",
          "Poné un nombre corto (ej. A1 Todo), pegá la URL y guardá: va a abrir A1 Todo para autorizar por OAuth.",
        ]
      case .chatgpt:
        [
          "Copiá la URL MCP de arriba.",
          "En ChatGPT web abrí Configuración → Apps y conectores y agregá un conector personalizado con esta URL MCP.",
          "Completá la autorización en A1 Todo para aprobar permisos y (opcionalmente) limitar a proyectos específicos.",
        ]
      case .cursor:
        [
          "Copiá la URL MCP de arriba.",
          "Abrí Settings → Tools & MCP → Add custom MCP (remoto HTTP) y pegá la URL.",
          "Tocá Connect y aprobá el acceso en A1 Todo.",
        ]
      }
    }
  }

  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav

  @State private var guideClient: GuideClient = .claude
  @State private var oauthApps: [OAuthAppGrant] = []
  @State private var loading = true
  @State private var error: String?
  @State private var pendingDisconnect: OAuthAppGrant?

  var body: some View {
    let mcpUrl = "\(originString())/mcp"
    let readonlyUrl = "\(originString())/mcp/readonly"
    let claudeCodeCmd = "claude mcp add --transport http a1-todo \(mcpUrl)"

    Form {
      Section {
        VStack(alignment: .leading, spacing: 6) {
          Text("No abras esta URL en el navegador ni la pegues en un chat: agregala en la configuración de Conectores / MCP de tu app de IA. Te va a traer acá para aprobar el acceso en un clic.")
            .font(.caption)
            .foregroundStyle(.secondary)
          Text(mcpUrl)
            .font(.system(.caption, design: .monospaced))
            .textSelection(.enabled)
            .padding(8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: 8))
        }
        .padding(.vertical, 2)

        Button {
          Pasteboard.copy(mcpUrl)
          nav.show("URL MCP copiada")
        } label: {
          Label("Copiar URL MCP", systemImage: "doc.on.doc")
        }

        Button {
          Pasteboard.copy(claudeCodeCmd)
          nav.show("Comando de Claude Code copiado")
        } label: {
          Label("Copiar comando Claude Code", systemImage: "apple.terminal")
        }

        Button {
          Pasteboard.copy(readonlyUrl)
          nav.show("URL MCP solo lectura copiada")
        } label: {
          Label("Copiar URL solo lectura", systemImage: "eye")
        }
      } header: {
        Text("Servidor MCP remoto (OAuth)")
      }

      Section("Cómo conectar") {
        Picker("Cliente", selection: $guideClient) {
          ForEach(GuideClient.allCases) { client in
            Text(client.label).tag(client)
          }
        }
        .pickerStyle(.segmented)

        ForEach(Array(guideClient.steps.enumerated()), id: \.offset) { idx, step in
          Label(step, systemImage: "\(idx + 1).circle")
            .font(.subheadline)
        }
        NavigationLink(value: Nav.ProfileRoute.apiTokens) {
          Label("¿Tu cliente no soporta OAuth? Creá un Token de API", systemImage: "key.horizontal")
            .font(.subheadline)
        }
      }

      if let error {
        Section {
          Text(error).foregroundStyle(.red)
        }
      }

      Section("Apps conectadas (OAuth) · \(oauthApps.count)") {
        if loading {
          HStack {
            Spacer()
            ProgressView()
            Spacer()
          }
        } else if oauthApps.isEmpty {
          Text("Todavía no hay apps conectadas por OAuth.")
            .foregroundStyle(.secondary)
        } else {
          ForEach(oauthApps) { app in
            HStack(alignment: .top, spacing: 10) {
              VStack(alignment: .leading, spacing: 4) {
                Text(app.clientName).font(.body.weight(.medium))
                Text(appMetaLine(app))
                  .font(.caption)
                  .foregroundStyle(.secondary)
                ScopePillsView(scopes: app.scopes, allowedProjectIds: app.allowedProjectIds)
              }
              Spacer(minLength: 4)
              Button(role: .destructive) {
                pendingDisconnect = app
              } label: {
                Image(systemName: "trash")
                  .foregroundStyle(.red)
                  .frame(width: 28, height: 28)
              }
              .buttonStyle(.borderless)
              .accessibilityLabel("Desconectar \(app.clientName)")
            }
            .padding(.vertical, 2)
            .swipeActions(edge: .trailing) {
              Button("Desconectar", role: .destructive) {
                pendingDisconnect = app
              }
            }
          }
        }
      }
    }
    .a1FormStyle()
    .navigationTitle("Asistentes de IA")
    .inlineNavigationTitle()
    .refreshable { await load() }
    .task { await load() }
    .confirmationDialog(
      pendingDisconnect.map { "¿Desconectar “\($0.clientName)”?" } ?? "",
      isPresented: Binding(get: { pendingDisconnect != nil }, set: { if !$0 { pendingDisconnect = nil } }),
      titleVisibility: .visible
    ) {
      if let app = pendingDisconnect {
        Button("Desconectar app", role: .destructive) {
          Task { await disconnect(app) }
        }
      }
      Button("Cancelar", role: .cancel) {}
    } message: {
      Text("Esta app va a perder el acceso enseguida y se van a revocar sus tokens.")
    }
  }

  private func load() async {
    error = nil
    do {
      oauthApps = try await store.oauthApps()
    } catch {
      self.error = (error as? LocalizedError)?.errorDescription ?? "No pudimos cargar las apps conectadas."
    }
    loading = false
  }

  private func disconnect(_ app: OAuthAppGrant) async {
    do {
      try await store.revokeOAuthApp(familyId: app.familyId)
      oauthApps.removeAll { $0.familyId == app.familyId }
      nav.show("“\(app.clientName)” desconectada")
    } catch {
      self.error = (error as? LocalizedError)?.errorDescription ?? "No pudimos desconectar la app."
    }
  }

  private func appMetaLine(_ app: OAuthAppGrant) -> String {
    let used = app.lastUsedAt.map { "Último uso: \(shortDate($0))" } ?? "Nunca usada"
    return "\(used) · Vence el \(shortDate(app.expiresAt))"
  }

  private func shortDate(_ ms: Double) -> String {
    Date(timeIntervalSince1970: ms / 1000)
      .formatted(.dateTime.day().month(.abbreviated).year().locale(.app))
  }

  private func originString() -> String {
    store.api.baseURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
  }
}

private struct ScopePillsView: View {
  @Environment(AppStore.self) private var store
  let scopes: [String]
  let allowedProjectIds: [ProjectID]?

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 4) {
        ForEach(scopes, id: \.self) { scope in
          Text(scope)
            .font(.system(size: 10.5, design: .monospaced))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Color.a1TertiaryFill, in: Capsule())
            .foregroundStyle(.secondary)
        }
      }
      if let badge = projectRestrictionLabel(allowedProjectIds) {
        Text(badge)
          .font(.caption2.weight(.medium))
          .padding(.horizontal, 7)
          .padding(.vertical, 2)
          .background(Color.accentColor.opacity(0.12), in: Capsule())
          .foregroundStyle(Color.accentColor)
      }
    }
  }

  private func projectRestrictionLabel(_ ids: [ProjectID]?) -> String? {
    guard let ids, !ids.isEmpty else { return nil }
    let names = ids.compactMap { store.projects[$0]?.name }
    let countLabel = ids.count == 1 ? "1 proyecto" : "\(ids.count) proyectos"
    if names.isEmpty { return countLabel }
    let shown = names.prefix(2).joined(separator: ", ")
    return "\(countLabel): \(shown)\(names.count > 2 ? "…" : "")"
  }
}

// MARK: - API Tokens

/// Settings › Tokens de API: create scoped/expiring/project-restricted Bearer tokens, copy once, and revoke.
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

  private enum ProjectAccessMode: String, CaseIterable, Identifiable {
    case all, selected
    var id: String { rawValue }
    var label: String {
      switch self {
      case .all: "Todos los proyectos"
      case .selected: "Proyectos específicos"
      }
    }
  }

  @State private var tokens: [ApiToken] = []
  @State private var loading = true
  @State private var name = ""
  @State private var preset: TokenScopePreset = .tasks
  @State private var expiry: ExpiryOption = .days90
  @State private var projectAccessMode: ProjectAccessMode = .all
  @State private var selectedProjectIds: Set<ProjectID> = []
  @State private var createdSecret: String?
  @State private var busy = false
  @State private var error: String?
  @State private var pendingRevoke: ApiToken?

  var body: some View {
    let nowMs = Date.now.timeIntervalSince1970 * 1000
    let sortedProjects = store.projects.values.sorted { ($0.position, $0.id) < ($1.position, $1.id) }
    let projectSelectionInvalid = projectAccessMode == .selected && selectedProjectIds.isEmpty

    Form {
      Section {
        TextField("Nombre", text: $name, prompt: a1Prompt("Nombre (ej. Raycast, Atajos, CLI)", mac: "Raycast, Atajos, CLI…"))
        Picker("Permisos", selection: $preset) {
          Text("Solo lectura").tag(TokenScopePreset.read)
          Text("Tareas").tag(TokenScopePreset.tasks)
          Text("Acceso completo").tag(TokenScopePreset.full)
        }
        if !sortedProjects.isEmpty {
          Picker("Acceso a proyectos", selection: $projectAccessMode) {
            ForEach(ProjectAccessMode.allCases) { mode in
              Text(mode.label).tag(mode)
            }
          }
          if projectAccessMode == .selected {
            ForEach(sortedProjects) { project in
              let picked = selectedProjectIds.contains(project.id)
              Button {
                if picked { selectedProjectIds.remove(project.id) } else { selectedProjectIds.insert(project.id) }
              } label: {
                HStack(spacing: 10) {
                  Image(systemName: picked ? "checkmark.circle.fill" : "circle")
                    .foregroundStyle(picked ? Color.accentColor : Color.secondary)
                  Text(project.icon.map { "\($0) \(project.name)" } ?? project.name)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                  Spacer()
                }
              }
              .buttonStyle(.plain)
            }
          }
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
        .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty || projectSelectionInvalid)
      } header: {
        Text("Nuevo token")
      } footer: {
        Text(
          projectAccessMode == .selected
            ? "\(presetDescription) Los tokens restringidos no pueden crear proyectos nuevos ni ver otros proyectos."
            : presetDescription
        )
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
            Pasteboard.copy(claudeCodeCommand(for: secret))
            nav.show("Comando de Claude Code copiado")
          } label: {
            Label("Copiar comando Claude Code", systemImage: "apple.terminal")
          }
          Button {
            Pasteboard.copy(mcpConfig(for: secret, readonly: false))
            nav.show("Config MCP copiada")
          } label: {
            Label("Copiar config MCP", systemImage: "cpu")
          }
          Button {
            Pasteboard.copy(mcpConfig(for: secret, readonly: true))
            nav.show("Config MCP solo lectura copiada")
          } label: {
            Label("Copiar config MCP solo lectura", systemImage: "eye")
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
                ScopePillsView(scopes: tok.scopes, allowedProjectIds: tok.allowedProjectIds)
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
    .refreshable { await load() }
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
    case .read: "Ver tus proyectos, tareas y actualizaciones en vivo."
    case .tasks: "Recomendado para asistentes. Ver todo y crear, editar, completar o eliminar tareas."
    case .full: "Gestionar tareas, proyectos y uso compartido. La configuración de cuenta sigue requiriendo sesión."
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
    let allowed: [ProjectID]? = projectAccessMode == .selected ? Array(selectedProjectIds).sorted() : nil
    if projectAccessMode == .selected, (allowed?.isEmpty ?? true) { return }
    busy = true
    error = nil
    do {
      let created = try await store.createApiToken(
        name: trimmed,
        scopes: preset.scopes,
        expiresInDays: expiry.days,
        allowedProjectIds: allowed
      )
      tokens.insert(created.token, at: 0)
      createdSecret = created.secret
      name = ""
      projectAccessMode = .all
      selectedProjectIds = []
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

  private func claudeCodeCommand(for secret: String) -> String {
    "claude mcp add --transport http a1-todo \(originString())/mcp --header \"Authorization: Bearer \(secret)\""
  }

  private func mcpConfig(for secret: String, readonly: Bool) -> String {
    let key = readonly ? "a1-todo-readonly" : "a1-todo"
    let path = readonly ? "/mcp/readonly" : "/mcp"
    return """
    {
      "mcpServers": {
        "\(key)": {
          "type": "http",
          "url": "\(originString())\(path)",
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
    Item(keys: "⌘ 3", label: "Todas"),
    Item(keys: "⌘ 4", label: "Asignadas a mí"),
    Item(keys: "⌘ ,", label: "Perfil y configuración"),
  ]

  private let taskItems = [
    Item(keys: "⌘ N", label: "Nueva tarea"),
    Item(keys: "⇧ ⌘ N", label: "Nuevo proyecto"),
    Item(keys: "Esc", label: "Cerrar panel de detalles"),
    Item(keys: "⌘ R", label: "Actualizar"),
  ]

  var body: some View {
    List {
      Section("Navegación") {
        ForEach(navItems) { item in shortcutRow(item) }
      }
      Section("Tareas y proyectos") {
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
