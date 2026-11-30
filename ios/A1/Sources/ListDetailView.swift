import A1Kit
import SwiftUI

/// One list (web: ListView on mobile). Top bar: Share + ⋯. Shared lists get the member avatars as an
/// assignee filter. New tasks come from the floating "+" (no inline composer, like the web on mobile).
struct ListDetailView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let listId: ListID

  @State private var filter: UserID?
  @State private var completedOpen = false
  @State private var revealHidden = false

  var body: some View {
    if let list = store.lists[listId] {
      content(list)
    } else {
      ContentUnavailableView("Esta lista ya no está disponible", systemImage: "list.bullet")
    }
  }

  private func content(_ list: TaskList) -> some View {
    let shared = list.members.count > 1
    let mode = store.completedMode(for: listId)
    let matches: (TaskItem) -> Bool = { filter == nil || $0.assignedTo == filter }
    let open = store.openTasks(in: listId).filter(matches)
    let done = store.completedTasks(in: listId).filter(matches)
    let all = (open + done).sorted { ($0.position, $0.createdAt) > ($1.position, $1.createdAt) }

    return List {
      if shared {
        Section {
          MemberFilter(list: list, filter: $filter)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
        }
      }

      if let filter {
        Section {
          HStack {
            Text("Mostrando tareas asignadas a ").foregroundStyle(.secondary)
              + Text(store.profile(filter)?.name ?? "Usuario eliminado").bold()
            Spacer()
            Button("Quitar filtro", systemImage: "xmark") { self.filter = nil }
              .labelStyle(.titleAndIcon)
              .font(.footnote.weight(.medium))
          }
          .font(.footnote)
        }
      }

      if open.isEmpty && done.isEmpty {
        Section {
          VStack(spacing: 4) {
            if let filter {
              Text("No hay tareas asignadas a \(store.profile(filter)?.name ?? "Usuario eliminado") en esta lista.")
            } else {
              Text("Todavía no hay tareas acá.").font(.headline)
              Text("Tocá + para agregar tu primera tarea.").foregroundStyle(.secondary)
            }
          }
          .frame(maxWidth: .infinity)
          .padding(.vertical, 40)
          .listRowBackground(Color.clear)
        }
      } else if mode == .inline {
        Section {
          ForEach(all) { TaskRow(task: $0, showList: false) }
        }
      } else {
        Section {
          if open.isEmpty {
            Text("Todo listo.").foregroundStyle(.secondary).frame(maxWidth: .infinity).listRowBackground(Color.clear)
          }
          ForEach(open) { TaskRow(task: $0, showList: false) }
        }
        if !done.isEmpty {
          if mode == .section {
            Section(isExpanded: $completedOpen) {
              ForEach(done) { TaskRow(task: $0, showList: false) }
            } header: {
              HStack {
                Text("Completadas · \(done.count)")
                Spacer()
                Button("Limpiar") { nav.confirm = .clearCompleted(listId) }
                  .font(.footnote.weight(.medium))
                  .textCase(nil)
              }
            }
          } else {
            Section {
              if revealHidden { ForEach(done) { TaskRow(task: $0, showList: false) } }
            } header: {
              HStack(spacing: 6) {
                Text("\(done.count) completadas")
                Button(revealHidden ? "Ocultar" : "Mostrar") { revealHidden.toggle() }
                  .font(.footnote.weight(.medium))
              }
              .textCase(nil)
            }
          }
        }
      }
    }
    .listStyle(.insetGrouped)
    .animation(.default, value: open.map(\.id))
    .animation(.default, value: done.map(\.id))
    .navigationTitle(list.displayName)
    .toolbar {
      ToolbarItemGroup(placement: .topBarTrailing) {
        Button { nav.sheet = .share(listId) } label: { Image(systemName: "square.and.arrow.up") }
          .accessibilityLabel("Compartir")
        Menu {
          ListMenuItems(listId: listId)
        } label: {
          Image(systemName: "ellipsis")
        }
        .accessibilityLabel("Opciones de la lista")
      }
      ToolbarSpacer(.fixed, placement: .topBarTrailing)
      NewTaskToolbarItem()
    }
    .refreshable { store.resume() }
    .onAppear {
      nav.currentListId = listId
      nav.rememberLastList(listId)
      completedOpen = UserDefaults.standard.bool(forKey: "a1.completedOpen.\(listId)")
      store.markSeen(listId)
    }
    .onDisappear {
      if nav.currentListId == listId { nav.currentListId = nil }
      store.markSeen(listId)
    }
    .onChange(of: completedOpen) { _, open in
      UserDefaults.standard.set(open, forKey: "a1.completedOpen.\(listId)")
    }
  }
}

/// Member avatars of a shared list; tapping one shows only the tasks assigned to them.
struct MemberFilter: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let list: TaskList
  @Binding var filter: UserID?

  var body: some View {
    HStack(spacing: -6) {
      ForEach(list.members.prefix(5)) { m in
        let selected = filter == m.id
        let online = m.id != store.me?.id && store.onlineUsers.contains(m.id)
        Button {
          filter = selected ? nil : m.id
        } label: {
          Avatar(profile: m, size: 30)
            .overlay(Circle().stroke(selected ? Color.accentColor : Color(.systemGroupedBackground), lineWidth: 2))
            .opacity(filter != nil && !selected ? 0.45 : 1)
            .overlay(alignment: .bottomTrailing) {
              if online { Circle().fill(.green).frame(width: 9, height: 9).overlay(Circle().stroke(Color(.systemGroupedBackground), lineWidth: 2)) }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Mostrar tareas asignadas a \(m.name)\(online ? " · En línea" : "")")
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
      if list.members.count > 5 {
        Button("+\(list.members.count - 5)") { nav.sheet = .share(list.id) }
          .font(.caption2.weight(.medium))
          .frame(width: 30, height: 30)
          .background(Color(.tertiarySystemFill), in: Circle())
          .buttonStyle(.plain)
      }
      Spacer()
    }
  }
}
