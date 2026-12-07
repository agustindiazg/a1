import Foundation
import Testing
@testable import A1Kit

@Suite struct NoteLinesTests {
  @Test func parsesCheckboxLinesWithIdsAndDates() {
    let lines = NoteLines.parse("# Trip\n- [ ] Book hotel 📅 2026-12-05 ^t12\n  * [x] Pack ^t3 📅 2026-12-01\n- [ ] Bad 📅 2026-02-30\n```\n- [ ] code ^t9\n```\n- [ ] ")
    #expect(lines == [
      TaskLine(index: 1, done: false, title: "Book hotel", dueDate: "2026-12-05", id: 12),
      TaskLine(index: 2, done: true, title: "Pack", dueDate: "2026-12-01", id: 3),
      TaskLine(index: 3, done: false, title: "Bad 📅 2026-02-30", dueDate: nil, id: nil),
    ])
  }

  @Test func parsesLinkLines() {
    let body = "- 🔗 [Docs \\[beta\\]](https://example.test/a) ^l1\n  * 🔗 <https://example.test/b>\n+ 🔗 https://example.test/c ^l3\n- 🔗 [Docs](https://example.test/a) plus a comment\n- 🔗 mailto:x@example.test\n```\n- 🔗 https://example.test/fenced\n```"
    #expect(NoteLines.parseLinks(body) == [
      LinkLine(index: 0, title: "Docs [beta]", url: "https://example.test/a", id: 1),
      LinkLine(index: 1, title: nil, url: "https://example.test/b", id: nil),
      LinkLine(index: 2, title: nil, url: "https://example.test/c", id: 3),
    ])
  }

  @Test func idsAreHiddenWhileEditingAndPutBack() {
    let body = "Intro\n- [ ] Milk 📅 2026-12-01 ^t7\n- [x] Pack ^t3 📅 2026-12-02\n- 🔗 [Docs](https://example.test/docs) ^l4"
    let (text, ids) = NoteLines.withoutLineIds(body)
    #expect(text == "Intro\n- [ ] Milk 📅 2026-12-01\n- [x] Pack 📅 2026-12-02\n- 🔗 [Docs](https://example.test/docs)")
    #expect(ids == [nil, "t7", "t3", "l4"])
    #expect(NoteLines.withLineIds(text, ids: ids) == "Intro\n- [ ] Milk 📅 2026-12-01 ^t7\n- [x] Pack 📅 2026-12-02 ^t3\n- 🔗 [Docs](https://example.test/docs) ^l4")
    // An id never lands on the other kind of line.
    #expect(NoteLines.withLineIds("- [ ] Pack\n- 🔗 https://example.test", ids: ["l1", "t2"]) == "- [ ] Pack\n- 🔗 https://example.test")
  }

  @Test func trackerFollowsEdits() {
    var (text, tracker) = LineIdTracker.load("# Trip\n- [ ] Book hotel ^t12\n- [x] Pack ^t3\nNotes")
    #expect(text == "# Trip\n- [ ] Book hotel\n- [x] Pack\nNotes")
    func edit(_ range: NSRange, _ replacement: String) {
      text = (text as NSString).replacingCharacters(in: range, with: replacement)
      tracker.edit(location: range.location, oldLength: range.length, newLength: (replacement as NSString).length)
    }
    // Rename a task, check it, and type a new line above another one, at the very start of its line.
    edit((text as NSString).range(of: "Book hotel"), "Book the Shinjuku hotel")
    edit(NSRange(location: (text as NSString).range(of: "[ ] Book").location + 1, length: 1), "x")
    edit(NSRange(location: (text as NSString).range(of: "- [x] Pack").location, length: 0), "- [ ] Buy adapter\n")
    #expect(tracker.serialize(text) == "# Trip\n- [x] Book the Shinjuku hotel ^t12\n- [ ] Buy adapter\n- [x] Pack ^t3\nNotes")
    // Delete a whole line: its id goes with it.
    let pack = (text as NSString).range(of: "- [x] Pack\n")
    edit(pack, "")
    #expect(tracker.serialize(text) == "# Trip\n- [x] Book the Shinjuku hotel ^t12\n- [ ] Buy adapter\nNotes")
  }
}

