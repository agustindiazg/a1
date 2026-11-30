import A1Kit
import SwiftUI

@main
struct A1App: App {
  @State private var store = AppStore(api: APIClient(baseURL: A1App.serverURL))
  @State private var nav = Nav()
  @Environment(\.scenePhase) private var scenePhase

  /// Set per build configuration in project.yml (A1_SERVER_URL → Info.plist "A1ServerURL").
  static let serverURL: URL = {
    let raw = Bundle.main.object(forInfoDictionaryKey: "A1ServerURL") as? String ?? ""
    return URL(string: raw).flatMap { $0.scheme == nil ? nil : $0 } ?? URL(string: "http://localhost:3000")!
  }()

  init() {
    #if DEBUG
    // UI tests start signed out.
    if CommandLine.arguments.contains("-uiTestReset") {
      HTTPCookieStorage.shared.cookies?.forEach(HTTPCookieStorage.shared.deleteCookie)
    }
    #endif
  }

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(store)
        .environment(nav)
        .environment(\.locale, .app)
        .task { await store.start() }
    }
    .onChange(of: scenePhase) { _, phase in
      switch phase {
      case .active: store.resume()
      // iOS suspends background apps and their sockets; reconnect (with a fresh snapshot) on return.
      case .background: store.suspend()
      default: break
      }
    }
  }
}

struct RootView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var appliedStartView = false

  var body: some View {
    @Bindable var store = store
    Group {
      switch store.phase {
      case .loading:
        ProgressView()
      case .signedOut:
        AuthView()
      case .ready:
        MainTabView()
      }
    }
    .onChange(of: store.phase) { _, phase in
      if phase == .signedOut {
        appliedStartView = false
        nav.listsPath = []; nav.todayPath = []; nav.searchPath = []; nav.profilePath = []; nav.tab = .lists
        nav.sheet = nil
      }
    }
    .onChange(of: store.me?.id) { _, id in
      guard id != nil, !appliedStartView, let me = store.me else { return }
      appliedStartView = true
      nav.applyStartView(me.startView, lists: store.lists)
    }
    .alert("Algo salió mal", isPresented: Binding(get: { store.lastError != nil }, set: { if !$0 { store.lastError = nil } })) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(store.lastError ?? "")
    }
  }
}
