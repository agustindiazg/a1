import A1Kit
import SwiftUI
import UserNotifications

/// The signed-in app. iPhone (and narrow iPad windows): the tab bar (MainTabView). iPad at regular
/// width and macOS: a sidebar with the views and every project, and the selected one beside it
/// (SplitRootView). Both share one Nav, so switching layouts (rotation, Stage Manager) keeps the same screen.
struct AppShell: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  #if os(iOS)
  @Environment(\.horizontalSizeClass) private var sizeClass
  #endif

  var body: some View {
    // Administración covers the app (it stays alive underneath, so "Volver a A1" returns to the same screen).
    // Losing the permission (another admin removed it) closes it on the next `me` update.
    let admin = Binding(get: { nav.admin && store.me?.isSuperAdmin == true }, set: { nav.admin = $0 })
    #if os(iOS)
    app.fullScreenCover(isPresented: admin) { AdminRootView() }
    #else
    // Swapped in one step, no crossfade: animating between this sidebar TabView and the app's
    // NavigationSplitView leaves the window toolbar broken on return (the title lands by the traffic lights
    // and the sidebar list slides under the title bar).
    if admin.wrappedValue {
      AdminRootView()
    } else {
      app
    }
    #endif
  }

  @ViewBuilder private var app: some View {
    #if os(macOS)
    // Swapped in one step too.
    Group {
      if let place = nav.canvas {
        ImagesStageView(projectId: place.id)
          .toolbar(removing: .title)
          .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
      } else {
        SplitRootView()
      }
    }
    .modifier(AppPresentations())
    .onAppear { nav.setSplit(true) }
    #else
    let split = sizeClass == .regular
    Group {
      if nav.split { SplitRootView() } else { MainTabView() }
    }
    .modifier(AppPresentations())
    .onAppear { nav.setSplit(split) }
    .onChange(of: split) { _, split in nav.setSplit(split) }
    #endif
  }
}

