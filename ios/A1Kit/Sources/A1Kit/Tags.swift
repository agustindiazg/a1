import Foundation

/// Optional labels on projects, tasks and notes (web: shared/tags.ts). A tag keeps the spelling it
/// was first written with; comparisons ignore case.
public enum Tags {
  public static let maxLength = 64
  public static let limit = 100

  /// NFC, trimmed, inner whitespace collapsed to one space.
  public static func clean(_ value: String) -> String {
    value.precomposedStringWithCanonicalMapping
      .trimmingCharacters(in: .whitespacesAndNewlines)
      .replacing(/\s+/, with: " ")
  }

  /// What two tags are compared by.
  public static func key(_ value: String) -> String { clean(value).lowercased() }

  /// First spelling of each tag, in order.
  public static func unique(_ values: some Sequence<String>) -> [String] {
    var seen = Set<String>()
    return values.filter { seen.insert(key($0)).inserted }
  }

  /// True when no filter is set (`key == nil`) or `tags` has that key.
  public static func matches(_ tags: [String]?, _ key: String?) -> Bool {
    guard let key else { return true }
    return tags?.contains { Self.key($0) == key } ?? false
  }

  /// Alphabetical, the way people expect a list of names.
  public static func sorted(_ values: [String]) -> [String] {
    values.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
  }
}

/// Something that carries tags, for `AppStore.setTag`.
public enum TagTarget: Hashable, Sendable {
  case project(ProjectID)
  case task(TaskID)
  case note(NoteID)
  case link(LinkID)

  var path: String {
    switch self {
    case let .project(id): "/api/projects/\(id)/tags"
    case let .task(id): "/api/tasks/\(id)/tags"
    case let .note(id): "/api/notes/\(id)/tags"
    case let .link(id): "/api/links/\(id)/tags"
    }
  }
}

extension APIClient {
  /// Adds or removes one tag (one at a time, so two people can edit different tags at once). Returns the item's tags.
  public func setTag(_ target: TagTarget, tag: String, add: Bool) async throws -> [String] {
    struct Body: Encodable { var tag: String; var action: String }
    struct Response: Decodable { var tags: [String] }
    let r: Response = try await send("PATCH", target.path, body: Body(tag: tag, action: add ? "add" : "remove"))
    return r.tags
  }

  /// Tags already used in a project (its own, its tasks', notes' and links'), or across your private items when nil.
  public func tagSuggestions(projectId: ProjectID?) async throws -> [String] {
    try await send("GET", projectId.map { "/api/tag-suggestions?projectId=\($0)" } ?? "/api/tag-suggestions")
  }
}
