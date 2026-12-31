import Foundation
import Testing
@testable import A1Kit

@Suite struct TagsTests {
  @Test func cleansAndComparesIgnoringCase() {
    #expect(Tags.clean("  Casa \n  y   jardín ") == "Casa y jardín")
    #expect(Tags.key("URGENTE") == Tags.key(" urgente "))
    #expect(Tags.unique(["Casa", "casa", "Trabajo", "CASA "]) == ["Casa", "Trabajo"])
  }

  @Test func matchesByKeyAndPassesWithoutFilter() {
    #expect(Tags.matches(["Casa"], "casa"))
    #expect(!Tags.matches(["Casa"], "trabajo"))
    #expect(!Tags.matches(nil, "casa"))
    #expect(Tags.matches(nil, nil))
  }

  @Test func decodesTagsOnItemsAndDefaultsToEmpty() throws {
    let task = #"{"id":1,"projectId":2,"title":"x","done":false,"position":1,"priority":0,"createdAt":1,"updatedAt":1,"tags":["Casa"]}"#
    #expect(try JSONDecoder().decode(TaskItem.self, from: Data(task.utf8)).tags == ["Casa"])
    let bare = #"{"id":1,"projectId":2,"title":"x","done":false,"position":1,"priority":0,"createdAt":1,"updatedAt":1}"#
    #expect(try JSONDecoder().decode(TaskItem.self, from: Data(bare.utf8)).tags == [])
    let project = #"{"id":2,"name":"P","icon":null,"color":null,"invitePolicy":"members","ownerId":1,"position":0,"members":[],"tagColors":{"hogar":"blue"}}"#
    #expect(try JSONDecoder().decode(TaskProject.self, from: Data(project.utf8)).tagColors == ["hogar": "blue"])
  }
}

@Suite struct LinksTests {
  @Test func decodesLinksAndTheirEvent() throws {
    let json = #"[{"id":4,"projectId":null,"ownerId":1,"url":"https://example.com/a/b","title":"example.com","createdAt":5,"tags":["Leer"]}]"#
    let links = try JSONDecoder().decode([SavedLink].self, from: Data(json.utf8))
    #expect(links.first?.tags == ["Leer"])
    #expect(links.first?.subtitle == "/a/b")
    guard case .linksChanged = try ServerEvent.decode(name: "links-changed", data: Data("{}".utf8)) else {
      Issue.record("links-changed should decode")
      return
    }
  }

  @Test func aLinksPictureFollowsItsPreview() throws {
    let json = #"[{"id":4,"projectId":3,"ownerId":null,"url":"https://example.com/","title":"Docs","createdAt":5,"preview":{"id":9,"width":1200,"height":600}},{"id":5,"projectId":3,"ownerId":null,"url":"https://example.org/","title":"None","createdAt":5}]"#
    let links = try JSONDecoder().decode([SavedLink].self, from: Data(json.utf8))
    let picture = try #require(links[0].picture)
    #expect(picture.path == "/api/links/4/preview?v=9")
    #expect(picture.aspectRatio == 2)
    #expect(links[1].picture == nil)
    var changed = links[0]
    changed.preview?.id = 10
    #expect(changed.picture?.fileName != picture.fileName)
  }

  @Test func titledLinkShowsItsHost() throws {
    let json = #"{"id":4,"projectId":3,"ownerId":null,"url":"https://example.com/","title":"Docs","createdAt":5}"#
    let link = try JSONDecoder().decode(SavedLink.self, from: Data(json.utf8))
    #expect(link.subtitle == "example.com")
    #expect(link.tags == nil)
  }
}

