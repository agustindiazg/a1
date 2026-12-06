import Foundation

public typealias ViewID = Int

/// A custom view (web: CustomView): one person's page joining several projects' tasks, notes and links
/// as if they were one project, e.g. "Compras" = Súper + Verdulería. Personal: only its owner sees it.
/// `projectIds` lists only projects the owner still belongs to, in the order chosen; new tasks from the
/// view go to the first.
public struct CustomView: Codable, Sendable, Identifiable, Hashable {
  public var id: ViewID
  public var name: String
  public var icon: String?
  /// Header cover, like a project's, or nil. Unknown values (newer servers) decode as nil.
  public var cover: ProjectCover?
  public var projectIds: [ProjectID]
  public var position: Double
  public var createdAt: Double

  public init(
    id: ViewID, name: String, icon: String?, cover: ProjectCover? = nil, projectIds: [ProjectID], position: Double, createdAt: Double
  ) {
    self.id = id
    self.name = name
    self.icon = icon
    self.cover = cover
    self.projectIds = projectIds
    self.position = position
    self.createdAt = createdAt
  }

  enum CodingKeys: String, CodingKey { case id, name, icon, cover, projectIds, position, createdAt }

  public init(from decoder: Decoder) throws {
    let c = try decoder.container(keyedBy: CodingKeys.self)
    id = try c.decode(ViewID.self, forKey: .id)
    name = try c.decode(String.self, forKey: .name)
    icon = try c.decodeIfPresent(String.self, forKey: .icon)
    cover = (try? c.decodeIfPresent(String.self, forKey: .cover)).flatMap { $0.flatMap(ProjectCover.init(rawValue:)) }
    projectIds = try c.decode([ProjectID].self, forKey: .projectIds)
    position = try c.decode(Double.self, forKey: .position)
    createdAt = try c.decode(Double.self, forKey: .createdAt)
  }

  public static let nameMax = 100
  public static let projectsMax = 20
}

/// PATCH /api/views/:id: only the fields that are set change (`icon: .some(nil)` / `cover: .some(nil)` remove them).
public struct CustomViewUpdate: Encodable, Sendable {
  public var name: String?
  public var icon: String??
  public var cover: ProjectCover??
  public var projectIds: [ProjectID]?

  public init(name: String? = nil, icon: String?? = nil, cover: ProjectCover?? = nil, projectIds: [ProjectID]? = nil) {
    self.name = name
    self.icon = icon
    self.cover = cover
    self.projectIds = projectIds
  }

  enum CodingKeys: String, CodingKey { case name, icon, cover, projectIds }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encodeIfPresent(name, forKey: .name)
    if let icon { try c.encode(icon, forKey: .icon) }
    if let cover { try c.encode(cover, forKey: .cover) }
    try c.encodeIfPresent(projectIds, forKey: .projectIds)
  }
}

extension APIClient {
  public func customViews() async throws -> [CustomView] {
    try await send("GET", "/api/views")
  }

  public func createCustomView(name: String, icon: String?, cover: ProjectCover? = nil, projectIds: [ProjectID]) async throws -> CustomView {
    struct Body: Encodable { var name: String; var icon: String?; var cover: ProjectCover?; var projectIds: [ProjectID] }
    return try await send("POST", "/api/views", body: Body(name: name, icon: icon, cover: cover, projectIds: projectIds))
  }

  public func updateCustomView(id: ViewID, _ update: CustomViewUpdate) async throws -> CustomView {
    try await send("PATCH", "/api/views/\(id)", body: update)
  }

  public func reorderCustomViews(_ ids: [ViewID]) async throws {
    struct Body: Encodable { var viewIds: [ViewID] }
    try await sendIgnoringBody("PATCH", "/api/views/order", body: Body(viewIds: ids))
  }

  public func deleteCustomView(id: ViewID) async throws {
    try await sendIgnoringBody("DELETE", "/api/views/\(id)")
  }
}
