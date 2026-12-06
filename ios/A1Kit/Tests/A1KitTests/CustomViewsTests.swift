import Foundation
import Testing
@testable import A1Kit

@Suite struct CustomViewsTests {
  @Test func decodesViewsInSnapshotsAndEvents() throws {
    let json = #"{"views":[{"id":3,"name":"Compras","icon":"🛒","cover":"ocean","projectIds":[1,2],"position":1,"createdAt":5},"#
      + #"{"id":4,"name":"Nueva","icon":null,"cover":"neon","projectIds":[1],"position":2,"createdAt":6}]}"#
    guard case let .views(views) = try ServerEvent.decode(name: "views", data: Data(json.utf8)) else {
      Issue.record("views should decode")
      return
    }
    #expect(views.first?.projectIds == [1, 2])
    #expect(views.first?.icon == "🛒")
    #expect(views.map(\.cover) == [.ocean, nil])
  }

  @Test func updateSendsOnlyWhatChanged() throws {
    let rename = try JSONSerialization.jsonObject(with: JSONEncoder().encode(CustomViewUpdate(name: "Mercado"))) as? [String: Any]
    #expect(rename?.keys.sorted() == ["name"])
    let clear = String(decoding: try JSONEncoder().encode(CustomViewUpdate(icon: .some(nil))), as: UTF8.self)
    #expect(clear == #"{"icon":null}"#)
    let noCover = String(decoding: try JSONEncoder().encode(CustomViewUpdate(cover: .some(nil))), as: UTF8.self)
    #expect(noCover == #"{"cover":null}"#)
  }
}

/// Views against a real server, two "devices" like `LiveSyncTests`:
/// `A1_TEST_SERVER=http://localhost:3917 swift test`.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] != nil))
@MainActor struct LiveCustomViewsTests {
  let base = URL(string: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] ?? "http://localhost:3000")!

  func device() -> AppStore { AppStore(api: APIClient(baseURL: base, configuration: .ephemeral)) }

  func eventually(_ what: String, timeout: Duration = .seconds(5), _ check: () -> Bool) async throws {
    let deadline = ContinuousClock.now + timeout
    while !check() {
      if ContinuousClock.now > deadline { Issue.record("Timed out waiting for: \(what)"); return }
      try await Task.sleep(for: .milliseconds(50))
    }
  }

  @Test func viewsJoinProjectsAndSyncAcrossDevices() async throws {
    let username = "views_\(UUID().uuidString.prefix(8).lowercased())"
    let phone = device(), laptop = device()
    try await phone.signup(username: username, password: "correct horse")
    try await laptop.login(username: username, password: "correct horse")
    try await eventually("both live") { phone.connection == .live && laptop.connection == .live }

    let superProject = try #require(await phone.createProject(name: "Súper"))
    let verduleria = try #require(await phone.createProject(name: "Verdulería"))
    phone.addTask(title: "Muesli", to: superProject.id)
    phone.addTask(title: "Tomate", to: verduleria.id)

    let view = try await phone.createCustomView(name: "Compras", icon: "🛒", projectIds: [superProject.id, verduleria.id])
    try await eventually("view reaches laptop") { laptop.customView(view.id)?.name == "Compras" }
    try await eventually("tasks joined") { Set(laptop.openTasks(in: laptop.customView(view.id)!).map(\.title)) == ["Muesli", "Tomate"] }

    try await laptop.updateCustomView(view.id, CustomViewUpdate(name: "Mercado", icon: .some(nil), projectIds: [verduleria.id]))
    try await eventually("edit reaches phone") {
      phone.customView(view.id).map { ($0.name, $0.icon, $0.projectIds) == ("Mercado", nil, [verduleria.id]) } ?? false
    }
    #expect(phone.openTasks(in: phone.customView(view.id)!).map(\.title) == ["Tomate"])

    phone.setCover(.forest, ofView: view.id)
    try await eventually("cover reaches laptop") { laptop.customView(view.id)?.cover == .forest }

    await #expect(throws: APIError.self) { try await phone.createCustomView(name: "Vacía", icon: nil, projectIds: []) }

    phone.deleteCustomView(view.id)
    try await eventually("delete reaches laptop") { laptop.customView(view.id) == nil }
    await phone.logout()
    await laptop.logout()
  }
}
