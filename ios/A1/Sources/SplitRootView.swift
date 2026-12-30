import A1Kit
import SwiftUI

/// iPad & macOS layout (regular width): sidebar with views & projects, main task project beside it,
/// and an expandable Superlist-style trailing Task Detail Inspector when a task is selected.
struct SplitRootView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  /// What the detail column shows. It trails `nav.selection` by a moment when switching between Perfil and
  /// anything else, see `selectionChanged`.
  @State private var shown: Nav.Place?
  @State private var switching = false

  var body: some View {
    @Bindable var nav = nav
    let inspectorPresented = Binding<Bool>(
      get: {
        guard nav.selection != .profile, let id = nav.selectedTaskId else { return false }
        return store.tasks[id] != nil
      },
      set: { presented in
        if !presented { nav.selectTask(nil) }
      }
    )

    NavigationSplitView {
      Sidebar()
        #if os(macOS)
        .navigationSplitViewColumnWidth(min: 220, ideal: 250, max: 320)
        #endif
    } detail: {
      switch shown {
      case .profile:
        NavigationStack(path: $nav.profilePath) { ProfileView() }
      case let place?:
        NavigationStack(path: $nav.detailPath) {
          PlaceView(place: place).navigationDestination(for: Nav.Route.self, destination: RouteView.init)
        }
        .id(place) // a new place starts a fresh stack
      case nil:
        ContentUnavailableView("Elegí un proyecto", systemImage: "sidebar.left")
      }
    }
    .inspector(isPresented: inspectorPresented) {
      if let id = nav.selectedTaskId {
        TaskDetailView(taskId: id)
          .id(id)
          .inspectorColumnWidth(min: 320, ideal: 380, max: 520)
      }
    }
    .onAppear { shown = nav.selection }
    .onChange(of: nav.selection) { old, next in
      guard old != next else { return }
      selectionChanged(from: old, to: next)
      if case let .project(projectId) = next,
         let id = nav.selectedTaskId,
         store.tasks[id]?.projectId == projectId {
        return
      }
      nav.selectTask(nil)
    }
  }

  /// Perfil's stack is bound to `[ProfileRoute]` and every other place's to `[Route]`. The split view keeps one
  /// navigation state for the detail column, and swapping to a stack of the other type while either path is
  /// non-empty crashes SwiftUI (`AnyNavigationPath.Error.comparisonTypeMismatch`), e.g. Perfil › Contraseña →
  /// a project. So crossing that line pops the stack on screen to its root first, lets the column settle on
  /// the empty path, and only then shows the new place (with the route it asked for, if any).
  private func selectionChanged(from old: Nav.Place?, to next: Nav.Place?) {
    let crossing = (old == .profile) != (next == .profile)
    let leavingPath = old == .profile ? !nav.profilePath.isEmpty : !nav.detailPath.isEmpty
    let arrivingPath = next == .profile ? !nav.profilePath.isEmpty : !nav.detailPath.isEmpty
    guard crossing, leavingPath || arrivingPath || switching else {
      shown = next
      return
    }
    let pendingProfile = next == .profile ? nav.profilePath : []
    let pendingDetail = next == .profile ? [] : nav.detailPath
    nav.profilePath = []
    nav.detailPath = []
    switching = true
    Task { @MainActor in
      await Task.yield()
      shown = nav.selection
      try? await Task.sleep(for: .milliseconds(50))
      if nav.selection == .profile { nav.profilePath = pendingProfile } else { nav.detailPath = pendingDetail }
      switching = false
    }
  }
}

private struct PlaceView: View {
  let place: Nav.Place

  var body: some View {
    switch place {
    case .today: SmartListView(kind: .today)
    case .upcoming: SmartListView(kind: .upcoming)
    case .all: SmartListView(kind: .all)
    case .assigned: SmartListView(kind: .assigned)
    case let .project(id): ProjectDetailView(projectId: id)
    case let .customView(id): CustomViewDetailView(viewId: id)
    case .notes: NotesListView()
    case .links: LinksListView()
    case .images: ImagesListView()
    case .search: SearchView()
    case .profile: ProfileView()
    }
  }
}

