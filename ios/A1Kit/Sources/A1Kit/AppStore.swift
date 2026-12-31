import Foundation
import Observation

public enum ConnectionStatus: Sendable { case connecting, live, offline }

/// Client state + live sync, the native counterpart of web/src/lib/store.ts.
///
/// Writes are optimistic (the UI changes at once and rolls back on failure). Every time the event
/// stream (re)connects, a full snapshot is loaded from /api/state, so a device that was offline or
/// suspended never misses changes.
@MainActor @Observable
public final class AppStore {
  public enum Phase: Equatable { case loading, signedOut, ready }

  public private(set) var phase: Phase = .loading
  public private(set) var connection: ConnectionStatus = .connecting
  public private(set) var me: Me?
  public private(set) var projects: [ProjectID: TaskProject] = [:]
  public private(set) var tasks: [TaskID: TaskItem] = [:]
  /// Notes you can see (metadata; an open note loads its body).
  public private(set) var notes: [NoteID: NoteMeta] = [:]
  /// Links you can see (private and in your projects), newest first. nil until the first load.
  public private(set) var links: [SavedLink]?
  /// The last load of `links` failed and there's nothing to show.
  public private(set) var linksFailed = false
  /// `links` answers the latest request. A project you just joined isn't in the ones from before.
  private var linksFresh = false
  private var linksLoad: Task<Void, Never>?
  /// Images you can see (private and in your projects), newest first (see AppStore+Images.swift). nil until the first load.
  public internal(set) var images: [SavedImage]?
  /// The last load of `images` failed and there's nothing to show.
  public internal(set) var imagesFailed = false
  var imagesFresh = false
  /// Everything in a project is here, as the server has it.
  public var isUpToDate: Bool { connection == .live && linksFresh && imagesFresh }
  var imagesLoad: Task<Void, Never>?
  /// Edits of each image still on their way, sent one after the other (see `change`).
  var imageWrites: [ImageID: ImageWrites] = [:]
  var boardMoves = BoardMoves()
  /// Notes the server didn't take: the image's sheet offers them again when it opens.
  var unsavedImageCaptions: [ImageID: String] = [:]
  /// Comments of the notes open now (see NoteComments.swift), loaded when a note opens.
  public internal(set) var noteComments: [NoteID: [NoteComment]] = [:]
  /// Open notes whose comments couldn't be loaded and have nothing to show.
  public internal(set) var noteCommentsFailed: Set<NoteID> = []
  /// Your custom views (pages joining several projects), in order.
  public private(set) var customViews: [CustomView] = []
  public private(set) var prefs: [ProjectID: ProjectPrefs] = [:]
  public private(set) var users: [UserID: Profile] = [:]
  public private(set) var lastSeen: [ProjectID: Double] = [:]
  public private(set) var onlineUsers: Set<UserID> = []
  /// The last failed write, for the UI to show as a toast/alert. Set it to nil once shown.
  public var lastError: String?
  /// A peer just changed this task (highlight it briefly in the UI).
  public private(set) var recentlyChangedByOthers: [TaskID: Date] = [:]
  /// "Ana completed “Milk”" on a shared, unmuted project: the UI shows it as a toast.
  public private(set) var peerActivity: PeerActivity?
  /// Fired when a personal task reminder arrives over SSE.
  public private(set) var reminderAlert: ReminderEventPayload?
  /// Fired when completing a recurring task spawns the next occurrence (so the UI can offer Undo).
  public private(set) var recurringCompletion: RecurringCompletionNotice?

  public let api: APIClient
  private var liveTask: Task<Void, Never>?
  /// Optimistic tasks waiting for their POST: temp (negative) id → client op id.
  private var pendingCreates: [TaskID: String] = [:]
  private var nextTempId = -1
  private var tzSyncedUserId: UserID?

  /// The pictures of `images`, kept on this device once seen.
  public let imageFiles: ImageFiles
  public let linkPreviews: ImageFiles

  public init(api: APIClient) {
    self.api = api
    imageFiles = ImageFiles(api: api)
    linkPreviews = ImageFiles(api: api, folder: .cachesDirectory.appending(path: "a1-link-previews", directoryHint: .isDirectory))
  }

  // MARK: derived

  /// Sidebar order: this user's own project positions.
  public var orderedProjects: [TaskProject] {
    projects.values.filter { !(prefs[$0.id]?.archived ?? false) }
      .sorted { ($0.position, $0.id) < ($1.position, $1.id) }
  }

  public var archivedProjects: [TaskProject] {
    projects.values.filter { prefs[$0.id]?.archived ?? false }.sorted { ($0.position, $0.id) < ($1.position, $1.id) }
  }

  public var hasSharedProject: Bool { projects.values.contains { $0.members.count > 1 } }

  public func isOwner(_ projectId: ProjectID) -> Bool { projects[projectId]?.ownerId == me?.id }

  /// Whether this user may invite people to the project (the owner, or anyone when invitePolicy is "members").
  public func canInvite(_ projectId: ProjectID) -> Bool {
    guard let project = projects[projectId] else { return false }
    return project.ownerId == me?.id || project.invitePolicy == .members
  }

  /// Open tasks due in the next 7 days (after today): the "Próximos" tile count.
  public var upcomingWeekCount: Int {
    let today = DueDates.today(), weekEnd = DueDates.addingDays(7)
    return tasks.values.filter { !$0.done && ($0.dueDate.map { $0 > today && $0 <= weekEnd } ?? false) }.count
  }

  /// Newest first, like the web app.
  public func openTasks(in projectId: ProjectID) -> [TaskItem] {
    tasks.values.filter { $0.projectId == projectId && !$0.done }
      .sorted { ($0.position, $0.createdAt) > ($1.position, $1.createdAt) }
  }

  /// Most recently completed first.
  public func completedTasks(in projectId: ProjectID) -> [TaskItem] {
    tasks.values.filter { $0.projectId == projectId && $0.done }.sorted { $0.updatedAt > $1.updatedAt }
  }

  public func completedMode(for projectId: ProjectID) -> CompletedMode {
    prefs[projectId]?.completed ?? me?.defaultCompleted ?? .inline
  }

  /// Open tasks due today or earlier, across all visible projects (excluding tasks assigned to someone else).
  public var todayTasks: [TaskItem] {
    let visible = Set(orderedProjects.map(\.id))
    let myId = me?.id
    return tasks.values.filter {
      !$0.done
        && visible.contains($0.projectId)
        && ($0.assignedTo == nil || $0.assignedTo == myId)
        && DueDates.isDueByToday($0.dueDate)
    }
    .sorted {
      ($0.dueDate ?? "", $0.dueTime ?? "99:99", -$0.priority.rawValue, -$0.position)
        < ($1.dueDate ?? "", $1.dueTime ?? "99:99", -$1.priority.rawValue, -$1.position)
    }
  }

