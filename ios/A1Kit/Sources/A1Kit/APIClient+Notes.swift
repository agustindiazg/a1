import Foundation

/// Notes: Markdown pages in a project or private (see shared/types.ts).
extension APIClient {
  public func note(id: NoteID) async throws -> Note {
    try await send("GET", "/api/notes/\(id)")
  }

  /// `projectId` nil creates a private note.
  public func createNote(projectId: ProjectID?, title: String, body: String = "") async throws -> Note {
    struct Body: Encodable {
      var projectId: ProjectID?
      var title: String
      var body: String
      func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(projectId, forKey: .projectId) // null = private
        try c.encode(title, forKey: .title)
        try c.encode(body, forKey: .body)
      }
      enum CodingKeys: String, CodingKey { case projectId, title, body }
    }
    return try await send("POST", "/api/notes", body: Body(projectId: projectId, title: title, body: body))
  }

  /// Title, icon or place. `projectId: .some(nil)` makes it private.
  public func updateNoteMeta(id: NoteID, title: String? = nil, projectId: ProjectID?? = nil) async throws -> Note {
    struct Body: Encodable {
      var title: String?
      var projectId: ProjectID??
      func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if let title { try c.encode(title, forKey: .title) }
        if let projectId { try c.encode(projectId, forKey: .projectId) }
      }
      enum CodingKeys: String, CodingKey { case title, projectId }
    }
    return try await send("PATCH", "/api/notes/\(id)", body: Body(title: title, projectId: projectId))
  }

  /// Replaces the body if the note is still at `baseRevision`; otherwise throws `NoteConflict` with the current note.
  public func saveNoteBody(id: NoteID, body: String, baseRevision: Int) async throws -> Note {
    struct Body: Encodable { var body: String; var baseRevision: Int }
    let req = try request("PATCH", "/api/notes/\(id)", body: Body(body: body, baseRevision: baseRevision))
    let (data, response) = try await session.data(for: req)
    guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
    if http.statusCode == 409 {
      struct Conflict: Decodable { var note: Note }
      if let conflict = try? JSONDecoder().decode(Conflict.self, from: data) { throw NoteConflict(current: conflict.note) }
    }
    try Self.check(http, data: data)
    return try JSONDecoder().decode(Note.self, from: data)
  }

  public func deleteNote(id: NoteID) async throws {
    try await sendIgnoringBody("DELETE", "/api/notes/\(id)")
  }

  public func restoreNote(id: NoteID) async throws -> Note {
    try await send("POST", "/api/notes/\(id)/restore")
  }

  public func searchNotes(_ query: String, limit: Int = 30) async throws -> [NoteSearchResult] {
    let q = query.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?"))) ?? ""
    return try await send("GET", "/api/notes/search?q=\(q)&limit=\(limit)")
  }
}
