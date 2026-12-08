import Foundation

/// PATCH /api/projects/:id. `nil` leaves a field alone; `.some(nil)` clears description/icon/color/cover.
public struct ProjectUpdate: Encodable, Sendable {
  public var name: String?
  public var description: String??
  public var icon: String??
  public var color: ProjectColor??
  public var cover: ProjectCover??
  public var invitePolicy: InvitePolicy?

  public init(
    name: String? = nil,
    description: String?? = nil,
    icon: String?? = nil,
    color: ProjectColor?? = nil,
    cover: ProjectCover?? = nil,
    invitePolicy: InvitePolicy? = nil
  ) {
    self.name = name
    self.description = description
    self.icon = icon
    self.color = color
    self.cover = cover
    self.invitePolicy = invitePolicy
  }

  enum CodingKeys: String, CodingKey { case name, description, icon, color, cover, invitePolicy }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encodeIfPresent(name, forKey: .name)
    if let description { try c.encode(description, forKey: .description) }
    if let icon { try c.encode(icon, forKey: .icon) }
    if let color { try c.encode(color, forKey: .color) }
    if let cover { try c.encode(cover, forKey: .cover) }
    try c.encodeIfPresent(invitePolicy, forKey: .invitePolicy)
  }
}

/// PATCH /api/projects/:id/prefs. `completed: .some(nil)` goes back to the account default.
public struct ProjectPrefsPatch: Encodable, Sendable {
  public var completed: CompletedMode??
  public var muted: Bool?
  public var archived: Bool?

  public init(completed: CompletedMode?? = nil, muted: Bool? = nil, archived: Bool? = nil) {
    self.completed = completed
    self.muted = muted
    self.archived = archived
  }

  enum CodingKeys: String, CodingKey { case completed, muted, archived }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    if let completed { try c.encode(completed, forKey: .completed) }
    try c.encodeIfPresent(muted, forKey: .muted)
    try c.encodeIfPresent(archived, forKey: .archived)
  }
}

/// PATCH /api/me. Any field left nil is unchanged.
public struct MeUpdate: Encodable, Sendable {
  public var username: String?
  public var displayName: String??
  public var email: String??
  public var defaultCompleted: CompletedMode?
  public var startView: StartView?
  public var timezone: String??

  public init(
    username: String? = nil,
    displayName: String?? = nil,
    email: String?? = nil,
    defaultCompleted: CompletedMode? = nil,
    startView: StartView? = nil,
    timezone: String?? = nil
  ) {
    self.username = username
    self.displayName = displayName
    self.email = email
    self.defaultCompleted = defaultCompleted
    self.startView = startView
    self.timezone = timezone
  }

  enum CodingKeys: String, CodingKey { case username, displayName, email, defaultCompleted, startView, timezone }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encodeIfPresent(username, forKey: .username)
    if let displayName { try c.encode(displayName, forKey: .displayName) }
    if let email { try c.encode(email, forKey: .email) }
    try c.encodeIfPresent(defaultCompleted, forKey: .defaultCompleted)
    try c.encodeIfPresent(startView, forKey: .startView)
    if let timezone { try c.encode(timezone, forKey: .timezone) }
  }
}

public struct SessionInfo: Codable, Hashable, Sendable, Identifiable {
  public var id: Int
  public var current: Bool
  public var userAgent: String?
  public var createdAt: Double
  public var lastUsedAt: Double
}

public enum TokenScopePreset: String, CaseIterable, Sendable {
  case read, tasks, full

  public var scopes: [String] {
    switch self {
    case .read: ["read"]
    case .tasks: ["read", "tasks:write"]
    case .full: ["read", "tasks:write", "projects:write", "notes:write", "sharing"]
    }
  }
}

public struct ApiToken: Codable, Hashable, Sendable, Identifiable {
  public var id: Int
  public var name: String
  public var prefix: String
  public var scopes: [String]
  public var allowedProjectIds: [ProjectID]?
  public var createdAt: Double
  public var lastUsedAt: Double?
  public var expiresAt: Double?
}

public struct CreatedApiToken: Codable, Sendable {
  public var token: ApiToken
  public var secret: String
}

public struct OAuthAppGrant: Codable, Hashable, Sendable, Identifiable {
  public var familyId: String
  public var clientId: String
  public var clientName: String
  public var clientUri: String?
  public var scopes: [String]
  public var allowedProjectIds: [ProjectID]?
  public var createdAt: Double
  public var lastUsedAt: Double?
  public var expiresAt: Double