  public var upcomingTasks: [TaskItem] {
    let visible = Set(orderedProjects.map(\.id))
    let today = DueDates.today()
    return tasks.values.filter { !$0.done && visible.contains($0.projectId) && ($0.dueDate.map { $0 > today } ?? false) }
      .sorted {
        ($0.dueDate ?? "", $0.dueTime ?? "99:99", -$0.priority.rawValue, -$0.position)
          < ($1.dueDate ?? "", $1.dueTime ?? "99:99", -$1.priority.rawValue, -$1.position)
      }
  }

  public var assignedToMe: [TaskItem] {
    guard let me else { return [] }
    return tasks.values.filter { !$0.done && $0.assignedTo == me.id }
      .sorted {
        ($0.dueDate ?? "9999", -$0.priority.rawValue, -$0.position)
          < ($1.dueDate ?? "9999", -$1.priority.rawValue, -$1.position)
      }
  }

  /// All open tasks across every project (unfiltered), newest first.
  public var allOpenTasks: [TaskItem] {
    tasks.values.filter { !$0.done }
      .sorted { ($0.createdAt, $0.id) > ($1.createdAt, $1.id) }
  }

  /// All completed tasks across every project (unfiltered), most recently updated first.
  public var allCompletedTasks: [TaskItem] {
    tasks.values.filter { $0.done }
      .sorted { ($0.updatedAt, $0.id) > ($1.updatedAt, $1.id) }
  }

  public func profile(_ id: UserID?) -> Profile? { id.flatMap { users[$0] } }

  /// The default "My tasks" project (the user's oldest non-archived owned project), used for quick capture.
  public var inboxProjectId: ProjectID? {
    guard let me else { return orderedProjects.first?.id }
    return orderedProjects.filter { $0.ownerId == me.id }.min { $0.id < $1.id }?.id
      ?? projects.values.filter { $0.ownerId == me.id }.min { $0.id < $1.id }?.id
      ?? orderedProjects.first?.id
  }

  /// Applies a task created outside the store (e.g. from an App Intent) if this store is active.
  public func ingestExternalTask(_ task: TaskItem) {
    guard phase == .ready, projects[task.projectId] != nil else { return }
    tasks[task.id] = task
  }

  // MARK: lifecycle

  /// Call once at launch: loads the snapshot if a session cookie exists, then stays live.
  public func start() async {
    do {
      apply(try await api.state())
      phase = .ready
      goLive()
    } catch APIError.unauthorized {
      phase = .signedOut
    } catch {
      // Server unreachable: stay on the loading screen state but keep retrying through the stream.
      phase = .ready
      connection = .offline
      goLive()
    }
  }

  /// The app came back to the foreground: iOS may have killed the stream while suspended.
  public func resume() {
    guard phase == .ready else { return }
    if connection != .live { goLive() }
  }

  public func suspend() {
    liveTask?.cancel()
    liveTask = nil
    connection = .offline
  }

  private func goLive() {
    liveTask?.cancel()
    liveTask = Task { [weak self] in
      var delay: Duration = .seconds(1)
      while !Task.isCancelled {
        guard let self else { return }
        self.connection = .connecting
        do {
          for try await message in self.api.events() {
            switch message {
            case .open:
              self.apply(try await self.api.state())
              self.reloadLinks()
              self.reloadImages()
              self.reloadOpenNoteComments()
              self.connection = .live
              delay = .seconds(1)
            case let .event(event):
              self.handle(event)
            }
          }
        } catch APIError.unauthorized {
          self.signedOutLocally()
          return
        } catch {
          // Network error or the server restarted: back off and reconnect.
        }
        if Task.isCancelled { return }
        self.connection = .offline
        try? await Task.sleep(for: delay)
        delay = min(delay * 2, .seconds(30))
      }
    }
  }

  // MARK: auth

  public func login(username: String, password: String) async throws {
    try await api.login(username: username, password: password)
    await start()
  }

  public func signup(username: String, password: String) async throws {
    try await api.signup(username: username, password: password)
    await start()
  }

  public func continueAsGuest() async throws {
    try await api.guest()
    await start()
  }

  public func logout() async {
    try? await api.logout()
    signedOutLocally()
  }

  func signedOutLocally() {
    liveTask?.cancel()
    liveTask = nil
    phase = .signedOut
    me = nil
    projects = [:]; tasks = [:]; notes = [:]; prefs = [:]; users = [:]; lastSeen = [:]; onlineUsers = []
    linksLoad?.cancel(); links = nil; linksFailed = false; linksFresh = false
    imagesLoad?.cancel(); images = nil; imagesFailed = false; imagesFresh = false; imageWrites = [:]; boardMoves = BoardMoves(); unsavedImageCaptions = [:]
    Task { [imageFiles, linkPreviews] in
      await imageFiles.clear()
      await linkPreviews.clear()
    }
    noteComments = [:]; noteCommentsFailed = []
    customViews = []
    pendingCreates = [:]
  }

  // MARK: writes (optimistic)

  @discardableResult
  public func addTask(
    title: String,
    to projectId: ProjectID,
    dueDate: String? = nil,
    dueTime: String? = nil,
    dueTz: String? = nil,
    priority: TaskPriority = .none,
    recurrence: RecurrenceRule? = nil,
    subtasks: [String]? = nil,
    reminders: [ReminderInput]? = nil,
    assignedTo: UserID? = nil,
    tags: [String] = []
  ) -> TaskID? {
    let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty, let me else { return nil }
    let tempId = nextTempId
    nextTempId -= 1
    let opId = UUID().uuidString
    let now = Date.now.timeIntervalSince1970 * 1000
    let maxPos = tasks.values.filter { $0.projectId == projectId }.map(\.position).max() ?? 0
    let effectiveTime = dueDate != nil ? dueTime : nil
    let effectiveTz = (dueDate != nil && (effectiveTime != nil || !(reminders ?? []).isEmpty)) ? (dueTz ?? TimeZone.current.identifier) : dueTz
    let optimisticSubs = (subtasks ?? []).enumerated().map { idx, st in
      Subtask(id: -(idx + 1), taskId: tempId, title: st, done: false, position: Double((idx + 1) * 1024))
    }
    tasks[tempId] = TaskItem(
      id: tempId, projectId: projectId, title: title, done: false, position: max(maxPos + 1024, now),
      dueDate: dueDate, dueTime: effectiveTime, dueTz: effectiveTz, priority: priority, recurrence: recurrence,
      subtasks: optimisticSubs, reminders: [], assignedTo: assignedTo, tags: tags,
      createdBy: me.id, completedBy: nil, createdVia: nil, createdAt: now, updatedAt: now
    )
    pendingCreates[tempId] = opId
    Task {
      do {
        let task = try await api.createTask(
          projectId: projectId, title: title, dueDate: dueDate, dueTime: effectiveTime, dueTz: effectiveTz,
          priority: priority, recurrence: recurrence, subtasks: subtasks, reminders: reminders,
          assignedTo: assignedTo, tags: tags.isEmpty ? nil : tags, clientOpId: opId
        )
        pendingCreates[tempId] = nil
        tasks[tempId] = nil
        tasks[task.id] = task
      } catch {
        pendingCreates[tempId] = nil
        tasks[tempId] = nil
        fail(error)
      }
    }
    return tempId
  }

