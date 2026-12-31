import Foundation

// Wire format of the A1 API. Mirrors shared/types.ts; keep the two in sync.
// Users are always keyed by `id`: usernames can change at any time.

public typealias UserID = Int
public typealias ProjectID = Int
public typealias TaskID = Int

public struct Profile: Codable, Hashable, Sendable, Identifiable {
  public var id: UserID
  public var username: String
  /// Optional friendly name; nil = show the username.
  public var displayName: String?
  /// Bumped on every photo change; nil = no photo (show initials).
  public var avatarVersion: Int?

  public var name: String { displayName ?? username }

  /// Path of the user's photo, relative to the server (cache-busted by version).
  public var avatarPath: String? {
    avatarVersion.map { "/api/users/\(id)/avatar?v=\($0)" }
  }
}

public enum CompletedMode: String, Codable, Sendable, CaseIterable {
  case inline, section, hide
}

public enum StartView: String, Codable, Sendable, CaseIterable {
  case last, today, upcoming, assigned
}

public struct Me: Codable, Hashable, Sendable {
  public var id: UserID
  public var username: String
  public var displayName: String?
  public var avatarVersion: Int?
  public var guest: Bool
  public var email: String?
  public var defaultCompleted: CompletedMode
  public var startView: StartView
  public var timezone: String?
  /// Present (true) only for accounts with access to Administration.
  public var superAdmin: Bool? = nil
  /// Colors picked for the tags of your private notes and links, by `Tags.key` (raw names; see `Tags.color`).
  public var tagColors: [String: String]? = nil

  public var isSuperAdmin: Bool { superAdmin == true }
  public var profile: Profile { Profile(id: id, username: username, displayName: displayName, avatarVersion: avatarVersion) }
}

public enum ProjectColor: String, Codable, Sendable, CaseIterable {
  case gray, red, orange, yellow, green, blue, purple, pink
}

/// Notion-style header cover (shared/types.ts PROJECT_COVERS); the app draws each as a gradient.
public enum ProjectCover: String, Codable, Sendable, CaseIterable {
  case sunset, ocean, forest, lavender, peach, mint, dusk, sand
}

public enum InvitePolicy: String, Codable, Sendable {
  case members, owner
}

public struct TaskProject: Codable, Hashable, Sendable, Identifiable {
  public var id: ProjectID
  public var name: String
  /// Optional short description shown under the title, or nil.
  public var description: String?
  /// One emoji, or nil. Shown before the name; never part of it.
  public var icon: String?
  public var color: ProjectColor?
  /// Header cover shown above the tasks, or nil. Unknown values (newer servers) decode as nil.
  public var cover: ProjectCover?
  public var invitePolicy: InvitePolicy
  public var ownerId: UserID
  public var position: Double
  public var members: [Profile]
  /// Colors picked for the tags used in this project, by `Tags.key` (raw names; see `Tags.color`).
  public var tagColors: [String: String]

  public init(
    id: ProjectID, name: String, description: String? = nil, icon: String?, color: ProjectColor?, cover: ProjectCover? = nil,
    invitePolicy: InvitePolicy, ownerId: UserID, position: Double, members: [Profile],
    tagColors: [String: String] = [:]
  ) {
    self.id = id
    self.name = name
    self.description = description
    self.icon = icon
    self.color = color
    self.cover = cover
    self.invitePolicy = invitePolicy
    self.ownerId = ownerId
    self.position = position
    self.members = members
    self.tagColors = tagColors
  }

  enum CodingKeys: String, CodingKey { case id, name, description, icon, color, cover, invitePolicy, ownerId, position, members, tagColors }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(ProjectID.self, forKey: .id)
    name = try c.decode(String.self, forKey: .name)
    description = try c.decodeIfPresent(String.self, forKey: .description)
    icon = try c.decodeIfPresent(String.self, forKey: .icon)
    color = try c.decodeIfPresent(ProjectColor.self, forKey: .color)
    cover = (try? c.decodeIfPresent(String.self, forKey: .cover)).flatMap { $0.flatMap(ProjectCover.init(rawValue:)) }
    invitePolicy = try c.decode(InvitePolicy.self, forKey: .invitePolicy)
    ownerId = try c.decode(UserID.self, forKey: .ownerId)
    position = try c.decode(Double.self, forKey: .position)
    members = try c.decode([Profile].self, forKey: .members)
    tagColors = try c.decodeIfPresent([String: String].self, forKey: .tagColors) ?? [:]
  }
}

