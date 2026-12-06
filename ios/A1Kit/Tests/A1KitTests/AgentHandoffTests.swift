import Foundation
import Testing
@testable import A1Kit

@Suite struct AgentHandoffTests {
  private let casa = TaskProject(id: 12, name: "Casa", icon: "🏠", color: nil, invitePolicy: .members, ownerId: 1, position: 0, members: [])
  private let super_ = TaskProject(id: 3, name: "Súper", icon: nil, color: nil, invitePolicy: .members, ownerId: 1, position: 0, members: [])

  private func grant(_ name: String, projects: [ProjectID]? = nil) -> OAuthAppGrant {
    OAuthAppGrant(
      familyId: name, clientId: name, clientName: name, clientUri: nil, scopes: ["read"], allowedProjectIds: projects,
      createdAt: 0, lastUsedAt: nil, expiresAt: 0)
  }

  @Test func projectPromptNamesTheProjectAndHowToLoadIt() {
    let prompt = AgentPrompt.make(.project(casa), request: "  ", today: "2026-12-06")
    #expect(prompt.hasPrefix("Trabajemos con mi proyecto «🏠 Casa» de A1 (projectId 12)."))
    #expect(prompt.contains("get_tasks con projectId 12 y today 2026-12-06"))
    #expect(prompt.contains("list_notes con projectId 12"))
    #expect(prompt.hasSuffix("Y esperá mis instrucciones."))
  }

  @Test func viewPromptListsEveryProjectAndEndsWithTheRequest() {
    let view = CustomView(id: 4, name: "Compras", icon: "🛒", projectIds: [12, 3], position: 0, createdAt: 0)
    let prompt = AgentPrompt.make(.view(view, projects: [casa, super_]), request: "Armá la lista del finde", today: "2026-12-06")
    #expect(prompt.contains("vista «🛒 Compras»"))
    #expect(prompt.contains("- «🏠 Casa» (projectId 12)\n- «Súper» (projectId 3)"))
    #expect(prompt.hasSuffix("\n\nArmá la lista del finde"))
  }

  @Test func urlsEncodeThePromptWhole() throws {
    let prompt = "a+b & c=d ñ\nfin"
    let url = try #require(Agent.chatgpt.urls(prompt: prompt, desktop: false).first)
    #expect(url.absoluteString == "https://chatgpt.com/?q=a%2Bb%20%26%20c%3Dd%20%C3%B1%0Afin")
    let back = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value
    #expect(back == prompt)
  }

  @Test func claudeTriesTheMacAppFirstAndCodexIsMacOnly() {
    #expect(Agent.claude.urls(prompt: "x", desktop: true).map(\.absoluteString)
      == ["claude://claude.ai/new?q=x", "https://claude.ai/new?q=x"])
    #expect(Agent.claude.urls(prompt: "x", desktop: false).map(\.absoluteString) == ["https://claude.ai/new?q=x"])
    #expect(Agent.codex.urls(prompt: "x", desktop: true).map(\.absoluteString) == ["codex://threads/new?prompt=x"])
    #expect(Agent.available(desktop: false) == [.claude, .chatgpt])
  }

  @Test func accessFollowsTheAgentsGrants() {
    let grants = [grant("Claude"), grant("Codex", projects: [3])]
    #expect(Agent.claude.access(to: [12], grants: grants) == .connected)
    #expect(Agent.codex.access(to: [3], grants: grants) == .connected)
    #expect(Agent.codex.access(to: [3, 12], grants: grants) == .restricted)
    #expect(Agent.chatgpt.access(to: [12], grants: grants) == .notConnected)
    // A later grant without limits wins over an older restricted one.
    #expect(Agent.codex.access(to: [12], grants: grants + [grant("Codex")]) == .connected)
  }
}
