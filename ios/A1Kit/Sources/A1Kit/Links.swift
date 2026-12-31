import Foundation

public typealias LinkID = Int

/// The picture on a link's card. Another `id` means another picture.
public struct LinkPreview: Codable, Hashable, Sendable {
  public var id: Int
  public var width: Int
  public var height: Int
}

public struct LinkPicture: StoredPicture, Hashable {
  let linkId: LinkID
  let preview: LinkPreview

  public var aspectRatio: Double { Double(preview.width) / Double(max(1, preview.height)) }
  /// Links to the same address share it.
  public var fileName: String { "\(preview.id)-\(preview.width)x\(preview.height)" }
  public var path: String { "/api/links/\(linkId)/preview?v=\(preview.id)" }
}

/// A saved URL (web: SavedLink). Private (`projectId` nil, only its owner sees it) or in a project, where
/// every member sees it. The title defaults to the host.
public struct SavedLink: Codable, Hashable, Sendable, Identifiable {
  public var id: LinkID
  public var projectId: ProjectID?
  /// Set only for a private link.
  public var ownerId: UserID?
  public var url: String
  public var title: String
  /// The note this link is a 🔗 line of ("- 🔗 [Title](https://…) ^l45"), or nil.
  public var noteId: NoteID?
  /// The note whose links panel lists this one without a line in its text, or nil (never set with `noteId`).
  /// Older servers leave it out.
  public var pinnedNoteId: NoteID? = nil
  public var createdAt: Double
  /// Optional labels (see `Tags`); nil when the link has none (the server leaves the key out).
  public var tags: [String]? = nil
  /// nil until the server finds the picture its page offers (seconds after saving), or when there is none.
  public var preview: LinkPreview? = nil

  /// Its picture, to load from `AppStore.linkPreviews`.
  public var picture: LinkPicture? { preview.map { LinkPicture(linkId: id, preview: $0) } }

  public var host: String? { URL(string: url)?.host() }

  /// Second line of a row: the host when the title is something else, else the path (nil for "/").
  public var subtitle: String? {
    guard let components = URL(string: url) else { return nil }
    if title != components.host() { return components.host() }
    let path = components.path()
    return path.isEmpty || path == "/" ? nil : path
  }
}

extension APIClient {
  /// Links you can see: your private ones and those in your projects, newest first.
  public func links() async throws -> [SavedLink] {
    try await send("GET", "/api/links")
  }

  public func createLink(url: String, title: String?, projectId: ProjectID?, tags: [String] = []) async throws -> SavedLink {
    struct Body: Encodable { var url: String; var title: String?; var projectId: ProjectID?; var tags: [String]? }
    return try await send("POST", "/api/links", body: Body(url: url, title: title, projectId: projectId, tags: tags.isEmpty ? nil : tags))
  }

  /// Saves a URL with a note (its links panel), in the note's place, without touching its text. A URL the
  /// note already has returns that link.
  public func pinLink(url: String, noteId: NoteID) async throws -> SavedLink {
    struct Body: Encodable { var url: String; var noteId: NoteID }
    return try await send("POST", "/api/links", body: Body(url: url, noteId: noteId))
  }

  /// Moves a link to a project, or makes it private (`projectId` nil).
  public func moveLink(id: LinkID, projectId: ProjectID?) async throws -> SavedLink {
    // The server needs `projectId` present, `null` included, so it's encoded by hand.
    struct Body: Encodable {
      var projectId: ProjectID?
      enum K: String, CodingKey { case projectId }
      func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: K.self)
        if let projectId { try c.encode(projectId, forKey: .projectId) } else { try c.encodeNil(forKey: .projectId) }
      }
    }
    return try await send("PATCH", "/api/links/\(id)", body: Body(projectId: projectId))
  }

  /// With `pinnedTo` (a note's links panel) the server refuses (409) unless it's still pinned to that note:
  /// someone may have made it a line of the text meanwhile.
  public func deleteLink(id: LinkID, pinnedTo noteId: NoteID? = nil) async throws {
    let suffix = noteId.map { "?pinnedTo=\($0)" } ?? ""
    try await sendIgnoringBody("DELETE", "/api/links/\(id)\(suffix)")
  }

  public func restoreLink(id: LinkID) async throws -> SavedLink {
    try await send("POST", "/api/links/\(id)/restore")
  }
}

/// What a note's links panel lists (web: noteLinkGroups): its saved links, then the other addresses in its text.
public struct NoteLinkGroups: Equatable, Sendable {
  /// Saved with the note: pinned from its links panel, or a 🔗 line in it.
  public var saved: [SavedLink]
  /// Addresses written in the text that aren't one of the note's saved links.
  public var inText: [TextURL]
  public var count: Int { saved.count + inText.count }

  public init(noteId: NoteID, links: [SavedLink], body: String) {
    saved = links.filter { $0.pinnedNoteId == noteId || $0.noteId == noteId }
    let savedURLs = Set(saved.map(\.url))
    inText = NoteLines.parseTextURLs(body).filter { !savedURLs.contains($0.url) }
  }
}