  public func toggle(_ id: TaskID) {
    guard let task = tasks[id] else { return }
    let completingRecurring = !task.done && task.recurrence != nil
    let originalRecurrence = task.recurrence
    let before = task
    var optimistic = task
    optimistic.done.toggle()
    optimistic.completedBy = optimistic.done ? self.me?.id : nil
    optimistic.completedVia = nil
    optimistic.updatedAt = Date.now.timeIntervalSince1970 * 1000
    tasks[id] = optimistic
    Task {
      do {
        let res = try await api.updateTaskWithResult(id: id, TaskPatch(done: !before.done))
        tasks[res.task.id] = res.task
        if let next = res.nextTask {
          tasks[next.id] = next
          if completingRecurring, let rule = originalRecurrence {
            recurringCompletion = RecurringCompletionNotice(
              completedTaskId: res.task.id,
              nextTaskId: next.id,
              nextDueDate: next.dueDate,
              title: res.task.title,
              recurrence: rule
            )
          }
        }
      } catch {
        if tasks[id] != nil { tasks[id] = before }
        fail(error)
      }
    }
  }

  public func undoRecurrence(_ notice: RecurringCompletionNotice) {
    Task {
      do {
        let res = try await api.undoRecurrence(
          taskId: notice.completedTaskId,
          nextTaskId: notice.nextTaskId,
          recurrence: notice.recurrence
        )
        if let removed = res.removedTaskId { tasks[removed] = nil }
        tasks[res.task.id] = res.task
      } catch {
        fail(error)
      }
    }
  }

  public func rename(_ id: TaskID, to title: String) {
    let title = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty, tasks[id]?.title != title else { return }
    update(id, TaskPatch(title: title)) { $0.title = title }
  }

  public func setDueDate(_ id: TaskID, _ iso: String?) {
    update(id, TaskPatch(dueDate: .some(iso))) {
      $0.dueDate = iso
      if iso == nil { $0.dueTime = nil }
    }
  }

  public func setPriority(_ id: TaskID, _ priority: TaskPriority) {
    guard tasks[id]?.priority != priority else { return }
    update(id, TaskPatch(priority: priority)) { $0.priority = priority }
  }

  public func setSchedule(
    _ id: TaskID,
    dueDate: String?,
    dueTime: String?,
    recurrence: RecurrenceRule?,
    reminders: [ReminderInput]
  ) {
    let effectiveTime = dueDate != nil ? dueTime : nil
    let tz = (dueDate != nil && (effectiveTime != nil || !reminders.isEmpty)) ? TimeZone.current.identifier : nil
    update(
      id,
      TaskPatch(
        dueDate: .some(dueDate),
        dueTime: .some(effectiveTime),
        dueTz: .some(tz),
        recurrence: .some(recurrence),
        reminders: reminders
      )
    ) {
      $0.dueDate = dueDate
      $0.dueTime = effectiveTime
      $0.dueTz = tz
      $0.recurrence = recurrence
    }
  }

  public func addSubtask(_ title: String, to taskId: TaskID) {
    let clean = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty, taskId > 0, var task = tasks[taskId] else { return }
    let before = task
    let maxPos = task.subtasks.map(\.position).max() ?? 0
    let tempSub = Subtask(id: nextTempId, taskId: taskId, title: clean, done: false, position: maxPos + 1024)
    nextTempId -= 1
    task.subtasks.append(tempSub)
    tasks[taskId] = task
    Task {
      do { tasks[taskId] = try await api.addSubtask(taskId: taskId, title: clean) } catch {
        tasks[taskId] = before
        fail(error)
      }
    }
  }

  public func toggleSubtask(_ subtaskId: SubtaskID, in taskId: TaskID) {
    guard var task = tasks[taskId], let idx = task.subtasks.firstIndex(where: { $0.id == subtaskId }) else { return }
    let before = task
    let nextDone = !task.subtasks[idx].done
    task.subtasks[idx].done = nextDone
    tasks[taskId] = task
    Task {
      do {
        let saved = try await api.updateSubtask(id: subtaskId, done: nextDone)
        tasks[taskId] = saved
        // A task with subtasks is done exactly when all of them are: checking the last one
        // completes it, unchecking one reopens it (through `toggle`, so recurrence still applies).
        if nextDone, !saved.done, saved.subtasks.allSatisfy(\.done) {
          toggle(taskId)
        } else if !nextDone, saved.done {
          toggle(taskId)
        }
      } catch {
        tasks[taskId] = before
        fail(error)
      }
    }
  }

  public func deleteSubtask(_ subtaskId: SubtaskID, from taskId: TaskID) {
    guard var task = tasks[taskId] else { return }
    let before = task
    task.subtasks.removeAll { $0.id == subtaskId }
    tasks[taskId] = task
    Task {
      do { tasks[taskId] = try await api.deleteSubtask(id: subtaskId) } catch {
        tasks[taskId] = before
        fail(error)
      }
    }
  }

  public func promoteSubtask(_ subtaskId: SubtaskID, from taskId: TaskID) {
    Task {
      do {
        let res = try await api.promoteSubtask(id: subtaskId)
        tasks[res.parentTask.id] = res.parentTask
        tasks[res.task.id] = res.task
      } catch {
        fail(error)
      }
    }
  }

  public func snoozeReminder(_ reminderId: ReminderID, minutes: Int = 15) {
    Task {
      do {
        let updated = try await api.snoozeReminder(id: reminderId, minutes: minutes)
        tasks[updated.id] = updated
      } catch {
        fail(error)
      }
    }
  }

  public func move(_ id: TaskID, to projectId: ProjectID) {
    update(id, TaskPatch(projectId: projectId)) { $0.projectId = projectId }
  }

