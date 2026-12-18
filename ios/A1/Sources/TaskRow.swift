import A1Kit
import SwiftUI

/// One task, plus its subtasks when opened. On iOS: tapping the checkbox (a wide, full-height
/// target) completes it, tapping anywhere else opens the task detail, swiping left deletes, swiping
/// right has quick actions (Hoy, Fecha…, Asignarme), and long-press opens the task menu. A task with subtasks has a chevron instead of the checkbox: it
/// lists them as rows of their own right under the task (List animates inserting rows smoothly,
/// which it doesn't do for a row that grows), each checkable there.
struct TaskRow: View {
  let task: TaskItem
  let showProject: Bool
  var hideTodayDue = false
  var grouped = false
  /// iOS: the task's time in a column before the checkbox (Plan's day "por hora", next to the events' times).
  /// The time then isn't repeated in the row's details.
  var leadingTime: String? = nil
  /// iOS: swiping right has Hoy, Fecha… and Asignarme. Off where the screen puts its own actions there (Plan).
  var quickActions = true
  @State private var expanded = false

  var body: some View {
    TaskRowContent(task: task, showProject: showProject, hideTodayDue: hideTodayDue, grouped: grouped, leadingTime: leadingTime, quickActions: quickActions, expanded: $expanded)
    #if os(iOS)
    if expanded {
      ForEach(task.subtasks) { sub in
        SubtaskRow(task: task, subtask: sub, grouped: grouped, isLast: sub.id == task.subtasks.last?.id)
      }
    }
    #endif
  }
}

