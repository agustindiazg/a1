import A1Kit
import SwiftUI

/// One task. On iOS: tapping the checkbox (a wide, full-height target) completes it, tapping
/// anywhere else opens the task detail, swiping left deletes, and long-press opens the task menu.
struct TaskRow: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @AppStorage("a1.density") private var densityRaw = AppDensity.comfortable.rawValue
  let task: TaskItem
  let showProject: Bool
  var hideTodayDue = false
  #if os(macOS)
  @State private var hovering = false
  #endif

  private var compact: Bool { densityRaw == AppDensity.compact.rawValue }

  var body: some View {
    #if os(macOS)
    macBody
    #else
    iosBody
    #endif
  }

  #if os(macOS)
  @ViewBuilder private var macBody: some View {
    let selected = nav.selectedTaskId == task.id
    let accent = store.projects[task.projectId]?.color?.color ?? Color.accentColor

    HStack(alignment: .firstTextBaseline, spacing: 11) {
      Button { store.toggle(task.id) } label: {
        Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
          .font(.system(size: 17))
          .foregroundStyle(task.done ? Color.accentColor : (task.priority == .none ? Color.secondary : task.priority.color))
          .contentTransition(.symbolEffect(.replace))
      }
      .buttonStyle(.plain)
      .accessibilityLabel(task.done ? "Reabrir" : "Completar")

      VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 5) {
          Text(task.title)
            .font(.system(size: 14))
            .strikethrough(task.done)
            .foregroundStyle(task.done ? .secondary : .primary)
          if task.priority != .none && !task.done {
            Text(task.priority.bangs)
              .font(.system(size: 11, weight: .bold))
              .foregroundStyle(task.priority.color)
          }
        }
        meta
      }
      .frame(maxWidth: .infinity, alignment: .leading)

      if task.notes != nil {
        Button { nav.selectTask(task.id, focus: .notes) } label: {
          Image(systemName: "text.alignleft")
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(.secondary)
            .frame(width: 22, height: 22)
            .background(Color.a1TertiaryFill, in: Circle())
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .help("Ver nota")
        .accessibilityLabel("Ver nota")
      }

      if let assignee = store.profile(task.assignedTo) {
        Avatar(profile: assignee, size: 22)
      }

      HStack(spacing: 2) {
        Button { nav.sheet = .dueDate(task.id) } label: {
          Image(systemName: "calendar")
            .font(.system(size: 13))
            .foregroundStyle(.secondary)
            .frame(width: 24, height: 24)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help("Fecha límite")

        Menu {
          TaskMenuItems(task: task)
        } label: {
          Image(systemName: "ellipsis")
            .font(.system(size: 13))
            .foregroundStyle(.secondary)
            .frame(width: 24, height: 24)
            .contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityLabel("Opciones de la tarea")
      }
      .opacity(hovering || selected ? 1 : 0)
    }
    .padding(.horizontal, 10)
    .padding(.vertical, compact ? 5 : 9)
    .background(
      RoundedRectangle(cornerRadius: 8)
        .fill(
          highlighted
            ? Color.accentColor.opacity(0.14)
            : selected
              ? Color.a1RowSelectedBackground
              : (hovering ? Color.primary.opacity(0.045) : .clear)
        )
    )
    .overlay(alignment: .trailing) {
      if selected {
        Capsule()
          .fill(accent)
          .frame(width: 3)
          .padding(.vertical, 4)
      }
    }
    .contentShape(RoundedRectangle(cornerRadius: 8))
    .opacity(task.id < 0 ? 0.6 : 1)
    .onHover { hovering = $0 }
    .onTapGesture { nav.selectTask(task.id) }
    .sensoryFeedback(.success, trigger: task.done) { _, done in done }
    .contextMenu { TaskMenuItems(task: task) }
  }
  #endif

  #if os(iOS)
  @ViewBuilder private var iosBody: some View {
    let selected = nav.split && nav.selectedTaskId == task.id
    let accent = store.projects[task.projectId]?.color?.color ?? Color.accentColor
    let vPad: CGFloat = compact ? 8 : 11

    HStack(alignment: .top, spacing: 0) {
      // Checkbox: its own wide, full-height tap target (the whole leading gutter), so completing
      // never needs precision and never opens the detail by accident.
      Button { store.toggle(task.id) } label: {
        checkboxGlyph(accent: accent)
          .padding(.leading, 20)
          .padding(.trailing, 12)
          .padding(.vertical, vPad)
          .frame(maxHeight: .infinity, alignment: .top)
          .contentShape(Rectangle())
      }
      .buttonStyle(.borderless)
      .accessibilityLabel(task.done ? "Reabrir \(task.title)" : "Completar \(task.title)")

      // The rest of the row opens the task detail.
      HStack(alignment: .top, spacing: 8) {
        VStack(alignment: .leading, spacing: 3) {
          HStack(spacing: 5) {
            Text(task.title)
              .font(.body)
              .strikethrough(task.done)
              .foregroundStyle(task.done ? .secondary : .primary)
              .fixedSize(horizontal: false, vertical: true)
            if task.priority != .none && !task.done {
              Text(task.priority.bangs)
                .font(.caption.weight(.bold))
                .foregroundStyle(task.priority.color)
            }
          }
          if !nav.split, let notes = task.notes {
            Text(notes)
              .font(.footnote)
              .foregroundStyle(.secondary)
              .lineLimit(2)
          }
          meta
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 1)
        .alignmentGuide(.listRowSeparatorLeading) { d in d[.leading] }

        if nav.split, task.notes != nil {
          Button { nav.selectTask(task.id, focus: .notes) } label: {
            Image(systemName: "text.alignleft")
              .font(.system(size: 12, weight: .medium))
              .foregroundStyle(.secondary)
              .frame(width: 24, height: 24)
              .background(Color.a1TertiaryFill, in: Circle())
              .contentShape(Circle())
          }
          .buttonStyle(.borderless)
          .accessibilityLabel("Ver nota")
        }

        if let assignee = store.profile(task.assignedTo) {
          Avatar(profile: assignee, size: 22)
            .frame(height: 24)
        }
      }
      .padding(.vertical, vPad)
      .padding(.trailing, 20)
      .contentShape(Rectangle())
      .onTapGesture { nav.selectTask(task.id) }
      .accessibilityElement(children: nav.split ? .contain : .combine)
      .accessibilityAddTraits(.isButton)
      .accessibilityValue(task.done ? "Completada" : "Pendiente")
      .accessibilityHint("Abrir detalles")
    }
    .fixedSize(horizontal: false, vertical: true)
    .opacity(task.id < 0 ? 0.6 : 1) // not confirmed by the server yet
    .listRowInsets(EdgeInsets())
    .listRowBackground(
      Group {
        if highlighted {
          Color.accentColor.opacity(0.12)
        } else if selected {
          ZStack(alignment: .trailing) {
            Color.a1RowSelectedBackground
            Capsule()
              .fill(accent)
              .frame(width: 3)
              .padding(.vertical, 6)
              .padding(.trailing, 2)
          }
        } else {
          Color.a1SurfaceBackground
        }
      }
    )
    .sensoryFeedback(.success, trigger: task.done) { _, done in done }
    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
      Button(role: .destructive) {
        if let undo = store.delete(task.id) {
          nav.show("Tarea eliminada", actionTitle: "Deshacer", action: undo)
        }
      } label: {
        Label("Eliminar", systemImage: "trash")
      }
      .tint(.red)
    }
    .contextMenu { TaskMenuItems(task: task) }
  }

  private func checkboxGlyph(accent: Color) -> some View {
    Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
      .font(.system(size: 22, weight: .regular))
      .foregroundStyle(task.done ? accent : (task.priority == .none ? Color(.tertiaryLabel) : task.priority.color))
      .contentTransition(.symbolEffect(.replace))
      .frame(width: 24, height: 24)
      .contentShape(Circle())
  }
  #endif

  private var highlighted: Bool {
    guard let at = store.recentlyChangedByOthers[task.id] else { return false }
    return Date.now.timeIntervalSince(at) < 2
  }

  @ViewBuilder private var meta: some View {
    let project = showProject ? store.projects[task.projectId] : nil
    let doneBy = task.done ? store.profile(task.completedBy).flatMap { $0.id == store.me?.id ? nil : $0 } : nil
    let showDue = !task.done && (task.dueDate.map { !(hideTodayDue && DueDates.isToday($0) && task.dueTime == nil && !task.hasPendingReminder && task.recurrence == nil) } == true)
    let subTotal = task.subtasks.count
    let subDone = task.subtasks.filter(\.done).count
    let note = task.noteId.flatMap { store.notes[$0] }
    if showDue || subTotal > 0 || project != nil || doneBy != nil || note != nil {
      HStack(spacing: 6) {
        if showDue, let due = task.dueDate {
          DueLabel(iso: due, dueTime: task.dueTime, hasReminder: task.hasPendingReminder, hasRecurrence: task.recurrence != nil)
        }
        if subTotal > 0 {
          if showDue {
            Text("·").font(.caption).foregroundStyle(.tertiary)
          }
          HStack(spacing: 3) {
            Image(systemName: "checklist")
              .font(.system(size: 10))
            Text("\(subDone)/\(subTotal)")
              .font(.caption.monospacedDigit())
          }
          .foregroundStyle(.secondary)
        }
        if let project {
          if showDue || subTotal > 0 {
            Text("·").font(.caption).foregroundStyle(.tertiary)
          }
          HStack(spacing: 4) {
            if let icon = project.icon {
              Text(icon).font(.caption2)
            } else {
              Circle()
                .fill(project.color?.color ?? Color.accentColor)
                .frame(width: 7, height: 7)
            }
            Text(project.name)
              .font(.caption)
              .foregroundStyle(.secondary)
              .lineLimit(1)
          }
        }
        if let note {
          if showDue || subTotal > 0 || project != nil {
            Text("·").font(.caption).foregroundStyle(.tertiary)
          }
          // The note this task comes from (open it from the task's details).
          HStack(spacing: 3) {
            if let icon = note.icon { Text(icon).font(.caption2) } else { Image(systemName: "note.text").font(.system(size: 10)) }
            Text(note.title).font(.caption).lineLimit(1)
          }
          .foregroundStyle(.secondary)
        }
        if let doneBy {
          if showDue || subTotal > 0 || project != nil || note != nil {
            Text("·").font(.caption).foregroundStyle(.tertiary)
          }
          Text("Completada por \(doneBy.name)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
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
    let project = store.projects[task.projectId]
    Section {
      Button { nav.selectTask(task.id) } label: { Label("Detalles", systemImage: "sidebar.trailing") }
      Button { store.toggle(task.id) } label: {
        Label(task.done ? "Reabrir" : "Completar", systemImage: task.done ? "arrow.uturn.backward.circle" : "checkmark.circle")
      }
      Button { nav.selectTask(task.id, focus: .title) } label: { Label("Editar", systemImage: "pencil") }
      Button { nav.selectTask(task.id, focus: .notes) } label: {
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
      Menu {
        ForEach([TaskPriority.high, .medium, .low, .none], id: \.rawValue) { p in
          Button {
            store.setPriority(task.id, p)
          } label: {
            let lbl = p == .none ? "Ninguna" : "\(p.bangs) \(p.label)"
            if task.priority == p {
              Label(lbl, systemImage: "checkmark")
            } else {
              Text(lbl)
            }
          }
        }
      } label: {
        Label("Prioridad", systemImage: "flag")
      }
      if let project, project.members.count > 1 {
        Menu {
          ForEach(project.members) { m in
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
      let others = store.orderedProjects.filter { $0.id != task.projectId }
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