  /// Manual order: puts task `id` at `index` of `ordered` (a project's tasks as shown, highest position first)
  /// once it's taken out of it. Only its own position changes, like a drag on the web.
  public func reorderTask(_ id: TaskID, to index: Int, in ordered: [TaskItem]) {
    guard let position = Self.position(inserting: id, at: index, into: ordered), tasks[id]?.position != position else { return }
    update(id, TaskPatch(position: position)) { $0.position = position }
  }

  /// `List.onMove` on a project's tasks (offsets before the move). Dragging one of `together` (the tasks
  /// picked in selection mode) brings the others along.
  public func moveTasks(_ ordered: [TaskItem], from source: IndexSet, to destination: Int, together: Set<TaskID> = []) {
    guard source.count == 1, let from = source.first, ordered.indices.contains(from) else { return }
    let id = ordered[from].id
    let ids = together.contains(id) ? together.union([id]) : [id]
    let index = ordered.prefix(max(0, min(destination, ordered.count))).filter { !ids.contains($0.id) }.count
    reorderTasks(ids, to: index, in: ordered)
  }

  /// Manual order for several tasks: puts them together, in the order shown, at `index` of `ordered` once
  /// they're taken out of it. Each one's position is sent on its own, like a single move.
  public func reorderTasks(_ ids: Set<TaskID>, to index: Int, in ordered: [TaskItem]) {
    guard let positions = Self.positions(moving: ids, at: index, into: ordered) else { return }
    for (id, position) in positions where tasks[id]?.position != position {
      update(id, TaskPatch(position: position)) { $0.position = position }
    }
  }

  /// The positions that put `ids` (in the order shown) at `index` of `ordered` without them, evenly between
  /// their new neighbors. One task gets what `position(inserting:at:into:)` gives it.
  nonisolated static func positions(moving ids: Set<TaskID>, at index: Int, into ordered: [TaskItem]) -> [(TaskID, Double)]? {
    let moving = ordered.filter { ids.contains($0.id) }
    let rest = ordered.filter { !ids.contains($0.id) }
    guard !moving.isEmpty, !rest.isEmpty else { return nil }
    let at = min(max(index, 0), rest.count)
    let gaps = Double(moving.count + 1)
    let upper = at > 0 ? rest[at - 1].position : rest[0].position + 1024 * gaps
    let lower = at < rest.count ? rest[at].position : rest[rest.count - 1].position - 1024 * gaps
    let step = (upper - lower) / gaps
    return moving.enumerated().map { n, task in (task.id, upper - step * Double(n + 1)) }
  }

  /// The position that puts `id` at `index` of `ordered` without it (web: positionForInsert).
  nonisolated static func position(inserting id: TaskID, at index: Int, into ordered: [TaskItem]) -> Double? {
    let rest = ordered.filter { $0.id != id }
    guard !rest.isEmpty, rest.count < ordered.count else { return nil }
    if index <= 0 { return rest[0].position + 1024 }
    if index >= rest.count { return rest[rest.count - 1].position - 1024 }
    return (rest[index - 1].position + rest[index].position) / 2
  }

  /// Deletes now; returns a closure that undoes it (the server keeps deleted tasks restorable).
  @discardableResult
  public func delete(_ id: TaskID) -> (@MainActor () -> Void)? {
    guard id > 0, let task = tasks[id] else { return nil }
    tasks[id] = nil
    Task {
      do { try await api.deleteTask(id: id) } catch {
        tasks[id] = task
        fail(error)
      }
    }
    return { [weak self] in
      guard let self else { return }
      self.tasks[id] = task
      Task {
        do { self.tasks[id] = try await self.api.restoreTask(id: id) } catch {
          self.tasks[id] = nil
          self.fail(error)
        }
      }
    }
  }

  public func createProject(name: String, icon: String? = nil, color: ProjectColor? = nil) async -> TaskProject? {
    do {
      var project = try await api.createProject(name: name)
      let cleanIcon = icon?.trimmingCharacters(in: .whitespacesAndNewlines)
      let finalIcon = (cleanIcon?.isEmpty ?? true) ? nil : cleanIcon
      if finalIcon != nil || color != nil {
        let patch = ProjectUpdate(
          icon: finalIcon.map { .some($0) },
          color: color.map { .some($0) }
        )
        if let styled = try? await api.updateProject(id: project.id, patch) {
          project = styled
        }
      }
      projects[project.id] = project
      return project
    } catch {
      fail(error)
      return nil
    }
  }

  public func markSeen(_ projectId: ProjectID) {
    lastSeen[projectId] = Date.now.timeIntervalSince1970 * 1000
    Task { try? await api.markSeen(projectId: projectId) }
  }

  /// Unread dot: someone else changed a task in this project since this user last opened it.
  public func hasUnread(_ projectId: ProjectID) -> Bool {
    guard let me, let seen = lastSeen[projectId], (projects[projectId]?.members.count ?? 0) > 1 else { return false }
    return tasks.values.contains { $0.projectId == projectId && $0.updatedAt > seen && ($0.done ? $0.completedBy : $0.createdBy) != me.id }
  }

  public func setAssignee(_ id: TaskID, _ userId: UserID?) {
    update(id, TaskPatch(assignedTo: .some(userId))) { $0.assignedTo = userId }
  }

  /// "Pasar todas a Hoy": every overdue open task gets today's date.
  @discardableResult
  public func moveOverdueToToday() -> Int {
    let today = DueDates.today()
    let overdue = tasks.values.filter { !$0.done && ($0.dueDate.map { $0 < today } ?? false) }
    for t in overdue { setDueDate(t.id, today) }
    return overdue.count
  }

  public func uncheckAll(in projectId: ProjectID) {
    let before = tasks
    for (id, t) in tasks where t.projectId == projectId && t.done { tasks[id]?.done = false; tasks[id]?.completedBy = nil; tasks[id]?.completedVia = nil }
    Task {
      do { try await api.uncheckAll(projectId: projectId) } catch { tasks = before; fail(error) }
    }
  }

  public func clearCompleted(in projectId: ProjectID) {
    let removed = tasks.filter { $0.value.projectId == projectId && $0.value.done && $0.key > 0 }
    for id in removed.keys { tasks[id] = nil }
    Task {
      do { try await api.clearCompleted(projectId: projectId) } catch {
        tasks.merge(removed) { a, _ in a }
        fail(error)
      }
    }
  }

  // MARK: projects

