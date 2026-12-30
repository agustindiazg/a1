import Foundation
import Testing
@testable import A1Kit

@Suite struct SSEParserTests {
  func parse(_ text: String) -> [(String, String)] {
    var p = SSEParser()
    return text.utf8.compactMap { p.feed($0) }.map { ($0.name, $0.data) }
  }

  @Test func parsesEventsPingsAndLineEndings() {
    let out = parse("retry: 2000\n\n: ping\n\nid: 3\nevent: task\ndata: {\"a\":1}\n\nevent: x\r\ndata: one\r\ndata: two\r\n\r\n")
    #expect(out.count == 2)
    #expect(out[0] == ("task", "{\"a\":1}"))
    #expect(out[1] == ("x", "one\ntwo"))
  }
}

@Suite struct ModelTests {
  @Test func taskReorderPositionLandsBetweenNeighbors() {
    func task(_ id: TaskID, _ position: Double) -> TaskItem {
      TaskItem(id: id, projectId: 1, title: "t\(id)", done: false, position: position, createdAt: 0, updatedAt: 0)
    }
    // As shown: highest position first.
    let shown = [task(1, 3000), task(2, 2000), task(3, 1000)]
    #expect(AppStore.position(inserting: 3, at: 0, into: shown) == 4024)
    #expect(AppStore.position(inserting: 1, at: 2, into: shown) == -24)
    #expect(AppStore.position(inserting: 1, at: 1, into: shown) == 1500)
    #expect(AppStore.position(inserting: 3, at: 1, into: shown) == 2500)
    #expect(AppStore.position(inserting: 9, at: 0, into: shown) == nil)
    #expect(AppStore.position(inserting: 1, at: 0, into: [task(1, 5)]) == nil)
  }

  @Test func severalTasksMoveTogetherBetweenNeighbors() {
    func task(_ id: TaskID, _ position: Double) -> TaskItem {
      TaskItem(id: id, projectId: 1, title: "t\(id)", done: false, position: position, createdAt: 0, updatedAt: 0)
    }
    let shown = [task(1, 4000), task(2, 3000), task(3, 2000), task(4, 1000)]
    func moved(_ ids: Set<TaskID>, at index: Int) -> [String] {
      (AppStore.positions(moving: ids, at: index, into: shown) ?? []).map { "\($0.0)@\(Int($0.1))" }
    }
    // Between 2 and 3 (index 1 of [2, 3]), in the order shown.
    #expect(moved([4, 1], at: 1) == ["1@2666", "4@2333"])
    // To the top and to the bottom, 1024 apart from the list.
    #expect(moved([3, 4], at: 0) == ["3@6048", "4@5024"])
    #expect(moved([1, 2], at: 2) == ["1@-24", "2@-1048"])
    // One task: the same as a single move.
    #expect(AppStore.positions(moving: [3], at: 0, into: shown)?.first?.1 == AppStore.position(inserting: 3, at: 0, into: shown))
    #expect(AppStore.positions(moving: [9], at: 0, into: shown) == nil)
    #expect(AppStore.positions(moving: [1, 2, 3, 4], at: 0, into: shown) == nil)
  }

  @Test func taskPatchSendsExplicitNullToClear() throws {
    let json = String(decoding: try JSONEncoder().encode(TaskPatch(dueDate: .some(nil))), as: UTF8.self)
    #expect(json == #"{"dueDate":null}"#)
    let untouched = String(decoding: try JSONEncoder().encode(TaskPatch(done: true)), as: UTF8.self)
    #expect(untouched == #"{"done":true}"#)
  }

  @Test func decodesNumericKeyedRecords() throws {
    let json = #"{"user":{"id":1,"username":"a","displayName":null,"avatarVersion":null,"guest":false,"email":null,"defaultCompleted":"section","startView":"last"},"projects":[],"tasks":[],"prefs":{"7":{"muted":true}},"users":{"1":{"id":1,"username":"a","displayName":null,"avatarVersion":null}},"lastSeen":{"7":123},"onlineUserIds":[]}"#
    let s = try JSONDecoder().decode(Snapshot.self, from: Data(json.utf8))
    #expect(s.prefs[7]?.muted == true)
    #expect(s.users[1]?.username == "a")
    #expect(s.lastSeen[7] == 123)
  }

