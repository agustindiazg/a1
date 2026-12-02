import A1Kit
import SwiftUI

/// One project (web: ProjectView on mobile). Top bar: Share + ⋯. Shared projects get the member avatars as an
/// assignee filter. New tasks come from the floating "+" (no inline composer, like the web on mobile).
struct ProjectDetailView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID

  @State private var filter: UserID?
  @State private var completedOpen = false
  @State private var temporaryOpen: CompletedMode?
  @State private var clock = Date.now
  /// With a cover, the big title lives in the header; the bar shows it only once that scrolls away.
  @State private var headerScrolledAway = false
  #if os(macOS)
  @State private var draft = ""
  @State private var draftDue: String?
  #endif

  var body: some View {
    if let project = store.projects[projectId] {
      content(project)
    } else {
      ContentUnavailableView("Este proyecto ya no está disponible", systemImage: "list.bullet")
    }
  }

  private func toggleCompleted(_ mode: CompletedMode) {
    if mode == .section {
      completedOpen.toggle()
    } else {
      temporaryOpen = temporaryOpen == mode ? nil : mode
    }
  }

  private func content(_ project: TaskProject) -> some View {
    let shared = project.members.count > 1
    let mode = store.completedMode(for: projectId)
    let matches: (TaskItem) -> Bool = { filter == nil || $0.assignedTo == filter }
    let open = store.openTasks(in: projectId).filter(matches)
    let done = store.completedTasks(in: projectId).filter(matches)
    let expanded = mode == .section ? completedOpen : temporaryOpen == mode
    let now = max(clock, Date.now).timeIntervalSince1970 * 1000
    let duration = 24.0 * 60 * 60 * 1000
    let recent = mode == .inline && !expanded ? done.filter { $0.updatedAt + duration > now } : []
    let rows = recent.isEmpty ? open : (open + recent).sorted { ($0.position, $0.createdAt) > ($1.position, $1.createdAt) }
    let expiry = recent.map { $0.updatedAt + duration }.min()

    return Group {
      #if os(macOS)
      macContent(project: project, shared: shared, mode: mode, open: open, done: done, rows: rows, expanded: expanded)
      #else
      iosContent(project: project, shared: shared, mode: mode, open: open, done: done, rows: rows, expanded: expanded)
      #endif
    }
    .task(id: expiry) {
      guard let expiry else { return }
      let delay = max(0, expiry / 1000 - Date.now.timeIntervalSince1970)
      do {
        try await Task.sleep(for: .seconds(delay))
        clock = .now
      } catch { }
    }
    .animation(.default, value: open.map(\.id))
    .animation(.default, value: done.map(\.id))
    #if os(macOS)
    .navigationTitle("")
    #else
    // The big title is the editable header; the bar shows the name once it scrolls away.
    .navigationTitle(headerScrolledAway ? project.displayName : "")
    .navigationBarTitleDisplayMode(.inline)
    #endif
    .toolbar {
      ToolbarItemGroup(placement: .a1Trailing) {
        Button { nav.sheet = .share(projectId) } label: { Image(systemName: "square.and.arrow.up") }
          .help("Compartir")
          .accessibilityLabel("Compartir")
        Button { nav.sheet = .projectSettings(projectId) } label: { Image(systemName: "gearshape") }
          .help("Ajustes del proyecto")
          .accessibilityLabel("Ajustes del proyecto")
          .accessibilityIdentifier("project.settings")
        Menu {
          ProjectMenuItems(projectId: projectId, inProject: true)
        } label: {
          Image(systemName: "ellipsis")
        }
        .menuIndicator(.hidden)
        .help("Opciones del proyecto")
        .accessibilityLabel("Opciones del proyecto")
      }
      ToolbarSpacer(.fixed, placement: .a1Trailing)
      NewTaskToolbarItem()
    }
    .refreshable { store.resume() }
    .onAppear {
      nav.currentProjectId = projectId
      nav.rememberLastProject(projectId)
      completedOpen = UserDefaults.standard.bool(forKey: "a1.completedOpen.\(projectId)")
      store.markSeen(projectId)
    }
    .onDisappear {
      if nav.currentProjectId == projectId { nav.currentProjectId = nil }
      store.markSeen(projectId)
    }
    .onChange(of: completedOpen) { _, open in
      UserDefaults.standard.set(open, forKey: "a1.completedOpen.\(projectId)")
    }
  }

  #if os(macOS)
  private func macContent(
    project: TaskProject, shared: Bool, mode: CompletedMode,
    open: [TaskItem], done: [TaskItem], rows: [TaskItem], expanded: Bool
  ) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        if let cover = project.cover {
          Menu { CoverMenuItems(project: project) } label: {
            CoverFill(cover: cover)
              .frame(maxWidth: .infinity)
              .frame(height: 120)
              .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
          }
          .menuStyle(.button)
          .buttonStyle(.plain)
          .menuIndicator(.hidden)
          .help("Cambiar portada")
        }

        // Header: large project title, count, and shared member avatars (like macOS Reminders + A1 web).
        VStack(alignment: .leading, spacing: 10) {
          HStack(alignment: .center, spacing: 12) {
            ProjectBadge(project: project, size: 32)
            ProjectTitleField(project: project, font: .system(size: 26, weight: .bold))
            Spacer()
            if !open.isEmpty {
              Text("\(open.count)")
                .font(.system(size: 22, weight: .medium))
                .foregroundStyle(.secondary)
                .monospacedDigit()
            }
          }

          if shared {
            HStack(spacing: 10) {
              MemberFilter(project: project, filter: $filter)
              Button { nav.sheet = .share(projectId) } label: {
                Text("Compartido · \(project.members.count) personas")
                  .font(.caption)
                  .foregroundStyle(.secondary)
              }
              .buttonStyle(.plain)
            }
          }
        }

        if let filter {
          HStack {
            Text("Mostrando tareas asignadas a \(Text(store.profile(filter)?.name ?? "Usuario eliminado").bold())")
              .foregroundStyle(.secondary)
            Spacer()
            Button("Quitar filtro", systemImage: "xmark") { self.filter = nil }
              .buttonStyle(.borderless)
              .font(.caption.weight(.medium))
          }
          .font(.caption)
          .padding(.horizontal, 12)
          .padding(.vertical, 8)
          .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.primary.opacity(0.08), lineWidth: 1))
        }

        ProjectNotesStack(projectId: projectId)

        // Inline quick-add bar (same as A1 web on desktop).
        quickAddBar

        // Tasks
        if open.isEmpty && done.isEmpty {
          VStack(spacing: 6) {
            if let filter {
              Text("No hay tareas asignadas a \(store.profile(filter)?.name ?? "Usuario eliminado") en este proyecto.")
                .foregroundStyle(.secondary)
            } else {
              Text("Todavía no hay tareas acá.").font(.headline)
              Text("Escribí arriba y presioná Enter, o usá ⌘N para agregar con más detalles.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            }
          }
          .frame(maxWidth: .infinity)
          .padding(.vertical, 48)
        } else {
          if rows.isEmpty {
            Text("Todo listo.")
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 24)
          } else {
            macTaskStack(rows)
          }

          if !done.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
              HStack {
                Button {
                  withAnimation(.easeInOut(duration: 0.15)) { toggleCompleted(mode) }
                } label: {
                  HStack(spacing: 6) {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                      .font(.caption2.weight(.semibold))
                      .frame(width: 12)
                    Text("Completadas · \(done.count)")
                      .font(.subheadline.weight(.semibold))
                  }
                  .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                Spacer()
                Button("Limpiar") { nav.confirm = .clearCompleted(projectId) }
                  .buttonStyle(.borderless)
                  .font(.caption.weight(.medium))
                  .foregroundStyle(.secondary)
              }
              .padding(.horizontal, 4)

              if expanded {
                macTaskStack(done)
              }
            }
            .padding(.top, 8)
          }
        }
      }
      .frame(maxWidth: nav.selectedTaskId != nil ? .infinity : 960, alignment: .leading)
      .padding(.horizontal, nav.selectedTaskId != nil ? 24 : 32)
      .padding(.top, 20)
      .padding(.bottom, 40)
      .frame(maxWidth: .infinity)
    }
    .background(Color(nsColor: .textBackgroundColor))
  }

  private var quickAddBar: some View {
    HStack(spacing: 8) {
      Image(systemName: "plus")
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(.secondary)

      TextField("Agregar una tarea…", text: $draft)
        .textFieldStyle(.plain)
        .font(.system(size: 14))
        .onSubmit(submitDraft)

      if let due = draftDue {
        HStack(spacing: 4) {
          DueLabel(iso: due)
          Button { draftDue = nil } label: {
            Image(systemName: "xmark.circle.fill")
              .font(.caption)
              .foregroundStyle(.secondary)
          }
          .buttonStyle(.plain)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(Color.a1TertiaryFill, in: Capsule())
      }

      Menu {
        Button("Hoy") { draftDue = DueDates.today() }
        Button("Mañana") { draftDue = DueDates.addingDays(1) }
        Button("Próxima semana") { draftDue = DueDates.addingDays(7) }
        if draftDue != nil {
          Divider()
          Button("Quitar fecha", role: .destructive) { draftDue = nil }
        }
      } label: {
        Image(systemName: "calendar")
          .font(.system(size: 13))
          .foregroundStyle(draftDue != nil ? Color.accentColor : .secondary)
          .frame(width: 24, height: 24)
      }
      .menuStyle(.borderlessButton)
      .menuIndicator(.hidden)
      .fixedSize()
      .help("Fecha límite")

      if !draft.trimmingCharacters(in: .whitespaces).isEmpty {
        Button("Agregar", action: submitDraft)
          .buttonStyle(.borderedProminent)
          .controlSize(.small)
      }
    }
    .padding(.horizontal, 12)
    .padding(.vertical, 9)
    .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 10))
    .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.primary.opacity(0.10), lineWidth: 1))
  }

  private func submitDraft() {
    let title = draft.trimmingCharacters(in: .whitespaces)
    guard !title.isEmpty else { return }
    store.addTask(title: title, to: projectId, dueDate: draftDue, assignedTo: filter)
    draft = ""
    draftDue = nil
  }

  private func macTaskStack(_ items: [TaskItem]) -> some View {
    LazyVStack(spacing: 0) {
      ForEach(Array(items.enumerated()), id: \.element.id) { index, task in
        TaskRow(task: task, showProject: false)
        if index < items.count - 1 {
          Divider().padding(.leading, 38)
        }
      }
    }
  }
  #endif

  #if os(iOS)
  private func iosContent(
    project: TaskProject, shared: Bool, mode: CompletedMode,
    open: [TaskItem], done: [TaskItem], rows: [TaskItem], expanded: Bool
  ) -> some View {
    List {
      ProjectCoverHeader(project: project)
        .padding(.bottom, 14)
        .listRowInsets(EdgeInsets())
        .listRowSeparator(.hidden)
        .listRowBackground(Color.a1SurfaceBackground)

      if shared {
        HStack(spacing: 10) {
          MemberFilter(project: project, filter: $filter)
          Button { nav.sheet = .share(projectId) } label: {
            Text("\(project.members.count) personas")
              .font(.footnote)
              .foregroundStyle(.secondary)
          }
          .buttonStyle(.plain)
          Spacer(minLength: 0)
        }
        .listRowInsets(EdgeInsets(top: 2, leading: 20, bottom: 10, trailing: 20))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.a1SurfaceBackground)
      }

      if let filter {
        HStack(spacing: 8) {
          Text("Asignadas a \(Text(store.profile(filter)?.name ?? "Usuario eliminado").bold())")
            .foregroundStyle(.secondary)
            .lineLimit(1)
          Spacer(minLength: 4)
          Button {
            self.filter = nil
          } label: {
            HStack(spacing: 4) {
              Text("Quitar")
              Image(systemName: "xmark.circle.fill")
            }
            .font(.footnote.weight(.medium))
          }
          .buttonStyle(.borderless)
        }
        .font(.footnote)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .listRowInsets(EdgeInsets(top: 0, leading: 20, bottom: 10, trailing: 20))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.a1SurfaceBackground)
      }

      if open.isEmpty && done.isEmpty {
        VStack(spacing: 6) {
          if let filter {
            Text("No hay tareas asignadas a \(store.profile(filter)?.name ?? "Usuario eliminado") en este proyecto.")
              .font(.subheadline)
              .foregroundStyle(.secondary)
              .multilineTextAlignment(.center)
          } else {
            Text("Todavía no hay tareas acá.").font(.headline)
            Text("Tocá + para agregar tu primera tarea.")
              .font(.subheadline)
              .foregroundStyle(.secondary)
          }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 56)
        .listRowInsets(EdgeInsets(top: 0, leading: 24, bottom: 0, trailing: 24))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.a1SurfaceBackground)
      } else {
        ProjectNotesSection(projectId: projectId)
        Section {
          if rows.isEmpty {
            Text("Todo listo.")
              .font(.subheadline)
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 24)
              .listRowSeparator(.hidden)
              .listRowBackground(Color.a1SurfaceBackground)
          }
          ForEach(rows) { TaskRow(task: $0, showProject: false) }
        }
        .listSectionSeparator(.hidden)

        if !done.isEmpty {
          Section {
            HStack(spacing: 8) {
              Button {
                withAnimation(.easeInOut(duration: 0.2)) { toggleCompleted(mode) }
              } label: {
                HStack(spacing: 6) {
                  Image(systemName: expanded ? "chevron.down" : "chevron.right")
                    .font(.caption.weight(.semibold))
                    .frame(width: 12)
                  Text("Completadas · \(done.count)")
                    .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(.secondary)
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              Spacer()
              Button("Limpiar") { nav.confirm = .clearCompleted(projectId) }
                .buttonStyle(.borderless)
                .font(.footnote.weight(.medium))
            }
            .listRowInsets(EdgeInsets(top: 18, leading: 20, bottom: 6, trailing: 20))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.a1SurfaceBackground)

            if expanded {
              ForEach(done) { TaskRow(task: $0, showProject: false) }
            }
          }
          .listSectionSeparator(.hidden)
        }
      }
    }
    .listStyle(.plain)
    .environment(\.defaultMinListRowHeight, 0)
    .scrollContentBackground(.hidden)
    .background(Color.a1SurfaceBackground)
    .onScrollGeometryChange(for: Bool.self) { geo in
      // Past the big title (taller with a cover): the bar shows the name.
      geo.contentOffset.y + geo.contentInsets.top > (project.cover == nil ? 56 : 140)
    } action: { _, away in
      headerScrolledAway = away
    }
  }
  #endif
}