@Suite struct TextMergeTests {
  @Test func differentLinesCombine() {
    let base = "Intro\n- [ ] Milk ^t1\n- [ ] Eggs ^t2"
    let merged = TextMerge.merge(base: base, mine: "Intro, longer\n- [ ] Milk ^t1\n- [ ] Eggs ^t2", theirs: "Intro\n- [ ] Milk ^t1\n- [x] Eggs ^t2")
    #expect(merged.text == "Intro, longer\n- [ ] Milk ^t1\n- [x] Eggs ^t2")
    #expect(merged.conflicts == 0)
    #expect(TextMerge.merge(base: "a\nb\nc", mine: "top\na\nb\nc", theirs: "a\nb\nc\nbottom").text == "top\na\nb\nc\nbottom")
  }

  @Test func sameLinesKeepMine() {
    let merged = TextMerge.merge(base: "a\nb\nc", mine: "a\nmine\nc", theirs: "a\ntheirs\nc")
    #expect(merged.text == "a\nmine\nc")
    #expect(merged.conflicts == 1)
  }

  @Test func theirNewTaskLinesSurviveAConflict() {
    let recurring = TextMerge.merge(base: "Intro\n- [x] Water ^t7\nnotes", mine: "Intro\n- [x] Water ^t7\nnotes, longer", theirs: "Intro\n- [x] Water ^t7\n- [ ] Water ^t8\nnotes")
    #expect(recurring.text == "Intro\n- [x] Water ^t7\n- [ ] Water ^t8\nnotes, longer")
    #expect(TextMerge.merge(base: "a", mine: "a\n- [ ] Paint", theirs: "a\n- [ ] Electrician ^t80").text == "a\n- [ ] Electrician ^t80\n- [ ] Paint")
    #expect(TextMerge.merge(base: "a", mine: "a\n- [ ] Paint", theirs: "a\n- 🔗 [Docs](https://example.test) ^l5").text == "a\n- 🔗 [Docs](https://example.test) ^l5\n- [ ] Paint")
    #expect(TextMerge.merge(base: "a\ncmd\nb", mine: "a\n```\ncmd\n```\nb", theirs: "a\n- [ ] Fix ^t5\ncmd\nb").text == "a\n- [ ] Fix ^t5\n```\ncmd\n```\nb")
    #expect(TextMerge.merge(base: "- [ ] Bu", mine: "- [ ] Buy bread", theirs: "- [ ] Bu ^t9").text == "- [ ] Buy bread")
    #expect(TextMerge.merge(base: "- [ ] Buy ", mine: "- [ ] Buy bread", theirs: "- [ ] Buy ^t9").text == "- [ ] Buy bread")
    #expect(TextMerge.merge(base: "- [ ] Call @ana", mine: "- [ ] Call the plumber @ana", theirs: "- [ ] Call ^t9").text == "- [ ] Call the plumber @ana")
    #expect(TextMerge.merge(base: "a\n- [ ] Milk ^t1\nb", mine: "a\nb, edited", theirs: "a\n- [x] Milk ^t1\nb").text == "a\nb, edited")
  }
}

@Suite struct MarkdownStyleTests {
  func kinds(_ text: String) -> [(MarkdownStyle.Kind, String)] {
    MarkdownStyle.spans(text).map { ($0.kind, (text as NSString).substring(with: $0.range)) }
  }

