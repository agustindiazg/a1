import A1Kit
import AppIntents
import Foundation
import Observation

/// Prefill data carried from external entry points (App Intents, URL schemes, Quick Actions).
struct QuickCaptureDraft: Equatable, Sendable {
  var title: String?
  var dueDate: String?
  /// The project a widget's "+" adds to.
  var projectId: ProjectID?
  /// What the sheet opens on: the Nota and Link controls open it on theirs.
  var kind: CaptureSheet.Kind = .task

  var hasContent: Bool { title != nil || dueDate != nil || projectId != nil }
}

enum A1QuickAction {
  static let newTaskType = "com.a1.new-task"
}

/// Supported `a1://` URLs for Shortcuts, widgets, and launchers.
/// Examples:
///   - `a1://new`
///   - `a1://new?title=Comprar%20leche&due=today`
///   - `a1://today`, `a1://upcoming`, `a1://all`, `a1://assigned`, `a1://search`
///   - `a1://session` (the Session's Live Activity): the session running, or "Nueva sesión"
///   - Widgets and controls: `a1://new?project=12&due=today`, `a1://note`, `a1://link`, `a1://project/12`,
///     `a1://view/3`, `a1://task/45`
enum AppDeepLink: Equatable {
  case capture(QuickCaptureDraft)
  case today
  case upcoming
  case all
  case assigned
  case search
  case session
  case project(ProjectID)
  case view(ViewID)
  case task(TaskID)

  init?(url: URL) {
    guard url.scheme?.lowercased() == "a1" else { return nil }
    let host = url.host?.lowercased() ?? ""
    let path = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
    let route = host.isEmpty ? path : host
    // The id in a1://project/12 (or a1:project/12).
    let id = Int(url.lastPathComponent)

    switch route {
    case "", "new", "add", "capture":
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
      let rawTitle = items.first { $0.name == "title" || $0.name == "q" }?.value?.trimmingCharacters(in: .whitespacesAndNewlines)
      let rawDue = items.first { $0.name == "due" || $0.name == "dueDate" }?.value?.trimmingCharacters(in: .whitespacesAndNewlines)

      let dueDate: String? = switch rawDue?.lowercased() {
      case "today", "hoy": DueDates.today()
      case "tomorrow", "manana", "mañana": DueDates.addingDays(1)
      case let iso? where DueDates.date(iso) != nil: iso
      default: nil
      }

      let draft = QuickCaptureDraft(
        title: (rawTitle?.isEmpty ?? true) ? nil : rawTitle,
        dueDate: dueDate,
        projectId: items.first { $0.name == "project" }?.value.flatMap { Int($0) }
      )
      self = .capture(draft)
    case "note", "nota":
      self = .capture(QuickCaptureDraft(kind: .note))
    case "link":
      self = .capture(QuickCaptureDraft(kind: .link))
    case "today", "hoy":
      self = .today
    case "upcoming", "proximos":
      self = .upcoming
    case "all", "todas":
      self = .all
    case "assigned", "asignadas":
      self = .assigned
    case "search", "buscar":
      self = .search
    case "session", "sesion", "sesión":
      self = .session
    case "project", "proyecto":
      guard let id else { return nil }
      self = .project(id)
    case "view", "vista":
      guard let id else { return nil }
      self = .view(id)
    case "task", "tarea":
      guard let id else { return nil }
      self = .task(id)
    default:
      return nil
    }
  }
}

/// Bridges external entry points (App Intents, URL schemes, Home Screen Quick Actions) to the live app.
@MainActor @Observable
final class QuickCaptureCoordinator {
  static let shared = QuickCaptureCoordinator()

  weak var store: AppStore?
  private(set) var captureRequestID: UUID?
  private var pendingDraft: QuickCaptureDraft?

  private init() {}

  func requestCapture(_ draft: QuickCaptureDraft = QuickCaptureDraft()) {
    pendingDraft = draft
    captureRequestID = UUID()
  }

  /// A deep link to follow, from a control (OpenA1Intent runs in the app). A1App follows it.
  private(set) var requestedURL: URL?

  func open(_ url: URL) { requestedURL = url }

  func consumeURL() -> URL? {
    defer { requestedURL = nil }
    return requestedURL
  }

  func consumeCapture() -> QuickCaptureDraft? {
    guard captureRequestID != nil else { return nil }
    let draft = pendingDraft
    pendingDraft = nil
    captureRequestID = nil
    return draft
  }

