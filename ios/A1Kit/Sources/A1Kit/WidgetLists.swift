import Foundation

/// What a list widget shows ("Lista" in Editar widget): Hoy, Asignadas a mí, a project or one of your views.
public enum WidgetListSource: Hashable, Sendable {
  case today
  case assigned
  case project(ProjectID)
  case view(ViewID)
}

/// One list widget's content, worked out from a `Snapshot` (the widget fetches it itself). Open tasks
/// first, in the order the app shows them, then what was completed today in the list, struck through.
public struct WidgetList: Codable, Hashable, Sendable {
  public struct Row: Codable, Hashable, Sendable, Identifiable {
    public var id: TaskID
    public var title: String
    public var done: Bool
    public var overdue: Bool
    /// On the right: the due day ("Ayer", "Vie", "12 dic") or time ("9:30"), else the project.
    public var detail: String?

    public init(id: TaskID, title: String, done: Bool, overdue: Bool, detail: String?) {
      self.id = id
      self.title = title
      self.done = done
      self.overdue = overdue
      self.detail = detail
    }
  }

  public var title: String
  /// The project's or view's emoji.
  public var icon: String?
  public var color: ProjectColor?
  /// Open tasks.
  public var pending: Int
  /// Open tasks due before today.
  public var overdue: Int
  public var rows: [Row]
  /// Where "+" adds a task: the project, or a view's first project; nil adds to your main project.
  public var addProjectId: ProjectID?
  /// "+" on Hoy adds a task for today.
  public var addDueToday: Bool

  public init(
    title: String, icon: String? = nil, color: ProjectColor? = nil, pending: Int, overdue: Int, rows: [Row],
    addProjectId: ProjectID? = nil, addDueToday: Bool = false
  ) {
    self.title = title
    self.icon = icon
    self.color = color
    self.pending = pending
    self.overdue = overdue
    self.rows = rows
    self.addProjectId = addProjectId
    self.addDueToday = addDueToday
  }

  /// The list, or nil when the project or view is gone (deleted, or you left it).
  public static func build(_ source: WidgetListSource, from snapshot: Snapshot, now: Date = .now) -> WidgetList? {
    let today = DueDates.today(now: now)
    let me = snapshot.user.id
    let projects = Dictionary(snapshot.projects.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    let visible = Set(snapshot.projects.filter { !(snapshot.prefs[$0.id]?.archived ?? false) }.map(\.id))
    let calendar = Calendar.current
    let doneToday: (TaskItem) -> Bool = {
      $0.done && calendar.isDate(Date(timeIntervalSince1970: $0.updatedAt / 1000), inSameDayAs: now)
    }
    let mineOrUnassigned: (TaskItem) -> Bool = { $0.assignedTo == nil || $0.assignedTo == me }
    let byDue: (TaskItem, TaskItem) -> Bool = {
      ($0.dueDate ?? "", $0.dueTime ?? "99:99", -$0.priority.rawValue, -$0.position)
        < ($1.dueDate ?? "", $1.dueTime ?? "99:99", -$1.priority.rawValue, -$1.position)
    }
    let newestFirst: (TaskItem, TaskItem) -> Bool = { ($0.position, $0.createdAt) > ($1.position, $1.createdAt) }

    var title: String, icon: String? = nil, color: ProjectColor? = nil
    var addProjectId: ProjectID? = nil, addDueToday = false
    let belongs: (TaskItem) -> Bool
    var open: [TaskItem]
    // Right-hand detail: Hoy shows a time or the project (every task there is due), a project its dates.
    let detail: (TaskItem) -> String?
    let projectName: (TaskItem) -> String? = { projects[$0.projectId]?.name }

    switch source {
    case .today:
      title = "Hoy"
      addDueToday = true
      belongs = { visible.contains($0.projectId) && mineOrUnassigned($0) && DueDates.isDueByToday($0.dueDate, now: now) }
      open = snapshot.tasks.filter { !$0.done && belongs($0) }.sorted(by: byDue)
      detail = { task in
        if let due = task.dueDate, due < today { return dayLabel(due, now: now) }
        return task.dueTime.map(timeLabel) ?? projectName(task)
      }
    case .assigned:
      title = "Asignadas a mí"
      belongs = { $0.assignedTo == me }
      open = snapshot.tasks.filter { !$0.done && belongs($0) }.sorted {
        ($0.dueDate ?? "9999", -$0.priority.rawValue, -$0.position) < ($1.dueDate ?? "9999", -$1.priority.rawValue, -$1.position)
      }
      detail = { dueLabel($0, now: now) ?? projectName($0) }
    case let .project(id):
      guard let project = projects[id] else { return nil }
      title = project.name
      icon = project.icon
      color = project.color
      addProjectId = id
      belongs = { $0.projectId == id }
      open = snapshot.tasks.filter { !$0.done && belongs($0) }.sorted(by: newestFirst)
      detail = { dueLabel($0, now: now) }
    case let .view(id):
      guard let view = snapshot.views?.first(where: { $0.id == id }) else { return nil }
      let ids = view.projectIds.filter { projects[$0] != nil }
      title = view.name
      icon = view.icon
      addProjectId = ids.first
      let inView = Set(ids)
      belongs = { inView.contains($0.projectId) }
      open = ids.flatMap { pid in snapshot.tasks.filter { !$0.done && $0.projectId == pid }.sorted(by: newestFirst) }
      detail = { dueLabel($0, now: now) ?? projectName($0) }
    }

    let completed = snapshot.tasks.filter { doneToday($0) && belongs($0) }.sorted { $0.updatedAt > $1.updatedAt }
    let isOverdue: (TaskItem) -> Bool = { $0.dueDate.map { $0 < today } ?? false }
    return WidgetList(
      title: title, icon: icon, color: color,
      pending: open.count,
      overdue: open.filter(isOverdue).count,
      rows: open.map { Row(id: $0.id, title: $0.title, done: false, overdue: isOverdue($0), detail: detail($0)) }
        + completed.map { Row(id: $0.id, title: $0.title, done: true, overdue: false, detail: detail($0)) },
      addProjectId: addProjectId,
      addDueToday: addDueToday
    )
  }

  /// A due date and time, short: "9:30" today, else the day.
  static func dueLabel(_ task: TaskItem, now: Date) -> String? {
    guard let due = task.dueDate else { return nil }
    if due == DueDates.today(now: now), let time = task.dueTime { return timeLabel(time) }
    return dayLabel(due, now: now)
  }

  /// "Hoy", "Ayer", "Mañana", the weekday within a week ("Vie"), else "12 dic".
  public static func dayLabel(_ iso: String, now: Date = .now) -> String {
    guard let date = DueDates.date(iso) else { return iso }
    let calendar = Calendar.current
    let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)).day ?? 0
    switch days {
    case 0: return "Hoy"
    case -1: return "Ayer"
    case 1: return "Mañana"
    default:
      let locale = Locale(identifier: "es_AR")
      let text = abs(days) < 7
        ? date.formatted(.dateTime.weekday(.abbreviated).locale(locale))
        : date.formatted(.dateTime.day().month(.abbreviated).locale(locale))
      let clean = text.replacingOccurrences(of: ".", with: "")
      return abs(days) < 7 ? clean.prefix(1).uppercased() + clean.dropFirst() : clean
    }
  }

  /// "09:30" → "9:30".
  static func timeLabel(_ hhmm: String) -> String {
    hhmm.hasPrefix("0") && hhmm.count == 5 ? String(hhmm.dropFirst()) : hhmm
  }
}