  public var id: String { familyId }
}

public struct UserSearchResult: Codable, Hashable, Sendable, Identifiable {
  public var id: UserID
  public var username: String
  public var displayName: String?
  public var avatarVersion: Int?
  /// How many projects you already share with them (0 for strangers).
  public var sharedProjects: Int

  public var profile: Profile { Profile(id: id, username: username, displayName: displayName, avatarVersion: avatarVersion) }
}

public struct DeletionPreview: Codable, Sendable {
  public struct Transfer: Codable, Sendable, Hashable { public var projectId: ProjectID; public var projectName: String; public var to: Profile }
  public struct Delete: Codable, Sendable, Hashable { public var projectId: ProjectID; public var projectName: String; public var taskCount: Int }
  public struct Leave: Codable, Sendable, Hashable { public var projectId: ProjectID; public var projectName: String }
  public var planToken: String
  public var transfers: [Transfer]
  public var deletes: [Delete]
  public var leaves: [Leave]
}

public struct QuickAddResult: Sendable, Equatable {
  public var task: TaskItem
  public var project: TaskProject

  public init(task: TaskItem, project: TaskProject) {
    self.task = task
    self.project = project
  }
}

public enum QuickAddError: Error, Equatable, LocalizedError {
  case emptyTitle
  case noProjectAvailable

  public var errorDescription: String? {
    switch self {
    case .emptyTitle: "Escribí un título para la tarea."
    case .noProjectAvailable: "No tenés ningún proyecto disponible en A1."
    }
  }
}

extension APIClient {
  // MARK: tasks

  public func createTask(
    projectId: ProjectID,
    title: String,
    dueDate: String?,
    dueTime: String? = nil,
    dueTz: String? = nil,
    priority: TaskPriority = .none,
    recurrence: RecurrenceRule? = nil,
    subtasks: [String]? = nil,
    reminders: [ReminderInput]? = nil,
    assignedTo: UserID?,
    tags: [String]? = nil,
    clientOpId: String
  ) async throws -> TaskItem {
    struct Body: Encodable {
      var title: String
      var dueDate: String?
      var dueTime: String?
      var dueTz: String?
      var priority: TaskPriority
      var recurrence: RecurrenceRule?
      var subtasks: [String]?
      var reminders: [ReminderInput]?
      var assignedTo: UserID?
      var tags: [String]?
      var clientOpId: String
    }
    return try await send(
      "POST",
      "/api/projects/\(projectId)/tasks",
      body: Body(
        title: title, dueDate: dueDate, dueTime: dueTime, dueTz: dueTz,
        priority: priority, recurrence: recurrence, subtasks: subtasks, reminders: reminders,
        assignedTo: assignedTo, tags: tags, clientOpId: clientOpId
      )
    )
  }

  public func undoRecurrence(taskId: TaskID, nextTaskId: TaskID?, recurrence: RecurrenceRule) async throws -> (task: TaskItem, removedTaskId: TaskID?) {
    struct Body: Encodable { var nextTaskId: TaskID?; var recurrence: RecurrenceRule }
    struct Resp: Decodable { var task: TaskItem; var removedTaskId: TaskID? }
    let r: Resp = try await send("POST", "/api/tasks/\(taskId)/undo-recurrence", body: Body(nextTaskId: nextTaskId, recurrence: recurrence))
    return (r.task, r.removedTaskId)
  }

  public func addSubtask(taskId: TaskID, title: String) async throws -> TaskItem {
    struct Resp: Decodable { var task: TaskItem }
    let r: Resp = try await send("POST", "/api/tasks/\(taskId)/subtasks", body: ["title": title])
    return r.task
  }

  public func updateSubtask(id: SubtaskID, title: String? = nil, done: Bool? = nil) async throws -> TaskItem {
    struct Body: Encodable { var title: String?; var done: Bool? }
    struct Resp: Decodable { var task: TaskItem }
    let r: Resp = try await send("PATCH", "/api/subtasks/\(id)", body: Body(title: title, done: done))
    return r.task
  }

  public func deleteSubtask(id: SubtaskID) async throws -> TaskItem {
    struct Resp: Decodable { var task: TaskItem }
    let r: Resp = try await send("DELETE", "/api/subtasks/\(id)")
    return r.task
  }

