import A1Kit
import SwiftUI

/// "Editar" / "Agregar nota": title, notes, date, list, assignee. Title and notes save on close.
struct EditTaskSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let taskId: TaskID

  @State private var title = ""
  @State private var notes = ""
  @State private var loaded = false

  var body: some View {
    NavigationStack {
      if let task = store.tasks[taskId] {
        Form {
          Section {
            TextField("Título", text: $title, axis: .vertical).font(.body.weight(.medium))
            TextField("Agregá notas, detalles o enlaces…", text: $notes, axis: .vertical).lineLimit(3...10)
          }
          Section {
            Toggle(isOn: Binding(get: { task.done }, set: { _ in store.toggle(task.id) })) {
              Label("Completada", systemImage: "checkmark.circle")
            }
            Toggle(isOn: Binding(
              get: { task.dueDate != nil },
              set: { store.setDueDate(task.id, $0 ? DueDates.today() : nil) }
            )) {
              Label("Fecha límite", systemImage: "calendar")
            }
            if let due = task.dueDate, let date = DueDates.date(due) {
              DatePicker("Vence", selection: Binding(get: { date }, set: { store.setDueDate(task.id, DueDates.iso($0)) }),
                         displayedComponents: .date)
            }
            Picker(selection: Binding(get: { task.listId }, set: { store.move(task.id, to: $0) })) {
              ForEach(store.orderedLists) { Text($0.displayName).tag($0.id) }
            } label: {
              Label("Lista", systemImage: "list.bullet")
            }
            if let list = store.lists[task.listId], list.members.count > 1 {
              Picker(selection: Binding(get: { task.assignedTo }, set: { store.setAssignee(task.id, $0) })) {
                Text("Sin asignar").tag(UserID?.none)
                ForEach(list.members) { Text($0.name).tag(UserID?.some($0.id)) }
              } label: {
                Label("Asignar a", systemImage: "person.crop.circle.badge.checkmark")
              }
            }
          }
          Section {
            if let creator = store.profile(task.createdBy) {
              LabeledContent("Agregada por", value: task.createdVia.map { "\(creator.name) vía \($0)" } ?? creator.name)
            }
            if task.done, let by = store.profile(task.completedBy) {
              LabeledContent("Completada por", value: by.name)
            }
          }
          Section {
            Button("Eliminar", role: .destructive) {
              store.delete(task.id)
              dismiss()
            }
          }
        }
        .a1SheetFrame(minWidth: 460, minHeight: 420)
        .navigationTitle("Editar tarea")
        .inlineNavigationTitle()
        .toolbar {
          ToolbarItem(placement: .confirmationAction) { Button("Listo", role: .confirm) { dismiss() } }
        }
        .onAppear {
          guard !loaded else { return }
          title = task.title
          notes = task.notes ?? ""
          loaded = true
        }
        .onDisappear(perform: save)
      } else {
        ContentUnavailableView("Esta tarea ya no existe", systemImage: "trash")
          .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Cerrar") { dismiss() } } }
      }
    }
  }

  private func save() {
    guard loaded, store.tasks[taskId] != nil else { return }
    store.rename(taskId, to: title)
    store.setNotes(taskId, notes)
  }
}

/// "Fecha límite" (web: DueDateDialog): quick picks, a calendar, and "Quitar fecha".
struct DueDateSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let taskId: TaskID
  @State private var picked = Date.now

  var body: some View {
    NavigationStack {
      if let task = store.tasks[taskId] {
        let today = DueDates.today(), tomorrow = DueDates.addingDays(1), nextWeek = DueDates.addingDays(7)
        Form {
          Section {
            HStack(spacing: 8) {
              Chip("Hoy", active: task.dueDate == today) { save(today) }
              Chip("Mañana", active: task.dueDate == tomorrow) { save(tomorrow) }
              Chip("Próxima semana", active: task.dueDate == nextWeek) { save(nextWeek) }
            }
            .buttonStyle(.borderless)
          } header: {
            Text(task.title).textCase(nil).lineLimit(2)
          }
          Section("Elegir fecha…") {
            DatePicker("Fecha", selection: $picked, displayedComponents: .date).datePickerStyle(.graphical)
          }
          if task.dueDate != nil {
            Section {
              Button("Quitar fecha", role: .destructive) { save(nil) }
            }
          }
        }
        .a1SheetFrame(minWidth: 380, minHeight: 440)
        .navigationTitle("Fecha límite")
        .inlineNavigationTitle()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Cancelar", role: .cancel) { dismiss() } }
          ToolbarItem(placement: .confirmationAction) { Button("Guardar", role: .confirm) { save(DueDates.iso(picked)) } }
        }
        .onAppear { picked = task.dueDate.flatMap(DueDates.date) ?? .now }
      }
    }
    .presentationDetents([.large])
  }

  private func save(_ iso: String?) {
    store.setDueDate(taskId, iso)
    dismiss()
  }
}
