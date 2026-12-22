import A1Kit
import SwiftUI

#if os(iOS)
/// A project's task list in selection mode ("Seleccionar"): how many are picked, Todas / Listo, and what to do
/// with all of them at once. Shown at the bottom in place of the tab bar. Order, dates, tags and the assignee keep
/// the selection (to do more with it); completing, deleting or moving to another project end it.
struct TaskSelectionBar: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let project: TaskProject
  /// The list as shown (highest position first): what "Todas" picks and what the order is relative to.
  let rows: [TaskItem]
  let canReorder: Bool

  /// The picked tasks still in the list, in the order shown (one completed or deleted elsewhere drops out).
  private var picked: [TaskItem] { rows.filter { nav.selectedTasks.contains($0.id) } }

  var body: some View {
    let picked = picked
    let ids = picked.map(\.id)
    let allPicked = !rows.isEmpty && picked.count == rows.count

    VStack(spacing: 10) {
      HStack {
        Button(allPicked ? "Ninguna" : "Todas") {
          nav.selectedTasks = allPicked ? [] : Set(rows.map(\.id))
        }
        Spacer()
        Text(picked.isEmpty ? "Elegí tareas" : picked.count == 1 ? "1 seleccionada" : "\(picked.count) seleccionadas")
          .font(.subheadline.weight(.semibold))
          .contentTransition(.numericText())
        Spacer()
        Button("Listo") { nav.stopSelectingTasks() }
          .fontWeight(.semibold)
          .accessibilityIdentifier("selection.done")
      }

      HStack(spacing: 0) {
        Menu {
          Button("Hoy", systemImage: "sun.max") { setDue(ids, DueDates.today()) }
          Button("Mañana", systemImage: "sunrise") { setDue(ids, DueDates.addingDays(1)) }
          Button("Próxima semana", systemImage: "calendar.badge.clock") { setDue(ids, DueDates.addingDays(7)) }
          Divider()
          Button("Quitar fecha", systemImage: "xmark", role: .destructive) { setDue(ids, nil) }
        } label: {
          action("Fecha", "calendar")
        }

        let tags = Tags.shared(picked.map(\.tags))
        TagsMenu(tags: tags.all, partial: tags.some, projectId: project.id) { tag, add in
          for id in ids { store.setTag(.task(id), tag, add: add) }
        } label: {
          action("Tags", "tag")
        }
        .accessibilityIdentifier("selection.tags")

        if project.members.count > 1 {
          Menu {
            ForEach(project.members) { m in
              Button(m.id == store.me?.id ? "\(m.name) (vos)" : m.name) { assign(ids, m.id) }
            }
            Divider()
            Button("Quitar asignación", systemImage: "xmark") { assign(ids, nil) }
          } label: {
            action("Asignar", "person.crop.circle.badge.checkmark")
          }
        }

        Menu {
          Button("Al principio", systemImage: "arrow.up.to.line") { store.reorderTasks(Set(ids), to: 0, in: rows) }
          Button("Al final", systemImage: "arrow.down.to.line") { store.reorderTasks(Set(ids), to: rows.count, in: rows) }
        } label: {
          action("Orden", "arrow.up.arrow.down")
        }
        .disabled(!canReorder)

        let others = store.orderedProjects.filter { $0.id != project.id }
        if !others.isEmpty {
          Menu {
            ForEach(others) { target in
              Button(target.displayName) { moveTo(ids, target) }
            }
          } label: {
            action("Mover", "folder")
          }
        }

        Button { complete(picked) } label: { action("Completar", "checkmark.circle") }
          .disabled(!picked.contains { !$0.done })

        Button(role: .destructive) { delete(ids) } label: { action("Eliminar", "trash", tint: .red) }
          .accessibilityIdentifier("selection.delete")
      }
      .disabled(picked.isEmpty)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
    .glassEffect(.regular, in: .rect(cornerRadius: 26))
    .padding(.horizontal, 12)
    .padding(.bottom, 4)
  }

  private func action(_ title: String, _ systemImage: String, tint: Color = .accentColor) -> some View {
    VStack(spacing: 3) {
      Image(systemName: systemImage).font(.system(size: 19)).frame(height: 24)
      Text(title).font(.caption2).lineLimit(1).minimumScaleFactor(0.75)
    }
    .foregroundStyle(tint)
    .frame(maxWidth: .infinity, minHeight: 44)
    .contentShape(Rectangle())
  }

  private func setDue(_ ids: [TaskID], _ iso: String?) {
    for id in ids { store.setDueDate(id, iso) }
  }

  private func assign(_ ids: [TaskID], _ userId: UserID?) {
    for id in ids { store.setAssignee(id, userId) }
  }

  private func moveTo(_ ids: [TaskID], _ target: TaskProject) {
    for id in ids { store.move(id, to: target.id) }
    nav.stopSelectingTasks()
    nav.show(ids.count == 1 ? "Se movió a “\(target.name)”" : "Se movieron \(ids.count) tareas a “\(target.name)”")
  }

  private func complete(_ tasks: [TaskItem]) {
    let open = tasks.filter { !$0.done }
    for task in open { store.toggle(task.id) }
    nav.stopSelectingTasks()
    nav.show(open.count == 1 ? "Tarea completada" : "\(open.count) tareas completadas")
  }

  private func delete(_ ids: [TaskID]) {
    let undos = ids.compactMap { store.delete($0) }
    nav.stopSelectingTasks()
    guard !undos.isEmpty else { return }
    nav.show(undos.count == 1 ? "Tarea eliminada" : "\(undos.count) tareas eliminadas", actionTitle: "Deshacer") {
      for undo in undos { undo() }
    }
  }
}
#endif
