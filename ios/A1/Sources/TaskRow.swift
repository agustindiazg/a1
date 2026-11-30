import A1Kit
import SwiftUI

/// One task. Like the web on touch screens: tapping it checks it off, swiping right completes,
/// swiping left sets the date, and long-press opens the task menu (the web's ⋯).
struct TaskRow: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @AppStorage("a1.density") private var densityRaw = AppDensity.comfortable.rawValue
  let task: TaskItem
  let showList: Bool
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
    let accent = store.lists[task.listId]?.color?.color ?? Color.accentColor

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
    let accent = store.lists[task.listId]?.color?.color ?? Color.accentColor

    HStack(alignment: .top, spacing: 12) {
      // Leading checkbox + main content (tapping toggles completion on iPhone, selects on iPad split).
      HStack(alignment: .top, spacing: 12) {
        if nav.split {
          Button { store.toggle(task.id) } label: {
            checkboxGlyph(accent: accent)
          }
          .buttonStyle(.borderless)
          .accessibilityLabel(task.done ? "Reabrir" : "Completar")
        } else {
          checkboxGlyph(accent: accent)
            .accessibilityHidden(true)
        }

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
      }
      .contentShape(Rectangle())
      .onTapGesture {
        if nav.split {
          nav.selectTask(task.id)
        } else {
          store.toggle(task.id)
        }
      }
      .accessibilityElement(children: nav.split ? .contain : .combine)
      .accessibilityAddTraits(.isButton)
      .accessibilityValue(task.done ? "Completada" : "Pendiente")
      .accessibilityHint(nav.split ? "Abrir detalles" : (task.done ? "Reabrir" : "Completar"))

      // Trailing metadata & detail disclosure, locked to the same top baseline as the checkbox and title line 1.
      if (nav.split && task.notes != nil) || store.profile(task.assignedTo) != nil || !nav.split {
        HStack(spacing: 8) {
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

          // Apple HIG Detail Disclosure accessory on iPhone: tapping the row toggles completion,
          // tapping (i) opens the Task Detail sheet (same pattern as Apple Reminders).
          if !nav.split {
            Button { nav.selectTask(task.id) } label: {
              Image(systemName: "info.circle")
                .font(.system(size: 20, weight: .regular))
                .foregroundStyle(task.notes != nil ? Color.accentColor : Color(.tertiaryLabel))
                .frame(width: 24, height: 24)
                .contentShape(Rectangle().inset(by: -6))
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Detalles de \(task.title)")
          }
        }
      }
    }
    .opacity(task.id < 0 ? 0.6 : 1) // not confirmed by the server yet
    .listRowInsets(EdgeInsets(top: compact ? 8 : 11, leading: 20, bottom: compact ? 8 : 11, trailing: 20))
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
    .swipeActions(edge: .leading) {
      Button { store.toggle(task.id) } label: {
        Label(task.done ? "Reabrir" : "Completar", systemImage: task.done ? "arrow.uturn.backward" : "checkmark")
      }
      .tint(.green)
    }
    .swipeActions(edge: .trailing) {
      Button { nav.sheet = .dueDate(task.id) } label: { Label("Fecha", systemImage: "calendar") }
        .tint(.orange)
      Button { nav.selectTask(task.id) } label: { Label("Detalles", systemImage: "info.circle") }
        .tint(Color.accentColor)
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
    let list = showList ? store.lists[task.listId] : nil
    let doneBy = task.done ? store.profile(task.completedBy).flatMap { $0.id == store.me?.id ? nil : $0 } : nil
    let showDue = !task.done && (task.dueDate.map { !(hideTodayDue && DueDates.isToday($0) && task.dueTime == nil && !task.hasPendingReminder && task.recurrence == nil) } == true)
    let subTotal = task.subtasks.count
    let subDone = task.subtasks.filter(\.done).count
    if showDue || subTotal > 0 || list != nil || doneBy != nil {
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
        if let list {
          if showDue || subTotal > 0 {
            Text("·").font(.caption).foregroundStyle(.tertiary)
          }
          HStack(spacing: 4) {
            if let icon = list.icon {
              Text(icon).font(.caption2)
            } else {
              Circle()
                .fill(list.color?.color ?? Color.accentColor)
                .frame(width: 7, height: 7)
            }
            Text(list.name)
              .font(.caption)
              .foregroundStyle(.secondary)
              .lineLimit(1)
          }
        }
        if let doneBy {
          if showDue || subTotal > 0 || list != nil {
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
    let list = store.lists[task.listId]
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
