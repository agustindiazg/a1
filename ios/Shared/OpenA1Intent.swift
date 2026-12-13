// Compiled into both the app and the A1Widgets extension: a control needs its intent in the extension (to
// draw) and in the app (to run, since it opens the app).
#if os(iOS)
import AppIntents
import Foundation
import WidgetKit

/// Where a control (Centro de control, lock screen, Action button) opens A1.
enum A1Place: String, AppEnum {
  case task, note, link, session, today

  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Lugar"
  static let caseDisplayRepresentations: [A1Place: DisplayRepresentation] = [
    .task: "Nueva tarea", .note: "Nueva nota", .link: "Nuevo link", .session: "Sesión", .today: "Hoy",
  ]

  /// The deep link the app already handles (see AppDeepLink).
  var url: URL {
    switch self {
    case .task: URL(string: "a1://new")!
    case .note: URL(string: "a1://note")!
    case .link: URL(string: "a1://link")!
    case .session: URL(string: "a1://session")!
    case .today: URL(string: "a1://today")!
    }
  }
}

/// Opens A1 on a place. Runs in the app, which it launches.
struct OpenA1Intent: AppIntent {
  static let title: LocalizedStringResource = "Abrir A1"
  static let isDiscoverable = false
  static let openAppWhenRun = true

  @Parameter(title: "Lugar") var place: A1Place

  init() {}

  init(_ place: A1Place) {
    self.place = place
  }

  @MainActor
  func perform() async throws -> some IntentResult {
    #if A1_APP
    QuickCaptureCoordinator.shared.open(place.url)
    #endif
    return .result()
  }
}
/// The Sesión control: lit while a session runs. Tapping it opens the session (or "Nueva sesión"); it never
/// starts or ends one by itself, so the app puts the control back as it was.
struct OpenSessionIntent: SetValueIntent {
  static let title: LocalizedStringResource = "Sesión"
  static let isDiscoverable = false
  static let openAppWhenRun = true

  @Parameter(title: "En curso") var value: Bool

  init() {}

  @MainActor
  func perform() async throws -> some IntentResult {
    #if A1_APP
    QuickCaptureCoordinator.shared.open(A1Place.session.url)
    #endif
    ControlCenter.shared.reloadControls(ofKind: "a1.control.session")
    return .result()
  }
}
#endif
