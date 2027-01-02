import A1Kit
import SwiftUI

/// What "Abrir con agente…" was opened on.
enum AgentTarget: Hashable {
  case project(ProjectID)
  case view(ViewID)
}

/// The ✨ on a project's or a view's top bar: "Abrir con agente" in one tap.
struct AgentToolbarButton: View {
  @Environment(Nav.self) private var nav
  let target: AgentTarget

  var body: some View {
    Button { nav.sheet = .agent(target) } label: { Image(systemName: "sparkles") }
      .help("Abrir con agente (⇧⌘K)")
      .accessibilityLabel("Abrir con agente")
      .accessibilityIdentifier("action.agent")
  }
}

/// "Abrir con agente": hands a project or a view to Claude, ChatGPT or Codex (Mac). It opens a new chat with
/// a prompt naming the project(s) and how to load them; the agent reads the tasks and notes itself through
/// its A1 connector. Each agent says whether it's connected, from Asistentes de IA's apps.
struct AgentSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  let target: AgentTarget

  @State private var request = ""
  @State private var grants: [OAuthAppGrant] = []
  @State private var grantsLoaded = false
  @State private var error: String?
  @FocusState private var requestFocused: Bool

  #if os(macOS)
  private let desktop = true
  #else
  private let desktop = false
  #endif

  private var context: AgentContext? {
    switch target {
    case let .project(id):
      return store.projects[id].map(AgentContext.project)
    case let .view(id):
      guard let view = store.customView(id) else { return nil }
      return .view(view, projects: store.projects(in: view))
    }
  }

  var body: some View {
    NavigationStack {
      Group {
        if let context {
          form(context)
        } else {
          ContentUnavailableView("Ya no existe", systemImage: "questionmark.folder")
        }
      }
      .a1SheetFrame(minWidth: 460, minHeight: 620)
      .navigationTitle("Abrir con agente")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(role: .cancel) { dismiss() } label: { SheetButtonLabel("Cerrar", systemImage: "xmark") }
            .accessibilityLabel("Cerrar")
        }
      }
    }
    .task {
      // Only to say which agents are connected: without it every agent can still be opened.
      grants = (try? await store.oauthApps()) ?? []
      grantsLoaded = true
    }
  }

  private func form(_ context: AgentContext) -> some View {
    Form {
      Section {
        header(context)
      }

      Section {
        TextField("¿Qué querés que haga?", text: $request, prompt: Text("¿Qué querés que haga? (opcional)"), axis: .vertical)
          .lineLimit(3...8)
          .a1PlaceholderField()
          .focused($requestFocused)
          .accessibilityIdentifier("agent.request")
      } footer: {
        Text(request.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          ? "Si lo dejás vacío, el agente carga el contexto, te lo resume y espera."
          : "El agente carga primero el contexto y después hace lo que pediste.")
      }

      Section {
        ForEach(Agent.available(desktop: desktop)) { agent in
          agentRow(agent, access: agent.access(to: context.projectIds, grants: grants), context: context)
        }
      } header: {
        Text("Abrir en")
      } footer: {
        Text("El agente lee las tareas, notas, links e imágenes con el conector de A1. Si todavía no está conectado, el primer mensaje le explica cómo conectarlo.")
      }

      Section {
        Button {
          Pasteboard.copy(prompt(context))
          nav.show("Prompt copiado")
          dismiss()
        } label: {
          Label("Copiar prompt", systemImage: "doc.on.doc")
        }
        .accessibilityIdentifier("agent.copy")
      } footer: {
        Text("Para pegarlo en otro agente con A1 conectado (Cursor, Claude Code…).")
      }

      if let error {
        Section { Text(error).foregroundStyle(.red) }
      }
    }
    .a1FormStyle()
  }

  private func header(_ context: AgentContext) -> some View {
    HStack(spacing: 12) {
      switch context {
      case let .project(project):
        ProjectBadge(project: project, size: 36)
        VStack(alignment: .leading, spacing: 2) {
          Text(project.name).font(.body.weight(.medium)).lineLimit(1)
          Text("Sus tareas, notas, links e imágenes").font(.caption).foregroundStyle(.secondary)
        }
      case let .view(view, projects):
        CustomViewBadge(view: view, size: 36)
        VStack(alignment: .leading, spacing: 2) {
          Text(view.name).font(.body.weight(.medium)).lineLimit(1)
          Text(projects.map(\.name).joined(separator: " · ")).font(.caption).foregroundStyle(.secondary).lineLimit(2)
        }
      }
    }
    .accessibilityElement(children: .combine)
  }

  private func agentRow(_ agent: Agent, access: AgentAccess, context: AgentContext) -> some View {
    Button {
      open(agent, context: context)
    } label: {
      HStack(spacing: 12) {
        Image(systemName: agent.symbol)
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(.white)
          .frame(width: 30, height: 30)
          .background(agent.tint, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        VStack(alignment: .leading, spacing: 1) {
          Text(agent.name).foregroundStyle(.primary)
          if grantsLoaded {
            Text(access.label).font(.caption).foregroundStyle(access == .connected ? Color.green : Color.secondary)
          }
        }
        Spacer()
        Image(systemName: "arrow.up.forward.app")
          .foregroundStyle(.secondary)
          .accessibilityHidden(true)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("agent.\(agent.rawValue)")
  }

  /// The first message: for one agent, with how to connect A1 when its connector is missing or limited.
  private func prompt(_ context: AgentContext, for agent: Agent? = nil) -> String {
    let access = agent.flatMap { grantsLoaded ? $0.access(to: context.projectIds, grants: grants) : nil }
    let origin = store.api.baseURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    return AgentPrompt.make(
      context, request: request, today: DueDates.today(), agent: agent, access: access, mcpURL: "\(origin)/mcp")
  }

  /// Tries the agent's links in order (its app, then the web) and closes the sheet once one opens.
  private func open(_ agent: Agent, context: AgentContext) {
    error = nil
    tryOpen(agent.urls(prompt: prompt(context, for: agent), desktop: desktop)[...]) { opened in
      if opened {
        dismiss()
      } else {
        error = "No encontramos \(agent.name) en este dispositivo. Instalalo o usá “Copiar prompt”."
      }
    }
  }

  private func tryOpen(_ urls: ArraySlice<URL>, done: @escaping (Bool) -> Void) {
    guard let url = urls.first else { return done(false) }
    openURL(url) { accepted in
      if accepted { done(true) } else { tryOpen(urls.dropFirst(), done: done) }
    }
  }
}

extension Agent {
  /// A neutral glyph and color per agent (no brand logos).
  fileprivate var symbol: String {
    switch self {
    case .claude: "sparkle"
    case .chatgpt: "bubble.left.and.text.bubble.right.fill"
    case .codex: "chevron.left.forwardslash.chevron.right"
    }
  }

  fileprivate var tint: Color {
    switch self {
    case .claude: Color(red: 0.85, green: 0.47, blue: 0.34)
    case .chatgpt: Color(red: 0.06, green: 0.64, blue: 0.5)
    case .codex: Color(white: 0.2)
    }
  }
}

extension AgentAccess {
  fileprivate var label: String {
    switch self {
    case .connected: "Conectado"
    case .restricted: "Conectado sin acceso a esto"
    case .notConnected: "Sin conectar: te guía para conectarlo"
    }
  }
}