public typealias SubtaskID = Int
public typealias ReminderID = Int

public enum TaskPriority: Int, Codable, Hashable, Sendable, CaseIterable, Comparable {
  case none = 0
  case low = 1
  case medium = 2
  case high = 3

  public static func < (lhs: TaskPriority, rhs: TaskPriority) -> Bool {
    lhs.rawValue < rhs.rawValue
  }

  public var bangs: String {
    switch self {
    case .none: ""
    case .low: "!"
    case .medium: "!!"
    case .high: "!!!"
    }
  }

  public var label: String {
    switch self {
    case .none: "Ninguna"
    case .low: "Baja"
    case .medium: "Media"
    case .high: "Alta"
    }
  }
}

public enum RecurrenceFreq: String, Codable, Hashable, Sendable, CaseIterable {
  case daily, weekly, monthly, yearly
}

public enum RecurrenceMode: String, Codable, Hashable, Sendable, CaseIterable {
  case schedule, completion
}

public struct RecurrenceRule: Codable, Hashable, Sendable {
  public var freq: RecurrenceFreq
  public var interval: Int
  public var mode: RecurrenceMode
  public var byWeekday: [Int]?
  public var byMonthDay: Int?
  public var endDate: String?
  public var remainingCount: Int?

  public init(
    freq: RecurrenceFreq,
    interval: Int = 1,
    mode: RecurrenceMode = .schedule,
    byWeekday: [Int]? = nil,
    byMonthDay: Int? = nil,
    endDate: String? = nil,
    remainingCount: Int? = nil
  ) {
    self.freq = freq
    self.interval = interval
    self.mode = mode
    self.byWeekday = byWeekday
    self.byMonthDay = byMonthDay
    self.endDate = endDate
    self.remainingCount = remainingCount
  }

  public var summary: String {
    let suffix = mode == .completion ? " al completar" : ""
    switch freq {
    case .daily:
      return (interval == 1 ? "Todos los días" : "Cada \(interval) días") + suffix
    case .weekly:
      if let days = byWeekday, !days.isEmpty {
        if interval == 1 && days.sorted() == [1, 2, 3, 4, 5] {
          return "Días hábiles (L–V)" + suffix
        }
        let names = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"]
        let monOrder: (Int) -> Int = { ($0 + 6) % 7 }
        let ordered = days.sorted { monOrder($0) < monOrder($1) }.compactMap { (0..<7).contains($0) ? names[$0] : nil }
        let joined = ordered.count > 1
          ? ordered.dropLast().joined(separator: ", ") + " y " + ordered.last!
          : (ordered.first ?? "")
        let prefix = interval == 1 ? "Cada" : "Cada \(interval) sem ·"
        return "\(prefix) \(joined)\(suffix)"
      }
      return (interval == 1 ? "Cada semana" : "Cada \(interval) semanas") + suffix
    case .monthly:
      return (interval == 1 ? "Cada mes" : "Cada \(interval) meses") + suffix
    case .yearly:
      return (interval == 1 ? "Cada año" : "Cada \(interval) años") + suffix
    }
  }
}

public struct Subtask: Codable, Hashable, Sendable, Identifiable {
  public var id: SubtaskID
  public var taskId: TaskID
  public var title: String
  public var done: Bool
  public var position: Double

  public init(id: SubtaskID, taskId: TaskID, title: String, done: Bool, position: Double) {
    self.id = id
    self.taskId = taskId
    self.title = title
    self.done = done
    self.position = position
  }
}

public struct TaskReminder: Codable, Hashable, Sendable, Identifiable {
  public var id: ReminderID
  public var taskId: TaskID
  public var offsetMinutes: Int?
  public var remindAt: Double
  public var sentAt: Double?

