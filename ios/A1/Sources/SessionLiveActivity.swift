#if os(iOS)
import A1Kit
import ActivityKit
import Foundation
import WidgetKit

/// Keeps the Session's Live Activity in step with the session: started with it, updated on every change
/// (in the app or from a button), ended when it ends. The system counts the clocks; see
/// `SessionActivityState` for what happens when time passes with the app asleep.
@MainActor
enum SessionLiveActivity {
  /// Updates run one after another, so a quick second change never lands before the first.
  private static var work: Task<Void, Never>?

  /// Shows `session` (or ends the activity when there's none). `start` asks for a new activity when none is
  /// showing; only from the app in the foreground, which is the only place the system allows it.
  @discardableResult
  static func sync(_ session: TaskSession?, projects: [TaskID: String], start: Bool) -> Task<Void, Never> {
    let previous = work
    let task = Task { @MainActor in
      await previous?.value
      await apply(session, projects: projects, start: start)
    }
    work = task
    return task
  }

  private static func apply(_ session: TaskSession?, projects: [TaskID: String], start: Bool) async {
    let activities = Activity<SessionActivityAttributes>.activities
    guard let session else {
      for activity in activities { await activity.end(nil, dismissalPolicy: .immediate) }
      return
    }
    // Woken in the background the app may not know the project yet: keep the one already shown.
    let shown = activities.first?.content.state
    let state = session.activityState { id in projects[id] ?? (shown?.taskId == id ? shown?.project : nil) }
    let content = ActivityContent(state: state, staleDate: session.activityStaleDate)
    if session.isFinished {
      for activity in activities { await activity.end(content, dismissalPolicy: .after(.now.addingTimeInterval(15 * 60))) }
      return
    }
    if let activity = activities.first {
      for extra in activities.dropFirst() { await extra.end(nil, dismissalPolicy: .immediate) }
      await activity.update(content)
    } else if start, ActivityAuthorizationInfo().areActivitiesEnabled {
      _ = try? Activity.request(attributes: SessionActivityAttributes(), content: content)
    }
  }
}
/// The Session widget and the Sesión control read the session from the shared keychain: the same state as
/// the Live Activity, from which they work out on their own when a task's time runs out or a break ends.
@MainActor
enum SessionWidgets {
  static func update(_ session: TaskSession?, projects: [TaskID: String]) {
    let state = session.flatMap { $0.isFinished ? nil : $0.activityState { projects[$0] } }
    let bridge = ShareBridge.main
    guard bridge.loadSession() != state else { return }
    bridge.saveSession(state)
    WidgetCenter.shared.reloadTimelines(ofKind: "a1.session")
    ControlCenter.shared.reloadControls(ofKind: "a1.control.session")
  }
}
#endif
