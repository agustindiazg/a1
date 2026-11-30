import A1Kit
import SwiftUI

/// The signed-in app: the system tab bar for navigation only (Listas · Hoy · Buscar). Creating a
/// task is an action, so it lives in the top bar of each screen (NewTaskToolbarItem), never as a
/// tab. Every sheet and confirmation is presented from here.
struct MainTabView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var newListName = ""
  @State private var renameText = ""

  var body: some View {
    @Bindable var nav = nav
    TabView(selection: $nav.tab) {
      Tab("Listas", systemImage: "list.bullet", value: Nav.AppTab.lists) {
        NavigationStack(path: $nav.listsPath) {
          ListsHomeView().navigationDestination(for: Nav.Route.self, destination: destination)
        }
      }
      Tab("Hoy", systemImage: "calendar", value: Nav.AppTab.today) {
        NavigationStack(path: $nav.todayPath) {
          SmartListView(kind: .today).navigationDestination(for: Nav.Route.self, destination: destination)
        }
      }
      Tab("Perfil", systemImage: "person.crop.circle", value: Nav.AppTab.profile) {
        NavigationStack(path: $nav.profilePath) { ProfileView() }
      }
      Tab("Buscar", systemImage: "magnifyingglass", value: Nav.AppTab.search, role: .search) {
        NavigationStack(path: $nav.searchPath) {
          SearchView().navigationDestination(for: Nav.Route.self, destination: destination)
        }
      }
    }
    // Above the tab bar, so it never covers the back button or the top actions.
    .overlay(alignment: .bottom) { ToastView().padding(.bottom, 72) }
    .sheet(item: $nav.sheet) { sheet in
      switch sheet {
      case .capture: CaptureSheet()
      case let .share(id): ShareSheet(listId: id)
      case let .listSettings(id): ListSettingsSheet(listId: id)
      case let .transferLeave(id): TransferLeaveSheet(listId: id)
      case let .editTask(id): EditTaskSheet(taskId: id)
      case let .dueDate(id): DueDateSheet(taskId: id)
      }
    }
    .confirmationDialog(confirmTitle, isPresented: confirmPresented, titleVisibility: .visible, presenting: nav.confirm) { confirm in
      confirmActions(confirm)
    } message: { confirm in
      Text(confirmMessage(confirm))
    }
    .alert("Nueva lista", isPresented: $nav.creatingList) {
      TextField("Nombre", text: $newListName)
      Button("Cancelar", role: .cancel) { newListName = "" }
      Button("Crear lista") {
        let name = newListName.trimmingCharacters(in: .whitespaces)
        newListName = ""
        guard !name.isEmpty else { return }
        Task { if let list = await store.createList(name: name) { nav.open(list.id) } }
      }
    }
    .alert("Renombrar lista", isPresented: Binding(get: { nav.renamingList != nil }, set: { if !$0 { nav.renamingList = nil } })) {
      TextField("Nombre", text: $renameText)
      Button("Cancelar", role: .cancel) {}
      Button("Guardar") {
        guard let id = nav.renamingList else { return }
        let name = renameText.trimmingCharacters(in: .whitespaces)
        if !name.isEmpty, name != store.lists[id]?.name { Task { await store.updateList(id, ListUpdate(name: name)) } }
      }
    }
    .onChange(of: nav.renamingList) { _, id in renameText = id.flatMap { store.lists[$0]?.name } ?? "" }
    .onChange(of: store.peerActivity) { _, activity in
      if let activity { nav.show(activity.message) }
    }
  }

  @ViewBuilder private func destination(_ route: Nav.Route) -> some View {
    switch route {
    case let .list(id): ListDetailView(listId: id)
    case .upcoming: SmartListView(kind: .upcoming)
    case .assigned: SmartListView(kind: .assigned)
    }
  }

  // MARK: confirmations (same wording as the web's confirm dialogs)

  private var confirmPresented: Binding<Bool> {
    Binding(get: { nav.confirm != nil }, set: { if !$0 { nav.confirm = nil } })
  }

  private var confirmTitle: String {
    switch nav.confirm {
    case let .deleteList(id): "¿Eliminar “\(store.lists[id]?.name ?? "")”?"
    case let .leaveList(id): "¿Salir de “\(store.lists[id]?.name ?? "")”?"
    case let .clearCompleted(id):
      store.completedTasks(in: id).count == 1 ? "¿Limpiar 1 tarea completada?" : "¿Limpiar \(store.completedTasks(in: id).count) tareas completadas?"
    case .guestSignOut: "¿Cerrar sesión de esta cuenta de invitado?"
    case nil: ""
    }
  }

  private func confirmMessage(_ confirm: Nav.Confirm) -> String {
    switch confirm {
    case let .deleteList(id):
      (store.lists[id]?.members.count ?? 0) > 1
        ? "La lista y sus tareas se van a eliminar para todas las personas con las que está compartida."
        : "La lista y todas sus tareas se van a eliminar."
    case .leaveList: "Vas a perder el acceso hasta que alguien te la vuelva a compartir."
    case let .clearCompleted(id):
      (store.lists[id]?.members.count ?? 0) > 1
        ? "Las tareas completadas se van a quitar de esta lista para todos."
        : "Las tareas completadas se van a quitar de esta lista."
    case .guestSignOut:
      "@\(store.me?.username ?? "") todavía no tiene contraseña, así que no vas a poder volver a entrar. Guardá la cuenta primero para conservar tus listas."
    }
  }

  @ViewBuilder private func confirmActions(_ confirm: Nav.Confirm) -> some View {
    switch confirm {
    case let .deleteList(id):
      Button("Eliminar lista", role: .destructive) {
        leaveScreen(of: id)
        Task { await store.deleteList(id) }
      }
    case let .leaveList(id):
      Button("Salir de la lista", role: .destructive) {
        leaveScreen(of: id)
        Task { await store.leaveList(id) }
      }
    case let .clearCompleted(id):
      Button("Limpiar completadas", role: .destructive) { store.clearCompleted(in: id) }
    case .guestSignOut:
      Button("Guardar cuenta") {
        nav.tab = .profile
        nav.profilePath = [.saveAccount]
      }
      Button("Cerrar sesión igual", role: .destructive) { Task { await store.logout() } }
    }
    Button("Cancelar", role: .cancel) {}
  }

  /// The list is going away: don't leave its screen open.
  private func leaveScreen(of id: ListID) {
    nav.listsPath.removeAll { $0 == .list(id) }
    nav.todayPath.removeAll { $0 == .list(id) }
    nav.searchPath.removeAll { $0 == .list(id) }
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

/// "Nueva tarea": the screen's primary action, a prominent "+" at the trailing end of the top bar.
struct NewTaskToolbarItem: ToolbarContent {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav

  var body: some ToolbarContent {
    ToolbarItem(placement: .topBarTrailing) {
      Button { nav.sheet = .capture } label: { Image(systemName: "plus") }
        .buttonStyle(.glassProminent)
        .disabled(store.orderedLists.isEmpty)
        .accessibilityLabel("Nueva tarea")
        .accessibilityIdentifier("action.newTask")
    }
  }
}
