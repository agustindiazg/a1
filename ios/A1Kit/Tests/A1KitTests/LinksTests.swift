import Foundation
import Testing
@testable import A1Kit

@Suite struct LinksTests {
  @Test func decodesLinksAndTheirEvent() throws {
    let json = #"[{"id":4,"projectId":null,"ownerId":1,"url":"https://example.com/a/b","title":"example.com","createdAt":5}]"#
    let links = try JSONDecoder().decode([SavedLink].self, from: Data(json.utf8))
    #expect(links.first?.subtitle == "/a/b")
    guard case .linksChanged = try ServerEvent.decode(name: "links-changed", data: Data("{}".utf8)) else {
      Issue.record("links-changed should decode")
      return
    }
  }

  @Test func titledLinkShowsItsHost() throws {
    let json = #"{"id":4,"projectId":3,"ownerId":null,"url":"https://example.com/","title":"Docs","createdAt":5}"#
    let link = try JSONDecoder().decode(SavedLink.self, from: Data(json.utf8))
    #expect(link.subtitle == "example.com")
  }
}

/// Links against a real server, two "devices" like `LiveSyncTests`:
/// `A1_TEST_SERVER=http://localhost:3917 swift test`.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] != nil))
@MainActor struct LiveLinksTests {
  let base = URL(string: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] ?? "http://localhost:3000")!

  func device() -> AppStore { AppStore(api: APIClient(baseURL: base, configuration: .ephemeral)) }

  func eventually(_ what: String, timeout: Duration = .seconds(5), _ check: () -> Bool) async throws {
    let deadline = ContinuousClock.now + timeout
    while !check() {
      if ContinuousClock.now > deadline { Issue.record("Timed out waiting for: \(what)"); return }
      try await Task.sleep(for: .milliseconds(50))
    }
  }

  @Test func linksSyncAcrossDevices() async throws {
    let username = "links_\(UUID().uuidString.prefix(8).lowercased())"
    let phone = device(), laptop = device()
    try await phone.signup(username: username, password: "correct horse")
    try await laptop.login(username: username, password: "correct horse")
    try await eventually("both live") { phone.connection == .live && laptop.connection == .live }
    try await eventually("links loaded") { phone.links != nil && laptop.links != nil }
    let inbox = try #require(phone.inboxProjectId)

    // A private link, moved into a project, then deleted.
    let link = try await phone.createLink(url: "https://example.com/docs", title: nil, projectId: nil)
    #expect(link.title == "example.com")
    try await eventually("link reaches laptop") { laptop.link(link.id) != nil }
    phone.moveLink(link.id, to: inbox)
    try await eventually("move reaches laptop") { laptop.links(in: inbox).contains { $0.id == link.id } }
    laptop.deleteLink(link.id)
    try await eventually("delete reaches phone") { phone.link(link.id) == nil }

    await #expect(throws: APIError.self) { try await phone.createLink(url: "ftp://nope", title: nil, projectId: nil) }
    await phone.logout()
    await laptop.logout()
  }
}
