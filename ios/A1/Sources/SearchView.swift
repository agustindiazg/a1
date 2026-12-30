import A1Kit
import SwiftUI

/// "Buscar" (web: SearchView), pushed from the top bar: go to a project or view, find tasks and notes, run an action.
struct SearchView: View {
  @FocusState private var searchFocused: Bool
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav

  var body: some View {
    let query = nav.searchQuery
    let q = query.trimmingCharacters(in: .whitespaces).lowercased()
    let matches: (String) -> Bool = { q.isEmpty || $0.lowercased().contains(q) }
    let views = viewResults.filter { matches($0.keywords) }
    let projects = (store.orderedProjects + store.archivedProjects).filter {
      matches($0.name + ((store.prefs[$0.id]?.archived ?? false) ? " archived archivado archivada" : ""))
    }
    let tasks = q.isEmpty ? [] : store.tasks.values
      .filter { $0.id > 0 && matches($0.title) }
      .sorted { ($0.done ? 1 : 0, -$0.updatedAt) < ($1.done ? 1 : 0, -$1.updatedAt) }
      .prefix(20)
    let actions = actionResults.filter { matches($0.keywords) }
    // Notes by title or excerpt (the Notas tab searches their full text on the server).
    let notes = q.isEmpty ? [] : Array(store.orderedNotes.filter { matches("\($0.title) \($0.excerpt)") }.prefix(8))

    #if os(macOS)
    MacSearchPage(
      query: Bindable(nav).searchQuery, views: views, projects: projects, notes: notes,
      tasks: Array(tasks), actions: actions
    )
    #else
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
      if !projects.isEmpty {
        Section("Proyectos") {
          ForEach(projects) { project in
            let archived = store.prefs[project.id]?.archived ?? false
            Button { nav.openFromSearch(.project(project.id)) } label: {
              HStack(spacing: 12) {
                ProjectBadge(project: project, size: 28)
                Text(project.name).foregroundStyle(archived ? .secondary : .primary)
                Spacer()
                if archived {
                  Text("Archivados").font(.caption).foregroundStyle(.secondary)
                } else if project.members.count > 1 {
                  Text("\(project.members.count) personas").font(.caption).foregroundStyle(.secondary)
                }
              }
            }
            .tint(.primary)
          }
        }
      }
      if !notes.isEmpty {
        Section("Notas") {
          ForEach(notes) { NoteRowLink(note: $0) }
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
                  if let project = store.projects[task.projectId] {
                    Text(project.displayName).font(.caption).foregroundStyle(.secondary)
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
      if !q.isEmpty && views.isEmpty && projects.isEmpty && tasks.isEmpty && actions.isEmpty {
        ContentUnavailableView.search(text: query)
      }
    }
    .navigationTitle("Buscar")
    .a1Searchable(text: Bindable(nav).searchQuery, prompt: "Proyectos, notas, tareas o acciones")
    // Opened from the magnifying glass: ready to type.
    .searchFocused($searchFocused)
    .onAppear { if nav.searchQuery.isEmpty { searchFocused = true } }
    #endif
  }

  fileprivate struct Result {
    let title: String
    let symbol: String
    let keywords: String
    var destructive = false
    /// Tile color on the Mac.
    var tint: Color = .gray
    let run: () -> Void
  }

  private var viewResults: [Result] {
    var r = [
      Result(title: "Hoy", symbol: "calendar", keywords: "today hoy due overdue vencidas", tint: .blue) {
        nav.openFromSearch(.today)
      },
      Result(title: "Próximos", symbol: "calendar.badge.clock", keywords: "upcoming proximos próximos week semana", tint: .red) {
        nav.openFromSearch(.upcoming)
      },
      Result(title: "Todas", symbol: "tray.full", keywords: "all todas todo everything unified unificada", tint: .gray) {
        nav.openFromSearch(.all)
      },
    ]
    if store.hasSharedProject {
      r.append(Result(title: "Asignadas a mí", symbol: "person.crop.circle.badge.checkmark", keywords: "assigned asignadas to me mine", tint: .green) {
        nav.openFromSearch(.assigned)
      })
    }
    r.append(Result(title: "Notas", symbol: "note.text", keywords: "notes notas pages páginas", tint: .yellow) { nav.go(.notes) })
    r.append(Result(title: "Links", symbol: "link", keywords: "links enlaces urls guardados", tint: .teal) { nav.go(.links) })
    r.append(Result(title: "Imágenes", symbol: "photo", keywords: "images imágenes imagenes fotos pictures", tint: .pink) { nav.go(.images) })
    return r
  }

  private var actionResults: [Result] {
    [
      Result(title: "Nueva tarea", symbol: "plus", keywords: "new task nueva tarea agregar", tint: .accentColor) { nav.sheet = .capture },
      Result(title: "Nuevo proyecto", symbol: "plus.rectangle.on.rectangle", keywords: "new project nuevo proyecto crear lista", tint: .indigo) {
        nav.creatingProject = true
      },
      Result(title: "Nueva nota", symbol: "square.and.pencil", keywords: "new note nueva nota página page", tint: .yellow) {
        Task { if let note = await store.createNote(in: nil) { nav.openNote(note.id) } }
      },
      Result(title: "Perfil", symbol: "person.fill", keywords: "profile perfil nombre", tint: .blue) { nav.showProfile() },
      Result(title: "Configuración", symbol: "gearshape.fill", keywords: "settings configuración ajustes preferencias", tint: .gray) {
        nav.showProfile(.settings)
      },
      Result(title: "Cerrar sesión", symbol: "rectangle.portrait.and.arrow.right", keywords: "logout salir cerrar sesión",
             destructive: true, tint: .red) {
        if store.me?.guest == true { nav.confirm = .guestSignOut } else { Task { await store.logout() } }
      },
    ]
  }
}

#if os(macOS)
/// Buscar on the Mac: a big search field at the top of the page (like Spotlight) and the results in cards,
/// each row with a colored icon and a hover highlight. Return opens the first result.
private struct MacSearchPage: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Binding var query: String
  let views: [SearchView.Result]
  let projects: [TaskProject]
  let notes: [NoteMeta]
  let tasks: [TaskItem]
  let actions: [SearchView.Result]
  @FocusState private var focused: Bool

  private var isEmpty: Bool {
    views.isEmpty && projects.isEmpty && notes.isEmpty && tasks.isEmpty && actions.isEmpty
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 22) {
        field

        if isEmpty {
          ContentUnavailableView.search(text: query)
            .frame(maxWidth: .infinity)
            .padding(.top, 40)
        }
        // Tasks and notes first once you type: that's what a query is usually after.
        if !tasks.isEmpty {
          card("Tareas") {
            ForEach(tasks) { task in
              SearchRow(action: { nav.openTaskFromSearch(task) }) {
                Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
                  .font(.system(size: 17))
                  .foregroundStyle(task.done ? Color.accentColor : Color.secondary)
                  .frame(width: 24, height: 24)
              } content: {
                Text(task.title)
                  .strikethrough(task.done)
                  .foregroundStyle(task.done ? .secondary : .primary)
                  .lineLimit(1)
                if let project = store.projects[task.projectId] {
                  Text(project.displayName).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
              }
            }
          }
        }
        if !notes.isEmpty {
          card("Notas") {
            ForEach(notes) { note in
              SearchRow(action: { nav.openNote(note.id) }) {
                NoteGlyph(note: note)
              } content: {
                Text(note.title).lineLimit(1)
                let place = note.projectId.flatMap { store.projects[$0]?.displayName } ?? "Privada"
                Text(note.excerpt.isEmpty ? place : "\(place) · \(note.excerpt)")
                  .font(.caption).foregroundStyle(.secondary).lineLimit(1)
              }
            }
          }
        }
        if !projects.isEmpty {
          card("Proyectos") {
            ForEach(projects) { project in
              let archived = store.prefs[project.id]?.archived ?? false
              SearchRow(action: { nav.openFromSearch(.project(project.id)) }) {
                ProjectBadge(project: project, size: 24)
              } content: {
                Text(project.name).foregroundStyle(archived ? .secondary : .primary).lineLimit(1)
              } trailing: {
                if archived {
                  Text("Archivado").font(.caption).foregroundStyle(.secondary)
                } else {
                  let open = store.openTasks(in: project.id).count
                  if open > 0 { Text("\(open)").foregroundStyle(.secondary).monospacedDigit() }
                }
              }
            }
          }
        }
        if !views.isEmpty {
          card("Vistas") {
            ForEach(views, id: \.title) { v in
              SearchRow(action: v.run) { tile(v) } content: { Text(v.title) }
            }
          }
        }
        if !actions.isEmpty {
          card("Acciones") {
            ForEach(actions, id: \.title) { a in
              SearchRow(action: a.run) { tile(a) } content: {
                Text(a.title).foregroundStyle(a.destructive ? .red : .primary)
              }
            }
          }
        }
      }
      .frame(maxWidth: 680)
      .padding(.horizontal, 32)
      .padding(.top, 18)
      .padding(.bottom, 40)
      .frame(maxWidth: .infinity)
    }
    .background(Color(nsColor: .textBackgroundColor))
    .navigationTitle("Buscar")
    .onAppear { focused = true }
  }

