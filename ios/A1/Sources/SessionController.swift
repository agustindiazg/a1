import A1Kit
import Foundation
import Observation
import UserNotifications

/// Where a Session's tasks come from: the screen it was started on (Hoy when started from outside a list).
enum SessionSource: Hashable, Codable {
  case today, upcoming, all, assigned
  case project(ProjectID)
  case view(ViewID)
}

/// The one Session on this device (see `TaskSession`): kept in UserDefaults, told to the person through
/// local notifications and (on iPhone) a Live Activity, whose buttons work without opening the app.
/// Nothing reaches the server except completing a task.
@MainActor @Observable
final class SessionController {
  static let shared = SessionController()

  private(set) var session: TaskSession?
  /// Where the running session was started: "Agregar tareas" offers that list's other tasks.
  private(set) var source: SessionSource = .today
  /// A session notification was tapped: show the session.
  var presentRequested = false
  /// For in-app completes and to apply what notification actions did.
  weak var store: AppStore?

  private static let defaultsKey = "a1.session"
  private static let sourceKey = "a1.session.source"
  /// Notification updates run one after another, so a quick second change never leaves the first's behind.
  private var notifying: Task<Void, Never>?

  private init() {
    if let data = UserDefaults.standard.data(forKey: Self.defaultsKey) {
      session = try? JSONDecoder().decode(TaskSession.self, from: data)
    }
    if let data = UserDefaults.standard.data(forKey: Self.sourceKey),
       let source = try? JSONDecoder().decode(SessionSource.self, from: data) {
      self.source = source
    }
    #if os(iOS)
    // A session saved before the widget existed (or a keychain that lost it).
    SessionWidgets.update(session, projects: [:])
    #endif
  }

  /// The session as it is at `now` (a break that's over has already started the next task).
  func display(now: Date) -> TaskSession? {
    guard var s = session else { return nil }
    s.catchUp(now: now)
    return s
  }

  var isActive: Bool { session.map { !$0.isFinished } ?? false }

  // MARK: in the app

