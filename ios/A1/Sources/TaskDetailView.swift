import A1Kit
import SwiftUI

/// Superlist-style expandable Task Detail Inspector:
/// - macOS & iPad (regular width): docks as a trailing inspector column beside the task project.
/// - iPad (narrow) & iPhone: adapts smoothly to a sheet so task details are always comfortable to edit.
struct TaskDetailView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let taskId: TaskID

  @State private var titleDraft = ""
  @State private var notesDraft = ""
  @State private var subtaskDraft = ""
  @State private var loaded = false
  @State private var dirtyTitle = false
  @State private var dirtyNotes = false
  @State private var debounceTask: Task<Void, Never>?
  @FocusState private var focusedField: Nav.DetailFocusField?

  var body: some View {
    if let task = store.tasks[taskId], let project = store.projects[task.projectId] {
      detailContent(task: task, project: project)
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
        .onChange(of: task.notes) { _, incoming in
          let text = incoming ?? ""
          if focusedField != .notes && !dirtyNotes && text != notesDraft {
            notesDraft = text
          }
        }
        .onChange(of: focusedField) { old, _ in
          if old == .title { flushTitle() }
          if old == .notes { flushNotes() }
        }
    } else {
      ContentUnavailableView("Esta tarea ya no existe", systemImage: "trash")
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.a1SurfaceBackground)
    }
  }

  private func detailContent(task: TaskItem, project: TaskProject) -> some View {
    let shared = project.members.count > 1
    let links = extractLinks(notesDraft)

    return VStack(spacing: 0) {
      // MARK: Header zone (tinted surface, close button, avatars/menu, large editable title, metadata pills)
      VStack(alignment: .leading, spacing: 14) {
        HStack(spacing: 8) {
          Button {
            flushEdits()
            nav.selectTask(nil)
          } label: {
            Image(systemName: "xmark")
              .font(.system(size: 12, weight: .bold))
              .foregroundStyle(.secondary)
              .frame(width: 28, height: 28)
              .background(Color.primary.opacity(0.07), in: Circle())
              .contentShape(Circle())
          }
          .buttonStyle(.plain)
          .help("Cerrar detalles (Esc)")
          .accessibilityLabel("Cerrar detalles")
          .accessibilityIdentifier("detail.close")

          Spacer()

          if shared {
            Button { nav.sheet = .share(project.id) } label: {
              HStack(spacing: -6) {
                ForEach(project.members.prefix(3)) { m in
                  Avatar(profile: m, size: 22)
                    .overlay(Circle().stroke(Color.a1DetailHeaderBackground, lineWidth: 2))
                }
                if project.members.count > 3 {
                  Text("+\(project.members.count - 3)")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(.secondary)
                    .frame(width: 22, height: 22)
                    .background(Color.a1TertiaryFill, in: Circle())
                    .overlay(Circle().stroke(Color.a1DetailHeaderBackground, lineWidth: 2))
                }
              }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(accessSummary(project: project))
          }

          Menu {
            Button {
              store.toggle(task.id)
            } label: {
              Label(task.done ? "Reabrir" : "Completar",
                    systemImage: task.done ? "arrow.uturn.backward.circle" : "checkmark.circle")
            }
            Button {
              nav.sheet = .share(project.id)
            } label: {
              Label("Compartir", systemImage: "square.and.arrow.up")
            }
            Divider()
            Button(role: .destructive) {
              deleteTask(task)
            } label: {
              Label("Eliminar", systemImage: "trash")
            }
          } label: {
            Image(systemName: "ellipsis")
              .font(.system(size: 13, weight: .semibold))
              .foregroundStyle(.secondary)
              .frame(width: 28, height: 28)
              .background(Color.primary.opacity(0.05), in: Circle())
              .contentShape(Circle())
          }
          #if os(macOS)
          .menuStyle(.borderlessButton)
          .menuIndicator(.hidden)
          .fixedSize()
          #endif
          .accessibilityLabel("Opciones de la tarea")
        }

        // Large checkbox + multiline editable title
        HStack(alignment: .firstTextBaseline, spacing: 11) {
          Button { store.toggle(task.id) } label: {
            Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
              .font(.system(size: 22))
              .foregroundStyle(task.done ? Color.accentColor : (task.priority == .none ? Color.secondary.opacity(0.65) : task.priority.color))
              .contentTransition(.symbolEffect(.replace))
          }
          .buttonStyle(.plain)
          .accessibilityLabel(task.done ? "Reabrir" : "Completar")

          TextField("Título", text: $titleDraft, axis: .vertical)
            .textFieldStyle(.plain)
            .font(.system(size: 20, weight: .bold))
            .strikethrough(task.done)
            .foregroundStyle(task.done ? .secondary : .primary)
            .focused($focusedField, equals: .title)
            .onChange(of: titleDraft) { _, newValue in
              guard loaded else { return }
              if newValue.contains("\n") {
                titleDraft = newValue.replacingOccurrences(of: "\n", with: " ")
                flushTitle()
                focusedField = .notes
                return
              }
              dirtyTitle = true
              scheduleSave()
            }
            .onSubmit {
              flushTitle()
              focusedField = .notes
            }
        }

        // Interactive Superlist-style metadata pills
        DetailFlowLayout(spacing: 8) {
          projectChip(task: task, currentProject: project)
          if let noteId = task.noteId, let note = store.notes[noteId] {
            // The note this task is a checkbox line of.
            Button {
              nav.selectTask(nil)
              nav.openNote(noteId)
            } label: {
              HStack(spacing: 5) {
                if let icon = note.icon { Text(icon).font(.caption) } else { Image(systemName: "note.text").font(.system(size: 11)) }
                Text(note.title).font(.system(size: 12.5, weight: .medium)).lineLimit(1)
              }
              .modifier(DetailChipStyle(filled: false, tint: .primary))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Abrir nota: \(note.title)")
          }
          dueDateChip(task: task)
          priorityChip(task: task)
          if shared {
            assigneeChip(task: task, project: project)
          }
        }
      }
      .padding(.horizontal, 20)
      .padding(.top, 16)
      .padding(.bottom, 16)
      .background(Color.a1DetailHeaderBackground)

      Divider()

      // MARK: Subtasks + spacious notes body
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          subtasksSection(task: task)

          Divider()

          TextField("Agregá notas, detalles o enlaces…", text: $notesDraft, axis: .vertical)
            .textFieldStyle(.plain)
            .font(.system(size: 14.5))
            .lineSpacing(4)
            .lineLimit(6...)
            .frame(maxWidth: .infinity, minHeight: 160, alignment: .topLeading)
            .focused($focusedField, equals: .notes)
            .onChange(of: notesDraft) { _, _ in
              guard loaded else { return }
              dirtyNotes = true
              scheduleSave()
            }

          if !links.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
              Divider()
              Text("ENLACES")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(.secondary)
              DetailFlowLayout(spacing: 6) {
                ForEach(links, id: \.absoluteString) { url in
                  Link(destination: url) {
                    HStack(spacing: 5) {
                      Image(systemName: "arrow.up.right.square")
                        .font(.system(size: 11))
                        .foregroundStyle(.secondary)
                      Text(formatLinkLabel(url))
                        .font(.system(size: 12.5, weight: .medium))
                        .lineLimit(1)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: 8))
                  }
                  .buttonStyle(.plain)
                }
              }
            }
          }
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 18)
        .frame(maxWidth: .infinity, minHeight: 240, alignment: .topLeading)
        .contentShape(Rectangle())
        .onTapGesture {
          if focusedField != .notes { focusedField = .notes }
        }
      }
      .background(Color.a1SurfaceBackground)

      Divider()

      // MARK: Quiet footer (access + activity + quick delete)
      HStack(spacing: 12) {
        VStack(alignment: .leading, spacing: 2) {
          Text(accessSummary(project: project))
            .font(.system(size: 12))
            .foregroundStyle(.secondary)
            .lineLimit(1)
          Text(activityLine(task: task, shared: shared))
            .font(.system(size: 11))
            .foregroundStyle(.tertiary)
            .lineLimit(1)
        }
        Spacer(minLength: 4)
        Button(role: .destructive) {
          deleteTask(task)
        } label: {
          Image(systemName: "trash")
            .font(.system(size: 13))
            .foregroundStyle(.red)
            .frame(width: 28, height: 28)
            .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .help("Eliminar")
        .accessibilityLabel("Eliminar")
      }
      .padding(.horizontal, 20)
      .padding(.vertical, 12)
      .background(Color.a1DetailHeaderBackground.opacity(0.65))
    }
    .background(Color.a1SurfaceBackground)
  }

  // MARK: Metadata chips

  private func projectChip(task: TaskItem, currentProject: TaskProject) -> some View {
    let available = store.orderedProjects.contains(where: { $0.id == currentProject.id })
      ? store.orderedProjects
      : [currentProject] + store.orderedProjects

    return Menu {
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
        ProjectBadge(project: currentProject, size: 16)
        Text(currentProject.name)
          .font(.system(size: 12.5, weight: .medium))
          .lineLimit(1)
      }
      .modifier(DetailChipStyle(filled: true, tint: .primary))
    }
    #if os(macOS)
    .menuStyle(.borderlessButton)
    .menuIndicator(.hidden)
    .fixedSize()
    #endif
    .accessibilityLabel("Proyecto: \(currentProject.name)")
  }

  private func subtasksSection(task: TaskItem) -> some View {
    let total = task.subtasks.count
    let doneCount = task.subtasks.filter(\.done).count
    return VStack(alignment: .leading, spacing: 8) {
      if total > 0 {
        HStack {
          Text("SUBTAREAS")
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.secondary)
          Spacer()
          Text("\(doneCount) de \(total)")
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(.secondary)
        }
        ProgressView(value: Double(doneCount), total: Double(total))
          .tint(.green)
        ForEach(task.subtasks) { sub in
          HStack(spacing: 9) {
            Button { store.toggleSubtask(sub.id, in: task.id) } label: {
              Image(systemName: sub.done ? "checkmark.circle.fill" : "circle")
                .font(.system(size: 16))
                .foregroundStyle(sub.done ? Color.accentColor : Color.secondary.opacity(0.65))
            }
            .buttonStyle(.plain)
            Text(sub.title)
              .font(.system(size: 14))
              .strikethrough(sub.done)
              .foregroundStyle(sub.done ? .secondary : .primary)
              .frame(maxWidth: .infinity, alignment: .leading)
            Button {
              store.promoteSubtask(sub.id, from: task.id)
              nav.show("Convertida en tarea")
            } label: {
              Image(systemName: "arrow.up.right")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .help("Convertir en tarea")
            Button(role: .destructive) {
              store.deleteSubtask(sub.id, from: task.id)
            } label: {
              Image(systemName: "xmark")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
            .help("Eliminar subtarea")
          }
          .padding(.vertical, 2)
        }
      }

      HStack(spacing: 8) {
        Image(systemName: "plus")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(.secondary)
        TextField("Agregar subtarea…", text: $subtaskDraft)
          .textFieldStyle(.plain)
          .font(.system(size: 13.5))
          .onSubmit {
            let clean = subtaskDraft.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !clean.isEmpty else { return }
            subtaskDraft = ""
            store.addSubtask(clean, to: task.id)
          }
      }
      .padding(.vertical, 2)
    }
  }

  private func priorityChip(task: TaskItem) -> some View {
    let active = task.priority != .none
    return Menu {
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
      HStack(spacing: 5) {
        if !active {
          Image(systemName: "flag")
            .font(.system(size: 11.5))
        }
        Text(active ? "\(task.priority.bangs) \(task.priority.label)" : "Prioridad")
          .font(.system(size: 12.5, weight: .medium))
          .lineLimit(1)
      }
      .modifier(DetailChipStyle(filled: active, tint: active ? task.priority.color : .secondary))
    }
    #if os(macOS)
    .menuStyle(.borderlessButton)
    .menuIndicator(.hidden)
    .fixedSize()
    #endif
    .accessibilityLabel("Prioridad: \(task.priority.label)")
  }

  private func dueDateChip(task: TaskItem) -> some View {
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

    return Menu {
      Button("Hoy") { store.setDueDate(task.id, DueDates.today()) }
      Button("Mañana") { store.setDueDate(task.id, DueDates.addingDays(1)) }
      Button("Próxima semana") { store.setDueDate(task.id, DueDates.addingDays(7)) }
      Button("Hora, aviso y repetir…") { nav.sheet = .dueDate(task.id) }
      if task.dueDate != nil || task.recurrence != nil {
        Divider()
        Button("Quitar fecha", systemImage: "xmark", role: .destructive) {
          store.setSchedule(task.id, dueDate: nil, dueTime: nil, recurrence: nil, reminders: [])
        }
      }
    } label: {
      HStack(spacing: 5) {
        Image(systemName: "calendar")
          .font(.system(size: 12))
        Text(dueLabel ?? "Fecha límite")
          .font(.system(size: 12.5, weight: .medium))
          .lineLimit(1)
        if task.hasPendingReminder {
          Image(systemName: "bell.fill")
            .font(.system(size: 10))
        }
        if task.recurrence != nil {
          Image(systemName: "repeat")
            .font(.system(size: 10, weight: .semibold))
        }
      }
      .modifier(DetailChipStyle(filled: dueLabel != nil || task.recurrence != nil, tint: tint))
    }
    #if os(macOS)
    .menuStyle(.borderlessButton)
    .menuIndicator(.hidden)
    .fixedSize()
    #endif
    .accessibilityLabel(dueLabel.map { "Fecha límite: \($0)" } ?? "Fecha límite")
  }

  private func assigneeChip(task: TaskItem, project: TaskProject) -> some View {
    let assignee = store.profile(task.assignedTo)
    let isAssigned = task.assignedTo != nil

    return Menu {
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
          Avatar(profile: assignee, size: 16)
          Text(assignee.name)
            .font(.system(size: 12.5, weight: .medium))
            .lineLimit(1)
        } else if isAssigned {
          Image(systemName: "person.crop.circle")
            .font(.system(size: 13))
          Text("Usuario eliminado")
            .font(.system(size: 12.5, weight: .medium))
            .lineLimit(1)
        } else {
          Image(systemName: "person")
            .font(.system(size: 12))
          Text("Responsable")
            .font(.system(size: 12.5, weight: .medium))
            .lineLimit(1)
        }
      }
      .modifier(DetailChipStyle(filled: isAssigned, tint: isAssigned ? .primary : .secondary))
    }
    #if os(macOS)
    .menuStyle(.borderlessButton)
    .menuIndicator(.hidden)
    .fixedSize()
    #endif
    .accessibilityLabel(assignee.map { "Asignada a \($0.name)" } ?? "Responsable")
  }

  // MARK: Persistence & lifecycle

  private func loadInitial(_ task: TaskItem) {
    guard !loaded else { return }
    titleDraft = task.title
    notesDraft = task.notes ?? ""
    loaded = true
  }

  private func applyPendingFocus() {
    guard let target = nav.detailFocusField else { return }
    nav.detailFocusField = nil
    Task { @MainActor in
      focusedField = target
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

  private func flushNotes() {
    guard loaded, dirtyNotes, store.tasks[taskId] != nil else { return }
    dirtyNotes = false
    store.setNotes(taskId, notesDraft)
  }

  private func flushEdits() {
    debounceTask?.cancel()
    debounceTask = nil
    flushTitle()
    flushNotes()
  }

  private func deleteTask(_ task: TaskItem) {
    debounceTask?.cancel()
    dirtyTitle = false
    dirtyNotes = false
    nav.selectTask(nil)
    if let undo = store.delete(task.id) {
      nav.show("Tarea eliminada", actionTitle: "Deshacer", action: undo)
    }
  }

  // MARK: Formatting helpers

  private func accessSummary(project: TaskProject) -> String {
    guard project.members.count > 1 else { return "Solo vos tenés acceso a esta tarea" }
    let peers = project.members.filter { $0.id != store.me?.id }
    if peers.count == 1 { return "\(peers[0].name) tiene acceso a esta tarea" }
    if peers.count == 2 { return "\(peers[0].name) y \(peers[1].name) tienen acceso a esta tarea" }
    return "\(project.members.count) personas tienen acceso a esta tarea"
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

  private func extractLinks(_ text: String) -> [URL] {
    guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return [] }
    let range = NSRange(text.startIndex..<text.endIndex, in: text)
    var seen = Set<String>()
    var results: [URL] = []
    for match in detector.matches(in: text, options: [], range: range) {
      guard let url = match.url,
            let scheme = url.scheme?.lowercased(),
            scheme == "http" || scheme == "https",
            seen.insert(url.absoluteString).inserted else { continue }
      results.append(url)
      if results.count >= 6 { break }
    }
    return results
  }

  private func formatLinkLabel(_ url: URL) -> String {
    let host = (url.host ?? url.absoluteString).replacingOccurrences(of: "^www\\.", with: "", options: .regularExpression)
    let path = url.path == "/" ? "" : url.path
    let combined = "\(host)\(path)"
    return combined.count > 38 ? "\(combined.prefix(37))…" : combined
  }
}

/// Superlist-inspired rounded chip: solid subtle surface when set, clean dashed pill when empty.
private struct DetailChipStyle: ViewModifier {
  let filled: Bool
  let tint: Color

  func body(content: Content) -> some View {
    content
      .foregroundStyle(tint)
      .padding(.horizontal, 11)
      .frame(height: 30)
      .background(
        Capsule().fill(filled ? Color.a1SurfaceBackground : Color.clear)
      )
      .overlay(
        Capsule().strokeBorder(
          Color.primary.opacity(filled ? 0.10 : 0.22),
          style: filled ? StrokeStyle(lineWidth: 1) : StrokeStyle(lineWidth: 1, dash: [4, 3])
        )
      )
      .contentShape(Capsule())
  }
}

/// Lightweight wrapping horizontal layout for metadata pills and link chips.
private struct DetailFlowLayout: Layout {
  var spacing: CGFloat = 8

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let maxWidth = proposal.width ?? .infinity
    var x: CGFloat = 0
    var y: CGFloat = 0
    var rowHeight: CGFloat = 0
    var usedWidth: CGFloat = 0

    for subview in subviews {
      let size = subview.sizeThatFits(.unspecified)
      if x > 0 && x + size.width > maxWidth {
        x = 0
        y += rowHeight + spacing
        rowHeight = 0
      }
      x += size.width + spacing
      usedWidth = max(usedWidth, x - spacing)
      rowHeight = max(rowHeight, size.height)
    }
    return CGSize(width: min(usedWidth, maxWidth), height: y + rowHeight)
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    var x = bounds.minX
    var y = bounds.minY
    var rowHeight: CGFloat = 0

    for subview in subviews {
      let size = subview.sizeThatFits(.unspecified)
      if x > bounds.minX && x + size.width > bounds.maxX {
        x = bounds.minX
        y += rowHeight + spacing
        rowHeight = 0
      }
      subview.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
      x += size.width + spacing
      rowHeight = max(rowHeight, size.height)
    }
  }
}