/// Member avatars of a shared project; tapping one shows only the tasks assigned to them.
struct MemberFilter: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let project: TaskProject
  @Binding var filter: UserID?

  private var ringColor: Color {
    #if os(iOS)
    Color.a1SurfaceBackground
    #else
    Color.a1GroupedBackground
    #endif
  }

  var body: some View {
    HStack(spacing: -6) {
      ForEach(project.members.prefix(5)) { m in
        let selected = filter == m.id
        let online = m.id != store.me?.id && store.onlineUsers.contains(m.id)
        Button {
          filter = selected ? nil : m.id
        } label: {
          Avatar(profile: m, size: 28)
            .overlay(Circle().stroke(selected ? Color.accentColor : ringColor, lineWidth: 2))
            .opacity(filter != nil && !selected ? 0.45 : 1)
            .overlay(alignment: .bottomTrailing) {
              if online { Circle().fill(.green).frame(width: 9, height: 9).overlay(Circle().stroke(ringColor, lineWidth: 2)) }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Mostrar tareas asignadas a \(m.name)\(online ? " · En línea" : "")")
        .accessibilityAddTraits(selected ? .isSelected : [])
      }
      if project.members.count > 5 {
        Button("+\(project.members.count - 5)") { nav.sheet = .share(project.id) }
          .font(.caption2.weight(.medium))
          .frame(width: 28, height: 28)
          .background(Color.a1TertiaryFill, in: Circle())
          .buttonStyle(.plain)
      }
    }
  }
}