  public init(id: ReminderID, taskId: TaskID, offsetMinutes: Int?, remindAt: Double, sentAt: Double?) {
    self.id = id
    self.taskId = taskId
    self.offsetMinutes = offsetMinutes
    self.remindAt = remindAt
    self.sentAt = sentAt
  }
}

public struct ReminderInput: Encodable, Hashable, Sendable {
  public var offsetMinutes: Int?
  public var remindAt: Double?

  public init(offsetMinutes: Int? = 0, remindAt: Double? = nil) {
    self.offsetMinutes = offsetMinutes
    self.remindAt = remindAt
  }
}

public struct ReminderEventPayload: Codable, Hashable, Sendable {
  public var reminderId: ReminderID
  public var taskId: TaskID
  public var projectId: ProjectID
  public var title: String
  public var dueDate: String?
  public var dueTime: String?
  public var remindAt: Double
}

public struct TaskItem: Codable, Hashable, Sendable, Identifiable {
  public var id: TaskID
  public var projectId: ProjectID
  public var title: String
  public var done: Bool
  public var position: Double
  /// Calendar day, "YYYY-MM-DD".
  public var dueDate: String?
  /// Optional 24h local wall-clock time "HH:MM".
  public var dueTime: String?
  /// Optional IANA timezone for resolving dueTime/reminders.
  public var dueTz: String?
  public var priority: TaskPriority
  public var recurrence: RecurrenceRule?
  public var subtasks: [Subtask]
  public var reminders: [TaskReminder]
  public var assignedTo: UserID?
  /// The note this task is a checkbox line of, or nil. Tasks have no description: context lives in notes.
  public var noteId: NoteID?
  /// Optional labels (see `Tags`); empty when the task has none.
  public var tags: [String]
  public var createdBy: UserID?
  public var completedBy: UserID?
  /// Name of the API token that created this task (e.g. "Claude"), or nil if created in an app.
  public var createdVia: String?
  /// Name of the API token that completed this task, or nil if it is open or was completed in an app.
  public var completedVia: String?
  public var createdAt: Double
  public var updatedAt: Double

  public init(
    id: TaskID,
    projectId: ProjectID,
    title: String,
    done: Bool,
    position: Double,
    dueDate: String? = nil,
    dueTime: String? = nil,
    dueTz: String? = nil,
    priority: TaskPriority = .none,
    recurrence: RecurrenceRule? = nil,
    subtasks: [Subtask] = [],
    reminders: [TaskReminder] = [],
    assignedTo: UserID? = nil,
    noteId: NoteID? = nil,
    tags: [String] = [],
    createdBy: UserID? = nil,
    completedBy: UserID? = nil,
    createdVia: String? = nil,
    completedVia: String? = nil,
    createdAt: Double,
    updatedAt: Double
  ) {
    self.id = id
    self.projectId = projectId
    self.title = title
    self.done = done
    self.position = position
    self.dueDate = dueDate
    self.dueTime = dueTime
    self.dueTz = dueTz
    self.priority = priority
    self.recurrence = recurrence
    self.subtasks = subtasks
    self.reminders = reminders
    self.assignedTo = assignedTo
    self.noteId = noteId
    self.tags = tags
    self.createdBy = createdBy
    self.completedBy = completedBy
    self.createdVia = createdVia
    self.completedVia = completedVia
    self.createdAt = createdAt
    self.updatedAt = updatedAt
  }

