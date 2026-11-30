import A1Kit
import SwiftUI

/// iPad layout (regular width), like Reminders: a sidebar with the smart views, every list and the
/// profile, and the selected one beside it. Same screens as the iPhone, only arranged differently.
struct SplitRootView: View {
  @Environment(Nav.self) private var nav

  var body: some View {
    @Bindable var nav = nav
    NavigationSplitView {
      Sidebar()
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
  }
}

private struct PlaceView: View {
  let place: Nav.Place

  var body: some View {
    switch place {
    case .today: SmartListView(kind: .today)
    case .upcoming: SmartListView(kind: .upcoming)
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
          Label("Nueva lista", systemImage: "plus.circle.fill").fontWeight(.medium)
        }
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
      ToolbarItem(placement: .topBarLeading) { ConnectionBadge(status: store.connection) }
    }
    .safeAreaInset(edge: .bottom) { ProfileButton() }
  }
}

private struct SidebarListRow: View {
  @Environment(AppStore.self) private var store
  let list: TaskList
  let unread: Bool

  var body: some View {
    HStack(spacing: 10) {
      ListBadge(list: list, size: 26)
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

  var body: some View {
    if let me = store.me {
      let selected = nav.selection == .profile
      Button { nav.showProfile() } label: {
        HStack(spacing: 10) {
          Avatar(profile: me.profile, size: 32)
          VStack(alignment: .leading, spacing: 0) {
            Text(me.profile.name).font(.subheadline.weight(.semibold)).lineLimit(1)
            Text(me.guest ? "Cuenta de invitado" : "@\(me.username)").font(.caption).foregroundStyle(.secondary)
          }
          Spacer()
          Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
        }
        .padding(10)
        .background(selected ? Color.accentColor.opacity(0.15) : .clear, in: RoundedRectangle(cornerRadius: 12))
        .contentShape(RoundedRectangle(cornerRadius: 12))
      }
      .buttonStyle(.plain)
      .padding(.horizontal, 12)
      .padding(.bottom, 8)
      .accessibilityLabel("Perfil")
      .accessibilityIdentifier("sidebar.profile")
    }
  }
}