  @Test func snapshotResolvesInboxProject() throws {
    let me = Me(id: 1, username: "a", displayName: nil, avatarVersion: nil, guest: false, email: nil, defaultCompleted: .section, startView: .last)
    let shared = TaskProject(id: 1, name: "Shared", icon: nil, color: nil, invitePolicy: .members, ownerId: 2, position: 0, members: [])
    let archivedOwned = TaskProject(id: 2, name: "Old", icon: nil, color: nil, invitePolicy: .members, ownerId: 1, position: 1024, members: [])
    let activeOwned = TaskProject(id: 3, name: "My tasks", icon: nil, color: nil, invitePolicy: .members, ownerId: 1, position: 2048, members: [])
    let newerOwned = TaskProject(id: 4, name: "Work", icon: nil, color: nil, invitePolicy: .members, ownerId: 1, position: 3072, members: [])

    let s1 = Snapshot(
      user: me,
      projects: [shared, archivedOwned, newerOwned, activeOwned],
      tasks: [],
      prefs: [2: ProjectPrefs(archived: true)],
      users: [:],
      lastSeen: [:],
      onlineUserIds: []
    )
    #expect(s1.inboxProject?.id == 3)

    let s2 = Snapshot(user: me, projects: [shared], tasks: [], prefs: [:], users: [:], lastSeen: [:], onlineUserIds: [])
    #expect(s2.inboxProject?.id == 1)

    let s3 = Snapshot(user: me, projects: [], tasks: [], prefs: [:], users: [:], lastSeen: [:], onlineUserIds: [])
    #expect(s3.inboxProject == nil)
  }

  @Test func decodesApiTokenAllowedProjectsAndOAuthAppGrant() throws {
    let tokJson = #"{"id":4,"name":"Groceries Bot","prefix":"a1_abc12345","scopes":["read","tasks:write"],"allowedProjectIds":[1,5],"createdAt":1000,"lastUsedAt":null,"expiresAt":null}"#
    let tok = try JSONDecoder().decode(ApiToken.self, from: Data(tokJson.utf8))
    #expect(tok.allowedProjectIds == [1, 5])

    let legacyTokJson = #"{"id":5,"name":"Old","prefix":"a1_legacy12","scopes":["read"],"createdAt":1000,"lastUsedAt":null,"expiresAt":null}"#
    let legacyTok = try JSONDecoder().decode(ApiToken.self, from: Data(legacyTokJson.utf8))
    #expect(legacyTok.allowedProjectIds == nil)

    let appJson = #"{"familyId":"fam_123","clientId":"a1c_abc","clientName":"Claude","clientUri":"https://claude.ai","scopes":["read","tasks:write"],"allowedProjectIds":[2],"createdAt":1000,"lastUsedAt":2000,"expiresAt":999999}"#
    let app = try JSONDecoder().decode(OAuthAppGrant.self, from: Data(appJson.utf8))
    #expect(app.id == "fam_123")
    #expect(app.clientName == "Claude")
    #expect(app.allowedProjectIds == [2])
  }

  @Test @MainActor func allTasksReturnsEveryTaskUnfiltered() {
    let me = Me(id: 1, username: "a", displayName: nil, avatarVersion: nil, guest: false, email: nil, defaultCompleted: .section, startView: .last)
    let projectA = TaskProject(id: 1, name: "Personal", icon: nil, color: nil, invitePolicy: .members, ownerId: 1, position: 0, members: [])
    let projectB = TaskProject(id: 2, name: "Archived", icon: nil, color: nil, invitePolicy: .members, ownerId: 1, position: 1024, members: [])
    let t1 = TaskItem(id: 10, projectId: 1, title: "Old undated", done: false, position: 100, createdAt: 100, updatedAt: 100)
    let t2 = TaskItem(id: 11, projectId: 2, title: "Archived open", done: false, position: 200, dueDate: "2026-12-01", assignedTo: 99, createdAt: 300, updatedAt: 300)
    let t3 = TaskItem(id: 12, projectId: 1, title: "Done earlier", done: true, position: 300, createdAt: 200, updatedAt: 400)
    let t4 = TaskItem(id: 13, projectId: 2, title: "Done later", done: true, position: 400, createdAt: 250, updatedAt: 500)

    let store = AppStore(api: APIClient(baseURL: URL(string: "http://localhost:3000")!, configuration: .ephemeral))
    store.apply(Snapshot(
      user: me,
      projects: [projectA, projectB],
      tasks: [t1, t2, t3, t4],
      prefs: [2: ProjectPrefs(archived: true)],
      users: [:],
      lastSeen: [:],
      onlineUserIds: []
    ))

    #expect(store.allOpenTasks.map(\.id) == [11, 10])
    #expect(store.allCompletedTasks.map(\.id) == [13, 12])
  }
}