  private var field: some View {
    HStack(spacing: 10) {
      Image(systemName: "magnifyingglass")
        .font(.system(size: 17, weight: .medium))
        .foregroundStyle(.secondary)
      TextField("Buscar", text: $query, prompt: Text("Proyectos, notas, tareas o acciones"))
        .textFieldStyle(.plain)
        .font(.system(size: 18))
        .focused($focused)
        .onSubmit(openFirst)
      if !query.isEmpty {
        Button { query = "" } label: {
          Image(systemName: "xmark.circle.fill").foregroundStyle(.tertiary)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Borrar búsqueda")
      }
    }
    .padding(.horizontal, 16)
    .frame(height: 48)
    .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .strokeBorder(focused ? Color.accentColor.opacity(0.7) : Color.primary.opacity(0.1), lineWidth: focused ? 2 : 1)
    )
  }

  private func openFirst() {
    if let task = tasks.first { nav.openTaskFromSearch(task) }
    else if let note = notes.first { nav.openNote(note.id) }
    else if let project = projects.first { nav.openFromSearch(.project(project.id)) }
    else if let view = views.first { view.run() }
    else if let action = actions.first, !action.destructive { action.run() }
  }

  private func tile(_ r: SearchView.Result) -> some View {
    Image(systemName: r.symbol)
      .font(.system(size: 11, weight: .semibold))
      .foregroundStyle(.white)
      .frame(width: 24, height: 24)
      .background(r.tint.gradient, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
  }

  private func card<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title)
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(.secondary)
        .padding(.leading, 12)
      VStack(spacing: 0) { content() }
        .padding(5)
        .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.primary.opacity(0.06)))
    }
  }
}

/// One result: icon, one or two lines, optional trailing detail; highlighted under the pointer.
private struct SearchRow<Icon: View, Content: View, Trailing: View>: View {
  let action: () -> Void
  @ViewBuilder let icon: () -> Icon
  @ViewBuilder let content: () -> Content
  @ViewBuilder let trailing: () -> Trailing
  @State private var hovering = false

  init(
    action: @escaping () -> Void,
    @ViewBuilder icon: @escaping () -> Icon,
    @ViewBuilder content: @escaping () -> Content,
    @ViewBuilder trailing: @escaping () -> Trailing = { EmptyView() }
  ) {
    self.action = action
    self.icon = icon
    self.content = content
    self.trailing = trailing
  }

  var body: some View {
    Button(action: action) {
      HStack(spacing: 12) {
        icon()
        VStack(alignment: .leading, spacing: 1) { content() }
        Spacer(minLength: 8)
        trailing()
        Image(systemName: "chevron.right")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.tertiary)
          .opacity(hovering ? 1 : 0)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 7)
      .frame(minHeight: 40)
      .background(hovering ? Color.primary.opacity(0.07) : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .onHover { hovering = $0 }
  }
}
#endif
