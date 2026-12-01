import A1Kit
import SwiftUI
import UserNotifications

/// "Editar" / "Agregar nota": title, notes, date, project, assignee. Title and notes save on close.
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
            Picker(selection: Binding(get: { task.priority }, set: { store.setPriority(task.id, $0) })) {
              ForEach([TaskPriority.none, .low, .medium, .high], id: \.rawValue) { p in
                Text(p == .none ? "Ninguna" : "\(p.bangs) \(p.label)").tag(p)
              }
            } label: {
              Label("Prioridad", systemImage: "flag")
            }
            Picker(selection: Binding(get: { task.projectId }, set: { store.move(task.id, to: $0) })) {
              ForEach(store.orderedProjects) { Text($0.displayName).tag($0.id) }
            } label: {
              Label("Proyecto", systemImage: "list.bullet")
            }
            if let project = store.projects[task.projectId], project.members.count > 1 {
              Picker(selection: Binding(get: { task.assignedTo }, set: { store.setAssignee(task.id, $0) })) {
                Text("Sin asignar").tag(UserID?.none)
                ForEach(project.members) { Text($0.name).tag(UserID?.some($0.id)) }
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

/// Unified temporal sheet (web: DueDateDialog): Date + Time + Personal Reminder + Recurrence.
struct DueDateSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let taskId: TaskID

  enum RepeatPreset: String, CaseIterable {
    case none, daily, weekdays, weekly, biweekly, monthly, yearly
    var label: String {
      switch self {
      case .none: "No repetir"
      case .daily: "Todos los días"
      case .weekdays: "Días hábiles (L–V)"
      case .weekly: "Cada semana"
      case .biweekly: "Cada 2 semanas"
      case .monthly: "Cada mes"
      case .yearly: "Cada año"
      }
    }
  }

  @State private var hasDate = false
  @State private var pickedDate = Date.now
  @State private var hasTime = false
  @State private var pickedTime = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: .now) ?? .now
  @State private var reminderOffset: Int? = nil
  @State private var repeatPreset: RepeatPreset = .none
  @State private var repeatMode: RecurrenceMode = .schedule
  @State private var loaded = false

  var body: some View {
    NavigationStack {
      if let task = store.tasks[taskId] {
        let today = DueDates.today(), tomorrow = DueDates.addingDays(1), nextWeek = DueDates.addingDays(7)
        let selectedIso = hasDate ? DueDates.iso(pickedDate) : nil

        Form {
          Section {
            HStack(spacing: 8) {
              Chip("Hoy", active: selectedIso == today) { selectQuick(today) }
              Chip("Mañana", active: selectedIso == tomorrow) { selectQuick(tomorrow) }
              Chip("Próx. semana", active: selectedIso == nextWeek) { selectQuick(nextWeek) }
            }
            .buttonStyle(.borderless)
            Toggle("Fecha", isOn: $hasDate)
            if hasDate {
              DatePicker("Día", selection: $pickedDate, displayedComponents: .date)
                .datePickerStyle(.graphical)
            }
          } header: {
            Text(task.title).textCase(nil).lineLimit(2)
          }

          Section("Hora y recordatorio") {
            Toggle(isOn: Binding(
              get: { hasTime },
              set: { on in
                hasTime = on
                if on {
                  hasDate = true
                  if reminderOffset == nil { reminderOffset = 0 }
                }
              }
            )) {
              Label("Hora", systemImage: "clock")
            }
            if hasTime {
              DatePicker("Horario", selection: $pickedTime, displayedComponents: .hourAndMinute)
            }
            Picker(selection: Binding(
              get: { reminderOffset ?? -1 },
              set: { val in
                reminderOffset = val < 0 ? nil : val
                if reminderOffset != nil { hasDate = true }
              }
            )) {
              Text("Ninguno").tag(-1)
              Text("A la hora").tag(0)
              Text("15 min antes").tag(15)
              Text("1 hora antes").tag(60)
              Text("1 día antes").tag(1440)
            } label: {
              Label("Recordatorio", systemImage: "bell")
            }
          }

          Section("Repetir") {
            Picker(selection: Binding(
              get: { repeatPreset },
              set: { next in
                repeatPreset = next
                if next != .none { hasDate = true }
              }
            )) {
              ForEach(RepeatPreset.allCases, id: \.self) { p in
                Text(p.label).tag(p)
              }
            } label: {
              Label("Frecuencia", systemImage: "repeat")
            }
            if repeatPreset != .none {
              Picker("Modo", selection: $repeatMode) {
                Text("Según calendario").tag(RecurrenceMode.schedule)
                Text("Al completar").tag(RecurrenceMode.completion)
              }
              .pickerStyle(.segmented)
            }
          }

          if hasDate || repeatPreset != .none {
            Section {
              Button("Quitar fecha y repetición", role: .destructive) {
                store.setSchedule(taskId, dueDate: nil, dueTime: nil, recurrence: nil, reminders: [])
                dismiss()
              }
            }
          }
        }
        .a1SheetFrame(minWidth: 400, minHeight: 540)
        .navigationTitle("Fecha y aviso")
        .inlineNavigationTitle()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Cancelar", role: .cancel) { dismiss() } }
          ToolbarItem(placement: .confirmationAction) { Button("Guardar", role: .confirm) { save() } }
        }
        .onAppear { loadInitial(task) }
      }
    }
    .presentationDetents([.large])
  }

  private func selectQuick(_ iso: String) {
    hasDate = true
    if let d = DueDates.date(iso) { pickedDate = d }
  }

  private func loadInitial(_ task: TaskItem) {
    guard !loaded else { return }
    loaded = true
    if let due = task.dueDate, let d = DueDates.date(due) {
      hasDate = true
      pickedDate = d
    }
    if let dueTime = task.dueTime {
      let parts = dueTime.split(separator: ":").compactMap { Int($0) }
      if parts.count == 2, let t = Calendar.current.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: .now) {
        hasTime = true
        pickedTime = t
      }
    }
    if let rem = task.reminders.first(where: { $0.sentAt == nil }) ?? task.reminders.first {
      reminderOffset = rem.offsetMinutes ?? 0
    }
    if let rule = task.recurrence {
      repeatMode = rule.mode
      switch rule.freq {
      case .daily: repeatPreset = .daily
      case .weekly:
        if rule.byWeekday?.sorted() == [1, 2, 3, 4, 5] { repeatPreset = .weekdays }
        else if rule.interval == 2 { repeatPreset = .biweekly }
        else { repeatPreset = .weekly }
      case .monthly: repeatPreset = .monthly
      case .yearly: repeatPreset = .yearly
      }
    }
  }

  private func buildRule() -> RecurrenceRule? {
    switch repeatPreset {
    case .none: nil
    case .daily: RecurrenceRule(freq: .daily, interval: 1, mode: repeatMode)
    case .weekdays: RecurrenceRule(freq: .weekly, interval: 1, mode: repeatMode, byWeekday: [1, 2, 3, 4, 5])
    case .weekly: RecurrenceRule(freq: .weekly, interval: 1, mode: repeatMode)
    case .biweekly: RecurrenceRule(freq: .weekly, interval: 2, mode: repeatMode)
    case .monthly: RecurrenceRule(freq: .monthly, interval: 1, mode: repeatMode)
    case .yearly: RecurrenceRule(freq: .yearly, interval: 1, mode: repeatMode)
    }
  }

  private func formatHHMM(_ date: Date) -> String {
    let comps = Calendar.current.dateComponents([.hour, .minute], from: date)
    return String(format: "%02d:%02d", comps.hour ?? 9, comps.minute ?? 0)
  }

  private func save() {
    let iso = hasDate ? DueDates.iso(pickedDate) : nil
    let timeStr = (hasDate && hasTime) ? formatHHMM(pickedTime) : nil
    let rule = buildRule()
    let reminders: [ReminderInput] = (hasDate && reminderOffset != nil) ? [ReminderInput(offsetMinutes: reminderOffset)] : []
    if !reminders.isEmpty {
      Task { _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) }
    }
    store.setSchedule(taskId, dueDate: iso, dueTime: timeStr, recurrence: rule, reminders: reminders)
    dismiss()
  }
}
