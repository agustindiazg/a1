import Foundation

/// An AI agent that A1 can hand a project or a view to ("Abrir con agente"). The agent reaches A1 through
/// its MCP connector (Ajustes › Asistentes de IA), so the handoff is only a prompt that says what to load;
/// the agent then reads the tasks and notes itself, live, with the user's own grant.
public enum Agent: String, CaseIterable, Sendable, Identifiable {
  case claude
  case chatgpt
  case codex

  public var id: String { rawValue }

  public var name: String {
    switch self {
    case .claude: "Claude"
    case .chatgpt: "ChatGPT"
    case .codex: "Codex"
    }
  }

  /// The agents a device can open. Codex is a desktop app, so it's only offered on the Mac.
  public static func available(desktop: Bool) -> [Agent] {
    desktop ? allCases : [.claude, .chatgpt]
  }

  /// Whether an OAuth grant (Asistentes de IA › apps conectadas) belongs to this agent, by the name its
  /// client registered with ("Claude", "Codex", "ChatGPT"…).
  public func matches(_ grant: OAuthAppGrant) -> Bool {
    let name = grant.clientName.lowercased()
    switch self {
    case .claude: return name.contains("claude")
    case .chatgpt: return name.contains("chatgpt")
    case .codex: return name.contains("codex")
    }
  }

  /// What this agent can see of `projectIds` through its A1 connector. Any one grant that reaches every
  /// project is enough (people reconnect, so one agent can hold several grants).
  public func access(to projectIds: [ProjectID], grants: [OAuthAppGrant]) -> AgentAccess {
    let mine = grants.filter(matches)
    if mine.isEmpty { return .notConnected }
    let full = mine.contains { grant in
      guard let allowed = grant.allowedProjectIds, !allowed.isEmpty else { return true }
      return projectIds.allSatisfy(allowed.contains)
    }
    return full ? .connected : .restricted
  }

  /// Links that open a new chat with `prompt` in this agent, to try in order until one opens: the native
  /// app first, then the web (which has the same connectors). Claude and Codex prefill the composer and
  /// wait; ChatGPT sends it.
  public func urls(prompt: String, desktop: Bool) -> [URL] {
    switch self {
    case .claude:
      // claude:// is Claude for Mac's scheme. On iPhone and iPad the https link opens the app if it's
      // installed (universal link), else Safari.
      let web = agentURL("https://claude.ai/new", ["q": prompt])
      return desktop ? [agentURL("claude://claude.ai/new", ["q": prompt]), web] : [web]
    case .chatgpt:
      return [agentURL("https://chatgpt.com/", ["q": prompt])]
    case .codex:
      return [agentURL("codex://threads/new", ["prompt": prompt])]
    }
  }
}

public enum AgentAccess: Sendable, Equatable {
  /// Connected and allowed to see everything in the handoff.
  case connected
  /// Connected, but its grant is limited to other projects, so it can't load (all of) this one.
  case restricted
  /// No A1 connector for this agent yet (or it's set up with an API token, which the app can't see).
  case notConnected
}

/// What gets handed to the agent: one project, or a custom view and the projects it joins.
public enum AgentContext: Sendable, Equatable {
  case project(TaskProject)
  case view(CustomView, projects: [TaskProject])

  public var projectIds: [ProjectID] {
    switch self {
    case let .project(project): [project.id]
    case let .view(_, projects): projects.map(\.id)
    }
  }
}

public enum AgentPrompt {
  /// The first message for the agent: which project(s) to work on, by name and id, how to load them with
  /// A1's MCP tools, and what the person asked for (or a summary when they asked for nothing).
  /// `today` is the person's local date (YYYY-MM-DD), so "overdue" means the same to the agent.
  public static func make(_ context: AgentContext, request: String, today: String) -> String {
    let asked = request.trimmingCharacters(in: .whitespacesAndNewlines)
    var lines: [String] = []
    switch context {
    case let .project(project):
      lines.append("Trabajemos con mi proyecto «\(label(project.icon, project.name))» de A1 (projectId \(project.id)).")
      lines.append("")
      lines.append("Antes de responder, cargá su contexto con el conector de A1:")
      lines.append("- Tareas abiertas: get_tasks con projectId \(project.id) y today \(today).")
      lines.append("- Notas: list_notes con projectId \(project.id), y get_note para leer las que importen.")
      lines.append("")
      lines.append(asked.isEmpty
        ? "Después resumime en qué está: lo pendiente, lo vencido y lo que dicen las notas. Y esperá mis instrucciones."
        : asked)
    case let .view(view, projects):
      lines.append("Trabajemos con mi vista «\(label(view.icon, view.name))» de A1, que junta estos proyectos:")
      for project in projects {
        lines.append("- «\(label(project.icon, project.name))» (projectId \(project.id))")
      }
      lines.append("")
      lines.append("Antes de responder, cargá el contexto de cada uno con el conector de A1:")
      lines.append("- Tareas abiertas: get_tasks con su projectId y today \(today).")
      lines.append("- Notas: list_notes con su projectId, y get_note para leer las que importen.")
      lines.append("")
      lines.append(asked.isEmpty
        ? "Después resumime en qué están, juntos: lo pendiente, lo vencido y lo que dicen las notas. Y esperá mis instrucciones."
        : asked)
    }
    return lines.joined(separator: "\n")
  }

  private static func label(_ icon: String?, _ name: String) -> String {
    [icon, name].compactMap { $0 }.joined(separator: " ")
  }
}

/// `base` plus query items, encoding everything but unreserved characters: a "+" or "&" in the prompt has
/// to reach the agent as typed, not as a space or a new parameter.
private func agentURL(_ base: String, _ query: KeyValuePairs<String, String>) -> URL {
  // ASCII only: CharacterSet.alphanumerics would leave "á" or "ñ" unencoded.
  let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
  let encoded = query
    .map { "\($0.key)=\($0.value.addingPercentEncoding(withAllowedCharacters: unreserved) ?? "")" }
    .joined(separator: "&")
  return URL(string: "\(base)?\(encoded)")!
}
