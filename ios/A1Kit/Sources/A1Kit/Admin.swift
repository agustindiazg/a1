import Foundation

// Administration (owner panel). Mirrors the Admin* types in shared/types.ts; change both together.

public struct AdminSummary: Codable, Hashable, Sendable {
  public struct Totals: Codable, Hashable, Sendable { public var users: Int; public var tasks: Int; public var notes: Int }
  public struct Breakdown: Codable, Hashable, Sendable { public var guests: Int; public var openTasks: Int; public var projectNotes: Int }
  public struct Day: Codable, Hashable, Sendable, Identifiable {
    /// UTC calendar day, "YYYY-MM-DD".
    public var day: String
    public var users: Int
    public var tasks: Int
    public var notes: Int
    public var id: String { day }
  }
  public var totals: Totals
  public var breakdown: Breakdown
  public var history: [Day]
  /// Epoch ms when daily counting started; days before it only include records that still existed.
  public var metricsStarted: Double
}

public enum AdminUserFilter: String, Codable, Sendable, CaseIterable {
  case all, registered, guests, orphans, suspended, admins
}

public enum AdminAction: String, Codable, Sendable {
  case promote, demote, suspend, reactivate, revoke, deleteOrphan
}

public struct AdminUser: Codable, Hashable, Sendable, Identifiable {
  public var id: UserID
  public var username: String
  public var email: String?
  public var createdAt: Double
  public var isGuest: Bool
  public var superAdmin: Bool
  public var suspended: Bool
  public var orphan: Bool
  public var projectCount: Int
  public var taskCount: Int
  public var noteCount: Int
  public var lastActiveAt: Double?

  enum CodingKeys: String, CodingKey {
    case id, username, email, orphan, projectCount, taskCount, noteCount, lastActiveAt, suspended
    case createdAt = "created_at", isGuest = "is_guest", superAdmin = "super_admin"
  }

  // SQLite sends 0/1 for the flags.
  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    func flag(_ key: CodingKeys) throws -> Bool { try c.decode(Int.self, forKey: key) != 0 }
    id = try c.decode(UserID.self, forKey: .id)
    username = try c.decode(String.self, forKey: .username)
    email = try c.decodeIfPresent(String.self, forKey: .email)
    createdAt = try c.decode(Double.self, forKey: .createdAt)
    isGuest = try flag(.isGuest)
    superAdmin = try flag(.superAdmin)
    suspended = try flag(.suspended)
    orphan = try flag(.orphan)
    projectCount = try c.decode(Int.self, forKey: .projectCount)
    taskCount = try c.decode(Int.self, forKey: .taskCount)
    noteCount = try c.decode(Int.self, forKey: .noteCount)
    lastActiveAt = try c.decodeIfPresent(Double.self, forKey: .lastActiveAt)
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encode(id, forKey: .id)
    try c.encode(username, forKey: .username)
    try c.encodeIfPresent(email, forKey: .email)
    try c.encode(createdAt, forKey: .createdAt)
    try c.encode(isGuest ? 1 : 0, forKey: .isGuest)
    try c.encode(superAdmin ? 1 : 0, forKey: .superAdmin)
    try c.encode(suspended ? 1 : 0, forKey: .suspended)
    try c.encode(orphan ? 1 : 0, forKey: .orphan)
    try c.encode(projectCount, forKey: .projectCount)
    try c.encode(taskCount, forKey: .taskCount)
    try c.encode(noteCount, forKey: .noteCount)
    try c.encodeIfPresent(lastActiveAt, forKey: .lastActiveAt)
  }

  /// The actions the server accepts for this account, grouped like the web's ⋯ menu.
  public var availableActions: [AdminAction] {
    if isGuest { return orphan ? [.deleteOrphan] : [] }
    return [suspended ? nil : (superAdmin ? .demote : .promote), .revoke, suspended ? .reactivate : .suspend].compactMap { $0 }
  }
}

public struct AdminUserPage: Codable, Hashable, Sendable {
  public var users: [AdminUser]
  public var total: Int
  public var more: Bool
}

public struct AdminAuditEntry: Codable, Hashable, Sendable, Identifiable {
  public var id: Int
  public var action: String
  public var createdAt: Double
  public var actorId: UserID
  public var actorName: String?
  public var targetId: UserID
  public var targetName: String?
  public var targetDeleted: Int

  public var adminAction: AdminAction? { AdminAction(rawValue: action) }
}

public struct AdminAuditPage: Codable, Hashable, Sendable {
  public var entries: [AdminAuditEntry]
  public var more: Bool
}

extension APIClient {
  /// `days` is 7 or 30.
  public func adminSummary(days: Int) async throws -> AdminSummary {
    try await send("GET", "/api/admin/summary?days=\(days)")
  }

  public func adminUsers(search: String = "", filter: AdminUserFilter = .all, page: Int = 0) async throws -> AdminUserPage {
    var query = URLComponents()
    query.queryItems = [.init(name: "q", value: search), .init(name: "filter", value: filter.rawValue), .init(name: "page", value: String(page))]
    return try await send("GET", "/api/admin/users?\(query.percentEncodedQuery ?? "")")
  }

  public func adminAction(_ action: AdminAction, userId: UserID) async throws {
    struct Body: Encodable { var action: AdminAction }
    try await sendIgnoringBody("POST", "/api/admin/users/\(userId)", body: Body(action: action))
  }

  public func adminAudit(page: Int = 0) async throws -> AdminAuditPage {
    try await send("GET", "/api/admin/audit?page=\(page)")
  }
}
