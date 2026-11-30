import Foundation

/// PATCH /api/lists/:id. `nil` leaves a field alone; `.some(nil)` clears icon/color.
public struct ListUpdate: Encodable, Sendable {
  public var name: String?
  public var icon: String??
  public var color: ListColor??
  public var invitePolicy: InvitePolicy?

  public init(name: String? = nil, icon: String?? = nil, color: ListColor?? = nil, invitePolicy: InvitePolicy? = nil) {
    self.name = name
    self.icon = icon
    self.color = color
    self.invitePolicy = invitePolicy
  }

  enum CodingKeys: String, CodingKey { case name, icon, color, invitePolicy }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encodeIfPresent(name, forKey: .name)
    if let icon { try c.encode(icon, forKey: .icon) }
    if let color { try c.encode(color, forKey: .color) }
    try c.encodeIfPresent(invitePolicy, forKey: .invitePolicy)
  }
}

/// PATCH /api/lists/:id/prefs. `completed: .some(nil)` goes back to the account default.
public struct ListPrefsPatch: Encodable, Sendable {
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
  public var defaultCompleted: CompletedMode?
  public var startView: StartView?

  public init(username: String? = nil, displayName: String?? = nil, defaultCompleted: CompletedMode? = nil, startView: StartView? = nil) {
    self.username = username
    self.displayName = displayName
    self.defaultCompleted = defaultCompleted
    self.startView = startView
  }

  enum CodingKeys: String, CodingKey { case username, displayName, defaultCompleted, startView }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encodeIfPresent(username, forKey: .username)
    if let displayName { try c.encode(displayName, forKey: .displayName) }
    try c.encodeIfPresent(defaultCompleted, forKey: .defaultCompleted)
    try c.encodeIfPresent(startView, forKey: .startView)
  }
}

public struct UserSearchResult: Codable, Hashable, Sendable, Identifiable {
  public var id: UserID
  public var username: String
  public var displayName: String?
  public var avatarVersion: Int?
  /// How many lists you already share with them (0 for strangers).
  public var sharedLists: Int

  public var profile: Profile { Profile(id: id, username: username, displayName: displayName, avatarVersion: avatarVersion) }
}

public struct DeletionPreview: Codable, Sendable {
  public struct Transfer: Codable, Sendable, Hashable { public var listId: ListID; public var listName: String; public var to: Profile }
  public struct Delete: Codable, Sendable, Hashable { public var listId: ListID; public var listName: String; public var taskCount: Int }
  public struct Leave: Codable, Sendable, Hashable { public var listId: ListID; public var listName: String }
  public var planToken: String
  public var transfers: [Transfer]
  public var deletes: [Delete]
  public var leaves: [Leave]
}

extension APIClient {
  // MARK: tasks

  public func createTask(
    listId: ListID, title: String, dueDate: String?, notes: String?, assignedTo: UserID?, clientOpId: String
  ) async throws -> TaskItem {
    struct Body: Encodable {
      var title: String; var dueDate: String?; var notes: String?; var assignedTo: UserID?; var clientOpId: String
    }
    return try await send("POST", "/api/lists/\(listId)/tasks",
                          body: Body(title: title, dueDate: dueDate, notes: notes, assignedTo: assignedTo, clientOpId: clientOpId))
  }

  public func uncheckAll(listId: ListID) async throws {
    try await sendIgnoringBody("POST", "/api/lists/\(listId)/uncheck-all")
  }

  /// Soft-deletes every completed task in the list (for everyone).
  public func clearCompleted(listId: ListID) async throws {
    try await sendIgnoringBody("DELETE", "/api/lists/\(listId)/tasks?done=1")
  }

  // MARK: lists

  public func updateList(id: ListID, _ update: ListUpdate) async throws -> TaskList {
    try await send("PATCH", "/api/lists/\(id)", body: update)
  }

  public func deleteList(id: ListID) async throws {
    try await sendIgnoringBody("DELETE", "/api/lists/\(id)")
  }

  public func setListPrefs(id: ListID, _ patch: ListPrefsPatch) async throws -> ListPrefs {
    try await send("PATCH", "/api/lists/\(id)/prefs", body: patch)
  }

  // MARK: sharing

  /// GET /api/users: people you share lists with (empty query), or matches (fuzzy among them, exact username for anyone).
  public func searchUsers(_ query: String, excludeList: ListID?) async throws -> [UserSearchResult] {
    var allowed = CharacterSet.urlQueryAllowed
    allowed.remove(charactersIn: "&+=?#")
    var path = "/api/users?q=\(query.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")"
    if let excludeList { path += "&excludeList=\(excludeList)" }
    struct R: Decodable { var users: [UserSearchResult] }
    let r: R = try await send("GET", path)
    return r.users
  }

  public func addMember(listId: ListID, userId: UserID) async throws -> TaskList {
    try await send("POST", "/api/lists/\(listId)/members", body: ["userId": userId])
  }

  public func addMember(listId: ListID, username: String) async throws -> TaskList {
    try await send("POST", "/api/lists/\(listId)/members", body: ["username": username])
  }

  /// Removes a member, or leaves (your own id). The owner leaves only by handing the list on (`transferTo`).
  public func removeMember(listId: ListID, userId: UserID, transferTo: UserID? = nil) async throws {
    let suffix = transferTo.map { "?transferTo=\($0)" } ?? ""
    try await sendIgnoringBody("DELETE", "/api/lists/\(listId)/members/\(userId)\(suffix)")
  }

  public func inviteToken(listId: ListID) async throws -> String? {
    struct R: Decodable { var token: String? }
    let r: R = try await send("GET", "/api/lists/\(listId)/invite")
    return r.token
  }

  /// Creates the list's invite link, or replaces it (old copies stop working). Owner only.
  public func resetInvite(listId: ListID) async throws -> String {
    struct R: Decodable { var token: String }
    let r: R = try await send("POST", "/api/lists/\(listId)/invite")
    return r.token
  }

  public func disableInvite(listId: ListID) async throws {
    try await sendIgnoringBody("DELETE", "/api/lists/\(listId)/invite")
  }

  public func inviteURL(token: String) -> URL { baseURL.appending(path: "/join/\(token)") }

  // MARK: account

  public func updateMe(_ update: MeUpdate) async throws -> Me {
    try await send("PATCH", "/api/me", body: update)
  }

  public func upgradeGuest(username: String, password: String) async throws -> Me {
    try await send("POST", "/api/me/upgrade", body: ["username": username, "password": password])
  }

  public func changePassword(current: String, new: String) async throws {
    try await sendIgnoringBody("POST", "/api/me/password", body: ["currentPassword": current, "newPassword": new])
  }

  public func deletionPreview() async throws -> DeletionPreview {
    try await send("GET", "/api/me/deletion-preview")
  }

  public func deleteAccount(password: String?, planToken: String) async throws {
    struct Body: Encodable { var password: String?; var planToken: String }
    try await sendIgnoringBody("DELETE", "/api/me", body: Body(password: password, planToken: planToken))
  }
}