#if os(iOS)
/// iPhone layout: native iOS Liquid Glass `TabView` (Inicio · Hoy · Notas · Perfil by default; see `DockLayout`) with the primary action
/// ("+" or compose on Notas) rendered in the system's detached trailing Liquid Glass circle at the same level,
/// matching T3 Code while preserving full native Liquid Glass lensing, drag magnification, and scroll-edge effects.
struct MainTabView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var taskSheetDetent: PresentationDetent = .medium

  private enum DockTab: Hashable {
    case app(Nav.AppTab)
    case action
  }

  private var selection: Binding<DockTab> {
    Binding(
      get: { .app(nav.tab) },
      set: { next in
        switch next {
        case let .app(tab):
          nav.selectTab(tab)
        case .action:
          triggerMainAction()
        }
      }
    )
  }

  private var actionRole: TabRole {
    if #available(iOS 27.0, *) {
      return .prominent
    }
    return .search
  }

  private var actionMeta: (label: String, symbol: String) {
    if nav.tab == .profile {
      return ("Configuración", "gearshape")
    }
    if nav.onNotesRoot {
      return ("Nueva nota", "square.and.pencil")
    }
    if nav.onLinksRoot {
      return ("Nuevo link", "link.badge.plus")
    }
    if nav.onImagesRoot {
      return ("Nueva imagen", "photo.badge.plus")
    }
    return ("Nueva tarea", "plus")
  }

  var body: some View {
    @Bindable var nav = nav
    let selectedTaskSheet = Binding<TaskItem?>(
      get: { nav.selectedTaskId.flatMap { store.tasks[$0] } },
      set: { next in if next == nil { nav.selectTask(nil) } }
    )
    let action = actionMeta

    TabView(selection: selection) {
      ForEach(visibleDock, id: \.self) { tab in
        Tab(value: DockTab.app(tab)) {
          tabRoot(tab)
        } label: {
          tabLabel(tab)
        }
      }

      Tab(value: DockTab.action, role: actionRole) {
        Color.clear
      } label: {
        Label(action.label, systemImage: action.symbol)
          .labelStyle(.iconOnly)
      }
    }
    .sessionAccessory()
    .sheet(item: selectedTaskSheet) { task in
      TaskDetailView(taskId: task.id, sheetDetent: $taskSheetDetent)
        .hostsTagSheets()
        .id(task.id)
        .presentationDetents([.medium, .large], selection: $taskSheetDetent)
        .presentationDragIndicator(.visible)
    }
    .onChange(of: nav.tab) { _, _ in
      nav.syncCurrentProject()
    }
    .onChange(of: nav.selectedTaskId) { _, id in
      if let id, let task = store.tasks[id] {
        taskSheetDetent = task.subtasks.isEmpty ? .medium : .large
      }
    }
  }

  /// The dock, minus pinned projects and views that are gone (deleted, left).
  private var visibleDock: [Nav.AppTab] {
    nav.dockTabs.filter { tab in
      if case let .project(id) = tab { return store.projects[id] != nil }
      if case let .view(id) = tab { return store.customView(id) != nil }
      return true
    }
  }

  @ViewBuilder private func tabLabel(_ tab: Nav.AppTab) -> some View {
    if case let .project(id) = tab, let project = store.projects[id] {
      Label {
        Text(project.name)
      } icon: {
        if let icon = project.icon {
          Image(uiImage: Self.emojiImage(icon))
        } else {
          Image(systemName: "list.bullet")
        }
      }
      .labelStyle(.iconOnly)
      .accessibilityIdentifier("tab.\(tab.key)")
    } else if case let .view(id) = tab, let view = store.customView(id) {
      Label {
        Text(view.name)
      } icon: {
        if let icon = view.icon {
          Image(uiImage: Self.emojiImage(icon))
        } else {
          Image(systemName: tab.symbol)
        }
      }
      .labelStyle(.iconOnly)
      .accessibilityIdentifier("tab.\(tab.key)")
    } else {
      Label(tab.title, systemImage: nav.tab == tab ? tab.selectedSymbol : tab.symbol)
        .labelStyle(.iconOnly)
        .accessibilityIdentifier("tab.\(tab.key)")
    }
  }

  /// A project's emoji as a tab icon (tab bars take images, kept in color).
  private static func emojiImage(_ emoji: String) -> UIImage {
    let size = CGSize(width: 28, height: 28)
    let text = emoji as NSString
    let attributes: [NSAttributedString.Key: Any] = [.font: UIFont.systemFont(ofSize: 22)]
    let measured = text.size(withAttributes: attributes)
    return UIGraphicsImageRenderer(size: size).image { _ in
      text.draw(at: CGPoint(x: (size.width - measured.width) / 2, y: (size.height - measured.height) / 2), withAttributes: attributes)
    }
    .withRenderingMode(.alwaysOriginal)
  }

  /// Each tab's own navigation stack.
  @ViewBuilder private func tabRoot(_ tab: Nav.AppTab) -> some View {
    @Bindable var nav = nav
    switch tab {
    case .home:
      NavigationStack(path: $nav.homePath) {
        HomeView().navigationDestination(for: Nav.Route.self, destination: RouteView.init)
      }
    case .today:
      NavigationStack(path: $nav.todayPath) {
        SmartListView(kind: .today).navigationDestination(for: Nav.Route.self, destination: RouteView.init)
      }
    case .notes:
      NavigationStack(path: $nav.notesPath) {
        NotesListView().navigationDestination(for: Nav.Route.self, destination: RouteView.init)
      }
    case .links:
      NavigationStack(path: $nav.linksPath) {
        LinksListView().navigationDestination(for: Nav.Route.self, destination: RouteView.init)
      }
    case .images:
      NavigationStack(path: $nav.imagesPath) {
        ImagesListView().navigationDestination(for: Nav.Route.self, destination: RouteView.init)
      }
    case .profile:
      NavigationStack(path: $nav.profilePath) {
        ProfileView()
      }
    case let .project(id):
      NavigationStack(path: Binding(get: { nav.projectTabPaths[id] ?? [] }, set: { nav.projectTabPaths[id] = $0 })) {
        ProjectDetailView(projectId: id).navigationDestination(for: Nav.Route.self, destination: RouteView.init)
      }
    case let .view(id):
      NavigationStack(path: Binding(get: { nav.viewTabPaths[id] ?? [] }, set: { nav.viewTabPaths[id] = $0 })) {
        CustomViewDetailView(viewId: id).navigationDestination(for: Nav.Route.self, destination: RouteView.init)
      }
    }
  }

  private func triggerMainAction() {
    if nav.tab == .profile {
      if nav.profilePath.last != .settings {
        nav.profilePath = [.settings]
      }
    } else if nav.onNotesRoot {
      Task {
        if let note = await store.createNote(in: nil) { nav.openNote(note.id) }
      }
    } else if nav.onLinksRoot {
      nav.sheet = .newLink(nil)
    } else if nav.onImagesRoot {
      nav.sheet = .newImage(nil)
    } else if !store.orderedProjects.isEmpty {
      nav.sheet = .capture
    }
  }
}
#endif

