// Compiled into both the app and the A1Widgets extension: ActivityKit needs the same attributes type on
// both sides, and a Live Activity button needs its intent in the extension (to draw) and in the app (to run).
#if os(iOS)
import A1Kit
import ActivityKit
import AppIntents
import Foundation

/// The Session's Live Activity (lock screen and Dynamic Island). Everything it shows changes, so it all
/// lives in the content state.
struct SessionActivityAttributes: ActivityAttributes {
  typealias ContentState = SessionActivityState
}

/// A button on the Live Activity. As a `LiveActivityIntent` it runs in the app's process, woken in the
/// background, and does what the same button on a notification does.
struct SessionActivityIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Sesión"
  static let isDiscoverable = false

  @Parameter(title: "Acción") var action: String
  /// The task the button was drawn for; a stale button (the session moved on) does nothing.
  @Parameter(title: "Tarea") var taskId: Int

  init() {}

  init(_ action: SessionAction, taskId: TaskID) {
    self.action = action.rawValue
    self.taskId = taskId
  }

  func perform() async throws -> some IntentResult {
    #if A1_APP
    await SessionController.shared.handle(action: action, taskId: taskId, fromActivity: true)
    #endif
    return .result()
  }
}
#endif