/// Tags and links against a real server, two "devices" like `LiveSyncTests`:
/// `A1_TEST_SERVER=http://localhost:3917 swift test`.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] != nil))
@MainActor struct LiveTagsLinksTests {
  let base = URL(string: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] ?? "http://localhost:3000")!

  func device() -> AppStore { AppStore(api: APIClient(baseURL: base, configuration: .ephemeral)) }

  func eventually(_ what: String, timeout: Duration = .seconds(5), _ check: () -> Bool) async throws {
    let deadline = ContinuousClock.now + timeout
    while !check() {
      if ContinuousClock.now > deadline { Issue.record("Timed out waiting for: \(what)"); return }
      try await Task.sleep(for: .milliseconds(50))
    }
  }

  @Test func tagsAndLinksSyncAcrossDevices() async throws {
    let username = "tags_\(UUID().uuidString.prefix(8).lowercased())"
    let phone = device(), laptop = device()
    try await phone.signup(username: username, password: "correct horse")
    try await laptop.login(username: username, password: "correct horse")
    try await eventually("both live") { phone.connection == .live && laptop.connection == .live }
    try await eventually("links loaded") { phone.links != nil && laptop.links != nil }
    let inbox = try #require(phone.inboxProjectId)

    // A task created with a tag, then tagged and untagged one at a time.
    phone.addTask(title: "Comprar pintura", to: inbox, tags: ["Casa"])
    try await eventually("tagged task reaches laptop") { laptop.openTasks(in: inbox).contains { $0.title == "Comprar pintura" && $0.tags == ["Casa"] } }
    let taskId = try #require(laptop.openTasks(in: inbox).first { $0.title == "Comprar pintura" }?.id)
    laptop.setTag(.task(taskId), "Urgente", add: true)
    laptop.setTag(.task(taskId), "casa", add: false)
    try await eventually("tag edits reach phone") { phone.tasks[taskId]?.tags == ["Urgente"] }

    // The tags offered in a project are its items' tags.
    let offered = await laptop.tagSuggestions(projectId: inbox)
    #expect(Set(offered) == ["Urgente"])

    // A note created with tags (applied right after it's created).
    let note = try #require(await phone.createNote(in: inbox, title: "Ideas", tags: ["Leer", "leer ", "Casa"]))
    #expect(note.meta.tags == ["Leer", "Casa"])
    try await eventually("note tags reach laptop") { laptop.notes[note.id]?.tags == ["Leer", "Casa"] }

    // A private link, tagged, moved into a project, then deleted.
    let link = try await phone.createLink(url: "https://example.com/docs", title: nil, projectId: nil, tags: ["Leer"])
    #expect(link.title == "example.com")
    try await eventually("link reaches laptop") { laptop.link(link.id)?.tags == ["Leer"] }
    laptop.setTag(.link(link.id), "Después", add: true)
    try await eventually("link tag reaches phone") { phone.link(link.id)?.tags == ["Leer", "Después"] }
    phone.moveLink(link.id, to: inbox)
    try await eventually("move reaches laptop") { laptop.links(in: inbox).contains { $0.id == link.id } }
    let undo = laptop.deleteLink(link.id)
    try await eventually("delete reaches phone") { phone.link(link.id) == nil }
    undo()
    try await eventually("undo brings it back") { laptop.link(link.id) != nil && phone.link(link.id)?.tags == ["Leer", "Después"] }
    laptop.deleteLink(link.id)
    try await eventually("second delete reaches phone") { phone.link(link.id) == nil }

    await #expect(throws: APIError.self) { try await phone.createLink(url: "ftp://nope", title: nil, projectId: nil) }
    await phone.logout()
    await laptop.logout()
  }

  @Test func aProjectYouJoinIsntUpToDateUntilItsLinksArrive() async throws {
    let owner = device(), pal = device()
    try await owner.signup(username: "owner_\(UUID().uuidString.prefix(8).lowercased())", password: "correct horse")
    try await pal.signup(username: "pal_\(UUID().uuidString.prefix(8).lowercased())", password: "correct horse")
    try await eventually("both up to date") { owner.isUpToDate && pal.isUpToDate }
    let project = try #require(owner.inboxProjectId)
    _ = try await owner.createLink(url: "https://example.com/sink", title: nil, projectId: project)

    let palId = try #require(pal.me?.id)
    #expect(await owner.addMember(palId, to: project))
    let deadline = ContinuousClock.now + .seconds(5)
    while pal.projects[project] == nil, ContinuousClock.now < deadline { await Task.yield() }
    #expect(pal.projects[project] != nil)
    #expect(!pal.isUpToDate) // its links are on their way
    try await eventually("up to date again") { pal.isUpToDate }
    #expect(pal.links(in: project).count == 1)
    await owner.logout()
    await pal.logout()
  }
}

@Suite struct SharedTagsTests {
  @Test func splitsTagsInAllFromTagsInSome() {
    let shared = Tags.shared([["Casa", "Urgente"], ["casa"], ["Leer", "CASA"]])
    #expect(shared.all == ["Casa"])
    #expect(shared.some == ["Urgente", "Leer"])
  }

  @Test func untaggedItemLeavesNothingInAll() {
    let shared = Tags.shared([["Casa"], []])
    #expect(shared.all.isEmpty)
    #expect(shared.some == ["Casa"])
    #expect(Tags.shared([]).all.isEmpty)
  }
}