struct RouteView: View {
  let route: Nav.Route

  var body: some View {
    switch route {
    case let .project(id): ProjectDetailView(projectId: id)
    case let .customView(id): CustomViewDetailView(viewId: id)
    case .today: SmartListView(kind: .today)
    case .upcoming: SmartListView(kind: .upcoming)
    case .all: SmartListView(kind: .all)
    case .assigned: SmartListView(kind: .assigned)
    case let .note(id): NoteDetailView(noteId: id)
    case .search: SearchView()
    case .notesList: NotesListView()
    case .links: LinksListView()
    case .images: ImagesListView()
    }
  }
}

/// Every sheet, confirmation, alert and toast, for both layouts (web: openDialog).
struct AppPresentations: ViewModifier {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var renameText = ""
  @Namespace private var imageZoom

  func body(content: Content) -> some View {
    @Bindable var nav = nav
    content
      .hostsTagSheets()
      .environment(\.imageZoom, imageZoom)
      // Above the bottom dock, so it never covers the back button or the top actions.
      .overlay(alignment: .bottom) {
        if nav.canvas == nil, FloatingSessionPill.needed(split: nav.split) {
          FloatingSessionPill().padding(.bottom, nav.split ? 16 : 82)
        }
      }
      .overlay(alignment: .bottom) { ToastView().padding(.bottom, toastInset) }
      .sheet(item: $nav.sheet) { sheet in
        Group {
          switch sheet {
          case .capture: CaptureSheet()
          case let .share(id): ShareSheet(projectId: id)
          case let .projectSettings(id): ProjectSettingsSheet(projectId: id)
          case let .transferLeave(id): TransferLeaveSheet(projectId: id)
          case let .editTask(id): EditTaskSheet(taskId: id)
          case let .dueDate(id): DueDateSheet(taskId: id)
          case .customizeHome: HomeCustomizeSheet()
          case let .newLink(projectId): NewLinkSheet(initialProjectId: projectId)
          case let .link(id): LinkDetailSheet(linkId: id)
          case let .newImage(projectId): NewImageSheet(initialProjectId: projectId)
          case .newView: CustomViewSheet(viewId: nil)
          case let .editView(id): CustomViewSheet(viewId: id)
          case let .agent(target): AgentSheet(target: target)
          case let .session(source): SessionSheet(source: source)
          }
        }
        .hostsTagSheets()
        .presentationSizing(.form) // iPad: a centered form, not a full page
      }
      #if os(macOS)
      .sheet(item: $nav.viewer) { ImageViewer(gallery: $0) }
      #else
      // The Canvas opens its own pictures: only what's in front can show something else.
      .fullScreenCover(item: Binding(get: { nav.canvas == nil ? nav.viewer : nil }, set: { if nav.canvas == nil { nav.viewer = $0 } })) {
        ImageViewer(gallery: $0).environment(\.imageZoom, imageZoom)
      }
      .fullScreenCover(item: $nav.canvas) { ImagesStageView(projectId: $0.id) }
      #endif
      // Something else to show (a session's notification was tapped): it can't open over the pictures.
      .onChange(of: nav.sheet?.id) { _, id in
        guard id != nil else { return }
        nav.viewer = nil
        #if os(iOS)
        nav.closeCanvas()
        #endif
      }
      // An alert, not a confirmationDialog: since iOS 26 that one is a popover pointing at its source,
      // and from the app root it floats mid-screen with no Cancel button.
      .alert(confirmTitle, isPresented: confirmPresented, presenting: nav.confirm) { confirm in
        confirmActions(confirm)
        Button("Cancelar", role: .cancel) {}
      } message: { confirm in
        Text(confirmMessage(confirm))
      }
      .sheet(isPresented: $nav.creatingProject) {
        CreateProjectSheet()
          .presentationSizing(.form)
      }
      .alert("Renombrar proyecto", isPresented: Binding(get: { nav.renamingProject != nil }, set: { if !$0 { nav.renamingProject = nil } })) {
        TextField("Nombre", text: $renameText)
        Button("Cancelar", role: .cancel) {}
        Button("Guardar") {
          guard let id = nav.renamingProject else { return }
          let name = renameText.trimmingCharacters(in: .whitespaces)
          if !name.isEmpty, name != store.projects[id]?.name { Task { await store.updateProject(id, ProjectUpdate(name: name)) } }
        }
      }
      .onChange(of: nav.renamingProject) { _, id in renameText = id.flatMap { store.projects[$0]?.name } ?? "" }
      .onChange(of: store.peerActivity) { _, activity in
        if let activity { nav.show(activity.message) }
      }
      .onChange(of: store.recurringCompletion) { _, notice in
        guard let notice else { return }
        let nextLabel = notice.nextDueDate.flatMap { DueDates.date($0)?.formatted(.dateTime.day().month(.abbreviated).locale(.app)) } ?? ""
        let msg = nextLabel.isEmpty ? "Completada" : "Completada · Próxima: \(nextLabel)"
        nav.show(msg, actionTitle: "Deshacer") {
          store.undoRecurrence(notice)
        }
      }
      .onChange(of: store.reminderAlert) { _, alert in
        guard let alert else { return }
        let msg = alert.dueTime.map { "Recordatorio: \(alert.title) (\($0))" } ?? "Recordatorio: \(alert.title)"
        nav.show(msg, actionTitle: "Posponer 15m") {
          store.snoozeReminder(alert.reminderId, minutes: 15)
        }
      }
      .onChange(of: store.tasks) { _, allTasks in
        syncLocalReminders(tasks: Array(allTasks.values))
        SessionController.shared.reconcile(with: store)
      }
      .onChange(of: store.connection) { _, _ in SessionController.shared.reconcile(with: store) }
      // A session notification was tapped.
      .task(id: SessionController.shared.presentRequested) {
        guard SessionController.shared.presentRequested else { return }
        SessionController.shared.presentRequested = false
        nav.sheet = .session(nil)
      }
  }

