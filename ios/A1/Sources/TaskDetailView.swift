import A1Kit
import SwiftUI

/// Compact, native task editor:
/// - iPhone / narrow iPad: opens at `.medium` for quick edits (title, due date, assignee, priority, project)
///   and expands to `.large` automatically when the task has subtasks or when choosing "Agregar subtarea".
/// - "Agregar subtarea" and "Eliminar tarea" live in the ⋯ menu next to ✓, so the form stays clean.
/// - iPad (regular width) & macOS: docks in the trailing inspector column.
struct TaskDetailView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let taskId: TaskID
  #if os(iOS)
  var sheetDetent: Binding<PresentationDetent>?
  #endif

  private enum Field: Hashable { case title, subtask }

  @State private var titleDraft = ""
  @State private var subtaskDraft = ""
  @State private var addingSubtask = false
  @State private var showDueSheet = false
  @State private var loaded = false
  @State private var dirtyTitle = false
  @State private var debounceTask: Task<Void, Never>?
  @FocusState private var focusedField: Field?

  var body: some View {
    if let task = store.tasks[taskId], let project = store.projects[task.projectId] {
      container(task: task, project: project)
        .onAppear {
          loadInitial(task)
          applyPendingFocus()
        }
        .onDisappear {
          flushEdits()
        }
        .onChange(of: nav.detailFocusToken) { _, _ in
          applyPendingFocus()
        }
        .onChange(of: task.title) { _, incoming in
          if focusedField != .title && !dirtyTitle && incoming != titleDraft {
            titleDraft = incoming
          }
        }
        .onChange(of: focusedField) { old, _ in
          if old == .title { flushTitle() }
        }
        .sheet(isPresented: $showDueSheet) {
          DueDateSheet(taskId: task.id)
            .presentationSizing(.form)
        }
    } else {
      ContentUnavailableView("Esta tarea ya no existe", systemImage: "trash")
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.a1SurfaceBackground)
    }
  }

  @ViewBuilder
  private func container(task: TaskItem, project: TaskProject) -> some View {
    #if os(iOS)
    NavigationStack {
      formContent(task: task, project: project)
        .navigationTitle("Tarea")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button {
              close()
            } label: {
              Image(systemName: "xmark")
            }
            .accessibilityLabel("Cerrar detalles")
            .accessibilityIdentifier("detail.close")
          }
          ToolbarItem(placement: .topBarTrailing) {
            actionsMenu(task: task)
          }
          ToolbarSpacer(.fixed, placement: .topBarTrailing)
          ToolbarItem(placement: .confirmationAction) {
            Button(role: .confirm) {
              close()
            } label: {
              Image(systemName: "checkmark")
            }
            .accessibilityLabel("Listo")
          }
        }
    }
    #else
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Button {
          close()
        } label: {
          Image(systemName: "xmark")
            .font(.system(size: 12, weight: .bold))
            .foregroundStyle(.secondary)
            .frame(width: 26, height: 26)
            .background(Color.primary.opacity(0.07), in: Circle())
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .help("Cerrar detalles (Esc)")
        .accessibilityLabel("Cerrar detalles")
        .accessibilityIdentifier("detail.close")

        Text("Tarea")
          .font(.headline)
          .frame(maxWidth: .infinity)

        actionsMenu(task: task)
          .frame(width: 26, height: 26)
      }
      .padding(.horizontal, 16)
      .padding(.vertical, 12)

      Divider()

      formContent(task: task, project: project)
    }
    #endif
  }

  private func formContent(task: TaskItem, project: TaskProject) -> some View {
    let shared = project.members.count > 1

    return Form {
      // MARK: Title + checkbox
      Section {
        HStack(alignment: .firstTextBaseline, spacing: 11) {
          Button { store.toggle(task.id) } label: {
            Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
              .font(.system(size: 22))
              .foregroundStyle(task.done ? Color.accentColor : Color.secondary.opacity(0.65))
              .contentTransition(.symbolEffect(.replace))
          }
          .buttonStyle(.plain)
          .accessibilityLabel(task.done ? "Reabrir" : "Completar")

          TextField("Título", text: $titleDraft, axis: .vertical)
            .textFieldStyle(.plain)
            .font(.title3.weight(.semibold))
            .strikethrough(task.done)
            .foregroundStyle(task.done ? .secondary : .primary)
            .focused($focusedField, equals: .title)
            .submitLabel(.done)
            .onChange(of: titleDraft) { _, newValue in
              guard loaded else { return }
              if newValue.contains("\n") {
                titleDraft = newValue.replacingOccurrences(of: "\n", with: " ")
                flushTitle()
                focusedField = nil
                return
              }
              dirtyTitle = true
              scheduleSave()
            }
            .onSubmit {
              flushTitle()
              focusedField = nil
            }
        }
        .padding(.vertical, 2)
      }

      // MARK: Primary task actions (due date, assignee, priority, project, tags)
      Section {
        dueDateRow(task: task)
        if shared {
          assigneeRow(task: task, project: project)
        }
        priorityRow(task: task)
        projectRow(task: task, currentProject: project)
        TagsRow(tags: task.tags, projectId: project.id) { tag, add in
          store.setTag(.task(task.id), tag, add: add)
        }
      }

      // MARK: Subtasks (hidden until there are some, or "Agregar subtarea" in ⋯)
      subtasksSection(task: task)

      // MARK: Quiet footer
      Section {
      } footer: {
        Text("\(activityLine(task: task, shared: shared)) · \(accessSummary(project: project))")
      }
    }
    .a1FormStyle()
    #if os(iOS)
    .listSectionSpacing(.compact)
    #endif
  }

  // MARK: Primary property rows

  private func dueDateRow(task: TaskItem) -> some View {
    let dueLabel: String? = task.dueDate.map { iso in
      let base = formatDueShort(iso)
      return task.dueTime.map { "\(base) · \($0)" } ?? base
    }
    let tint: Color = {
      guard let due = task.dueDate, !task.done else { return dueLabel == nil ? .secondary : .primary }
      if DueDates.isOverdue(due) { return .red }
      if DueDates.isToday(due) { return .accentColor }
      return .primary
    }()

    return LabeledContent {
      Menu {
        Button("Hoy") { store.setDueDate(task.id, DueDates.today()) }
        Button("Mañana") { store.setDueDate(task.id, DueDates.addingDays(1)) }
        Button("Próxima semana") { store.setDueDate(task.id, DueDates.addingDays(7)) }
        Button("Hora, aviso y repetir…") { showDueSheet = true }
        if task.dueDate != nil || task.recurrence != nil {
          Divider()
          Button("Quitar fecha", systemImage: "xmark", role: .destructive) {
            store.setSchedule(task.id, dueDate: nil, dueTime: nil, recurrence: nil, reminders: [])
          }
        }
      } label: {
        HStack(spacing: 5) {
          Text(dueLabel ?? "Sin fecha")
            .foregroundStyle(tint)
            .lineLimit(1)
          if task.hasPendingReminder {
            Image(systemName: "bell.fill")
              .font(.caption2)
              .foregroundStyle(tint)
          }
          if task.recurrence != nil {
            Image(systemName: "repeat")
              .font(.caption2.weight(.semibold))
              .foregroundStyle(tint)
          }
          menuChevron
        }
      }
      #if os(macOS)
      .menuStyle(.borderlessButton)
      .menuIndicator(.hidden)
      .fixedSize()
      #endif
      .accessibilityLabel(dueLabel.map { "Fecha límite: \($0)" } ?? "Fecha límite")
    } label: {
      Label("Fecha límite", systemImage: "calendar")
    }
  }

  private func assigneeRow(task: TaskItem, project: TaskProject) -> some View {
    let assignee = store.profile(task.assignedTo)
    let isAssigned = task.assignedTo != nil

    return LabeledContent {
      Menu {
        ForEach(project.members) { m in
          Button {
            store.setAssignee(task.id, task.assignedTo == m.id ? nil : m.id)
          } label: {
            let label = m.id == store.me?.id ? "\(m.name) (vos)" : m.name
            if task.assignedTo == m.id {
              Label(label, systemImage: "checkmark")
            } else {
              Text(label)
            }
          }
        }
        if isAssigned {
          Divider()
          Button("Quitar asignación", systemImage: "xmark") {
            store.setAssignee(task.id, nil)
          }
        }
      } label: {
        HStack(spacing: 6) {
          if let assignee {
            Avatar(profile: assignee, size: 20)
            Text(assignee.name)
              .foregroundStyle(.primary)
              .lineLimit(1)
          } else if isAssigned {
            Text("Usuario eliminado")
              .foregroundStyle(.secondary)
          } else {
            Text("Sin asignar")
              .foregroundStyle(.secondary)
          }
          menuChevron
        }
      }
      #if os(macOS)
      .menuStyle(.borderlessButton)
      .menuIndicator(.hidden)
      .fixedSize()
      #endif
      .accessibilityLabel(assignee.map { "Asignada a \($0.name)" } ?? "Asignar a")
    } label: {
      Label("Asignar a", systemImage: "person")
    }
  }

  private func priorityRow(task: TaskItem) -> some View {
    Picker(selection: Binding(
      get: { task.priority },
      set: { store.setPriority(task.id, $0) }
    )) {
      ForEach([TaskPriority.none, .low, .medium, .high], id: \.rawValue) { p in
        Text(p == .none ? "Ninguna" : p.label).tag(p)
      }
    } label: {
      Label("Prioridad", systemImage: "flag")
    }
    .pickerStyle(.menu)
    .tint(.secondary)
  }

  private func projectRow(task: TaskItem, currentProject: TaskProject) -> some View {
    let available = store.orderedProjects.contains(where: { $0.id == currentProject.id })
      ? store.orderedProjects
      : [currentProject] + store.orderedProjects

    return LabeledContent {
      Menu {
        ForEach(available) { target in
          Button {
            guard target.id != task.projectId else { return }
            store.move(task.id, to: target.id)
            nav.show("Se movió a “\(target.name)”")
          } label: {
            if target.id == currentProject.id {
              Label(target.displayName, systemImage: "checkmark")
            } else {
              Text(target.displayName)
            }
          }
        }
      } label: {
        HStack(spacing: 6) {
          ProjectBadge(project: currentProject, size: 18)
          Text(currentProject.name)
            .foregroundStyle(.primary)
            .lineLimit(1)
          menuChevron
        }
      }
      #if os(macOS)
      .menuStyle(.borderlessButton)
      .menuIndicator(.hidden)
      .fixedSize()
      #endif
      .disabled(available.count <= 1)
      .accessibilityLabel("Proyecto: \(currentProject.name)")
    } label: {
      Label("Proyecto", systemImage: "folder")
    }
  }

  private var menuChevron: some View {
    Image(systemName: "chevron.up.chevron.down")
      .font(.caption2)
      .foregroundStyle(.tertiary)
  }

  // MARK: Subtasks

  @ViewBuilder
  private func subtasksSection(task: TaskItem) -> some View {
    let total = task.subtasks.count
    let doneCount = task.subtasks.filter(\.done).count

    if total > 0 || addingSubtask {
      Section {
        if total > 0 {
          ProgressView(value: Double(doneCount), total: Double(total))
            .tint(.green)
          ForEach(task.subtasks) { sub in
            HStack(spacing: 10) {
              Button { store.toggleSubtask(sub.id, in: task.id) } label: {
                Image(systemName: sub.done ? "checkmark.circle.fill" : "circle")
                  .font(.system(size: 18))
                  .foregroundStyle(sub.done ? Color.accentColor : Color.secondary.opacity(0.65))
              }
              .buttonStyle(.plain)

              Text(sub.title)
                .font(.body)
                .strikethrough(sub.done)
                .foregroundStyle(sub.done ? .secondary : .primary)
                .frame(maxWidth: .infinity, alignment: .leading)

              Menu {
                Button {
                  store.promoteSubtask(sub.id, from: task.id)
                  nav.show("Convertida en tarea")
                } label: {
                  Label("Convertir en tarea", systemImage: "arrow.up.right.square")
                }
                Button(role: .destructive) {
                  store.deleteSubtask(sub.id, from: task.id)
                } label: {
                  Label("Eliminar", systemImage: "trash")
                }
              } label: {
                Image(systemName: "ellipsis")
                  .font(.subheadline)
                  .foregroundStyle(.secondary)
                  .frame(width: 28, height: 24, alignment: .trailing)
                  .contentShape(Rectangle())
              }
              #if os(macOS)
              .menuStyle(.borderlessButton)
              .menuIndicator(.hidden)
              .fixedSize()
              #endif
              .accessibilityLabel("Opciones de subtarea")
            }
            .contextMenu {
              Button {
                store.promoteSubtask(sub.id, from: task.id)
                nav.show("Convertida en tarea")
              } label: {
                Label("Convertir en tarea", systemImage: "arrow.up.right.square")
              }
              Button(role: .destructive) {
                store.deleteSubtask(sub.id, from: task.id)
              } label: {
                Label("Eliminar", systemImage: "trash")
              }
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
              Button(role: .destructive) {
                store.deleteSubtask(sub.id, from: task.id)
              } label: {
                Label("Eliminar", systemImage: "trash")
              }
            }
          }
        }

        HStack(spacing: 8) {
          Image(systemName: "plus")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
          TextField("Nueva subtarea…", text: $subtaskDraft)
            .textFieldStyle(.plain)
            .focused($focusedField, equals: .subtask)
            .submitLabel(.next)
            .onSubmit { submitSubtask(for: task) }
          // A visible way to add (return also works), shown once there's something to add.
          if !subtaskDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            Button { submitSubtask(for: task) } label: {
              Image(systemName: "plus.circle.fill")
                .font(.title3)
                .foregroundStyle(Color.accentColor)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Agregar")
            .accessibilityIdentifier("subtask.add")
          }
        }
      } header: {
        HStack {
          Text("Subtareas")
          Spacer()
          if total > 0 {
            Text("\(doneCount) de \(total)")
              .font(.caption)
              .foregroundStyle(.secondary)
          }
        }
      }
    }
  }

  /// ⋯ next to ✓: the task's less frequent actions.
  private func actionsMenu(task: TaskItem) -> some View {
    Menu {
      Button(action: startAddingSubtask) {
        Label("Agregar subtarea", systemImage: "plus")
      }
      Divider()
      Button(role: .destructive) {
        deleteTask(task)
      } label: {
        Label("Eliminar tarea", systemImage: "trash")
      }
    } label: {
      #if os(iOS)
      Image(systemName: "ellipsis")
      #else
      Image(systemName: "ellipsis")
        .font(.system(size: 12, weight: .bold))
        .foregroundStyle(.secondary)
        .frame(width: 26, height: 26)
        .background(Color.primary.opacity(0.07), in: Circle())
        .contentShape(Circle())
      #endif
    }
    #if os(macOS)
    .menuStyle(.borderlessButton)
    .menuIndicator(.hidden)
    .fixedSize()
    .help("Más acciones")
    #endif
    .accessibilityLabel("Más acciones")
    .accessibilityIdentifier("detail.more")
  }

  /// Shows the subtasks section (growing the sheet) with the cursor in "Nueva subtarea…".
  private func startAddingSubtask() {
    addingSubtask = true
    #if os(iOS)
    withAnimation(.easeInOut(duration: 0.25)) {
      sheetDetent?.wrappedValue = .large
    }
    #endif
    Task { @MainActor in focusedField = .subtask }
  }

  /// Adds the subtask and keeps the cursor in the field for the next one (like Reminders); an empty
  /// return ends the list and closes the keyboard.
  private func submitSubtask(for task: TaskItem) {
    let clean = subtaskDraft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !clean.isEmpty else {
      focusedField = nil
      return
    }
    subtaskDraft = ""
    store.addSubtask(clean, to: task.id)
    Task { @MainActor in focusedField = .subtask }
  }

  // MARK: Persistence & lifecycle

  private func close() {
    flushEdits()
    nav.selectTask(nil)
  }

  private func loadInitial(_ task: TaskItem) {
    guard !loaded else { return }
    titleDraft = task.title
    loaded = true
  }

  private func applyPendingFocus() {
    guard let target = nav.detailFocusField else { return }
    nav.detailFocusField = nil
    Task { @MainActor in
      switch target {
      case .title: focusedField = .title
      }
    }
  }

  private func scheduleSave() {
    debounceTask?.cancel()
    debounceTask = Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(550))
      guard !Task.isCancelled else { return }
      flushEdits()
    }
  }

  private func flushTitle() {
    guard loaded, dirtyTitle, let current = store.tasks[taskId] else { return }
    dirtyTitle = false
    let cleaned = titleDraft.trimmingCharacters(in: .whitespacesAndNewlines)
    if cleaned.isEmpty {
      titleDraft = current.title
      return
    }
    if cleaned != current.title {
      store.rename(taskId, to: cleaned)
    }
  }

  private func flushEdits() {
    debounceTask?.cancel()
    debounceTask = nil
    flushTitle()
  }

  private func deleteTask(_ task: TaskItem) {
    debounceTask?.cancel()
    dirtyTitle = false
    nav.selectTask(nil)
    if let undo = store.delete(task.id) {
      nav.show("Tarea eliminada", actionTitle: "Deshacer", action: undo)
    }
  }

  // MARK: Formatting helpers

  private func accessSummary(project: TaskProject) -> String {
    guard project.members.count > 1 else { return "Privada" }
    return "Compartida (\(project.members.count) personas)"
  }

  private func activityLine(task: TaskItem, shared: Bool) -> String {
    let created = Date(timeIntervalSince1970: task.createdAt / 1000)
    let sameYear = Calendar.current.component(.year, from: created) == Calendar.current.component(.year, from: .now)
    let dateText = created.formatted(
      sameYear
        ? .dateTime.day().month(.abbreviated).locale(.app)
        : .dateTime.day().month(.abbreviated).year().locale(.app)
    )
    if task.done {
      let who = store.profile(task.completedBy)?.name ?? "Usuario eliminado"
      return "Completada por \(who) · \(dateText)"
    }
    if let via = task.createdVia {
      return "Agregada por \(via) · \(dateText)"
    }
    if shared || (task.createdBy != nil && task.createdBy != store.me?.id) {
      let who = store.profile(task.createdBy)?.name ?? "Usuario eliminado"
      return "Agregada por \(who) · \(dateText)"
    }
    return "Creada el \(dateText)"
  }

  private func formatDueShort(_ iso: String) -> String {
    if DueDates.isToday(iso) { return "Hoy" }
    guard let date = DueDates.date(iso) else { return iso }
    let cal = Calendar.current
    if cal.isDateInTomorrow(date) { return "Mañana" }
    if cal.isDateInYesterday(date) { return "Ayer" }
    let sameYear = cal.component(.year, from: date) == cal.component(.year, from: .now)
    let formatted = date.formatted(
      sameYear
        ? .dateTime.day().month(.abbreviated).locale(.app)
        : .dateTime.day().month(.abbreviated).year().locale(.app)
    )
    return DueDates.isOverdue(iso) ? "Vencida · \(formatted)" : formatted
  }
}
