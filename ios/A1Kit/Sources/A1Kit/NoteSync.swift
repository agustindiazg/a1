import Foundation

/// Keeps an open note editor and the server in step (web: note-sync.ts): saves while you type,
/// and when the note changes elsewhere (another person, an agent, a task checked in Hoy) merges
/// that into what you're typing instead of overwriting either side.
@MainActor
public final class NoteSync {
  public enum Status: Equatable, Sendable { case saved, pending, saving, offline, error }

  public struct IO {
    /// The editor's body as stored (with task ids).
    public var read: () -> String
    /// Puts a body into the editor, keeping the cursor where it can.
    public var load: (String) -> Void
    public var saved: (Note) -> Void
    public var status: (Status) -> Void
    /// Both sides changed the same lines: yours were kept, theirs are in the history.
    public var conflict: () -> Void

    public init(read: @escaping () -> String, load: @escaping (String) -> Void, saved: @escaping (Note) -> Void, status: @escaping (Status) -> Void, conflict: @escaping () -> Void) {
      self.read = read
      self.load = load
      self.saved = saved
      self.status = status
      self.conflict = conflict
    }
  }

  private let api: APIClient
  private let noteId: NoteID
  private let io: IO
  private var base: String
  public private(set) var revision: Int
  private var timer: Task<Void, Never>?
  private var saving = false
  private var remoteRevision = 0
  private var closed = false
  public var saveDelay: Duration = .milliseconds(700)

  public init(api: APIClient, note: Note, io: IO) {
    self.api = api
    self.noteId = note.id
    self.io = io
    self.base = note.body
    self.revision = note.meta.revision
  }

  /// The editor changed: save shortly.
  public func edited() {
    guard !closed else { return }
    io.status(.pending)
    timer?.cancel()
    timer = Task { [weak self, saveDelay] in
      try? await Task.sleep(for: saveDelay)
      guard !Task.isCancelled else { return }
      await self?.save()
    }
  }

  /// Saves now if anything is unsaved (leaving the note, going to the background).
  public func flush() async {
    timer?.cancel()
    timer = nil
    await save()
  }

  /// A newer revision is known (live event or a fresh snapshot).
  public func remoteChanged(_ revision: Int) async {
    guard !closed, revision > self.revision else { return }
    remoteRevision = max(remoteRevision, revision)
    if saving { return }
    await pullAndMerge()
  }

  /// After a metadata change (title, project) the server answers with the whole note.
  public func adopt(_ note: Note) {
    guard note.meta.revision > revision else { return }
    if note.body == base {
      revision = note.meta.revision
      io.saved(note)
    } else {
      Task { await pullAndMerge() }
    }
  }

  public func close() {
    closed = true
    timer?.cancel()
  }

  private func save() async {
    while saving { try? await Task.sleep(for: .milliseconds(50)) }
    let body = io.read()
    if body == base {
      if remoteRevision > revision { await pullAndMerge() } else { io.status(.saved) }
      return
    }
    io.status(.saving)
    saving = true
    do {
      let note = try await api.saveNoteBody(id: noteId, body: body, baseRevision: revision)
      saving = false
      accept(note, sent: body)
    } catch let conflict as NoteConflict {
      saving = false
      mergeIn(conflict.current)
    } catch APIError.unauthorized {
      saving = false
      return
    } catch {
      saving = false
      io.status(error is URLError ? .offline : .error)
      return
    }
    // Typed more while saving, or merged someone else's change: save that right away.
    if io.read() != base {
      timer?.cancel()
      await save()
    } else if remoteRevision > revision {
      await pullAndMerge()
    }
  }

  /// Our save went through. The server may have rewritten the body too (ids for new task lines).
  private func accept(_ note: Note, sent: String) {
    revision = note.meta.revision
    base = note.body
    if note.body != sent {
      let current = io.read()
      io.load(current == sent ? note.body : TextMerge.merge(base: sent, mine: current, theirs: note.body).text)
    }
    io.saved(note)
    io.status(io.read() == base ? .saved : .pending)
  }

  private func pullAndMerge() async {
    do {
      let note = try await api.note(id: noteId)
      if note.meta.revision > revision { mergeIn(note) }
    } catch {
      if error is URLError { io.status(.offline) }
    }
  }

  private func mergeIn(_ theirs: Note) {
    let mine = io.read()
    let merged = TextMerge.merge(base: base, mine: mine, theirs: theirs.body)
    base = theirs.body
    revision = theirs.meta.revision
    remoteRevision = 0
    if merged.text != mine { io.load(merged.text) }
    io.saved(theirs)
    if merged.conflicts > 0 { io.conflict() }
    if merged.text != theirs.body { edited() } else { io.status(.saved) }
  }
}