  @discardableResult
  public func updateProject(_ id: ProjectID, _ update: ProjectUpdate) async -> Bool {
    do {
      var project = try await api.updateProject(id: id, update)
      project.position = projects[id]?.position ?? project.position
      projects[id] = project
      return true
    } catch {
      fail(error)
      return false
    }
  }

  public func deleteProject(_ id: ProjectID) async {
    do {
      try await api.deleteProject(id: id)
      removeProjectLocally(id)
    } catch { fail(error) }
  }

  /// Leave a project you don't own; as the owner of a shared project, pass who takes it over.
  public func leaveProject(_ id: ProjectID, transferTo: UserID? = nil) async {
    guard let me else { return }
    do {
      try await api.removeMember(projectId: id, userId: me.id, transferTo: transferTo)
      removeProjectLocally(id)
    } catch { fail(error) }
  }

  public func removeMember(_ userId: UserID, from projectId: ProjectID) async {
    do { try await api.removeMember(projectId: projectId, userId: userId) } catch { fail(error) }
  }

  @discardableResult
  public func addMember(_ userId: UserID, to projectId: ProjectID) async -> Bool {
    do {
      var project = try await api.addMember(projectId: projectId, userId: userId)
      project.position = projects[projectId]?.position ?? project.position
      projects[projectId] = project
      for m in project.members { users[m.id] = m }
      return true
    } catch {
      fail(error)
      return false
    }
  }

  /// This user's own display prefs for a project (completed mode, mute, archive). Optimistic.
  public func setPrefs(_ projectId: ProjectID, _ patch: ProjectPrefsPatch) {
    let before = prefs[projectId]
    var next = before ?? ProjectPrefs()
    if let completed = patch.completed { next.completed = completed }
    if let muted = patch.muted { next.muted = muted ? true : nil }
    if let archived = patch.archived { next.archived = archived ? true : nil }
    prefs[projectId] = next
    Task {
      do { prefs[projectId] = try await api.setProjectPrefs(id: projectId, patch) } catch {
        prefs[projectId] = before
        fail(error)
      }
    }
  }

  private func removeProjectLocally(_ id: ProjectID) {
    projects[id] = nil
    tasks = tasks.filter { $0.value.projectId != id }
    notes = notes.filter { $0.value.projectId != id }
  }

  /// The project as Markdown checkboxes, like the web's "Copy as Markdown".
  public func markdown(for projectId: ProjectID) -> String {
    guard let project = projects[projectId] else { return "" }
    let mine = tasks.values.filter { $0.projectId == projectId && $0.id > 0 }
      .sorted { ($0.done ? 1 : 0, -$0.position) < ($1.done ? 1 : 0, -$1.position) }
    var lines = ["# \(project.name)", ""]
    for t in mine {
      var meta: [String] = []
      if let a = profile(t.assignedTo) { meta.append("@\(a.username)") }
      if let d = t.dueDate { meta.append("due \(d)") }
      lines.append("- [\(t.done ? "x" : " ")] \(t.title)\(meta.isEmpty ? "" : " (\(meta.joined(separator: ", ")))")")
    }
    return lines.joined(separator: "\n")
  }

  // MARK: account

  public func updateMe(_ update: MeUpdate) async throws {
    let me = try await api.updateMe(update)
    self.me = me
    users[me.id] = me.profile
  }

  public func uploadAvatar(data: Data, contentType: String) async throws {
    let me = try await api.uploadAvatar(data: data, contentType: contentType)
    self.me = me
    users[me.id] = me.profile
  }

  public func removeAvatar() async throws {
    let me = try await api.removeAvatar()
    self.me = me
    users[me.id] = me.profile
  }

  public func upgradeGuest(username: String, password: String, email: String? = nil) async throws {
    let me = try await api.upgradeGuest(username: username, password: password, email: email)
    self.me = me
    users[me.id] = me.profile
  }

  @discardableResult
  public func changePassword(current: String, new: String) async throws -> Int {
    try await api.changePassword(current: current, new: new)
  }

  public func sessions() async throws -> [SessionInfo] {
    try await api.sessions()
  }

  public func revokeSession(id: Int) async throws {
    try await api.revokeSession(id: id)
  }

  public func revokeOtherSessions() async throws -> Int {
    try await api.revokeOtherSessions()
  }

  public func apiTokens() async throws -> [ApiToken] {
    try await api.apiTokens()
  }

  public func createApiToken(
    name: String,
    scopes: [String],
    expiresInDays: Int?,
    allowedProjectIds: [ProjectID]? = nil
  ) async throws -> CreatedApiToken {
    try await api.createApiToken(name: name, scopes: scopes, expiresInDays: expiresInDays, allowedProjectIds: allowedProjectIds)
  }

  public func revokeApiToken(id: Int) async throws {
    try await api.revokeApiToken(id: id)
  }

  public func oauthApps() async throws -> [OAuthAppGrant] {
    try await api.oauthApps()
  }

  public func revokeOAuthApp(familyId: String) async throws {
    try await api.revokeOAuthApp(familyId: familyId)
  }

  public func exportAccount() async throws -> Data {
    try await api.exportAccount()
  }

  public func deleteAccount(password: String?, planToken: String) async throws {
    try await api.deleteAccount(password: password, planToken: planToken)
    signedOutLocally()
  }

  private func update(_ id: TaskID, _ patch: TaskPatch, optimistic: (inout TaskItem) -> Void) {
    guard id > 0, var task = tasks[id] else { return }
    let before = task
    optimistic(&task)
    tasks[id] = task
    Task {
      do { tasks[id] = try await api.updateTask(id: id, patch) } catch {
        if tasks[id] != nil { tasks[id] = before }
        fail(error)
      }
    }
  }

  // MARK: custom views

  public func customView(_ id: ViewID) -> CustomView? { customViews.first { $0.id == id } }

  /// A view's projects you still have, in its order (archived ones included: you chose them).
  public func projects(in view: CustomView) -> [TaskProject] {
    view.projectIds.compactMap { projects[$0] }
  }

  /// Open tasks across a view's projects: its projects in order, each newest first (like a project).
  public func openTasks(in view: CustomView) -> [TaskItem] {
    projects(in: view).flatMap { openTasks(in: $0.id) }
  }

  /// Completed tasks across a view's projects, most recently completed first.
  public func completedTasks(in view: CustomView) -> [TaskItem] {
    let ids = Set(view.projectIds)
    return tasks.values.filter { $0.done && ids.contains($0.projectId) }.sorted { $0.updatedAt > $1.updatedAt }
  }

