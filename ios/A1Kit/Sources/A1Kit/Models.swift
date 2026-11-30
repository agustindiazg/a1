import Foundation

// Wire format of the A1 API. Mirrors shared/types.ts; keep the two in sync.
// Users are always keyed by `id`: usernames can change at any time.

public typealias UserID = Int
public typealias ListID = Int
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

  public var profile: Profile { Profile(id: id, username: username, displayName: displayName, avatarVersion: avatarVersion) }
}

public enum ListColor: String, Codable, Sendable, CaseIterable {
  case gray, red, orange, yellow, green, blue, purple, pink
}

public enum InvitePolicy: String, Codable, Sendable {
  case members, owner
}

public struct TaskList: Codable, Hashable, Sendable, Identifiable {
  public var id: ListID
  public var name: String
  /// One emoji, or nil. Shown before the name; never part of it.
  public var icon: String?
  public var color: ListColor?
  public var invitePolicy: InvitePolicy
  public var ownerId: UserID
  public var position: Double
  public var members: [Profile]
}

public struct TaskItem: Codable, Hashable, Sendable, Identifiable {
  public var id: TaskID
  public var listId: ListID
  public var title: String
  public var done: Bool
  public var position: Double
  /// Calendar day, "YYYY-MM-DD".
  public var dueDate: String?
  public var assignedTo: UserID?
  public var notes: String?
  public var createdBy: UserID?
  public var completedBy: UserID?
  /// Name of the API token that created this task (e.g. "Claude"), or nil if created in an app.
  public var createdVia: String?
  public var createdAt: Double
  public var updatedAt: Double
}

public struct ListPrefs: Codable, Hashable, Sendable {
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
  public var lists: [TaskList]
  public var tasks: [TaskItem]
  public var prefs: [ListID: ListPrefs]
  public var users: [UserID: Profile]
  public var lastSeen: [ListID: Double]
  public var onlineUserIds: [UserID]

  /// The default "My tasks" list (the user's oldest non-archived owned list), used for quick capture and Siri.
  public var inboxList: TaskList? {
    let visible = lists
      .filter { !(prefs[$0.id]?.archived ?? false) }
      .sorted { ($0.position, $0.id) < ($1.position, $1.id) }
    return visible.filter { $0.ownerId == user.id }.min { $0.id < $1.id }
      ?? lists.filter { $0.ownerId == user.id }.min { $0.id < $1.id }
      ?? visible.first
      ?? lists.first
  }
}

public struct APIErrorBody: Codable, Sendable {
  public var error: String
}

/// Events pushed over Server-Sent Events at /api/events (ServerEvents in shared/types.ts).
public enum ServerEvent: Sendable {
  case task(TaskItem)
  case tasksBatch(listId: ListID, tasks: [TaskItem])
  case taskRemoved(taskId: TaskID, listId: ListID)
  case tasksRemoved(listId: ListID, taskIds: [TaskID])
  /// `tasks` is included when the receiver just gained access to the list.
  case list(TaskList, tasks: [TaskItem]?)
  case listRemoved(listId: ListID)
  case listsOrder(listIds: [ListID])
  case prefs(listId: ListID, prefs: ListPrefs)
  case listSeen(listId: ListID, lastSeenAt: Double)
  case presence(userId: UserID, online: Bool)
  case user(Profile)
  case me(Me)

  /// Decodes one SSE message. Unknown event names return nil so newer servers don't break old apps.
  public static func decode(name: String, data: Data) throws -> ServerEvent? {
    let d = JSONDecoder()
    switch name {
    case "task":
      struct P: Decodable { var task: TaskItem }
      return .task(try d.decode(P.self, from: data).task)
    case "tasks-batch":
      struct P: Decodable { var listId: ListID; var tasks: [TaskItem] }
      let p = try d.decode(P.self, from: data)
      return .tasksBatch(listId: p.listId, tasks: p.tasks)
    case "task-removed":
      struct P: Decodable { var taskId: TaskID; var listId: ListID }
      let p = try d.decode(P.self, from: data)
      return .taskRemoved(taskId: p.taskId, listId: p.listId)
    case "tasks-removed":
      struct P: Decodable { var listId: ListID; var taskIds: [TaskID] }
      let p = try d.decode(P.self, from: data)
      return .tasksRemoved(listId: p.listId, taskIds: p.taskIds)
    case "list":
      struct P: Decodable { var list: TaskList; var tasks: [TaskItem]? }
      let p = try d.decode(P.self, from: data)
      return .list(p.list, tasks: p.tasks)
    case "list-removed":
      struct P: Decodable { var listId: ListID }
      return .listRemoved(listId: try d.decode(P.self, from: data).listId)
    case "lists-order":
      struct P: Decodable { var listIds: [ListID] }
      return .listsOrder(listIds: try d.decode(P.self, from: data).listIds)
    case "prefs":
      struct P: Decodable { var listId: ListID; var prefs: ListPrefs }
      let p = try d.decode(P.self, from: data)
      return .prefs(listId: p.listId, prefs: p.prefs)
    case "list-seen":
      struct P: Decodable { var listId: ListID; var lastSeenAt: Double }
      let p = try d.decode(P.self, from: data)
      return .listSeen(listId: p.listId, lastSeenAt: p.lastSeenAt)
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
    default:
      return nil
    }
  }
}