  enum CodingKeys: String, CodingKey {
    case id, projectId, title, done, position, dueDate, dueTime, dueTz, priority, recurrence, subtasks, reminders
    case assignedTo, noteId, tags, createdBy, completedBy, createdVia, completedVia, createdAt, updatedAt
  }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(TaskID.self, forKey: .id)
    projectId = try c.decode(ProjectID.self, forKey: .projectId)
    title = try c.decode(String.self, forKey: .title)
    done = try c.decode(Bool.self, forKey: .done)
    position = try c.decode(Double.self, forKey: .position)
    dueDate = try c.decodeIfPresent(String.self, forKey: .dueDate)
    dueTime = try c.decodeIfPresent(String.self, forKey: .dueTime)
    dueTz = try c.decodeIfPresent(String.self, forKey: .dueTz)
    priority = try c.decodeIfPresent(TaskPriority.self, forKey: .priority) ?? .none
    recurrence = try c.decodeIfPresent(RecurrenceRule.self, forKey: .recurrence)
    subtasks = try c.decodeIfPresent([Subtask].self, forKey: .subtasks) ?? []
    reminders = try c.decodeIfPresent([TaskReminder].self, forKey: .reminders) ?? []
    assignedTo = try c.decodeIfPresent(UserID.self, forKey: .assignedTo)
    noteId = try c.decodeIfPresent(NoteID.self, forKey: .noteId)
    tags = try c.decodeIfPresent([String].self, forKey: .tags) ?? []
    createdBy = try c.decodeIfPresent(UserID.self, forKey: .createdBy)
    completedBy = try c.decodeIfPresent(UserID.self, forKey: .completedBy)
    createdVia = try c.decodeIfPresent(String.self, forKey: .createdVia)
    completedVia = try c.decodeIfPresent(String.self, forKey: .completedVia)
    createdAt = try c.decode(Double.self, forKey: .createdAt)
    updatedAt = try c.decode(Double.self, forKey: .updatedAt)
  }

  public var hasPendingReminder: Bool {
    !done && reminders.contains { $0.sentAt == nil }
  }
}

public struct TaskPatchResponse: Decodable, Sendable {
  public var task: TaskItem
  public var nextTask: TaskItem?

  enum ExtraKeys: String, CodingKey { case nextTask }

  public init(from decoder: Decoder) throws {
    self.task = try TaskItem(from: decoder)
    let c = try decoder.container(keyedBy: ExtraKeys.self)
    self.nextTask = try c.decodeIfPresent(TaskItem.self, forKey: .nextTask)
  }
}

public struct ProjectPrefs: Codable, Hashable, Sendable {
  public var completed: CompletedMode?
  public var muted: Bool?
  public var archived: Bool?
  public var push: Bool?

  public init(completed: CompletedMode? = nil, muted: Bool? = nil, archived: Bool? = nil, push: Bool? = nil) {
    self.completed = completed
    self.muted = muted
    self.archived = archived
    self.push = push
  }
}

/// GET /api/state
public struct Snapshot: Codable, Sendable {
  public var user: Me
  public var projects: [TaskProject]
  public var tasks: [TaskItem]
  /// Note metadata (servers before notes don't send it).
  public var notes: [NoteMeta]?
  public var prefs: [ProjectID: ProjectPrefs]
  public var users: [UserID: Profile]
  public var lastSeen: [ProjectID: Double]
  public var onlineUserIds: [UserID]
  /// Your custom views (servers before views don't send it).
  public var views: [CustomView]?

  /// The default "My tasks" project (the user's oldest non-archived owned project), used for quick capture and Siri.
  public var inboxProject: TaskProject? {
    let visible = projects
      .filter { !(prefs[$0.id]?.archived ?? false) }
      .sorted { ($0.position, $0.id) < ($1.position, $1.id) }
    return visible.filter { $0.ownerId == user.id }.min { $0.id < $1.id }
      ?? projects.filter { $0.ownerId == user.id }.min { $0.id < $1.id }
      ?? visible.first
      ?? projects.first
  }
}

public struct APIErrorBody: Codable, Sendable {
  public var error: String
}

/// Events pushed over Server-Sent Events at /api/events (ServerEvents in shared/types.ts).
public enum ServerEvent: Sendable {
  case task(TaskItem)
  case tasksBatch(projectId: ProjectID, tasks: [TaskItem])
  case taskRemoved(taskId: TaskID, projectId: ProjectID)
  case tasksRemoved(projectId: ProjectID, taskIds: [TaskID])
  /// `tasks` is included when the receiver just gained access to the project.
  case project(TaskProject, tasks: [TaskItem]?)
  case projectRemoved(projectId: ProjectID)
  case projectsOrder(projectIds: [ProjectID])
  case prefs(projectId: ProjectID, prefs: ProjectPrefs)
  case projectSeen(projectId: ProjectID, lastSeenAt: Double)
  case presence(userId: UserID, online: Bool)
  case user(Profile)
  case me(Me)
  case reminder(ReminderEventPayload)
  /// A note was created or changed (metadata only: refetch the body when `revision` moved).
  case note(NoteMeta)
  case noteRemoved(noteId: NoteID)
  /// Links you can see changed (created, moved, deleted, retagged): reload them.
  case linksChanged
  /// Images you can see changed (saved, edited, moved, deleted): reload them.
  case imagesChanged
  /// Images moved on a Canvas you see.
  case imageBoard(projectId: ProjectID?, positions: [BoardPosition])
  /// A note's comments changed (no text: reload them if the note is open).
  case noteCommentsChanged(noteId: NoteID)
  /// Your custom views changed (all of them, in order).
  case views([CustomView])

