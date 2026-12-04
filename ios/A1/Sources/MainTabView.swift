import A1Kit
import SwiftUI
import UserNotifications

/// The signed-in app. iPhone (and narrow iPad windows): the tab bar (MainTabView). iPad at regular
/// width and macOS: a sidebar with the views and every project, and the selected one beside it
/// (SplitRootView). Both share one Nav, so switching layouts (rotation, Stage Manager) keeps the same screen.
struct AppShell: View {
  @Environment(Nav.self) private var nav
  #if os(iOS)
  @Environment(\.horizontalSizeClass) private var sizeClass
  #endif

  var body: some View {
    #if os(macOS)
    SplitRootView()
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
/// iPhone layout: floating Liquid Glass bottom dock (Inicio · Hoy · Notas · Perfil) paired at the same level
/// with a detached circular main action button ("+" for tasks/notes, or compose on Notas), matching T3 Code.
/// Search stays in Inicio's top bar.
struct MainTabView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var taskSheetDetent: PresentationDetent = .medium
  @State private var visitedTabs: Set<Nav.AppTab> = [.home]

  private var showDock: Bool { !nav.isEditingNote }

  var body: some View {
    @Bindable var nav = nav
    let selectedTaskSheet = Binding<TaskItem?>(
      get: { nav.selectedTaskId.flatMap { store.tasks[$0] } },
      set: { next in if next == nil { nav.selectTask(nil) } }
    )

    ZStack {
      tabLayer(.home) {
        NavigationStack(path: $nav.homePath) {
          HomeView().navigationDestination(for: Nav.Route.self, destination: RouteView.init)
        }
      }
      tabLayer(.today) {
        NavigationStack(path: $nav.todayPath) {
          SmartListView(kind: .today).navigationDestination(for: Nav.Route.self, destination: RouteView.init)
        }
      }
      tabLayer(.notes) {
        NavigationStack(path: $nav.notesPath) {
          NotesListView().navigationDestination(for: Nav.Route.self, destination: RouteView.init)
        }
      }
      tabLayer(.profile) {
        NavigationStack(path: $nav.profilePath) {
          ProfileView()
        }
      }
    }
    .safeAreaPadding(.bottom, showDock ? 74 : 0)
    .overlay(alignment: .bottom) {
      if showDock {
        A1BottomDock()
          .transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    .ignoresSafeArea(.keyboard, edges: .bottom)
    .animation(.snappy(duration: 0.24), value: showDock)
    .sheet(item: selectedTaskSheet) { task in
      TaskDetailView(taskId: task.id, sheetDetent: $taskSheetDetent)
        .id(task.id)
        .presentationDetents([.medium, .large], selection: $taskSheetDetent)
        .presentationDragIndicator(.visible)
    }
    .onChange(of: nav.tab) { _, next in
      visitedTabs.insert(next)
      nav.syncCurrentProject()
    }
    .onChange(of: nav.selectedTaskId) { _, id in
      if let id, let task = store.tasks[id] {
        taskSheetDetent = task.subtasks.isEmpty ? .medium : .large
      }
    }
  }

  @ViewBuilder
  private func tabLayer<Content: View>(_ tab: Nav.AppTab, @ViewBuilder content: () -> Content) -> some View {
    let active = nav.tab == tab
    if active || visitedTabs.contains(tab) {
      content()
        .opacity(active ? 1 : 0)
        .allowsHitTesting(active)
        .accessibilityHidden(!active)
        .zIndex(active ? 1 : 0)
    }
  }
}

/// Floating Liquid Glass dock at the bottom of iPhone screens:
/// a 4-icon navigation capsule alongside a same-height circular primary action button.
private struct A1BottomDock: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Namespace private var tabSelection

  private let dockHeight: CGFloat = 60

  private var showMainAction: Bool { nav.tab != .profile }

  var body: some View {
    GlassEffectContainer(spacing: 12) {
      HStack(spacing: 12) {
        tabBarPill
        if showMainAction {
          mainActionButton
            .transition(.scale(scale: 0.85).combined(with: .opacity))
        }
      }
    }
    .animation(.snappy(duration: 0.24), value: showMainAction)
    .padding(.horizontal, 18)
    .padding(.bottom, 6)
  }

  private var tabBarPill: some View {
    HStack(spacing: 0) {
      ForEach(Nav.AppTab.allCases, id: \.self) { tab in
        let selected = nav.tab == tab
        Button {
          withAnimation(.snappy(duration: 0.26, extraBounce: 0.08)) {
            nav.selectTab(tab)
          }
        } label: {
          ZStack {
            if selected {
              Capsule()
                .fill(Color.primary.opacity(0.11))
                .matchedGeometryEffect(id: "a1.activeTab", in: tabSelection)
            }
            Image(systemName: selected ? tab.selectedSymbol : tab.symbol)
              .font(.system(size: 20, weight: selected ? .semibold : .regular))
              .foregroundStyle(selected ? Color.a1Tint : .primary)
              .frame(maxWidth: .infinity, maxHeight: .infinity)
          }
          .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityLabel(tab.title)
        .accessibilityIdentifier(tab.accessibilityID)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
      }
    }
    .padding(4)
    .frame(height: dockHeight)
    .glassEffect(.regular.interactive(), in: .capsule)
  }

  private var mainActionButton: some View {
    let notesMode = nav.onNotesRoot
    let disabled = !notesMode && store.orderedProjects.isEmpty
    return Button {
      if notesMode {
        Task {
          if let note = await store.createNote(in: nil) { nav.openNote(note.id) }
        }
      } else {
        nav.sheet = .capture
      }
    } label: {
      Image(systemName: notesMode ? "square.and.pencil" : "plus")
        .font(.system(size: notesMode ? 21 : 23, weight: notesMode ? .medium : .semibold))
        .contentTransition(.symbolEffect(.replace))
        .foregroundStyle(.primary)
        .opacity(disabled ? 0.35 : 1)
        .frame(width: dockHeight, height: dockHeight)
        .contentShape(Circle())
    }
    .buttonStyle(.plain)
    .disabled(disabled)
    .glassEffect(.regular.interactive(), in: .circle)
    .accessibilityLabel(notesMode ? "Nueva nota" : "Nueva tarea")
    .accessibilityIdentifier(notesMode ? "action.newNote" : "action.newTask")
  }
}
#endif

struct RouteView: View {
  let route: Nav.Route

  var body: some View {
    switch route {
    case let .project(id): ProjectDetailView(projectId: id)
    case .today: SmartListView(kind: .today)
    case .upcoming: SmartListView(kind: .upcoming)
    case .all: SmartListView(kind: .all)
    case .assigned: SmartListView(kind: .assigned)
    case let .note(id): NoteDetailView(noteId: id)
    case .search: SearchView()
    }
  }
}

/// Every sheet, confirmation, alert and toast, for both layouts (web: openDialog).
struct AppPresentations: ViewModifier {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var renameText = ""

  func body(content: Content) -> some View {
    @Bindable var nav = nav
    content
      // Above the bottom dock, so it never covers the back button or the top actions.
      .overlay(alignment: .bottom) { ToastView().padding(.bottom, nav.split ? 24 : (nav.isEditingNote ? 16 : 82)) }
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
          }
        }
        .presentationSizing(.form) // iPad: a centered form, not a full page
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
      }
  }

  // MARK: confirmations (same wording as the web's confirm dialogs)

  private var confirmPresented: Binding<Bool> {
    Binding(get: { nav.confirm != nil }, set: { if !$0 { nav.confirm = nil } })
  }

  private var confirmTitle: String {
    switch nav.confirm {
    case let .deleteProject(id): "¿Eliminar “\(store.projects[id]?.name ?? "")”?"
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