  /// Above the dock, and above the session's line when it shows.
  private var toastInset: CGFloat {
    if nav.canvas != nil { return 72 }
    let base: CGFloat = nav.split ? 24 : (nav.isEditingNote ? 16 : 82)
    return SessionController.shared.session != nil && !nav.isEditingNote ? base + 56 : base
  }

  // MARK: confirmations (same wording as the web's confirm dialogs)

  private var confirmPresented: Binding<Bool> {
    Binding(get: { nav.confirm != nil }, set: { if !$0 { nav.confirm = nil } })
  }

  private var confirmTitle: String {
    switch nav.confirm {
    case let .deleteProject(id): "¿Eliminar “\(store.projects[id]?.name ?? "")”?"
    case let .deleteView(id): "¿Eliminar la vista “\(store.customView(id)?.name ?? "")”?"
    case let .leaveProject(id): "¿Salir de “\(store.projects[id]?.name ?? "")”?"
    case let .clearCompleted(id):
      store.completedTasks(in: id).count == 1 ? "¿Limpiar 1 tarea completada?" : "¿Limpiar \(store.completedTasks(in: id).count) tareas completadas?"
    case .guestSignOut: "¿Cerrar sesión y borrar esta cuenta de invitado?"
    case nil: ""
    }
  }

  private func confirmMessage(_ confirm: Nav.Confirm) -> String {
    switch confirm {
    case let .deleteProject(id):
      (store.projects[id]?.members.count ?? 0) > 1
        ? "El proyecto y sus tareas se van a eliminar para todas las personas con las que está compartido."
        : "El proyecto y todas sus tareas se van a eliminar."
    case .deleteView: "Solo se elimina la vista: sus proyectos, tareas y notas quedan como están."
    case .leaveProject: "Vas a perder el acceso hasta que alguien te la vuelva a compartir."
    case let .clearCompleted(id):
      (store.projects[id]?.members.count ?? 0) > 1
        ? "Las tareas completadas se van a quitar de este proyecto para todos."
        : "Las tareas completadas se van a quitar de este proyecto."
    case .guestSignOut:
      "@\(store.me?.username ?? "") no tiene contraseña, así que al cerrar sesión se borra junto con sus proyectos y tareas. Los proyectos que compartiste quedan para los demás. Guardá la cuenta para conservar todo."
    }
  }

  @ViewBuilder private func confirmActions(_ confirm: Nav.Confirm) -> some View {
    switch confirm {
    case let .deleteProject(id):
      Button("Eliminar proyecto", role: .destructive) {
        nav.close(id)
        Task { await store.deleteProject(id) }
      }
    case let .deleteView(id):
      Button("Eliminar vista", role: .destructive) {
        nav.close(view: id)
        store.deleteCustomView(id)
      }
    case let .leaveProject(id):
      Button("Salir del proyecto", role: .destructive) {
        nav.close(id)
        Task { await store.leaveProject(id) }
      }
    case let .clearCompleted(id):
      Button("Limpiar completadas", role: .destructive) { store.clearCompleted(in: id) }
    case .guestSignOut:
      Button("Guardar cuenta") { nav.showProfile(.saveAccount) }
      Button("Borrar y cerrar sesión", role: .destructive) { Task { await store.logout() } }
    }
    Button("Cancelar", role: .cancel) {}
  }
}