  func ingest(_ task: TaskItem) {
    store?.ingestExternalTask(task)
  }
}

enum A1IntentError: Error, CustomLocalizedStringResourceConvertible {
  case signedOut
  case noProject
  case failed(String)

  var localizedStringResource: LocalizedStringResource {
    switch self {
    case .signedOut:
      "Iniciá sesión en A1 antes de agregar tareas."
    case .noProject:
      "No tenés ningún proyecto disponible en A1."
    case let .failed(message):
      "\(message)"
    }
  }
}

/// Creates a task directly in the user's default inbox project without opening the app.
struct AddTaskIntent: AppIntent {
  static let title: LocalizedStringResource = "Agregar tarea"
  static let description = IntentDescription("Guarda una tarea rápida en tu proyecto principal de A1.")
  static let openAppWhenRun = false

  @Parameter(title: "Tarea", requestValueDialog: IntentDialog("¿Qué tarea querés agregar?"))
  var title: String

  @Parameter(title: "Fecha límite", default: nil)
  var dueDate: Date?

  static var parameterSummary: some ParameterSummary {
    Summary("Agregar \(\.$title)") {
      \.$dueDate
    }
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleanTitle.isEmpty else {
      throw $title.needsValueError("¿Qué tarea querés agregar?")
    }

    let dueISO = dueDate.map { DueDates.iso($0) }
    let client = APIClient(baseURL: A1App.serverURL)

    do {
      let result = try await client.quickAddTask(title: cleanTitle, dueDate: dueISO)
      await QuickCaptureCoordinator.shared.ingest(result.task)
      return .result(dialog: IntentDialog("Listo, agregué «\(result.task.title)» a \(result.project.name)."))
    } catch APIError.unauthorized {
      throw A1IntentError.signedOut
    } catch QuickAddError.emptyTitle {
      throw $title.needsValueError("¿Qué tarea querés agregar?")
    } catch QuickAddError.noProjectAvailable {
      throw A1IntentError.noProject
    } catch {
      let message = (error as? LocalizedError)?.errorDescription ?? "No se pudo guardar la tarea."
      throw A1IntentError.failed(message)
    }
  }
}

/// Opens A1 straight into the quick-capture sheet (useful for Shortcuts, Action Button, and Spotlight).
struct OpenQuickCaptureIntent: AppIntent {
  static let title: LocalizedStringResource = "Abrir nueva tarea"
  static let description = IntentDescription("Abre A1 directamente en la pantalla de nueva tarea.")
  static let openAppWhenRun = true

  @Parameter(title: "Título", default: nil)
  var prefillTitle: String?

  static var parameterSummary: some ParameterSummary {
    Summary("Abrir nueva tarea") {
      \.$prefillTitle
    }
  }

  func perform() async throws -> some IntentResult {
    let cleanTitle = prefillTitle?.trimmingCharacters(in: .whitespacesAndNewlines)
    let draft = QuickCaptureDraft(title: (cleanTitle?.isEmpty ?? true) ? nil : cleanTitle)
    await QuickCaptureCoordinator.shared.requestCapture(draft)
    return .result()
  }
}

/// Registers A1's phrases with Siri, Spotlight, and the Shortcuts app.
struct A1Shortcuts: AppShortcutsProvider {
  static var shortcutTileColor: ShortcutTileColor { .purple }

  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: AddTaskIntent(),
      phrases: [
        "Agregar tarea en \(.applicationName)",
        "Nueva tarea en \(.applicationName)",
        "Guardar tarea en \(.applicationName)",
        "Anotar tarea en \(.applicationName)",
      ],
      shortTitle: "Agregar tarea",
      systemImageName: "plus.circle.fill"
    )
    AppShortcut(
      intent: OpenQuickCaptureIntent(),
      phrases: [
        "Abrir nueva tarea en \(.applicationName)",
        "Captura rápida en \(.applicationName)",
      ],
      shortTitle: "Captura rápida",
      systemImageName: "square.and.pencil"
    )
  }
}

/// Opens A1 on "Nueva sesión" (or the session running). For Shortcuts and the Action Button.
struct StartSessionIntent: AppIntent {
  static let title: LocalizedStringResource = "Empezar sesión"
  static let description = IntentDescription("Abre A1 para elegir tareas y empezar una sesión con tiempo.")
  static let openAppWhenRun = true

  func perform() async throws -> some IntentResult {
    await MainActor.run { SessionController.shared.presentRequested = true }
    return .result()
  }
}