  /// Creates a view. Throws so the form can show why.
  @discardableResult
  public func createCustomView(
    name: String, icon: String?, cover: ProjectCover? = nil, projectIds: [ProjectID]
  ) async throws -> CustomView {
    do {
      let view = try await api.createCustomView(name: name, icon: icon, cover: cover, projectIds: projectIds)
      customViews = customViews.filter { $0.id != view.id } + [view]
      return view
    } catch {
      if case APIError.unauthorized = error { signedOutLocally() }
      throw error
    }
  }

  /// Saves a view's name, emoji and projects. Throws so the form can show why.
  public func updateCustomView(_ id: ViewID, _ update: CustomViewUpdate) async throws {
    do {
      let view = try await api.updateCustomView(id: id, update)
      if let i = customViews.firstIndex(where: { $0.id == id }) { customViews[i] = view }
    } catch {
      if case APIError.unauthorized = error { signedOutLocally() }
      throw error
    }
  }

  /// Changes or removes a view's cover right away (the header's "Portada" menu); undone if the server says no.
  public func setCover(_ cover: ProjectCover?, ofView id: ViewID) {
    guard let i = customViews.firstIndex(where: { $0.id == id }) else { return }
    let before = customViews[i]
    customViews[i].cover = cover
    Task {
      do {
        let view = try await api.updateCustomView(id: id, CustomViewUpdate(cover: .some(cover)))
        if let j = customViews.firstIndex(where: { $0.id == id }) { customViews[j] = view }
      } catch {
        if let j = customViews.firstIndex(where: { $0.id == id }) { customViews[j] = before }
        fail(error)
      }
    }
  }

  /// Deletes a view (only the view: its projects stay as they are).
  public func deleteCustomView(_ id: ViewID) {
    let before = customViews
    customViews.removeAll { $0.id == id }
    Task {
      do { try await api.deleteCustomView(id: id) } catch {
        customViews = before
        fail(error)
      }
    }
  }

  /// Reorders `orderedProjects` like `List.onMove` (offsets before the move); archived ones keep their
  /// place after them, as on the web. Positions are this person's own, so other members don't see it.
  public func moveProjects(from source: IndexSet, to destination: Int) {
    var visible = orderedProjects.map(\.id)
    let moving = source.map { visible[$0] }
    let insertAt = destination - source.filter { $0 < destination }.count
    visible = visible.enumerated().filter { !source.contains($0.offset) }.map(\.element)
    visible.insert(contentsOf: moving, at: max(0, min(insertAt, visible.count)))
    let ids = visible + archivedProjects.map(\.id)
    let before = ids.compactMap { id in projects[id].map { (id, $0.position) } }
    for (i, id) in ids.enumerated() { projects[id]?.position = Double(i + 1) * 1024 }
    Task {
      do { try await api.reorderProjects(ids) } catch {
        for (id, position) in before { projects[id]?.position = position }
        fail(error)
      }
    }
  }

  /// Reorders views like `List.onMove` (offsets before the move).
  public func moveCustomViews(from source: IndexSet, to destination: Int) {
    let before = customViews
    let moving = source.map { customViews[$0] }
    var rest = customViews.enumerated().filter { !source.contains($0.offset) }.map(\.element)
    let insertAt = destination - source.filter { $0 < destination }.count
    rest.insert(contentsOf: moving, at: max(0, min(insertAt, rest.count)))
    customViews = rest
    let ids = customViews.map(\.id)
    Task {
      do { try await api.reorderCustomViews(ids) } catch {
        customViews = before
        fail(error)
      }
    }
  }

  // MARK: tags

  public func tags(of target: TagTarget) -> [String] {
    switch target {
    case let .task(id): tasks[id]?.tags ?? []
    case let .note(id): notes[id]?.tags ?? []
    case let .link(id): links?.first { $0.id == id }?.tags ?? []
    }
  }

  /// Adds or removes one tag at once, then sends it; rolls back if the server says no.
  public func setTag(_ target: TagTarget, _ tag: String, add: Bool) {
    let label = Tags.clean(tag)
    guard !label.isEmpty else { return }
    if case let .task(id) = target, id <= 0 { return }
    let before = tags(of: target)
    let key = Tags.key(label)
    let next = add ? Tags.unique(before + [label]) : before.filter { Tags.key($0) != key }
    guard next != before, next.count <= Tags.limit else { return }
    writeTags(target, next)
    Task {
      do { writeTags(target, try await api.setTag(target, tag: label, add: add)) } catch {
        writeTags(target, before)
        fail(error)
      }
    }
  }

  /// Tags already used where an item lives, known locally: its tasks', notes' and links'
  /// (`projectId` nil: your private notes' and links'). The menu adds the server's list.
  public func localTagOptions(projectId: ProjectID?) -> [String] {
    var all: [String] = []
    if let projectId {
      for task in tasks.values where task.projectId == projectId { all += task.tags }
    }
    for note in notes.values where note.projectId == projectId { all += note.tags ?? [] }
    for link in links ?? [] where link.projectId == projectId { all += link.tags ?? [] }
    return Tags.unique(all)
  }

  /// The colors picked for the tags of a place: a project's, or (nil) your private ones.
  public func tagColors(projectId: ProjectID?) -> [String: String]? {
    guard let projectId else { return me?.tagColors }
    return projects[projectId]?.tagColors
  }

  /// A tag's color where it lives (the picked one, or its default).
  public func tagColor(_ tag: String, projectId: ProjectID?) -> ProjectColor {
    Tags.color(tag, in: tagColors(projectId: projectId))
  }

  /// Picks a tag's color at once, then sends it; rolls back if the server says no. nil: the default color.
  public func setTagColor(_ tag: String, projectId: ProjectID?, color: ProjectColor?) {
    let key = Tags.key(tag)
    let before = tagColors(projectId: projectId)
    var next = before ?? [:]
    next[key] = color?.rawValue
    writeTagColors(projectId: projectId, next)
    Task {
      do { writeTagColors(projectId: projectId, try await api.setTagColor(projectId: projectId, tag: tag, color: color)) } catch {
        writeTagColors(projectId: projectId, before ?? [:])
        fail(error)
      }
    }
  }

  private func writeTagColors(projectId: ProjectID?, _ colors: [String: String]) {
    if let projectId {
      projects[projectId]?.tagColors = colors
    } else {
      me?.tagColors = colors.isEmpty ? nil : colors
    }
  }

  public func tagSuggestions(projectId: ProjectID?) async -> [String] {
    (try? await api.tagSuggestions(projectId: projectId)) ?? []
  }