  func start(_ session: TaskSession, from source: SessionSource) {
    self.session = session
    self.source = source
    UserDefaults.standard.set(try? JSONEncoder().encode(source), forKey: Self.sourceKey)
    commit(announce: false, startActivity: true)
    Task { _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) }
  }

  func complete() {
    guard let id = display(now: .now)?.current?.taskId else { return }
    change { $0.complete(now: $1) }
    markDone(id)
  }

  func skip() { change { $0.skip(now: $1) } }
  func extend(_ minutes: Int = 10) { change { $0.extend(minutes: minutes, now: $1) } }
  func doItNow() { change { $0.doItNow(now: $1) } }
  func endBreak() { change { $0.endBreak(now: $1) } }
  func remove(_ taskId: TaskID) { change { $0.remove(taskId, now: $1) } }
  func end() { change { $0.end(now: $1) } }
  func add(_ items: [TaskSession.Item]) { change { $0.add(items, now: $1) } }
  func moveUpcoming(from source: IndexSet, to destination: Int) { change { s, _ in s.moveUpcoming(fromOffsets: source, toOffset: destination) } }
  func setMinutes(_ minutes: Int, for taskId: TaskID) { change { s, _ in s.setMinutes(minutes, for: taskId) } }

  /// Closes a finished session (or throws away one in progress, e.g. on sign-out).
  func discard() {
    session = nil
    commit(announce: false)
  }

  /// Follows the tasks: titles change, and tasks completed or deleted elsewhere leave the session. Only
  /// with a fresh snapshot, so a half-loaded store never empties it.
  func reconcile(with store: AppStore) {
    guard store.connection == .live, var s = session, !s.isFinished else { return }
    if let me = store.me, me.id != s.userId {
      discard()
      return
    }
    let now = Date.now
    s.catchUp(now: now)
    for item in s.queue {
      guard let task = store.tasks[item.taskId] else {
        s.remove(item.taskId, now: now)
        continue
      }
      if task.done { s.completedElsewhere(item.taskId, now: now) }
    }
    s.retitle(Dictionary(store.tasks.values.map { ($0.id, $0.title) }, uniquingKeysWith: { a, _ in a }))
    guard s != session else { return }
    session = s
    commit(announce: false)
  }

  /// Back in the foreground: a break may have ended meanwhile.
  func refresh() {
    guard var s = session, s.catchUp(now: .now) else { return }
    session = s
    commit(announce: false)
  }

  private func change(announce: Bool = false, _ apply: (inout TaskSession, Date) -> Void) {
    guard var s = session else { return }
    let now = Date.now
    s.catchUp(now: now)
    apply(&s, now)
    session = s
    commit(announce: announce)
  }

  private func markDone(_ id: TaskID) {
    if let store, store.connection == .live, let task = store.tasks[id] {
      if !task.done { store.toggle(id) }
    } else {
      Task { await completeOnServer(id) }
    }
  }

  // MARK: from a notification

  /// A button on a session notification (or the notification itself) or on the Live Activity. Runs with
  /// the app in the background, so the task is completed on the server directly and awaited. From a
  /// notification, what starts next is announced with another one; the Live Activity shows it instead.
  func handle(action: String, taskId: TaskID?, fromActivity: Bool = false) async {
    if action == UNNotificationDefaultActionIdentifier {
      presentRequested = true
      return
    }
    guard let s = display(now: .now), let next = s.queue.first, next.taskId == taskId,
          let action = SessionAction(rawValue: action) else { return }
    let announce = !fromActivity
    switch (action, s.phase) {
    case (.complete, .running):
      change(announce: announce) { $0.complete(now: $1) }
      await completeOnServer(next.taskId)
    case (.extend, .running):
      change { $0.extend(minutes: 10, now: $1) }
    case (.skip, .running):
      change(announce: announce) { $0.skip(now: $1) }
    case (.doItNow, .deciding):
      change(announce: announce) { $0.doItNow(now: $1) }
    case (.remove, .deciding):
      change(announce: announce) { $0.remove(next.taskId, now: $1) }
    case (.end, .deciding):
      change(announce: announce) { $0.end(now: $1) }
    case (.endBreak, .onBreak):
      change(announce: announce) { $0.endBreak(now: $1) }
    default:
      break
    }
    // In the background the app may be suspended as soon as this returns.
    await notifying?.value
    await liveActivity?.value
  }

  private func completeOnServer(_ id: TaskID) async {
    do {
      let res = try await APIClient(baseURL: A1App.serverURL).updateTaskWithResult(id: id, TaskPatch(done: true))
      store?.ingestExternalTask(res.task)
      if let next = res.nextTask { store?.ingestExternalTask(next) }
    } catch {
      let content = UNMutableNotificationContent()
      content.title = "No se pudo completar la tarea"
      content.body = "Abrí A1 para marcarla como hecha."
      try? await UNUserNotificationCenter.current().add(
        UNNotificationRequest(identifier: "\(SessionAlert.prefix)error.\(id)", content: content, trigger: nil)
      )
    }
  }

  // MARK: saving, notifications and the Live Activity

  private var liveActivity: Task<Void, Never>?

  private func commit(announce: Bool, startActivity: Bool = false) {
    if let session, let data = try? JSONEncoder().encode(session) {
      UserDefaults.standard.set(data, forKey: Self.defaultsKey)
    } else {
      UserDefaults.standard.removeObject(forKey: Self.defaultsKey)
    }
    let alerts = session?.alerts(now: .now, announce: announce) ?? []
    let previous = notifying
    notifying = Task {
      await previous?.value
      await SessionNotifications.replace(with: alerts)
    }
    #if os(iOS)
    liveActivity = SessionLiveActivity.sync(session, projects: projectNames(), start: startActivity)
    SessionWidgets.update(session, projects: projectNames())
    #endif
  }

  /// The projects of the tasks still to do, for the Live Activity (empty when the store isn't loaded).
  private func projectNames() -> [TaskID: String] {
    guard let store, let session else { return [:] }
    var names: [TaskID: String] = [:]
    for item in session.queue {
      if let task = store.tasks[item.taskId], let name = store.projects[task.projectId]?.name {
        names[item.taskId] = name
      }
    }
    return names
  }
}

