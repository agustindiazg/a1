#if os(iOS)
import A1Kit
import Foundation

/// The app's side of the Share extension (A1Share): leaves it the session and project list in the shared
/// keychain group, clears them on sign-out, and sends the links it saved while offline.
@MainActor
enum ShareExtensionSync {
  static func update(_ store: AppStore) {
    let bridge = ShareBridge.main
    switch store.phase {
    case .ready:
      let cookies = ShareContext.cookies(for: A1App.serverURL)
      guard !cookies.isEmpty else { return }
      let projects = store.orderedProjects.map { ShareContext.Project(id: $0.id, name: $0.name, icon: $0.icon) }
      bridge.saveContext(ShareContext(serverURL: A1App.serverURL, cookies: cookies, projects: projects))
      Task { await sendPending(store) }
    case .signedOut:
      bridge.clearContext()
    case .loading:
      break
    }
  }

  private static var sending = false

  static func sendPending(_ store: AppStore) async {
    guard store.phase == .ready, !sending else { return }
    let bridge = ShareBridge.main
    let pending = bridge.pendingLinks()
    guard !pending.isEmpty else { return }
    sending = true
    defer { sending = false }
    bridge.setPending([])
    let waiting = await store.sendPendingLinks(pending)
    // Keep what still can't go, plus anything the extension added meanwhile.
    if !waiting.isEmpty { bridge.setPending(waiting + bridge.pendingLinks()) }
  }
}
#endif
