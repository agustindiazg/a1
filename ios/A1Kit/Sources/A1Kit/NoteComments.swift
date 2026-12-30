import Foundation

public typealias NoteCommentID = Int

/// Markdown kept beside a note, out of its text (NoteComment in shared/types.ts): a payload, a log, an
/// aside. A `^c<id>` at the end of one line anchors it there (see `CommentAnchor`); with none it's loose.
public struct NoteComment: Codable, Hashable, Sendable, Identifiable {
  public var id: NoteCommentID
  public var noteId: NoteID
  public var body: String
  public var createdBy: UserID?
  public var updatedBy: UserID?
  /// The app or agent behind the last change (an API token's name), or nil if made in A1.
  public var updatedVia: String?
  public var createdAt: Double
  public var updatedAt: Double

  /// The longest comment the server takes, in UTF-8 bytes (NOTE_COMMENT_MAX_BYTES).
  public static let maxBytes = 256 * 1024
}

/// A note's comments as its panel lists them (web: noteCommentGroups): those on a line in the order of
/// the text, then the loose ones.
public struct NoteCommentGroups: Equatable, Sendable {
  public struct Anchored: Equatable, Sendable, Identifiable {
    public var comment: NoteComment
    /// 0-based line in the body.
    public var line: Int
    /// The line as the panel shows it (see `anchorLabel`).
    public var label: String
    public var id: NoteCommentID { comment.id }
  }

  public var anchored: [Anchored]
  public var loose: [NoteComment]
  public var count: Int { anchored.count + loose.count }

  /// `body` is the note as stored, with ids.
  public init(comments: [NoteComment], body: String) {
    let lineOf = Dictionary(NoteLines.parseCommentAnchors(body).map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    var anchored: [Anchored] = []
    var loose: [NoteComment] = []
    for comment in comments {
      if let anchor = lineOf[comment.id] {
        anchored.append(Anchored(comment: comment, line: anchor.index, label: Self.anchorLabel(anchor.text)))
      } else {
        loose.append(comment)
      }
    }
    self.anchored = anchored.sorted { $0.line < $1.line }
    self.loose = loose
  }

  /// What a commented line reads as: its text without Markdown markup ("## Deploy" → "Deploy").
  public static func anchorLabel(_ line: String) -> String {
    line.replacingOccurrences(of: #"^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+"#, with: "", options: .regularExpression)
      .replacingOccurrences(of: #"[*_~`]+"#, with: "", options: .regularExpression)
      .trimmingCharacters(in: .whitespaces)
  }

  /// The text a comment's copy button puts on the clipboard: a lone fenced block without its fences.
  public static func copyable(_ body: String) -> String {
    let ns = body as NSString
    guard let m = loneFence.firstMatch(in: body, range: NSRange(location: 0, length: ns.length)) else { return body }
    return ns.substring(with: m.range(at: 2))
  }

  nonisolated(unsafe) static let loneFence = try! NSRegularExpression(pattern: #"^\s*(`{3,}|~{3,})[^\n]*\n([\s\S]*?)\n\s*\1\s*$"#)
}

/// A note's comments (REST under /api/notes/:id/comments). Anchoring is an edit of the note's body.
extension APIClient {
  public func noteComments(noteId: NoteID) async throws -> [NoteComment] {
    try await send("GET", "/api/notes/\(noteId)/comments")
  }

  /// `clientOpId` makes a retry after a lost answer return the first comment instead of adding another.
  public func addNoteComment(noteId: NoteID, body: String, clientOpId: String) async throws -> NoteComment {
    struct Body: Encodable { var body: String; var clientOpId: String }
    return try await send("POST", "/api/notes/\(noteId)/comments", body: Body(body: body, clientOpId: clientOpId))
  }

  public func updateNoteComment(noteId: NoteID, id: NoteCommentID, body: String) async throws -> NoteComment {
    struct Body: Encodable { var body: String }
    return try await send("PATCH", "/api/notes/\(noteId)/comments/\(id)", body: Body(body: body))
  }

  public func deleteNoteComment(noteId: NoteID, id: NoteCommentID) async throws {
    try await sendIgnoringBody("DELETE", "/api/notes/\(noteId)/comments/\(id)")
  }

  public func restoreNoteComment(noteId: NoteID, id: NoteCommentID) async throws -> NoteComment {
    try await send("POST", "/api/notes/\(noteId)/comments/\(id)/restore")
  }
}

extension AppStore {
  /// Loads (or reloads) one note's comments; an open note calls it, and `note-comments-changed` repeats it.
  public func loadNoteComments(_ noteId: NoteID) async {
    do {
      let fresh = try await api.noteComments(noteId: noteId)
      noteComments[noteId] = fresh
      noteCommentsFailed.remove(noteId)
    } catch {
      if case APIError.unauthorized = error { signedOutLocally() }
      if noteComments[noteId] == nil { noteCommentsFailed.insert(noteId) }
    }
  }

  /// Forgets a note's comments once it's closed, so they stop being reloaded.
  public func closeNoteComments(_ noteId: NoteID) {
    noteComments[noteId] = nil
    noteCommentsFailed.remove(noteId)
  }

  /// Saves a new comment (loose: the editor anchors it). Throws so the sheet can show why.
  public func addNoteComment(_ noteId: NoteID, body: String, clientOpId: String) async throws -> NoteComment {
    do {
      let comment = try await api.addNoteComment(noteId: noteId, body: body, clientOpId: clientOpId)
      noteComments[noteId] = (noteComments[noteId] ?? []).filter { $0.id != comment.id } + [comment]
      return comment
    } catch {
      if case APIError.unauthorized = error { signedOutLocally() }
      throw error
    }
  }

  public func updateNoteComment(_ noteId: NoteID, id: NoteCommentID, body: String) async throws {
    do {
      let comment = try await api.updateNoteComment(noteId: noteId, id: id, body: body)
      noteComments[noteId] = noteComments[noteId]?.map { $0.id == id ? comment : $0 }
    } catch {
      if case APIError.unauthorized = error { signedOutLocally() }
      throw error
    }
  }

  /// Moves a comment to the trash (its id stays on the line, so undo puts it back in place).
  /// Returns what "Deshacer" runs: brings it back once the delete went through.
  @discardableResult
  public func deleteNoteComment(_ noteId: NoteID, id: NoteCommentID) -> @MainActor @Sendable () -> Void {
    let before = noteComments[noteId]
    noteComments[noteId] = before?.filter { $0.id != id }
    let deleted = Task { () -> Bool in
      do {
        try await api.deleteNoteComment(noteId: noteId, id: id)
        return true
      } catch {
        noteComments[noteId] = before
        if case APIError.unauthorized = error { signedOutLocally() } else { lastError = "No se pudo eliminar el comentario." }
        return false
      }
    }
    return { [weak self] in
      Task { @MainActor in
        guard await deleted.value, let self else { return }
        do {
          let comment = try await self.api.restoreNoteComment(noteId: noteId, id: id)
          if let list = self.noteComments[noteId] { self.noteComments[noteId] = list.filter { $0.id != id } + [comment] }
        } catch {
          self.lastError = "No se pudo restaurar el comentario."
        }
      }
    }
  }
}