@Suite struct TagColorTests {
  /// Same values as test/tags.test.ts: the web and the apps must agree on a tag's default color.
  @Test func defaultColorsMatchTheWeb() {
    let expected: [String: ProjectColor] = ["viaje": .orange, "al llegar": .yellow, "súper": .pink, "urgente": .pink, "2027": .gray]
    for (key, color) in expected { #expect(Tags.defaultColor(key: key) == color, "\(key)") }
    #expect(Tags.color("  VIAJE ", in: nil) == .orange)
    #expect(Tags.color("Viaje", in: ["viaje": "blue"]) == .blue)
    #expect(Tags.color("Viaje", in: ["viaje": "teal"]) == .orange)
  }

  @Test func decodesProjectAndMeTagColors() throws {
    let project = try JSONDecoder().decode(TaskProject.self, from: Data("""
    {"id":1,"name":"Viaje","icon":null,"color":null,"invitePolicy":"members","ownerId":1,"position":1,"members":[],"tags":["Viaje"],"tagColors":{"viaje":"green"}}
    """.utf8))
    #expect(project.tagColors == ["viaje": "green"])
    let legacy = try JSONDecoder().decode(TaskProject.self, from: Data("""
    {"id":1,"name":"Viaje","icon":null,"color":null,"invitePolicy":"members","ownerId":1,"position":1,"members":[]}
    """.utf8))
    #expect(legacy.tagColors.isEmpty)
  }
}

/// Same cases as test/web-note-links.test.ts: the web and the apps list the same links for a note.
@Suite struct NoteLinksTests {
  @Test func textYieldsEachAddressOnceWithoutLinkLinesCodeOrImages() {
    let body = [
      "See https://a.dev/x. And (https://b.dev/wiki/Foo_(bar)) too.",
      #"Read [the spec](https://c.dev/spec "Spec") and <https://d.dev>"#,
      "- 🔗 [Saved](https://e.dev) ^l4",
      "`https://code.dev` and ![chart](https://img.dev/p.png)",
      "```",
      "https://fenced.dev",
      "```",
      "again https://a.dev/x, [named](https://a.dev/x) and http:// alone",
    ].joined(separator: "\n")
    #expect(NoteLines.parseTextURLs(body) == [
      TextURL(url: "https://a.dev/x", title: "named"),
      TextURL(url: "https://b.dev/wiki/Foo_(bar)", title: nil),
      TextURL(url: "https://c.dev/spec", title: "the spec"),
      TextURL(url: "https://d.dev/", title: nil),
    ])
  }

  @Test func addressesComeAsStoredInWrittenOrderWithParentheses() {
    let body = [
      "<https://z.dev/1> then [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) then https://a.dev/2",
      "HTTPS://Example.COM/Path and https://example.com/Path, https://github.com and https://es.wikipedia.org/wiki/España",
      "localhost https://a.dev:443/3",
    ].joined(separator: "\n")
    #expect(NoteLines.parseTextURLs(body).map(\.url) == [
      "https://z.dev/1",
      "https://en.wikipedia.org/wiki/Foo_(bar)",
      "https://a.dev/2",
      "https://example.com/Path",
      "https://github.com/",
      "https://es.wikipedia.org/wiki/Espa%C3%B1a",
      "https://a.dev/3",
    ])
  }

  @Test func aSavedLinkIsNotListedAgainForTheSameAddressWrittenDifferently() {
    let saved = [SavedLink(id: 1, projectId: nil, ownerId: 1, url: "https://github.com/", title: "github.com", noteId: nil, pinnedNoteId: 7, createdAt: 0)]
    let groups = NoteLinkGroups(noteId: 7, links: saved, body: "See https://GitHub.com and https://github.com")
    #expect(groups.inText.isEmpty)
    #expect(groups.count == 1)
  }

  @Test func panelListsTheNotesSavedLinksThenAddressesOnlyInItsText() {
    func link(_ id: Int, _ url: String, noteId: Int? = nil, pinnedNoteId: Int? = nil) -> SavedLink {
      SavedLink(id: id, projectId: nil, ownerId: 1, url: url, title: url, noteId: noteId, pinnedNoteId: pinnedNoteId, createdAt: 0)
    }
    let links = [
      link(1, "https://pinned.dev/", pinnedNoteId: 7),
      link(2, "https://line.dev/", noteId: 7),
      link(3, "https://other-note.dev/", pinnedNoteId: 8),
      link(4, "https://loose.dev/"),
    ]
    let groups = NoteLinkGroups(noteId: 7, links: links, body: "https://line.dev and https://pinned.dev, https://loose.dev, https://fresh.dev")
    #expect(groups.saved.map(\.id) == [1, 2])
    #expect(groups.inText.map(\.url) == ["https://loose.dev/", "https://fresh.dev/"])
    #expect(groups.count == 4)
  }

  /// The same cases as test/web-note-links.test.ts, where Node's URL gives the answers.
  @Test func addressesAreStoredTheWayTheURLStandardWritesThem() {
    let cases: [(String, String?)] = [
    ("https://example.com/?filter[a]=1", "https://example.com/?filter[a]=1"),
    ("https://example.com/mi%20año", "https://example.com/mi%20a%C3%B1o"),
    ("https://example.com/a?q=x|y", "https://example.com/a?q=x|y"),
    ("https://example.com/a/../b", "https://example.com/b"),
    ("https://example.com/a^b", "https://example.com/a^b"),
    ("https://example.com/a{b}`c", "https://example.com/a%7Bb%7D%60c"),
    ("https://example.com/a?q=it's<b>", "https://example.com/a?q=it%27s%3Cb%3E"),
    ("https://example.com/a#fr ag`x", "https://example.com/a#fr%20ag%60x"),
    ("HTTPS://Example.COM:443/./x/./y/..", "https://example.com/x/"),
    ("https://example.com:0443", "https://example.com/"),
    ("https://example.com/%7e/~x", "https://example.com/%7e/~x"),
    ("https://example.com/a/%2e%2E/b", "https://example.com/b"),
    ("https://example.com/x?", "https://example.com/x?"),
    ("https://example.com/x#", "https://example.com/x#"),
    ("http://a.dev:80/p", "http://a.dev/p"),
    ("https://[::1]:8080/x", "https://[::1]:8080/x"),
    ("https://a.dev/O'Reilly", "https://a.dev/O'Reilly"),
      (#"https://a.dev/a\b"#, "https://a.dev/a/b"),
      (#"https://a.dev\x"#, "https://a.dev/x"),
      ("https://user:pw@a.dev/", nil),
      ("ftp://a.dev/", nil),
    ]
    for (input, stored) in cases { #expect(NoteLines.canonicalURL(input) == stored, "\(input)") }
  }

  @Test func anApostropheStaysInABareAddressAndABadgesImageIsNotListed() {
    let body = "Read https://a.dev/O'Reilly' and [![build](https://img.dev/b.svg)](https://ci.dev/run)"
    #expect(NoteLines.parseTextURLs(body).map(\.url) == ["https://a.dev/O'Reilly", "https://ci.dev/run"])
  }

  @Test func quotesAndEmphasisInsideParenthesesStayOutAndLongRunsParseFast() {
    let body = "fetch('https://a.dev/x') and ('https://b.dev') and (**https://c.dev/x**)"
    #expect(NoteLines.parseTextURLs(body).map(\.url) == ["https://a.dev/x", "https://b.dev/", "https://c.dev/x"])
    let started = Date()
    #expect(NoteLines.parseTextURLs("https://d.dev/" + String(repeating: ")", count: 20_000)).map(\.url) == ["https://d.dev/"])
    #expect(NoteLines.parseTextURLs(String(repeating: "<https://a", count: 4_000)).map(\.url) == ["https://a/"])
    #expect(Date().timeIntervalSince(started) < 2)
  }

  /// Opening or sharing keeps the escapes a stored address has; Foundation alone would turn "%20" into "%2520".
  @Test func aStoredAddressOpensWithItsEscapesKept() {
    #expect(NoteLines.openableURL("https://a.dev/?filter[name]=John%20Doe")?.absoluteString == "https://a.dev/?filter%5Bname%5D=John%20Doe")
    #expect(NoteLines.openableURL("https://a.dev/a|b%20c#x y")?.absoluteString == "https://a.dev/a%7Cb%20c#x%20y")
    #expect(NoteLines.openableURL("https://[::1]:8080/x?q=1")?.absoluteString == "https://[::1]:8080/x?q=1")
    #expect(NoteLines.openableURL("https://example.com/mi%20a%C3%B1o")?.absoluteString == "https://example.com/mi%20a%C3%B1o")
    #expect(NoteLines.openableURL("https://a.dev/?q=50%&name=John%20Doe")?.absoluteString == "https://a.dev/?q=50%25&name=John%20Doe")
  }

  @Test func decodesPinnedNoteIdAndOlderServersWithoutIt() throws {
    let pinned = #"{"id":1,"projectId":null,"ownerId":1,"url":"https://a.dev","title":"a.dev","noteId":null,"pinnedNoteId":7,"createdAt":1}"#
    #expect(try JSONDecoder().decode(SavedLink.self, from: Data(pinned.utf8)).pinnedNoteId == 7)
    let older = #"{"id":1,"projectId":null,"ownerId":1,"url":"https://a.dev","title":"a.dev","noteId":null,"createdAt":1}"#
    #expect(try JSONDecoder().decode(SavedLink.self, from: Data(older.utf8)).pinnedNoteId == nil)
  }
}