private struct Sidebar: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var archivedOpen = false

  var body: some View {
    @Bindable var nav = nav
    List(selection: $nav.selection) {
      Section {
        Label("Buscar", systemImage: "magnifyingglass")
          .tag(Nav.Place.search)
          .accessibilityIdentifier("sidebar.search")
        Label("Hoy", systemImage: "calendar")
          .badge(store.todayTasks.count)
          .tag(Nav.Place.today)
          .accessibilityIdentifier("sidebar.today")
        Label("Próximos", systemImage: "calendar.badge.clock")
          .badge(store.upcomingWeekCount)
          .tag(Nav.Place.upcoming)
        Label("Todas", systemImage: "tray.full")
          .badge(store.allOpenTasks.count)
          .tag(Nav.Place.all)
          .accessibilityIdentifier("sidebar.all")
        if store.hasSharedProject {
          Label("Asignadas a mí", systemImage: "person.crop.circle.badge.checkmark")
            .badge(store.assignedToMe.count)
            .tag(Nav.Place.assigned)
        }
        Label("Notas", systemImage: "note.text")
          .tag(Nav.Place.notes)
          .accessibilityIdentifier("sidebar.notes")
        Label("Links", systemImage: "link")
          .tag(Nav.Place.links)
          .accessibilityIdentifier("sidebar.links")
        Label("Imágenes", systemImage: "photo")
          .tag(Nav.Place.images)
          .accessibilityIdentifier("sidebar.images")
      }

      Section("Mis vistas") {
        ForEach(store.customViews) { view in
          SidebarCustomViewRow(view: view)
        }
        .onMove { store.moveCustomViews(from: $0, to: $1) }
        Button { nav.sheet = .newView } label: {
          #if os(macOS)
          HStack(spacing: 8) {
            Image(systemName: "plus.circle")
              .font(.system(size: 16))
              .frame(width: 20, height: 20)
            Text("Nueva vista")
          }
          .padding(.vertical, 2)
          #else
          Label("Nueva vista", systemImage: "plus.circle")
          #endif
        }
        .a1PlainListButtons()
        .foregroundStyle(Color.accentColor)
        .accessibilityIdentifier("sidebar.newView")
      }

      Section("Mis proyectos") {
        ForEach(store.orderedProjects) { project in
          SidebarProjectRow(project: project, unread: store.hasUnread(project.id))
        }
        .onMove { store.moveProjects(from: $0, to: $1) }
        Button { nav.creatingProject = true } label: {
          #if os(macOS)
          HStack(spacing: 8) {
            Image(systemName: "plus.circle.fill")
              .font(.system(size: 16))
              .frame(width: 20, height: 20)
            Text("Nuevo proyecto")
              .fontWeight(.medium)
          }
          .padding(.vertical, 2)
          #else
          Label("Nuevo proyecto", systemImage: "plus.circle.fill").fontWeight(.medium)
          #endif
        }
        .a1PlainListButtons()
        .foregroundStyle(Color.accentColor)
      }

      if !store.archivedProjects.isEmpty {
        Section(isExpanded: $archivedOpen) {
          ForEach(store.archivedProjects) { project in
            SidebarProjectRow(project: project, unread: false)
          }
        } header: {
          Label("Archivados (\(store.archivedProjects.count))", systemImage: "archivebox")
        }
      }
    }
    .listStyle(.sidebar)
    .navigationTitle("A1")
    .toolbar {
      ToolbarItem(placement: .a1Leading) { ConnectionBadge(status: store.connection) }
    }
    .safeAreaInset(edge: .bottom) { ProfileButton() }
  }
}

private struct SidebarProjectRow: View {
  @Environment(AppStore.self) private var store
  let project: TaskProject
  let unread: Bool

  var body: some View {
    #if os(macOS)
    let badgeSize: CGFloat = 20
    let spacing: CGFloat = 8
    #else
    let badgeSize: CGFloat = 26
    let spacing: CGFloat = 10
    #endif
    HStack(spacing: spacing) {
      ProjectBadge(project: project, size: badgeSize)
      Text(project.name).lineLimit(1)
      if project.members.count > 1 {
        Image(systemName: "person.2.fill").font(.caption).foregroundStyle(.secondary)
      }
      Spacer(minLength: 4)
      if unread { Circle().fill(Color.accentColor).frame(width: 8, height: 8).accessibilityLabel("Actividad nueva") }
      let count = store.openTasks(in: project.id).count
      if count > 0 { Text("\(count)").foregroundStyle(.secondary).monospacedDigit() }
    }
    .tag(Nav.Place.project(project.id))
    .contextMenu { ProjectMenuItems(projectId: project.id) }
  }
}

/// Who's signed in, pinned under the sidebar (iPhone: the Perfil tab).
private struct ProfileButton: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  #if os(macOS)
  @State private var hovering = false
  #endif

  var body: some View {
    if let me = store.me {
      let selected = nav.selection == .profile
      VStack(spacing: 0) {
        #if os(macOS)
        Divider().padding(.horizontal, 12).padding(.bottom, 6)
        #endif
        Button { nav.showProfile() } label: {
          HStack(spacing: 10) {
            Avatar(profile: me.profile, size: 30)
            VStack(alignment: .leading, spacing: 0) {
              Text(me.profile.name).font(.subheadline.weight(.semibold)).lineLimit(1)
              Text(me.guest ? "Cuenta de invitado" : "@\(me.username)").font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            #if os(iOS)
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
            #endif
          }
          .padding(.horizontal, 10)
          .padding(.vertical, 8)
          .background(profileBackground(selected: selected), in: RoundedRectangle(cornerRadius: 10))
          .contentShape(RoundedRectangle(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        #if os(macOS)
        .onHover { hovering = $0 }
        #endif
        .padding(.horizontal, 10)
        .padding(.bottom, 8)
        .accessibilityLabel("Perfil")
        .accessibilityIdentifier("sidebar.profile")
      }
    }
  }

  private func profileBackground(selected: Bool) -> Color {
    if selected { return Color.accentColor.opacity(0.18) }
    #if os(macOS)
    if hovering { return Color.primary.opacity(0.06) }
    #endif
    return .clear
  }
}