private struct TaskRowContent: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @AppStorage("a1.density") private var densityRaw = AppDensity.comfortable.rawValue
  let task: TaskItem
  let showProject: Bool
  var hideTodayDue = false
  var grouped = false
  var leadingTime: String? = nil
  var quickActions = true
  @Binding var expanded: Bool
  #if os(macOS)
  @State private var subtasksHeight: CGFloat = 0
  #endif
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

    VStack(alignment: .leading, spacing: 0) {
    HStack(alignment: .firstTextBaseline, spacing: 11) {
      Button { store.toggle(task.id) } label: {
        Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
          .font(.system(size: 17))
          .foregroundStyle(task.done ? Color.accentColor : Color.secondary)
          .contentTransition(.symbolEffect(.replace))
      }
      .buttonStyle(.plain)
      .accessibilityLabel(task.done ? "Reabrir" : "Completar")

      VStack(alignment: .leading, spacing: 3) {
        Text(task.title)
          .font(.system(size: 14))
          .strikethrough(task.done)
          .foregroundStyle(task.done ? .secondary : .primary)
        meta
      }
      .frame(maxWidth: .infinity, alignment: .leading)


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
    if !task.subtasks.isEmpty {
      InlineSubtasks(task: task, accent: Color.accentColor, leading: 28, trailing: 0)
        .padding(.top, 4)
        .modifier(Reveal(shown: expanded, height: $subtasksHeight))
    }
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
    let hPad: CGFloat = grouped ? 16 : 20
    // "Seleccionar" in its project: a tap anywhere picks the task, and swipes and the menu are off.
    let selecting = nav.selectingTasksIn == task.projectId
    let picked = selecting && nav.selectedTasks.contains(task.id)

    HStack(alignment: .top, spacing: 0) {
      if let leadingTime {
        Text(leadingTime)
          .font(.subheadline.weight(.semibold))
          .monospacedDigit()
          .frame(width: 48, alignment: .leading)
          .padding(.leading, hPad)
          .padding(.vertical, vPad)
          .padding(.top, 2)
          .accessibilityHidden(true)
      }
      // Checkbox: its own wide, full-height tap target (the whole leading gutter), so completing
      // never needs precision and never opens the detail by accident.
      // A task with subtasks has a chevron there instead: it opens its subtasks in place, and the
      // task completes itself when the last one is checked (see `AppStore.toggleSubtask`).
      let hasSubtasks = !task.subtasks.isEmpty
      Button {
        if selecting {
          nav.toggleSelected(task.id)
        } else if hasSubtasks {
          withAnimation(.smooth(duration: 0.3)) { expanded.toggle() }
        } else {
          store.toggle(task.id)
        }
      } label: {
        Group {
          if selecting {
            selectionGlyph(picked)
          } else if hasSubtasks {
            chevronGlyph
          } else {
            checkboxGlyph(accent: accent)
          }
        }
        .padding(.leading, leadingTime == nil ? hPad : 12)
        .padding(.trailing, 12)
        .padding(.vertical, vPad)
        .frame(maxHeight: .infinity, alignment: .top)
        .contentShape(Rectangle())
      }
      .buttonStyle(.borderless)
      .accessibilityLabel(
        selecting
          ? task.title
          : hasSubtasks
          ? (expanded ? "Ocultar subtareas de \(task.title)" : "Mostrar subtareas de \(task.title)")
          : (task.done ? "Reabrir \(task.title)" : "Completar \(task.title)")
      )
      .accessibilityAddTraits(picked ? .isSelected : [])

      // The rest of the row opens the task detail.
      HStack(alignment: .top, spacing: 8) {
        VStack(alignment: .leading, spacing: 3) {
          Text(task.title)
            .font(.body)
            .strikethrough(task.done)
            .foregroundStyle(task.done ? .secondary : .primary)
            .fixedSize(horizontal: false, vertical: true)
          meta
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 1)
        .alignmentGuide(.listRowSeparatorLeading) { d in d[.leading] }


        if let assignee = store.profile(task.assignedTo) {
          Avatar(profile: assignee, size: 22)
            .frame(height: 24)
        }
      }
      .padding(.vertical, vPad)
      .padding(.trailing, hPad)
      .contentShape(Rectangle())
      .onTapGesture {
        if selecting { nav.toggleSelected(task.id) } else { nav.selectTask(task.id) }
      }
      .accessibilityElement(children: nav.split ? .contain : .combine)
      .accessibilityAddTraits(picked ? [.isButton, .isSelected] : .isButton)
      .accessibilityValue(task.done ? "Completada" : "Pendiente")
      .accessibilityHint(selecting ? "Seleccionar" : "Abrir detalles")
    }
    .fixedSize(horizontal: false, vertical: true)
    .opacity(task.id < 0 ? 0.6 : 1) // not confirmed by the server yet
    .listRowSeparator(expanded && !task.subtasks.isEmpty ? .hidden : .automatic, edges: .bottom)
    .listRowInsets(EdgeInsets())
    .listRowBackground(
      Group {
        if picked {
          Color.accentColor.opacity(0.10)
        } else if highlighted {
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
          grouped ? Color.a1CardBackground : Color.a1SurfaceBackground
        }
      }
    )
    .sensoryFeedback(.success, trigger: task.done) { _, done in done }
    .swipeToDelete(perform: selecting ? nil : {
      if let undo = store.delete(task.id) {
        nav.show("Tarea eliminada", actionTitle: "Deshacer", action: undo)
      }
    })
    .swipeActions(edge: .leading, allowsFullSwipe: true) {
      if quickActions && !task.done && !selecting {
        // First is what a full swipe does.
        Button { store.setDueDate(task.id, DueDates.today()) } label: {
          Label("Hoy", systemImage: "sun.max").labelStyle(.iconOnly)
        }
        .tint(.orange)
        Button { nav.sheet = .dueDate(task.id) } label: {
          Label("Fecha…", systemImage: "calendar").labelStyle(.iconOnly)
        }
        .tint(.blue)
        if let me = store.me?.id, (store.projects[task.projectId]?.members.count ?? 0) > 1 {
          let mine = task.assignedTo == me
          Button { store.setAssignee(task.id, mine ? nil : me) } label: {
            Label(mine ? "Quitarme" : "Asignarme", systemImage: mine ? "person.crop.circle.badge.xmark" : "person.crop.circle.badge.checkmark")
              .labelStyle(.iconOnly)
          }
          .tint(.purple)
        }
      }
    }
    .modifier(TaskContextMenu(task: task, enabled: !selecting))
  }

  private func selectionGlyph(_ picked: Bool) -> some View {
    Image(systemName: picked ? "checkmark.circle.fill" : "circle")
      .font(.system(size: 22, weight: .regular))
      .foregroundStyle(picked ? Color.accentColor : Color(.tertiaryLabel))
      .contentTransition(.symbolEffect(.replace))
      .frame(width: 24, height: 24)
  }

  private var chevronGlyph: some View {
    Image(systemName: "chevron.right")
      .font(.system(size: 15, weight: .semibold))
      .foregroundStyle(task.done ? Color(.tertiaryLabel) : Color.secondary)
      .rotationEffect(.degrees(expanded ? 90 : 0))
      .frame(width: 24, height: 24)
  }

  private func checkboxGlyph(accent: Color) -> some View {
    Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
      .font(.system(size: 22, weight: .regular))
      .foregroundStyle(task.done ? accent : Color(.tertiaryLabel))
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
    let showDue = leadingTime == nil && !task.done && (task.dueDate.map { !(hideTodayDue && DueDates.isToday($0) && task.dueTime == nil && !task.hasPendingReminder && task.recurrence == nil) } == true)
    let showPriority = !task.done && task.priority != .none
    let subTotal = task.subtasks.count
    let subDone = task.subtasks.filter(\.done).count
    let note = task.noteId.flatMap { store.notes[$0] }
    let tags = task.tags
    if showDue || showPriority || subTotal > 0 || project != nil || doneBy != nil || note != nil || !tags.isEmpty {
      HStack(spacing: 6) {
        if showDue, let due = task.dueDate {
          DueLabel(iso: due, dueTime: task.dueTime, hasReminder: task.hasPendingReminder, hasRecurrence: task.recurrence != nil)
        }
        if showPriority {
          if showDue {
            Text("·").font(.caption).foregroundStyle(.tertiary)
          }
          Text(task.priority.bangs)
            .font(.caption.weight(.bold))
            .foregroundStyle(task.priority.color)
        }
        if subTotal > 0 {
          if showDue || showPriority {
            Text("·").font(.caption).foregroundStyle(.tertiary)
          }
          Button {
            withAnimation(.smooth(duration: 0.3)) { expanded.toggle() }
          } label: {
            HStack(spacing: 3) {
              Image(systemName: "checklist")
                .font(.system(size: 10))
              Text("\(subDone)/\(subTotal)")
                .font(.caption.monospacedDigit())
              #if os(macOS)
              Image(systemName: "chevron.down")
                .font(.system(size: 8, weight: .semibold))
                .rotationEffect(.degrees(expanded ? 180 : 0))
              #endif
            }
            .foregroundStyle(Color.secondary)
            .padding(.vertical, 6)
            .padding(.horizontal, 6)
            .contentShape(Rectangle())
            .padding(.vertical, -6)
            .padding(.horizontal, -6)
          }
          .buttonStyle(.plain)
          .accessibilityLabel(expanded ? "Ocultar subtareas" : "Mostrar subtareas")
          .accessibilityIdentifier("task.subtasks.count")
          .accessibilityValue("\(subDone) de \(subTotal) completadas")
        }
        if let project {
          if showDue || showPriority || subTotal > 0 {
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
          if showDue || showPriority || subTotal > 0 || project != nil {
            Text("·").font(.caption).foregroundStyle(.tertiary)
          }
          // The note this task comes from (open it from the task's details).
          HStack(spacing: 3) {
            if let icon = note.icon { Text(icon).font(.caption2) } else { Image(systemName: "note.text").font(.system(size: 10)) }
            Text(note.title).font(.caption).lineLimit(1)
          }
          .foregroundStyle(.secondary)
        }
        if !tags.isEmpty {
          if showDue || showPriority || subTotal > 0 || project != nil || note != nil {
            Text("·").font(.caption).foregroundStyle(.tertiary)
          }
          TagPills(tags: tags, projectId: task.projectId)
        }
        if let doneBy {
          if showDue || showPriority || subTotal > 0 || project != nil || note != nil || !tags.isEmpty {
            Text("·").font(.caption).foregroundStyle(.tertiary)
          }
          Text("Completada por \(doneBy.name)").font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
      }
    }
  }
}

#if os(macOS)
/// Opens content like a drawer: its height grows from 0 to its measured size (so the list row
/// resizes smoothly) while it fades in, instead of being inserted and sliding over the row.
private struct Reveal: ViewModifier {
  let shown: Bool
  @Binding var height: CGFloat

  func body(content: Content) -> some View {
    content
      .fixedSize(horizontal: false, vertical: true)
      .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
      .frame(height: shown ? height : 0, alignment: .top)
      .clipped()
      .opacity(shown ? 1 : 0)
      .allowsHitTesting(shown)
      .accessibilityHidden(!shown)
  }
}

/// A task's subtasks listed under its row, each checkable in place. Checking the last one
/// completes the task (see `AppStore.toggleSubtask`).
private struct InlineSubtasks: View {
  @Environment(AppStore.self) private var store
  let task: TaskItem
  let accent: Color
  let leading: CGFloat
  let trailing: CGFloat

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(task.subtasks) { sub in
        Button { store.toggleSubtask(sub.id, in: task.id) } label: {
          HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: sub.done ? "checkmark.circle.fill" : "circle")
              .font(.system(size: 17))
              .foregroundStyle(sub.done ? accent : Color.secondary.opacity(0.6))
              .contentTransition(.symbolEffect(.replace))
            Text(sub.title)
              .font(.subheadline)
              .strikethrough(sub.done)
              .foregroundStyle(sub.done ? .secondary : .primary)
              .multilineTextAlignment(.leading)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
          .padding(.vertical, 7)
          .padding(.leading, leading)
          .padding(.trailing, trailing)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .opacity(sub.id < 0 ? 0.6 : 1)
        .sensoryFeedback(.selection, trigger: sub.done)
        .accessibilityLabel(sub.title)
        .accessibilityValue(sub.done ? "Completada" : "Pendiente")
      }
    }
  }
}