/// Runs against a real server: `A1_TEST_SERVER=http://localhost:3000 swift test`.
/// Two "devices" (separate cookie jars) sign in as the same user; writes on one show up live on the other.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] != nil))
@MainActor struct LiveSyncTests {
  let base = URL(string: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] ?? "http://localhost:3000")!

  func device() -> AppStore { AppStore(api: APIClient(baseURL: base, configuration: .ephemeral)) }

  func eventually(_ what: String, timeout: Duration = .seconds(5), _ check: () -> Bool) async throws {
    let deadline = ContinuousClock.now + timeout
    while !check() {
      if ContinuousClock.now > deadline { Issue.record("Timed out waiting for: \(what)"); return }
      try await Task.sleep(for: .milliseconds(50))
    }
  }

  @Test func guestStartsWithoutProjects() async throws {
    let phone = device()
    try await phone.continueAsGuest()
    #expect(phone.phase == .ready)
    #expect(phone.me?.guest == true)
    #expect(phone.projects.isEmpty)
    #expect(phone.inboxProjectId == nil)
    await phone.logout()
    #expect(phone.phase == .signedOut)
  }

  @Test func badPasswordIsRejected() async throws {
    let phone = device()
    await #expect(throws: APIError.self) { try await phone.login(username: "nobody_\(UUID().uuidString.prefix(6))", password: "wrong-password") }
    await phone.start()
    #expect(phone.phase == .signedOut)
  }

  @Test func writesShowUpLiveOnAnotherDevice() async throws {
    let username = "ios_\(UUID().uuidString.prefix(8).lowercased())"
    let phone = device(), laptop = device()
    try await phone.signup(username: username, password: "correct horse")
    try await laptop.login(username: username, password: "correct horse")
    try await eventually("both live") { phone.connection == .live && laptop.connection == .live }
    let inbox = try #require(phone.inboxProjectId)

    // Add on the phone → appears on the laptop with the real id.
    phone.addTask(title: "Buy milk", to: inbox, dueDate: DueDates.today())
    try await eventually("task reaches laptop") { laptop.openTasks(in: inbox).contains { $0.title == "Buy milk" } }
    try await eventually("phone has one confirmed copy") {
      phone.openTasks(in: inbox).filter { $0.title == "Buy milk" }.map(\.id) == laptop.openTasks(in: inbox).filter { $0.title == "Buy milk" }.map(\.id)
    }
    let id = try #require(laptop.openTasks(in: inbox).first { $0.title == "Buy milk" }?.id)
    #expect(id > 0)
    #expect(laptop.todayTasks.contains { $0.id == id })

    // Complete on the laptop → done on the phone.
    laptop.toggle(id)
    try await eventually("done reaches phone") { phone.tasks[id]?.done == true }
    #expect(phone.completedTasks(in: inbox).first?.id == id)

    // Clear the due date (explicit null) and rename.
    phone.setDueDate(id, nil)
    phone.rename(id, to: "Buy oat milk")
    try await eventually("edits reach laptop") { laptop.tasks[id]?.dueDate == nil && laptop.tasks[id]?.title == "Buy oat milk" }

    // Delete, then undo.
    let undo = try #require(phone.delete(id))
    try await eventually("delete reaches laptop") { laptop.tasks[id] == nil }
    undo()
    try await eventually("restore reaches laptop") { laptop.tasks[id] != nil }

    // A new project shows up on the other device.
    let project = try #require(await phone.createProject(name: "Groceries"))
    try await eventually("project reaches laptop") { laptop.projects[project.id]?.name == "Groceries" }

    // Signing out on one device doesn't affect the other.
    await phone.logout()
    #expect(laptop.phase == .ready)
    await laptop.logout()
  }

  @Test func projectOrderSyncsToOtherDevices() async throws {
    let username = "order_\(UUID().uuidString.prefix(8).lowercased())"
    let phone = device(), laptop = device()
    try await phone.signup(username: username, password: "correct horse")
    try await laptop.login(username: username, password: "correct horse")
    try await eventually("both live") { phone.connection == .live && laptop.connection == .live }
    for name in ["Súper", "Verdulería", "Farmacia"] { _ = try #require(await phone.createProject(name: name)) }
    try await eventually("projects reach laptop") { laptop.orderedProjects.count == phone.orderedProjects.count }

    let names = phone.orderedProjects.map(\.name)
    // Drag the last one to the top, like List.onMove.
    phone.moveProjects(from: [names.count - 1], to: 0)
    let expected = [names.last!] + names.dropLast()
    #expect(phone.orderedProjects.map(\.name) == expected)
    try await eventually("order reaches laptop") { laptop.orderedProjects.map(\.name) == expected }

    await phone.logout()
    await laptop.logout()
  }

  @Test func taskOrderSyncsToOtherDevices() async throws {
    let username = "taskorder_\(UUID().uuidString.prefix(8).lowercased())"
    let phone = device(), laptop = device()
    try await phone.signup(username: username, password: "correct horse")
    try await laptop.login(username: username, password: "correct horse")
    try await eventually("both live") { phone.connection == .live && laptop.connection == .live }
    let inbox = try #require(phone.inboxProjectId)
    for title in ["Uno", "Dos", "Tres"] {
      phone.addTask(title: title, to: inbox)
      try await eventually("\(title) saved") { phone.openTasks(in: inbox).contains { $0.title == title && $0.id > 0 } }
    }
    try await eventually("tasks reach laptop") { laptop.openTasks(in: inbox).count == phone.openTasks(in: inbox).count }

    let shown = phone.openTasks(in: inbox)
    // Drag the last one to the top, like List.onMove.
    phone.moveTasks(shown, from: [shown.count - 1], to: 0)
    let expected = [shown.last!.title] + shown.dropLast().map(\.title)
    #expect(phone.openTasks(in: inbox).map(\.title) == expected)
    try await eventually("order reaches laptop") { laptop.openTasks(in: inbox).map(\.title) == expected }

    // And the first one down one place.
    let now = phone.openTasks(in: inbox)
    phone.moveTasks(now, from: [0], to: 2)
    let swapped = [now[1].title, now[0].title] + now.dropFirst(2).map(\.title)
    #expect(phone.openTasks(in: inbox).map(\.title) == swapped)
    try await eventually("second move reaches laptop") { laptop.openTasks(in: inbox).map(\.title) == swapped }

    await phone.logout()
    await laptop.logout()
  }

  @Test func quickAddCreatesTaskInInboxAndRequiresAuth() async throws {
    let unauthenticated = APIClient(baseURL: base, configuration: .ephemeral)
    await #expect(throws: APIError.unauthorized) {
      try await unauthenticated.quickAddTask(title: "Should fail")
    }

    let api = APIClient(baseURL: base, configuration: .ephemeral)
    try await api.guest()

    // A new guest has no project to add to.
    await #expect(throws: QuickAddError.noProjectAvailable) {
      try await api.quickAddTask(title: "Sin proyecto")
    }
    _ = try await api.createProject(name: "My tasks")

    await #expect(throws: QuickAddError.emptyTitle) {
      try await api.quickAddTask(title: "   \n ")
    }

    let result = try await api.quickAddTask(
      title: "  Comprar café  ",
      dueDate: DueDates.today()
    )
    #expect(result.task.title == "Comprar café")
    #expect(result.task.projectId == result.project.id)
    #expect(result.task.dueDate == DueDates.today())

    try await api.logout()
  }
}
