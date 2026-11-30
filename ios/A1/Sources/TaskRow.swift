import A1Kit
import SwiftUI

/// One task. Like the web on touch screens: tapping it checks it off, swiping right completes,
/// swiping left sets the date, and long-press opens the task menu (the web's ⋯).
struct TaskRow: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let task: TaskItem
  let showList: Bool

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
        .font(.title3)
        .foregroundStyle(task.done ? Color.accentColor : Color.secondary)
        .contentTransition(.symbolEffect(.replace))
        .accessibilityHidden(true)

      VStack(alignment: .leading, spacing: 3) {
        Text(task.title)
          .strikethrough(task.done)
          .foregroundStyle(task.done ? .secondary : .primary)
        if let notes = task.notes {
          Text(notes).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
        }
        meta
      }
      Spacer(minLength: 0)
      if let assignee = store.profile(task.assignedTo) {
        Avatar(profile: assignee, size: 22)
      }
    }
    .contentShape(Rectangle())
    .opacity(task.id < 0 ? 0.6 : 1) // not confirmed by the server yet
    .listRowBackground(highlighted ? Color.accentColor.opacity(0.12) : nil)
    .onTapGesture { store.toggle(task.id) }
    .sensoryFeedback(.success, trigger: task.done) { _, done in done }
    .swipeActions(edge: .leading) {
      Button { store.toggle(task.id) } label: {
        Label(task.done ? "Reabrir" : "Completar", systemImage: task.done ? "arrow.uturn.backward" : "checkmark")
      }
      .tint(.green)
    }
    .swipeActions(edge: .trailing) {
      Button { nav.sheet = .dueDate(task.id) } label: { Label("Fecha", systemImage: "calendar") }
        .tint(.orange)
    }
    .contextMenu { TaskMenuItems(task: task) }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isButton)
    .accessibilityValue(task.done ? "Completada" : "Pendiente")
    .accessibilityHint(task.done ? "Reabrir" : "Completar")
  }

  private var highlighted: Bool {
    guard let at = store.recentlyChangedByOthers[task.id] else { return false }
    return Date.now.timeIntervalSince(at) < 2
  }

  @ViewBuilder private var meta: some View {
    let list = showList ? store.lists[task.listId] : nil
    let doneBy = task.done ? store.profile(task.completedBy).flatMap { $0.id == store.me?.id ? nil : $0 } : nil
    if (task.dueDate != nil && !task.done) || list != nil || doneBy != nil {
      HStack(spacing: 8) {
        if let due = task.dueDate, !task.done { DueLabel(iso: due) }
        if let list { Text(list.name).font(.caption).foregroundStyle(.secondary) }
        if let doneBy { Text("Completada por \(doneBy.name)").font(.caption).foregroundStyle(.secondary) }
      }
    }
  }
}

/// The task menu (web: the ⋯ on each task): Editar, Nota, Fecha ▸, Asignar a ▸, Mover a ▸, Eliminar.
struct TaskMenuItems: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let task: TaskItem

  var body: some View {
    let list = store.lists[task.listId]
    Section {
      Button { store.toggle(task.id) } label: {
        Label(task.done ? "Reabrir" : "Completar", systemImage: task.done ? "arrow.uturn.backward.circle" : "checkmark.circle")
      }
      Button { nav.sheet = .editTask(task.id) } label: { Label("Editar", systemImage: "pencil") }
      Button { nav.sheet = .editTask(task.id) } label: {
        Label(task.notes == nil ? "Agregar nota" : "Editar nota", systemImage: "doc.text")
      }
    }
    Section {
      Menu {
        Button("Hoy") { store.setDueDate(task.id, DueDates.today()) }
        Button("Mañana") { store.setDueDate(task.id, DueDates.addingDays(1)) }
        Button("Próxima semana") { store.setDueDate(task.id, DueDates.addingDays(7)) }
        Button("Elegir fecha…") { nav.sheet = .dueDate(task.id) }
        if task.dueDate != nil {
          Divider()
          Button("Quitar fecha", systemImage: "xmark", role: .destructive) { store.setDueDate(task.id, nil) }
        }
      } label: {
        Label("Fecha límite", systemImage: "calendar")
      }
      if let list, list.members.count > 1 {
        Menu {
          ForEach(list.members) { m in
            Button {
              store.setAssignee(task.id, task.assignedTo == m.id ? nil : m.id)
            } label: {
              if task.assignedTo == m.id {
                Label(m.id == store.me?.id ? "\(m.name) (vos)" : m.name, systemImage: "checkmark")
              } else {
                Text(m.id == store.me?.id ? "\(m.name) (vos)" : m.name)
              }
            }
          }
          if task.assignedTo != nil {
            Divider()
            Button("Quitar asignación", systemImage: "xmark") { store.setAssignee(task.id, nil) }
          }
        } label: {
          Label("Asignar a", systemImage: "person.crop.circle.badge.checkmark")
        }
      }
      let others = store.orderedLists.filter { $0.id != task.listId }
      if !others.isEmpty {
        Menu {
          ForEach(others) { target in
            Button(target.displayName) {
              store.move(task.id, to: target.id)
              nav.show("Se movió a “\(target.name)”")
            }
          }
        } label: {
          Label("Mover a…", systemImage: "folder")
        }
      }
    }
    Section {
      Button(role: .destructive) {
        if let undo = store.delete(task.id) {
          nav.show("Tarea eliminada", actionTitle: "Deshacer", action: undo)
        }
      } label: {
        Label("Eliminar", systemImage: "trash")
      }
    }
  }
}
