import Foundation
import Testing
@testable import A1Kit

struct SharedURLTests {
  @Test func findsTheWebLinkInSharedText() {
    #expect(SharedURL.find(in: "https://example.com/a?b=1")?.absoluteString == "https://example.com/a?b=1")
    #expect(SharedURL.find(in: "Mirá esto https://x.com/someone/status/1 está bueno")?.host() == "x.com")
    #expect(SharedURL.find(in: "  http://localhost:3000/x \n")?.host() == "localhost")
    #expect(SharedURL.find(in: "sin links acá") == nil)
    #expect(SharedURL.find(in: "mailto:hola@example.com") == nil)
    #expect(SharedURL.find(in: "file:///etc/passwd") == nil)
  }

  @Test func contextSendsItsCookiesAsAHeader() throws {
    let context = ShareContext(
      serverURL: URL(string: "https://a1.example")!,
      cookies: [
        .init(name: "sid", value: "abc", domain: "a1.example", path: "/", secure: true, expires: .now.addingTimeInterval(3600)),
        .init(name: "old", value: "x", domain: "a1.example", path: "/", secure: true, expires: .now.addingTimeInterval(-60)),
      ],
      projects: [.init(id: 1, name: "Súper", icon: "🛒")]
    )
    let decoded = try JSONDecoder().decode(ShareContext.self, from: JSONEncoder().encode(context))
    #expect(decoded == context)
    let headers = context.makeClient().session.configuration.httpAdditionalHeaders as? [String: String]
    #expect(headers?["Cookie"] == "sid=abc")
  }
}

/// Links the Share extension saved offline, sent by the app: `A1_TEST_SERVER=http://localhost:3917 swift test`.
@Suite(.enabled(if: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] != nil))
@MainActor struct LivePendingLinksTests {
  let base = URL(string: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] ?? "http://localhost:3000")!

  @Test func pendingLinksGoOutAndBadOnesDoNotBlockTheRest() async throws {
    let store = AppStore(api: APIClient(baseURL: base, configuration: .ephemeral))
    try await store.signup(username: "share_\(UUID().uuidString.prefix(8).lowercased())", password: "correct horse")
    let project = try #require(await store.createProject(name: "Lecturas"))
    let gone = try #require(await store.createProject(name: "Borrado"))
    await store.deleteProject(gone.id)

    let waiting = await store.sendPendingLinks([
      PendingLink(url: "https://example.com/uno", title: "Uno", projectId: project.id),
      PendingLink(url: "https://example.com/dos", title: nil, projectId: gone.id),
      PendingLink(url: "javascript:alert(1)", title: nil, projectId: nil),
      PendingLink(url: "https://example.com/tres", title: nil, projectId: nil),
    ])
    #expect(waiting.isEmpty)
    let links = try await store.api.links()
    #expect(Set(links.map(\.url)) == ["https://example.com/uno", "https://example.com/dos", "https://example.com/tres"])
    #expect(links.first { $0.url.hasSuffix("/uno") }?.projectId == project.id)
    // Its project was deleted: saved privately instead of lost.
    #expect(links.first { $0.url.hasSuffix("/dos") }?.projectId == nil)
    await store.logout()
  }
}
