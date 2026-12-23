import Foundation

/// Optional labels on tasks, notes and links (web: shared/tags.ts). A tag keeps the spelling it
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

  /// Several items' tags, for editing them together: the ones every item has, and the ones only some do.
  public static func shared(_ items: [[String]]) -> (all: [String], some: [String]) {
    let keys = items.map { Set($0.map(key)) }
    let every = unique(items.joined())
    return (
      all: every.filter { tag in keys.allSatisfy { $0.contains(key(tag)) } },
      some: every.filter { tag in !keys.allSatisfy { $0.contains(key(tag)) } }
    )
  }

  /// Alphabetical, the way people expect a list of names.
  public static func sorted(_ values: [String]) -> [String] {
    values.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
  }

  /// The color a tag has until someone picks one: FNV-1a over the key's UTF-16 code units, like
  /// `defaultTagColor` in shared/tags.ts, so a tag looks the same on every device.
  public static func defaultColor(key: String) -> ProjectColor {
    var hash: UInt32 = 0x811c9dc5
    for unit in key.utf16 {
      hash ^= UInt32(unit)
      hash = hash &* 0x01000193
    }
    let palette = ProjectColor.allCases
    return palette[Int(hash % UInt32(palette.count))]
  }

  /// A tag's color where it lives: the one picked there (`colors`, by key), or its default.
  public static func color(_ tag: String, in colors: [String: String]?) -> ProjectColor {
    let key = key(tag)
    return colors?[key].flatMap(ProjectColor.init(rawValue:)) ?? defaultColor(key: key)
  }
}

/// Something that carries tags, for `AppStore.setTag`.
public enum TagTarget: Hashable, Sendable {
  case task(TaskID)
  case note(NoteID)
  case link(LinkID)

  var path: String {
    switch self {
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

  /// Picks a tag's color in a project, or (nil) on your private notes and links; nil color goes back to the
  /// default. Returns the place's picked colors.
  public func setTagColor(projectId: ProjectID?, tag: String, color: ProjectColor?) async throws -> [String: String] {
    struct Body: Encodable {
      var tag: String
      var color: String?
      func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(tag, forKey: .tag)
        try c.encode(color, forKey: .color) // null resets, so it must be sent
      }
      enum CodingKeys: String, CodingKey { case tag, color }
    }
    struct Response: Decodable { var tagColors: [String: String] }
    let path = projectId.map { "/api/projects/\($0)/tag-colors" } ?? "/api/me/tag-colors"
    let r: Response = try await send("PATCH", path, body: Body(tag: tag, color: color?.rawValue))
    return r.tagColors
  }

  /// Tags already used in a project (its tasks', notes' and links'), or across your private items when nil.
  public func tagSuggestions(projectId: ProjectID?) async throws -> [String] {
    try await send("GET", projectId.map { "/api/tag-suggestions?projectId=\($0)" } ?? "/api/tag-suggestions")
  }
}
