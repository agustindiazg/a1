import A1Kit
import SwiftUI

/// iPad & macOS layout (regular width): sidebar with views & lists, main task list beside it,
/// and an expandable Superlist-style trailing Task Detail Inspector when a task is selected.
struct SplitRootView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav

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
      switch nav.selection {
      case .profile:
        NavigationStack(path: $nav.profilePath) { ProfileView() }
      case let place?:
        NavigationStack(path: $nav.detailPath) {
          PlaceView(place: place).navigationDestination(for: Nav.Route.self, destination: RouteView.init)
        }
        .id(place) // a new place starts a fresh stack
      case nil:
        ContentUnavailableView("Elegí una lista", systemImage: "sidebar.left")
      }
    }
    .inspector(isPresented: inspectorPresented) {
      if let id = nav.selectedTaskId {
        TaskDetailView(taskId: id)
          .id(id)
          .inspectorColumnWidth(min: 320, ideal: 380, max: 520)
      }
    }
    .onChange(of: nav.selection) { old, next in
      guard old != next else { return }
      if case let .list(listId) = next,
         let id = nav.selectedTaskId,
         store.tasks[id]?.listId == listId {
        return
      }
      nav.selectTask(nil)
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
    case let .list(id): ListDetailView(listId: id)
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
        if store.hasSharedList {
          Label("Asignadas a mí", systemImage: "person.crop.circle.badge.checkmark")
            .badge(store.assignedToMe.count)
            .tag(Nav.Place.assigned)
        }
      }

      Section("Mis listas") {
        ForEach(store.orderedLists) { list in
          SidebarListRow(list: list, unread: store.hasUnread(list.id))
        }
        Button { nav.creatingList = true } label: {
          #if os(macOS)
          HStack(spacing: 8) {
            Image(systemName: "plus.circle.fill")
              .font(.system(size: 16))
              .frame(width: 20, height: 20)
            Text("Nueva lista")
              .fontWeight(.medium)
          }
          .padding(.vertical, 2)
          #else
          Label("Nueva lista", systemImage: "plus.circle.fill").fontWeight(.medium)
          #endif
        }
        .a1PlainListButtons()
        .foregroundStyle(Color.accentColor)
      }

      if !store.archivedLists.isEmpty {
        Section(isExpanded: $archivedOpen) {
          ForEach(store.archivedLists) { list in
            SidebarListRow(list: list, unread: false)
          }
        } header: {
          Label("Archivadas (\(store.archivedLists.count))", systemImage: "archivebox")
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

private struct SidebarListRow: View {
  @Environment(AppStore.self) private var store
  let list: TaskList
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
      ListBadge(list: list, size: badgeSize)
      Text(list.name).lineLimit(1)
      if list.members.count > 1 {
        Image(systemName: "person.2.fill").font(.caption).foregroundStyle(.secondary)
      }
      Spacer(minLength: 4)
      if unread { Circle().fill(Color.accentColor).frame(width: 8, height: 8).accessibilityLabel("Actividad nueva") }
      let count = store.openTasks(in: list.id).count
      if count > 0 { Text("\(count)").foregroundStyle(.secondary).monospacedDigit() }
    }
    .tag(Nav.Place.list(list.id))
    .contextMenu { ListMenuItems(listId: list.id) }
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
