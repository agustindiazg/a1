import A1Kit
import SwiftUI

/// "Buscar" tab (web: SearchView): go to a list or view, find tasks (title and notes), run an action.
struct SearchView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav

  var body: some View {
    let query = nav.searchQuery
    let q = query.trimmingCharacters(in: .whitespaces).lowercased()
    let matches: (String) -> Bool = { q.isEmpty || $0.lowercased().contains(q) }
    let views = viewResults.filter { matches($0.keywords) }
    let lists = (store.orderedLists + store.archivedLists).filter {
      matches($0.name + ((store.prefs[$0.id]?.archived ?? false) ? " archived archivada" : ""))
    }
    let tasks = q.isEmpty ? [] : store.tasks.values
      .filter { $0.id > 0 && matches("\($0.title) \($0.notes ?? "")") }
      .sorted { ($0.done ? 1 : 0, -$0.updatedAt) < ($1.done ? 1 : 0, -$1.updatedAt) }
      .prefix(20)
    let actions = actionResults.filter { matches($0.keywords) }

    List {
      if !views.isEmpty {
        Section("Vistas") {
          ForEach(views, id: \.title) { v in
            Button { v.run() } label: {
              HStack(spacing: 12) {
                Image(systemName: v.symbol)
                  .font(.body)
                  .foregroundStyle(Color.accentColor)
                  .frame(width: 28)
                Text(v.title)
                  .foregroundStyle(.primary)
                Spacer()
                Image(systemName: "chevron.right")
                  .font(.footnote.weight(.semibold))
                  .foregroundStyle(.tertiary)
              }
            }
            .tint(.primary)
          }
        }
      }
      if !lists.isEmpty {
        Section("Listas") {
          ForEach(lists) { list in
            let archived = store.prefs[list.id]?.archived ?? false
            Button { nav.openFromSearch(.list(list.id)) } label: {
              HStack(spacing: 12) {
                ListBadge(list: list, size: 28)
                Text(list.name).foregroundStyle(archived ? .secondary : .primary)
                Spacer()
                if archived {
                  Text("Archivadas").font(.caption).foregroundStyle(.secondary)
                } else if list.members.count > 1 {
                  Text("\(list.members.count) personas").font(.caption).foregroundStyle(.secondary)
                }
              }
            }
            .tint(.primary)
          }
        }
      }
      if !tasks.isEmpty {
        Section("Tareas") {
          ForEach(Array(tasks)) { task in
            Button { nav.openTaskFromSearch(task) } label: {
              HStack(alignment: .top, spacing: 12) {
                Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
                  .font(.system(size: 20))
                  .foregroundStyle(task.done ? Color.accentColor : Color.secondary)
                  .frame(width: 28, height: 22)
                VStack(alignment: .leading, spacing: 2) {
                  Text(task.title)
                    .strikethrough(task.done)
                    .foregroundStyle(task.done ? .secondary : .primary)
                  if let list = store.lists[task.listId] {
                    Text(list.displayName).font(.caption).foregroundStyle(.secondary)
                  }
                }
              }
            }
            .tint(.primary)
          }
        }
      }
      if !actions.isEmpty {
        Section("Acciones") {
          ForEach(actions, id: \.title) { a in
            Button(role: a.destructive ? .destructive : nil) { a.run() } label: {
              HStack(spacing: 12) {
                Image(systemName: a.symbol)
                  .font(.body)
                  .foregroundStyle(a.destructive ? .red : .secondary)
                  .frame(width: 28)
                Text(a.title)
                  .foregroundStyle(a.destructive ? .red : .primary)
              }
            }
          }
        }
      }
    }
    .a1ListStyle()
    .a1PlainListButtons()
    .overlay {
      if !q.isEmpty && views.isEmpty && lists.isEmpty && tasks.isEmpty && actions.isEmpty {
        ContentUnavailableView.search(text: query)
      }
    }
    .navigationTitle("Buscar")
    .a1Searchable(text: Bindable(nav).searchQuery, prompt: "Listas, tareas o acciones")
  }

  private struct Result {
    let title: String
    let symbol: String
    let keywords: String
    var destructive = false
    let run: () -> Void
  }

  private var viewResults: [Result] {
    var r = [
      Result(title: "Hoy", symbol: "calendar", keywords: "today hoy due overdue vencidas") {
        nav.openFromSearch(.today)
      },
      Result(title: "Próximos", symbol: "calendar.badge.clock", keywords: "upcoming proximos próximos week semana") {
        nav.openFromSearch(.upcoming)
      },
      Result(title: "Todas", symbol: "tray.full", keywords: "all todas todo everything unified unificada") {
        nav.openFromSearch(.all)
      },
    ]
    if store.hasSharedList {
      r.append(Result(title: "Asignadas a mí", symbol: "person.crop.circle.badge.checkmark", keywords: "assigned asignadas to me mine") {
        nav.openFromSearch(.assigned)
      })
    }
    return r
  }

  private var actionResults: [Result] {
    [
      Result(title: "Nueva tarea", symbol: "plus.circle", keywords: "new task nueva tarea agregar") { nav.sheet = .capture },
      Result(title: "Nueva lista", symbol: "plus.rectangle.on.rectangle", keywords: "new list nueva lista crear") { nav.creatingList = true },
      Result(title: "Perfil", symbol: "person.crop.circle", keywords: "profile perfil nombre") { nav.showProfile() },
      Result(title: "Configuración", symbol: "gearshape", keywords: "settings configuración ajustes preferencias") {
        nav.showProfile(.settings)
      },
      Result(title: "Cerrar sesión", symbol: "rectangle.portrait.and.arrow.right", keywords: "logout salir cerrar sesión",
             destructive: true) {
        if store.me?.guest == true { nav.confirm = .guestSignOut } else { Task { await store.logout() } }
      },
    ]
  }
}
