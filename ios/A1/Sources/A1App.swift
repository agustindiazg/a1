import A1Kit
import AppIntents
import SwiftUI
#if os(iOS)
import UIKit
#endif

@main
struct A1App: App {
  #if os(iOS)
  @UIApplicationDelegateAdaptor(A1AppDelegate.self) private var appDelegate
  #endif
  @State private var store = AppStore(api: APIClient(baseURL: A1App.serverURL))
  @State private var nav = Nav()
  /// A place to open once the app has loaded (a widget tapped while it was closed).
  @State private var pendingLink: AppDeepLink?
  @AppStorage("a1.theme") private var themeRaw = AppTheme.system.rawValue
  @Environment(\.scenePhase) private var scenePhase

  /// Set per build configuration in project.yml (A1_SERVER_URL → Info.plist "A1ServerURL").
  nonisolated static let serverURL: URL = {
    let raw = Bundle.main.object(forInfoDictionaryKey: "A1ServerURL") as? String ?? ""
    return URL(string: raw).flatMap { $0.scheme == nil ? nil : $0 } ?? URL(string: "http://localhost:3000")!
  }()

  /// True for Debug builds or whenever pointing at a local development host.
  static let isDevEnvironment: Bool = {
    #if DEBUG
    return true
    #else
    guard let host = serverURL.host?.lowercased() else { return false }
    return host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "0.0.0.0" || host.hasSuffix(".local")
    #endif
  }()

  init() {
    SessionNotifications.install()
    #if DEBUG
    // UI tests start signed out.
    if CommandLine.arguments.contains("-uiTestReset") {
      HTTPCookieStorage.shared.cookies?.forEach(HTTPCookieStorage.shared.deleteCookie)
      // The session and its planning defaults (a break left on by hand changes the flow), the agenda, Hoy's sort, the note links inspector.
      for key in ["a1.session", "a1.session.source", "a1.session.minutes", "a1.session.break",
                  "a1.agenda.enabled", "a1.agenda.layout", "a1.agenda.hidden", "a1.sort.today", "a1.canvasSeen", "noteLinksPanel"] {
        UserDefaults.standard.removeObject(forKey: key)
      }
      // Per project or person: another test's server may have used the same ids.
      for key in UserDefaults.standard.dictionaryRepresentation().keys
      where key.hasPrefix("a1.projectCalendar.") || key.hasPrefix("a1.projectView.") || key.hasPrefix("a1.imagesView.") || key.hasPrefix("a1.capture.") {
        UserDefaults.standard.removeObject(forKey: key)
      }
    }
    #endif
  }

  var body: some Scene {
    WindowGroup {
      RootView()
        .environment(store)
        .environment(nav)
        .environment(\.locale, .app)
        .tint(Color.a1Tint)
        .preferredColorScheme((AppTheme(rawValue: themeRaw) ?? .system).colorScheme)
        .task {
          QuickCaptureCoordinator.shared.store = store
          SessionController.shared.store = store
          A1Shortcuts.updateAppShortcutParameters()
          await store.start()
        }
        .onOpenURL(perform: handleDeepLink)
        // A control (Centro de control, Action button) that opened the app.
        .onChange(of: QuickCaptureCoordinator.shared.requestedURL, initial: true) { _, _ in
          if let url = QuickCaptureCoordinator.shared.consumeURL() { handleDeepLink(url) }
        }
        .onChange(of: store.phase) { _, phase in
          guard phase == .ready, let link = pendingLink else { return }
          pendingLink = nil
          // After RootView applies the start view in this same update.
          Task { @MainActor in go(link) }
        }
        #if os(macOS)
        .frame(minWidth: 720, minHeight: 480)
        #endif
    }
    #if os(macOS)
    .defaultSize(width: 1140, height: 720)
    #endif
    .commands {
      // iPad with a keyboard and macOS: shown in the menu bar and the ⌘ shortcut overlay.
      CommandGroup(replacing: .newItem) {
        Button("Nueva tarea") { nav.sheet = .capture }
          .keyboardShortcut("n")
          .disabled(store.phase != .ready || store.orderedProjects.isEmpty)
        Button("Nuevo proyecto") { nav.creatingProject = true }
          .keyboardShortcut("n", modifiers: [.command, .shift])
          .disabled(store.phase != .ready)
        Divider()
        // On the project or view on screen.
        Button("Abrir con agente…") {
          if let id = nav.projectOnScreen {
            nav.sheet = .agent(.project(id))
          } else if let id = nav.viewOnScreen {
            nav.sheet = .agent(.view(id))
          }
        }
        .keyboardShortcut("k", modifiers: [.command, .shift])
        .disabled(store.phase != .ready || (nav.projectOnScreen == nil && nav.viewOnScreen == nil))
        Button("Empezar sesión…") { nav.sheet = .session(nav.sessionSourceOnScreen) }
          .keyboardShortcut("e", modifiers: [.command, .shift])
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
        Button("Todas") { nav.go(.all) }.keyboardShortcut("3")
          .disabled(store.phase != .ready)
        if store.hasSharedProject {
          Button("Asignadas a mí") { nav.go(.assigned) }.keyboardShortcut("4")
            .disabled(store.phase != .ready)
        }
        #if os(iOS)
        Button("Perfil") { nav.showProfile() }.keyboardShortcut(",")
          .disabled(store.phase != .ready)
        #else
        Divider()
        Button("Cerrar detalles") { nav.selectTask(nil) }.keyboardShortcut(.escape, modifiers: [])
          .disabled(nav.selectedTaskId == nil || nav.canvas != nil)
        Button("Actualizar") { store.resume() }.keyboardShortcut("r")
          .disabled(store.phase != .ready)
        #endif
      }
    }
    .onChange(of: scenePhase) { _, phase in
      switch phase {
      case .active:
        store.resume()
        SessionController.shared.refresh()
      #if os(iOS)
      // iOS suspends background apps and their sockets; reconnect (with a fresh snapshot) on return.
      case .background: store.suspend()
      #endif
      default: break
      }
    }
  }