  private func writeTags(_ target: TagTarget, _ next: [String]) {
    switch target {
    case let .task(id): tasks[id]?.tags = next
    case let .note(id): notes[id]?.tags = next.isEmpty ? nil : next
    case let .link(id):
      if let i = links?.firstIndex(where: { $0.id == id }) { links?[i].tags = next.isEmpty ? nil : next }
    }
  }

  // MARK: links

  /// Reloads `links` (after connecting, and on every `links-changed`). A newer call replaces a running one.
  public func reloadLinks() {
    linksLoad?.cancel()
    linksFresh = false
    linksLoad = Task {
      do {
        let fresh = try await api.links()
        guard !Task.isCancelled else { return }
        links = fresh
        linksFailed = false
        linksFresh = true
        await linkPreviews.keep(fresh.compactMap(\.picture))
      } catch {
        if !Task.isCancelled, links == nil { linksFailed = true }
      }
    }
  }

  /// After reconnecting: the open notes' comments may have changed meanwhile.
  private func reloadOpenNoteComments() {
    for noteId in Set(noteComments.keys).union(noteCommentsFailed) { Task { await loadNoteComments(noteId) } }
  }

  /// Links in projects you still have, plus your private ones.
  public var visibleLinks: [SavedLink] {
    (links ?? []).filter { link in link.projectId.map { projects[$0] != nil } ?? true }
  }

  /// One project's links, or your private ones (`projectId` nil).
  public func links(in projectId: ProjectID?) -> [SavedLink] {
    visibleLinks.filter { $0.projectId == projectId }
  }

  public func link(_ id: LinkID) -> SavedLink? { links?.first { $0.id == id } }

  /// Saves a URL privately or in a project. Throws so the form can show why (an invalid URL, say).
  @discardableResult
  public func createLink(url: String, title: String?, projectId: ProjectID?, tags: [String] = []) async throws -> SavedLink {
    do {
      let link = try await api.createLink(url: url, title: title, projectId: projectId, tags: tags)
      links = [link] + (links ?? []).filter { $0.id != link.id }
      return link
    } catch {
      if case APIError.unauthorized = error { signedOutLocally() }
      throw error
    }
  }

  /// Saves a URL with a note (its links panel). Throws so the field can show why (an invalid URL, say).
  @discardableResult
  public func pinLink(_ url: String, to noteId: NoteID) async throws -> SavedLink {
    do {
      let link = try await api.pinLink(url: url, noteId: noteId)
      links = [link] + (links ?? []).filter { $0.id != link.id }
      return link
    } catch {
      if case APIError.unauthorized = error { signedOutLocally() }
      throw error
    }
  }

  /// One note's links panel: its saved links and the other addresses in `body`.
  public func noteLinks(_ noteId: NoteID, body: String) -> NoteLinkGroups {
    NoteLinkGroups(noteId: noteId, links: visibleLinks, body: body)
  }

  /// Sends links the Share extension couldn't (it was offline). One whose project is gone is saved
  /// privately instead; one the server refuses outright is dropped. Returns those still waiting on the network.
  public func sendPendingLinks(_ pending: [PendingLink]) async -> [PendingLink] {
    var waiting: [PendingLink] = []
    for link in pending {
      do {
        try await createLink(url: link.url, title: link.title, projectId: link.projectId)
      } catch APIError.unauthorized {
        return waiting + pending.drop { $0.id != link.id }
      } catch APIError.http(let status, _) where link.projectId != nil && (status == 403 || status == 404) {
        _ = try? await createLink(url: link.url, title: link.title, projectId: nil)
      } catch APIError.http {
        continue
      } catch {
        waiting.append(link)
      }
    }
    return waiting
  }

  public func moveLink(_ id: LinkID, to projectId: ProjectID?) {
    guard let i = links?.firstIndex(where: { $0.id == id }), links?[i].projectId != projectId else { return }
    let before = links
    links?[i].projectId = projectId
    links?[i].ownerId = projectId == nil ? me?.id : nil
    Task {
      do {
        let moved = try await api.moveLink(id: id, projectId: projectId)
        if let j = links?.firstIndex(where: { $0.id == id }) { links?[j] = moved }
      } catch {
        links = before
        fail(error)
      }
    }
  }

  /// Deletes a link for everyone who can see it. Returns what "Deshacer" runs: brings the link back.
  /// From a note's links panel (`pinnedTo`), only while the link is still pinned to that note; when it
  /// isn't, `refused` gets the reason (a sheet hides the app's alert), else it goes to `lastError`.
  @discardableResult
  public func deleteLink(
    _ id: LinkID, pinnedTo noteId: NoteID? = nil, refused: (@MainActor (String) -> Void)? = nil
  ) -> @MainActor @Sendable () -> Void {
    let before = links
    links?.removeAll { $0.id == id }
    let deleted = Task { () -> Bool in
      do {
        try await api.deleteLink(id: id, pinnedTo: noteId)
        return true
      } catch APIError.http(409, _) where noteId != nil {
        links = before
        reloadLinks()
        let reason = "Ese link cambió: puede que ahora esté en el texto de la nota o en otro lugar."
        if let refused { refused(reason) } else { lastError = reason }
        return false
      } catch {
        links = before
        fail(error)
        return false
      }
    }
    return { [weak self] in
      Task { @MainActor in
        guard await deleted.value, let self else { return }
        do {
          let link = try await self.api.restoreLink(id: id)
          // Back in its place: newest first, like the server's list (a `links-changed` reload may beat this).
          self.links = ((self.links ?? []).filter { $0.id != id } + [link]).sorted { $0.createdAt > $1.createdAt }
        } catch {
          self.fail(error)
        }
      }
    }
  }

  // MARK: notes

  /// Newest first.
  public var orderedNotes: [NoteMeta] {
    notes.values.sorted { ($0.updatedAt, $0.id) > ($1.updatedAt, $1.id) }
  }

  public func notes(in projectId: ProjectID?) -> [NoteMeta] {
    orderedNotes.filter { $0.projectId == projectId }
  }

  /// Creates a note (private when `projectId` is nil), then adds `tags` one by one (creating a note takes
  /// no tags). Returns it so the caller can open it.
  public func createNote(in projectId: ProjectID?, title: String = "Sin título", body: String = "", tags: [String] = []) async -> Note? {
    do {
      var note = try await api.createNote(projectId: projectId, title: title, body: body)
      notes[note.id] = note.meta
      for tag in Tags.unique(tags.map(Tags.clean).filter { !$0.isEmpty }) {
        let applied = try await api.setTag(.note(note.id), tag: tag, add: true)
        note.meta.tags = applied
        notes[note.id]?.tags = applied
      }
      return note
    } catch {
      fail(error)
      return nil
    }
  }