/// The session's notifications: their categories (buttons) and replacing the planned ones whenever the
/// session changes. Also the app's notification delegate; reminders keep their old behavior.
final class SessionNotifications: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
  static let shared = SessionNotifications()

  static let complete = SessionAction.complete.rawValue
  static let extend = SessionAction.extend.rawValue
  static let skip = SessionAction.skip.rawValue
  static let doItNow = SessionAction.doItNow.rawValue
  static let remove = SessionAction.remove.rawValue
  static let end = SessionAction.end.rawValue

  private static let timeUpCategory = "a1.session.timeUp"
  private static let decideCategory = "a1.session.decide"

  /// Call at launch, before the app finishes launching, so taps on notifications reach us.
  static func install() {
    let center = UNUserNotificationCenter.current()
    center.delegate = shared
    center.setNotificationCategories([
      UNNotificationCategory(identifier: timeUpCategory, actions: [
        UNNotificationAction(identifier: complete, title: "Completar", icon: UNNotificationActionIcon(systemImageName: "checkmark")),
        UNNotificationAction(identifier: extend, title: "+10 min", icon: UNNotificationActionIcon(systemImageName: "plus")),
        UNNotificationAction(identifier: skip, title: "Saltar", icon: UNNotificationActionIcon(systemImageName: "forward")),
      ], intentIdentifiers: []),
      UNNotificationCategory(identifier: decideCategory, actions: [
        UNNotificationAction(identifier: doItNow, title: "Hacerla ahora", icon: UNNotificationActionIcon(systemImageName: "play")),
        UNNotificationAction(identifier: remove, title: "Sacarla de la sesión", options: [.destructive]),
        UNNotificationAction(identifier: end, title: "Terminar sesión", options: [.destructive]),
      ], intentIdentifiers: []),
    ])
  }

  /// Drops the session's planned and shown notifications and plans these instead.
  static func replace(with alerts: [SessionAlert]) async {
    let center = UNUserNotificationCenter.current()
    let pending = await center.pendingNotificationRequests().map(\.identifier)
    let delivered = await center.deliveredNotifications().map(\.request.identifier)
    let stale = (pending + delivered).filter { $0.hasPrefix(SessionAlert.prefix) && !$0.contains(".error.") }
    center.removePendingNotificationRequests(withIdentifiers: stale)
    center.removeDeliveredNotifications(withIdentifiers: stale)
    for alert in alerts { try? await center.add(request(for: alert)) }
  }

  private static func request(for alert: SessionAlert) -> UNNotificationRequest {
    let content = UNMutableNotificationContent()
    content.title = alert.title
    content.body = alert.body
    content.sound = .default
    content.interruptionLevel = .timeSensitive
    if let taskId = alert.taskId { content.userInfo = ["taskId": taskId] }
    switch alert.kind {
    case .timeUp, .nudge: content.categoryIdentifier = timeUpCategory
    case .decide: content.categoryIdentifier = decideCategory
    case .started, .rest, .finished: break
    }
    let wait = alert.at.timeIntervalSinceNow
    let trigger = wait > 1 ? UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false) : nil
    return UNNotificationRequest(identifier: alert.id, content: content, trigger: trigger)
  }

  // The completion-handler forms, not the `async` ones: Swift's thunk for an async delegate method calls
  // UIKit's completion handler from a background thread, and UIKit aborts the app when that happens
  // (it crashed on tapping a session notification).

  // Session alerts show with the app open too (time's up while on another screen). Reminders stay as
  // before: in-app they're a toast, not a banner.
  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler(notification.request.identifier.hasPrefix(SessionAlert.prefix) ? [.banner, .list, .sound] : [])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let id = response.notification.request.identifier
    guard id.hasPrefix(SessionAlert.prefix) else { return completionHandler() }
    let action = response.actionIdentifier
    let taskId = response.notification.request.content.userInfo["taskId"] as? Int
    let done = MainThreadCallback(completionHandler)
    Task { @MainActor in
      await SessionController.shared.handle(action: action, taskId: taskId)
      done.call()
    }
  }
}

/// UIKit's completion handler, carried into a main-actor task and called there.
private struct MainThreadCallback: @unchecked Sendable {
  private let callback: () -> Void
  init(_ callback: @escaping () -> Void) { self.callback = callback }
  @MainActor func call() { callback() }
}