  private func handleDeepLink(_ url: URL) {
    guard let link = AppDeepLink(url: url) else { return }
    switch link {
    case let .capture(draft):
      QuickCaptureCoordinator.shared.requestCapture(draft)
    case .session:
      SessionController.shared.presentRequested = true
    default:
      // A widget tapped while the app was closed: go there once it has loaded (after the start view).
      if store.phase == .ready { go(link) } else { pendingLink = link }
    }
  }

  private func go(_ link: AppDeepLink) {
    switch link {
    case .today: nav.go(.today)
    case .upcoming: nav.go(.upcoming)
    case .all: nav.go(.all)
    case .assigned: nav.go(store.hasSharedProject ? .assigned : .today)
    case .search: nav.go(.search)
    case let .project(id):
      if store.projects[id] != nil { nav.go(.project(id)) }
    case let .view(id):
      if store.customView(id) != nil { nav.go(.customView(id)) }
    case let .task(id):
      if let task = store.tasks[id] {
        nav.go(.project(task.projectId))
        nav.selectTask(id)
      }
    case .capture, .session:
      break
    }
  }
}

#if os(iOS)
final class A1SceneDelegate: NSObject, UIWindowSceneDelegate {
  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    if let item = connectionOptions.shortcutItem {
      handleShortcut(item)
    }
  }

  func windowScene(
    _ windowScene: UIWindowScene,
    performActionFor shortcutItem: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    completionHandler(handleShortcut(shortcutItem))
  }

  @discardableResult
  private func handleShortcut(_ item: UIApplicationShortcutItem) -> Bool {
    guard item.type == A1QuickAction.newTaskType else { return false }
    QuickCaptureCoordinator.shared.requestCapture()
    return true
  }
}

final class A1AppDelegate: NSObject, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    configurationForConnecting connectingSceneSession: UISceneSession,
    options: UIScene.ConnectionOptions
  ) -> UISceneConfiguration {
    let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
    config.delegateClass = A1SceneDelegate.self
    return config
  }
}
#endif

struct RootView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.scenePhase) private var scenePhase
  @State private var appliedStartView = false

  #if os(iOS)
  /// Changes whenever what the Share extension shows changes (signed in or out, project names and order).
  private var shareSignature: String {
    guard store.phase == .ready, let me = store.me else { return store.phase == .signedOut ? "out" : "" }
    return "\(me.id)|" + store.orderedProjects.map { "\($0.id):\($0.icon ?? ""):\($0.name)" }.joined(separator: "|")
  }
  #endif
  private var coordinator: QuickCaptureCoordinator { .shared }

  var body: some View {
    @Bindable var store = store
    Group {
      switch store.phase {
      case .loading:
        ProgressView()
      case .signedOut:
        AuthView()
      case .ready:
        // Checking `guest` too: once the account is saved the welcome has nothing left to offer.
        if nav.guestOnboarding, store.me?.guest == true {
          GuestOnboardingView()
        } else {
          AppShell()
        }
      }
    }
    .overlay(alignment: .top) {
      if A1App.isDevEnvironment {
        Rectangle()
          .fill(Color.a1DevTopStripe)
          .frame(height: 3)
          .ignoresSafeArea(edges: .top)
          .allowsHitTesting(false)
      }
    }
    .onChange(of: store.tasks.keys) { _, _ in
      if let id = nav.selectedTaskId, store.tasks[id] == nil {
        nav.selectTask(nil)
      }
    }
    .onChange(of: store.phase) { _, phase in
      if phase == .signedOut {
        SessionController.shared.discard()
        appliedStartView = false
        nav.reset()
      } else if phase == .ready {
        consumePendingCaptureIfReady()
      }
    }
    #if os(iOS)
    // The Share extension saves as you and offers your projects: keep what it needs up to date.
    .task(id: shareSignature) { ShareExtensionSync.update(store) }
    .background { WidgetSync() }
    .onChange(of: scenePhase) { _, phase in
      if phase == .active { Task { await ShareExtensionSync.sendPending(store) } }
    }
    #endif
    .onAppear { consumePendingCaptureIfReady() }
    .onChange(of: coordinator.captureRequestID) { _, _ in
      consumePendingCaptureIfReady()
    }
    .onChange(of: store.me?.id) { _, id in
      guard id != nil, !appliedStartView, let me = store.me else { return }
      appliedStartView = true
      nav.applyStartView(me.startView, projects: store.projects)
    }
    .alert("Algo salió mal", isPresented: Binding(get: { store.lastError != nil }, set: { if !$0 { store.lastError = nil } })) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(store.lastError ?? "")
    }
  }

  private func consumePendingCaptureIfReady() {
    guard store.phase == .ready, !store.orderedProjects.isEmpty else { return }
    guard let draft = coordinator.consumeCapture() else { return }
    nav.openCapture(draft)
  }
}