  /// Decodes one SSE message. Unknown event names return nil so newer servers don't break old apps.
  public static func decode(name: String, data: Data) throws -> ServerEvent? {
    let d = JSONDecoder()
    switch name {
    case "task":
      struct P: Decodable { var task: TaskItem }
      return .task(try d.decode(P.self, from: data).task)
    case "tasks-batch":
      struct P: Decodable { var projectId: ProjectID; var tasks: [TaskItem] }
      let p = try d.decode(P.self, from: data)
      return .tasksBatch(projectId: p.projectId, tasks: p.tasks)
    case "task-removed":
      struct P: Decodable { var taskId: TaskID; var projectId: ProjectID }
      let p = try d.decode(P.self, from: data)
      return .taskRemoved(taskId: p.taskId, projectId: p.projectId)
    case "tasks-removed":
      struct P: Decodable { var projectId: ProjectID; var taskIds: [TaskID] }
      let p = try d.decode(P.self, from: data)
      return .tasksRemoved(projectId: p.projectId, taskIds: p.taskIds)
    case "project":
      struct P: Decodable { var project: TaskProject; var tasks: [TaskItem]? }
      let p = try d.decode(P.self, from: data)
      return .project(p.project, tasks: p.tasks)
    case "project-removed":
      struct P: Decodable { var projectId: ProjectID }
      return .projectRemoved(projectId: try d.decode(P.self, from: data).projectId)
    case "projects-order":
      struct P: Decodable { var projectIds: [ProjectID] }
      return .projectsOrder(projectIds: try d.decode(P.self, from: data).projectIds)
    case "prefs":
      struct P: Decodable { var projectId: ProjectID; var prefs: ProjectPrefs }
      let p = try d.decode(P.self, from: data)
      return .prefs(projectId: p.projectId, prefs: p.prefs)
    case "project-seen":
      struct P: Decodable { var projectId: ProjectID; var lastSeenAt: Double }
      let p = try d.decode(P.self, from: data)
      return .projectSeen(projectId: p.projectId, lastSeenAt: p.lastSeenAt)
    case "presence":
      struct P: Decodable { var userId: UserID; var online: Bool }
      let p = try d.decode(P.self, from: data)
      return .presence(userId: p.userId, online: p.online)
    case "user":
      struct P: Decodable { var user: Profile }
      return .user(try d.decode(P.self, from: data).user)
    case "me":
      struct P: Decodable { var me: Me }
      return .me(try d.decode(P.self, from: data).me)
    case "reminder":
      return .reminder(try d.decode(ReminderEventPayload.self, from: data))
    case "note":
      struct P: Decodable { var note: NoteMeta }
      return .note(try d.decode(P.self, from: data).note)
    case "note-removed":
      struct P: Decodable { var noteId: NoteID }
      return .noteRemoved(noteId: try d.decode(P.self, from: data).noteId)
    case "links-changed":
      return .linksChanged
    case "images-changed":
      return .imagesChanged
    case "image-board":
      let change = try d.decode(BoardChange.self, from: data)
      return .imageBoard(projectId: change.projectId, positions: change.positions)
    case "note-comments-changed":
      struct P: Decodable { var noteId: NoteID }
      return .noteCommentsChanged(noteId: try d.decode(P.self, from: data).noteId)
    case "views":
      struct P: Decodable { var views: [CustomView] }
      return .views(try d.decode(P.self, from: data).views)
    default:
      return nil
    }
  }
}