struct ToastView: View {
  @Environment(Nav.self) private var nav

  var body: some View {
    if let toast = nav.toast {
      HStack(spacing: 12) {
        Text(toast.message).font(.subheadline).lineLimit(2)
        if let title = toast.actionTitle {
          Button(title) {
            toast.action?()
            nav.toast = nil
          }
          .font(.subheadline.bold())
        }
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)
      .glassEffect(.regular, in: .capsule)
      .padding(.horizontal)
      .transition(.move(edge: .bottom).combined(with: .opacity))
      .id(toast.id)
      .onTapGesture { nav.toast = nil }
    }
  }
}

/// "Nueva tarea": on iPad & macOS (split layout), a prominent "+" in the top bar.
/// On iPhone, the primary action lives in the floating bottom dock beside the nav capsule.
struct NewTaskToolbarItem: ToolbarContent {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav

  var body: some ToolbarContent {
    if nav.split {
      ToolbarItem(placement: .a1Trailing) {
        #if os(macOS)
        Button { nav.sheet = .capture } label: { Image(systemName: "plus") }
          .disabled(store.orderedProjects.isEmpty)
          .help("Nueva tarea (⌘N)")
          .accessibilityLabel("Nueva tarea")
          .accessibilityIdentifier("action.newTask")
        #else
        Button { nav.sheet = .capture } label: { Image(systemName: "plus") }
          .a1PrimaryAction()
          .disabled(store.orderedProjects.isEmpty)
          .accessibilityLabel("Nueva tarea")
          .accessibilityIdentifier("action.newTask")
        #endif
      }
    }
  }
}

extension View {
  /// The top bar's main action ("+" for a task, "new note"): accent glass, slightly see-through, with a
  /// white glyph. The same on every screen; on Mac it stays a plain toolbar button.
  @ViewBuilder func a1PrimaryAction() -> some View {
    #if os(iOS)
    self
      .fontWeight(.semibold)
      .foregroundStyle(.white)
      .buttonStyle(.glassProminent)
      .tint(Color.a1Tint.opacity(0.85))
    #else
    self
    #endif
  }
}

/// Search, in Inicio's top bar next to "+" (iPhone). Only there, so it isn't mistaken for searching the
/// screen you're on. iPad and Mac have it in the sidebar.
struct SearchToolbarItem: ToolbarContent {
  @Environment(Nav.self) private var nav

  var body: some ToolbarContent {
    ToolbarItem(placement: .a1Trailing) {
      if !nav.split {
        Button { nav.openSearch() } label: { Image(systemName: "magnifyingglass") }
          .accessibilityLabel("Buscar")
          .accessibilityIdentifier("action.search")
      }
    }
  }
}

/// Keeps local UNUserNotificationCenter alerts in sync with pending personal task reminders.
@MainActor
private func syncLocalReminders(tasks: [TaskItem]) {
  let center = UNUserNotificationCenter.current()
  let nowMs = Date.now.timeIntervalSince1970 * 1000
  let pending: [(id: String, title: String, body: String, fireDate: Date)] = tasks
    .filter { !$0.done }
    .flatMap { task in
      task.reminders
        .filter { $0.sentAt == nil && $0.remindAt > nowMs + 5000 }
        .map { rem in
          let body = task.dueTime.map { "\(task.title) (\($0))" } ?? task.title
          return (
            id: "a1.reminder.\(rem.id)",
            title: "Recordatorio · A1",
            body: body,
            fireDate: Date(timeIntervalSince1970: rem.remindAt / 1000)
          )
        }
    }
    .sorted { $0.fireDate < $1.fireDate }
    .prefix(48)
    .map { $0 }

  let desiredIds = Set(pending.map(\.id))
  center.getPendingNotificationRequests { existing in
    let stale = existing
      .map(\.identifier)
      .filter { $0.hasPrefix("a1.reminder.") && !desiredIds.contains($0) }
    if !stale.isEmpty {
      center.removePendingNotificationRequests(withIdentifiers: stale)
    }
    for item in pending {
      let interval = item.fireDate.timeIntervalSinceNow
      guard interval > 1 else { continue }
      let content = UNMutableNotificationContent()
      content.title = item.title
      content.body = item.body
      content.sound = .default
      let trigger = UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false)
      let req = UNNotificationRequest(identifier: item.id, content: content, trigger: trigger)
      center.add(req)
    }
  }
}