  /// A task's context: the note it's a checkbox line of, or a new one in the task's project (titled
  /// like the task, with the task as its first line). Returns the note to open.
  public func noteForTask(_ id: TaskID) async -> NoteID? {
    guard let task = tasks[id], task.id > 0 else { return nil }
    if let noteId = task.noteId, notes[noteId] != nil { return noteId }
    let line = "- [\(task.done ? "x" : " ")] \(task.title)\(task.dueDate.map { " 📅 \($0)" } ?? "") ^t\(task.id)"
    do {
      let note = try await api.createNote(projectId: task.projectId, title: String(task.title.prefix(200)), body: line + "\n")
      notes[note.id] = note.meta
      tasks[id]?.noteId = note.id
      return note.id
    } catch {
      fail(error)
      return nil
    }
  }

  /// Renames or moves a note (`projectId: .some(nil)` makes it private). Returns the saved note.
  @discardableResult
  public func updateNote(_ id: NoteID, title: String? = nil, projectId: ProjectID?? = nil) async -> Note? {
    do {
      let note = try await api.updateNoteMeta(id: id, title: title, projectId: projectId)
      notes[id] = note.meta
      return note
    } catch {
      fail(error)
      return nil
    }
  }

  /// Moves a note (and its tasks) to the trash for 24 hours.
  public func deleteNote(_ id: NoteID) async -> Bool {
    let previous = notes[id]
    notes[id] = nil
    do {
      try await api.deleteNote(id: id)
      return true
    } catch {
      notes[id] = previous
      fail(error)
      return false
    }
  }

  public func restoreNote(_ id: NoteID) async {
    do {
      let note = try await api.restoreNote(id: id)
      notes[id] = note.meta
    } catch { fail(error) }
  }

  /// The latest metadata from a save (the open editor already has the body).
  public func noteSaved(_ note: Note) {
    if notes[note.id] != nil || note.meta.projectId == nil || projects[note.meta.projectId!] != nil { notes[note.id] = note.meta }
  }

  func fail(_ error: Error) {
    if case APIError.unauthorized = error { signedOutLocally(); return }
    lastError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
  }

  // MARK: sync

  func apply(_ s: Snapshot) {
    me = s.user
    users = s.users
    users[s.user.id] = s.user.profile
    projects = Dictionary(uniqueKeysWithValues: s.projects.map { ($0.id, $0) })
    var next = Dictionary(uniqueKeysWithValues: s.tasks.map { ($0.id, $0) })
    // Keep optimistic creates that haven't been confirmed yet.
    for tempId in pendingCreates.keys { next[tempId] = tasks[tempId] }
    tasks = next
    notes = Dictionary(uniqueKeysWithValues: (s.notes ?? []).map { ($0.id, $0) })
    customViews = s.views ?? []
    prefs = s.prefs
    lastSeen = s.lastSeen
    onlineUsers = Set(s.onlineUserIds)
    let localTz = TimeZone.current.identifier
    if tzSyncedUserId != s.user.id && s.user.timezone != localTz {
      tzSyncedUserId = s.user.id
      Task { _ = try? await api.updateMe(MeUpdate(timezone: .some(localTz))) }
    }
  }

  func handle(_ event: ServerEvent) {
    switch event {
    case let .task(task):
      upsert(task)
    case let .tasksBatch(_, batch):
      batch.forEach(upsert)
    case let .taskRemoved(taskId, _):
      tasks[taskId] = nil
    case let .tasksRemoved(_, ids):
      ids.forEach { tasks[$0] = nil }
    case let .project(project, newTasks):
      // Keep this user's own sidebar position for projects we already have.
      var project = project
      if let existing = projects[project.id] { project.position = existing.position }
      else { // one you just joined may have some
        reloadLinks()
        reloadImages()
      }
      projects[project.id] = project
      for m in project.members { users[m.id] = m }
      newTasks?.forEach(upsert)
    case let .projectRemoved(projectId):
      projects[projectId] = nil
      tasks = tasks.filter { $0.value.projectId != projectId }
      notes = notes.filter { $0.value.projectId != projectId }
      if let kept = images?.filter({ $0.projectId != projectId }) {
        images = kept
        Task { await imageFiles.keep(kept) }
      }
    case let .projectsOrder(ids):
      for (i, id) in ids.enumerated() { projects[id]?.position = Double(i) * 1024 }
    case let .prefs(projectId, p):
      prefs[projectId] = p
    case let .projectSeen(projectId, at):
      lastSeen[projectId] = at
    case let .presence(userId, online):
      if online { onlineUsers.insert(userId) } else { onlineUsers.remove(userId) }
    case let .user(profile):
      users[profile.id] = profile
      for (id, project) in projects {
        if let i = project.members.firstIndex(where: { $0.id == profile.id }) { projects[id]?.members[i] = profile }
      }
    case let .me(me):
      self.me = me
      users[me.id] = me.profile
    case let .reminder(payload):
      reminderAlert = payload
    case let .note(meta):
      notes[meta.id] = meta
    case let .noteRemoved(noteId):
      notes[noteId] = nil
    case .linksChanged:
      reloadLinks()
    case .imagesChanged:
      reloadImages()
    case let .imageBoard(projectId, positions):
      boardChanged(positions, in: projectId)
    case let .noteCommentsChanged(noteId):
      if noteComments[noteId] != nil || noteCommentsFailed.contains(noteId) { Task { await loadNoteComments(noteId) } }
    case let .views(views):
      customViews = views
    }
  }

  private func upsert(_ task: TaskItem) {
    // Our own create echoed back before its POST answered: drop the optimistic copy.
    if task.createdBy == me?.id,
       let tempId = pendingCreates.keys.first(where: { tasks[$0]?.projectId == task.projectId && tasks[$0]?.title == task.title }) {
      tasks[tempId] = nil
    }
    let completedByPeer = task.done && task.completedBy != me?.id && tasks[task.id]?.done == false
    tasks[task.id] = task
    if completedByPeer {
      recentlyChangedByOthers[task.id] = .now
      if !(prefs[task.projectId]?.muted ?? false), let who = profile(task.completedBy) {
        peerActivity = PeerActivity(message: "\(who.name) completó “\(task.title)”")
      }
    }
  }
}

public struct PeerActivity: Identifiable, Equatable, Sendable {
  public let id = UUID()
  public let message: String
}

public struct RecurringCompletionNotice: Identifiable, Equatable, Sendable {
  public let id = UUID()
  public let completedTaskId: TaskID
  public let nextTaskId: TaskID
  public let nextDueDate: String?
  public let title: String
  public let recurrence: RecurrenceRule
}