  @Test func stylesBlocksAndInlineMarks() {
    let spans = kinds("## Plan\n- [x] **Pack** `bag`\n> quote [site](https://a.b)")
    #expect(spans.contains { $0 == (.heading(2), "## Plan") })
    #expect(spans.contains { $0 == (.syntax, "## ") })
    #expect(spans.contains { $0 == (.checkbox(checked: true), "[x]") })
    #expect(spans.contains { $0 == (.doneTask, "**Pack** `bag`") })
    #expect(spans.contains { $0 == (.bold, "**Pack**") })
    #expect(spans.contains { $0 == (.code, "`bag`") })
    #expect(spans.contains { $0 == (.quote, "> quote [site](https://a.b)") })
    #expect(spans.contains { $0 == (.link, "site") })
    #expect(spans.contains { $0 == (.syntax, "](https://a.b)") })
  }

  @Test func togglesCheckboxes() throws {
    let text = "Intro\n- [ ] Milk"
    let box = try #require(MarkdownStyle.checkbox(at: (text as NSString).range(of: "[ ]").location + 1, in: text))
    let toggle = try #require(MarkdownStyle.toggled(box, in: text))
    #expect((text as NSString).replacingCharacters(in: toggle.range, with: toggle.replacement) == "Intro\n- [x] Milk")
    #expect(MarkdownStyle.checkbox(at: 2, in: text) == nil)
  }
}

@Suite struct NoteModelTests {
  @Test func decodesNotesAndTaskNoteIds() throws {
    let json = #"{"id":5,"projectId":null,"ownerId":1,"parentId":null,"title":"Diary","icon":null,"revision":3,"position":1,"excerpt":"Hi","createdBy":1,"updatedBy":1,"updatedVia":"Claude","createdAt":1,"updatedAt":2,"body":"Hi"}"#
    let note = try JSONDecoder().decode(Note.self, from: Data(json.utf8))
    #expect(note.meta.title == "Diary")
    #expect(note.meta.projectId == nil)
    #expect(note.meta.updatedVia == "Claude")
    #expect(note.body == "Hi")
    let event = try ServerEvent.decode(name: "note-removed", data: Data(#"{"noteId":5,"projectId":null}"#.utf8))
    guard case .noteRemoved(5)? = event else { Issue.record("expected noteRemoved"); return }
  }
}

/// Runs against a real server: `A1_TEST_SERVER=http://localhost:3917 swift test`.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] != nil))
@MainActor struct LiveNoteTests {
  let base = URL(string: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] ?? "http://localhost:3000")!

  @Test func editingANoteSavesMergesAndCreatesTasks() async throws {
    let store = AppStore(api: APIClient(baseURL: base, configuration: .ephemeral))
    try await store.signup(username: "ion_\(UUID().uuidString.prefix(8).lowercased())", password: "correct horse")
    let inbox = try #require(store.inboxProjectId)
    let created = await store.createNote(in: inbox, title: "Plan")
    let note = try #require(created)

    var text = note.body
    var statuses: [NoteSync.Status] = []
    var conflicts = 0
    let sync = NoteSync(api: store.api, note: note, io: .init(
      read: { text },
      load: { text = $0 },
      saved: { _ in },
      status: { statuses.append($0) },
      conflict: { conflicts += 1 }
    ))
    text = "Intro\n- [ ] Buy milk"
    sync.edited()
    await sync.flush()
    // The server added the new task's id to its line.
    #expect(text.hasPrefix("Intro\n- [ ] Buy milk ^t"))
    #expect(statuses.last == .saved)

    // Someone else appends while this device edits the intro: both survive.
    let other = try await store.api.note(id: note.id)
    _ = try await store.api.saveNoteBody(id: note.id, body: other.body + "\n- [ ] From the web", baseRevision: other.meta.revision)
    text = text.replacingOccurrences(of: "Intro", with: "Intro, edited")
    sync.edited()
    await sync.flush()
    let final = try await store.api.note(id: note.id)
    #expect(final.body.contains("Intro, edited"))
    #expect(final.body.contains("From the web"))
    #expect(conflicts == 0)
    sync.close()
  }
}