#endif

#if os(iOS)
/// One subtask as a list row of its own under its open task, lined up with the task's title.
/// Tapping it checks it off; checking the last one completes the task (`AppStore.toggleSubtask`).
private struct SubtaskRow: View {
  @Environment(AppStore.self) private var store
  @AppStorage("a1.density") private var densityRaw = AppDensity.comfortable.rawValue
  let task: TaskItem
  let subtask: Subtask
  let grouped: Bool
  let isLast: Bool

  var body: some View {
    let accent = store.projects[task.projectId]?.color?.color ?? Color.accentColor
    let compact = densityRaw == AppDensity.compact.rawValue
    let hPad: CGFloat = grouped ? 16 : 20
    let vPad: CGFloat = compact ? 8 : 11
    Button { store.toggleSubtask(subtask.id, in: task.id) } label: {
      HStack(alignment: .firstTextBaseline, spacing: 10) {
        Image(systemName: subtask.done ? "checkmark.circle.fill" : "circle")
          .font(.system(size: 18))
          .foregroundStyle(subtask.done ? accent : Color(.tertiaryLabel))
          .contentTransition(.symbolEffect(.replace))
        Text(subtask.title)
          .font(.subheadline)
          .strikethrough(subtask.done)
          .foregroundStyle(subtask.done ? .secondary : .primary)
          .multilineTextAlignment(.leading)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      .padding(.top, 6)
      .padding(.bottom, isLast ? vPad + 2 : 6)
      .padding(.leading, hPad + 36)
      .padding(.trailing, hPad)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .opacity(subtask.id < 0 ? 0.6 : 1)
    .sensoryFeedback(.selection, trigger: subtask.done)
    .accessibilityLabel(subtask.title)
    .accessibilityValue(subtask.done ? "Completada" : "Pendiente")
    .alignmentGuide(.listRowSeparatorLeading) { _ in hPad + 36 }
    .listRowSeparator(.hidden, edges: .top)
    .listRowSeparator(isLast ? .automatic : .hidden, edges: .bottom)
    .listRowInsets(EdgeInsets())
    .listRowBackground(grouped ? Color.a1CardBackground : Color.a1SurfaceBackground)
    .swipeToDelete { store.deleteSubtask(subtask.id, from: task.id) }
  }
}
#endif

/// The task's long-press menu, left off entirely while picking tasks: an empty `.contextMenu` still takes the
/// long press, and the list's drag to reorder never starts.
private struct TaskContextMenu: ViewModifier {
  let task: TaskItem
  let enabled: Bool

  func body(content: Content) -> some View {
    if enabled {
      content.contextMenu { TaskMenuItems(task: task) }
    } else {
      content
    }
  }
}

/// The task menu (web: the ⋯ on each task): Editar, Nota, Fecha ▸, Prioridad ▸, Tags ▸, Asignar a ▸, Mover a ▸, Eliminar.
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
      #if os(iOS)
      if nav.projectOnScreen == task.projectId && !task.done {
        Button { nav.startSelectingTasks(in: task.projectId, with: task.id) } label: {
          Label("Seleccionar", systemImage: "checkmark.circle")
        }
      }
      #endif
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
            let lbl = p == .none ? "Ninguna" : p.label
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
      // "Nuevo tag…" and "Colores de tags…" open from the screen's tag sheet host once the menu closes.
      TagsMenu(tags: task.tags, projectId: task.projectId) { tag, add in
        store.setTag(.task(task.id), tag, add: add)
      } label: {
        Label("Tags", systemImage: "tag")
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
