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
        #if os(macOS)
        .frame(minWidth: 680, minHeight: 460)
        #endif
    }
    #if os(macOS)
    .defaultSize(width: 960, height: 680)
    #endif
    .commands {
      // iPad with a keyboard and macOS: shown in the menu bar and the ⌘ shortcut overlay.
      CommandGroup(replacing: .newItem) {
        Button("Nueva tarea") { nav.sheet = .capture }
          .keyboardShortcut("n")
          .disabled(store.phase != .ready || store.orderedLists.isEmpty)
        Button("Nueva lista") { nav.creatingList = true }
          .keyboardShortcut("n", modifiers: [.command, .shift])
          .disabled(store.phase != .ready)
      }
      #if os(macOS)
      CommandGroup(replacing: .appSettings) {
        Button("Perfil y configuración…") { nav.showProfile() }
          .keyboardShortcut(",")
          .disabled(store.phase != .ready)
      }
      #endif
      CommandMenu("Ir") {
        Button("Buscar") { nav.go(.search) }.keyboardShortcut("f")
          .disabled(store.phase != .ready)
        Button("Hoy") { nav.go(.today) }.keyboardShortcut("1")
          .disabled(store.phase != .ready)
        Button("Próximos") { nav.go(.upcoming) }.keyboardShortcut("2")
          .disabled(store.phase != .ready)
        if store.hasSharedList {
          Button("Asignadas a mí") { nav.go(.assigned) }.keyboardShortcut("3")
            .disabled(store.phase != .ready)
        }
        #if os(iOS)
        Button("Perfil") { nav.showProfile() }.keyboardShortcut(",")
          .disabled(store.phase != .ready)
        #else
        Divider()
        Button("Actualizar") { store.resume() }.keyboardShortcut("r")
          .disabled(store.phase != .ready)
        #endif
      }
    }
    .onChange(of: scenePhase) { _, phase in
      switch phase {
      case .active: store.resume()
      #if os(iOS)
      // iOS suspends background apps and their sockets; reconnect (with a fresh snapshot) on return.
      case .background: store.suspend()
      #endif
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
        AppShell()
      }
    }
    .onChange(of: store.phase) { _, phase in
      if phase == .signedOut {
        appliedStartView = false
        nav.reset()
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