  public func promoteSubtask(id: SubtaskID) async throws -> (parentTask: TaskItem, task: TaskItem) {
    struct Resp: Decodable { var parentTask: TaskItem; var task: TaskItem }
    let r: Resp = try await send("POST", "/api/subtasks/\(id)/promote")
    return (r.parentTask, r.task)
  }

  public func snoozeReminder(id: ReminderID, minutes: Int = 15) async throws -> TaskItem {
    struct Body: Encodable { var minutes: Int }
    struct Resp: Decodable { var task: TaskItem }
    let r: Resp = try await send("POST", "/api/reminders/\(id)/snooze", body: Body(minutes: minutes))
    return r.task
  }

  /// Resolves the user's default inbox project from `/api/state` and creates a task in it.
  /// Intended for background entry points (Siri, Shortcuts) that share the app's session cookie.
  public func quickAddTask(
    title: String,
    dueDate: String? = nil
  ) async throws -> QuickAddResult {
    let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !cleanTitle.isEmpty else { throw QuickAddError.emptyTitle }

    let snapshot = try await state()
    guard let inbox = snapshot.inboxProject else { throw QuickAddError.noProjectAvailable }
    let task = try await createTask(
      projectId: inbox.id,
      title: cleanTitle,
      dueDate: dueDate,
      assignedTo: nil,
      clientOpId: UUID().uuidString
    )
    return QuickAddResult(task: task, project: inbox)
  }

  public func uncheckAll(projectId: ProjectID) async throws {
    try await sendIgnoringBody("POST", "/api/projects/\(projectId)/uncheck-all")
  }

  /// Soft-deletes every completed task in the project (for everyone).
  public func clearCompleted(projectId: ProjectID) async throws {
    try await sendIgnoringBody("DELETE", "/api/projects/\(projectId)/tasks?done=1")
  }

  // MARK: projects

  public func updateProject(id: ProjectID, _ update: ProjectUpdate) async throws -> TaskProject {
    try await send("PATCH", "/api/projects/\(id)", body: update)
  }

  public func deleteProject(id: ProjectID) async throws {
    try await sendIgnoringBody("DELETE", "/api/projects/\(id)")
  }

  /// PATCH /api/projects/order: this person's projects in their new order (only their own positions change).
  public func reorderProjects(_ ids: [ProjectID]) async throws {
    struct Body: Encodable { var projectIds: [ProjectID] }
    try await sendIgnoringBody("PATCH", "/api/projects/order", body: Body(projectIds: ids))
  }

  public func setProjectPrefs(id: ProjectID, _ patch: ProjectPrefsPatch) async throws -> ProjectPrefs {
    try await send("PATCH", "/api/projects/\(id)/prefs", body: patch)
  }

  // MARK: sharing

  /// GET /api/users: people you share projects with (empty query), or matches (fuzzy among them, exact username for anyone).
  public func searchUsers(_ query: String, excludeProject: ProjectID?) async throws -> [UserSearchResult] {
    var allowed = CharacterSet.urlQueryAllowed
    allowed.remove(charactersIn: "&+=?#")
    var path = "/api/users?q=\(query.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")"
    if let excludeProject { path += "&excludeProject=\(excludeProject)" }
    struct R: Decodable { var users: [UserSearchResult] }
    let r: R = try await send("GET", path)
    return r.users
  }

  public func addMember(projectId: ProjectID, userId: UserID) async throws -> TaskProject {
    try await send("POST", "/api/projects/\(projectId)/members", body: ["userId": userId])
  }

  public func addMember(projectId: ProjectID, username: String) async throws -> TaskProject {
    try await send("POST", "/api/projects/\(projectId)/members", body: ["username": username])
  }

  /// Removes a member, or leaves (your own id). The owner leaves only by handing the project on (`transferTo`).
  public func removeMember(projectId: ProjectID, userId: UserID, transferTo: UserID? = nil) async throws {
    let suffix = transferTo.map { "?transferTo=\($0)" } ?? ""
    try await sendIgnoringBody("DELETE", "/api/projects/\(projectId)/members/\(userId)\(suffix)")
  }

  public func inviteToken(projectId: ProjectID) async throws -> String? {
    struct R: Decodable { var token: String? }
    let r: R = try await send("GET", "/api/projects/\(projectId)/invite")
    return r.token
  }

  /// Creates the project's invite link, or replaces it (old copies stop working). Owner only.
  public func resetInvite(projectId: ProjectID) async throws -> String {
    struct R: Decodable { var token: String }
    let r: R = try await send("POST", "/api/projects/\(projectId)/invite")
    return r.token
  }

  public func disableInvite(projectId: ProjectID) async throws {
    try await sendIgnoringBody("DELETE", "/api/projects/\(projectId)/invite")
  }

  public func inviteURL(token: String) -> URL { baseURL.appending(path: "/join/\(token)") }

  // MARK: account

  public func updateMe(_ update: MeUpdate) async throws -> Me {
    try await send("PATCH", "/api/me", body: update)
  }

  public func uploadAvatar(data: Data, contentType: String) async throws -> Me {
    var req = try request("PUT", "/api/me/avatar")
    req.setValue(contentType, forHTTPHeaderField: "Content-Type")
    req.httpBody = data
    let res = try await perform(req)
    return try JSONDecoder().decode(Me.self, from: res)
  }

  public func removeAvatar() async throws -> Me {
    try await send("DELETE", "/api/me/avatar")
  }

  public func upgradeGuest(username: String, password: String, email: String? = nil) async throws -> Me {
    struct Body: Encodable { var username: String; var password: String; var email: String? }
    return try await send("POST", "/api/me/upgrade", body: Body(username: username, password: password, email: email))
  }

  @discardableResult
  public func changePassword(current: String, new: String) async throws -> Int {
    struct R: Decodable { var revokedSessions: Int }
    let r: R = try await send("POST", "/api/me/password", body: ["currentPassword": current, "newPassword": new])
    return r.revokedSessions
  }

  public func sessions() async throws -> [SessionInfo] {
    struct R: Decodable { var sessions: [SessionInfo] }
    let r: R = try await send("GET", "/api/me/sessions")
    return r.sessions
  }

  public func revokeSession(id: Int) async throws {
    try await sendIgnoringBody("DELETE", "/api/me/sessions/\(id)")
  }

  public func revokeOtherSessions() async throws -> Int {
    struct R: Decodable { var revokedSessions: Int }
    let r: R = try await send("DELETE", "/api/me/sessions")
    return r.revokedSessions
  }

  public func apiTokens() async throws -> [ApiToken] {
    struct R: Decodable { var tokens: [ApiToken] }
    let r: R = try await send("GET", "/api/tokens")
    return r.tokens
  }

  public func createApiToken(
    name: String,
    scopes: [String],
    expiresInDays: Int?,
    allowedProjectIds: [ProjectID]? = nil
  ) async throws -> CreatedApiToken {
    struct Body: Encodable {
      var name: String
      var scopes: [String]
      var expiresInDays: Int?
      var allowedProjectIds: [ProjectID]?
      func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(name, forKey: .name)
        try c.encode(scopes, forKey: .scopes)
        try c.encode(expiresInDays, forKey: .expiresInDays)
        try c.encode(allowedProjectIds, forKey: .allowedProjectIds)
      }
      enum CodingKeys: String, CodingKey { case name, scopes, expiresInDays, allowedProjectIds }
    }
    return try await send(
      "POST",
      "/api/tokens",
      body: Body(name: name, scopes: scopes, expiresInDays: expiresInDays, allowedProjectIds: allowedProjectIds)
    )
  }

  public func revokeApiToken(id: Int) async throws {
    try await sendIgnoringBody("DELETE", "/api/tokens/\(id)")
  }

  public func oauthApps() async throws -> [OAuthAppGrant] {
    struct R: Decodable { var apps: [OAuthAppGrant] }
    let r: R = try await send("GET", "/api/oauth/apps")
    return r.apps
  }

  public func revokeOAuthApp(familyId: String) async throws {
    let encoded = familyId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? familyId
    try await sendIgnoringBody("DELETE", "/api/oauth/apps/\(encoded)")
  }

  public func exportAccount() async throws -> Data {
    try await perform(try request("GET", "/api/me/export"))
  }

  public func deletionPreview() async throws -> DeletionPreview {
    try await send("GET", "/api/me/deletion-preview")
  }

  public func deleteAccount(password: String?, planToken: String) async throws {
    struct Body: Encodable { var password: String?; var planToken: String }
    try await sendIgnoringBody("DELETE", "/api/me", body: Body(password: password, planToken: planToken))
  }
}
