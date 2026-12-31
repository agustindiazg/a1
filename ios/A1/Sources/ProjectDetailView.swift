import A1Kit
import SwiftUI

/// One project (web: ProjectView on mobile). Top bar: Share + ⋯. Shared projects get the member avatars as an
/// assignee filter. New tasks come from the floating "+" (no inline composer, like the web on mobile).
struct ProjectDetailView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  #if os(iOS)
  @Environment(\.horizontalSizeClass) private var sizeClass
  #endif
  let projectId: ProjectID

  /// The view this project was left in (web: projectView:<id>); empty until it has shown something.
  @AppStorage private var savedView: String
  /// This project shown as a calendar instead of a list (iPhone and iPad). Saved on this device: the view is the person's choice.
  @AppStorage private var asCalendar: Bool

  /// Its images as a grid or on their Canvas.
  @State private var imagesMode: ImagesMode

  @State private var filter: UserID?
  /// Keep the color sheet on the screen even when the title row scrolls away.
  @State private var coloringTags = false
  @State private var completedOpen = false
  @State private var temporaryOpen: CompletedMode?
  @State private var clock = Date.now
  /// With a cover, the big title lives in the header; the bar shows it only once that scrolls away.
  @State private var headerScrolledAway = false
  #if os(iOS)
  private struct ScrollMetrics: Equatable {
    var offset: CGFloat = 0
    var topInset: CGFloat = 0
  }
  @State private var scroll = ScrollMetrics()
  private let visibleCoverHeight: CGFloat = 116
  #endif
  #if os(macOS)
  @State private var draft = ""
  @State private var draftDue: String?
  /// Height of the toolbar over the content: the cover runs up behind it, like on iOS.
  @State private var topInset: CGFloat = 0
  /// The task being dragged to a new place in the list.
  @State private var draggingTaskId: TaskID?
  private let macCoverHeight: CGFloat = 150
  #endif

  init(projectId: ProjectID) {
    self.projectId = projectId
    _imagesMode = State(initialValue: .saved(for: projectId))
    _savedView = AppStorage(wrappedValue: "", "a1.projectView.\(projectId)")
    _asCalendar = AppStorage(wrappedValue: false, "a1.projectCalendar.\(projectId)")
  }

  /// iPhone: the bar only has room for a few buttons, and iOS hides the rest behind its own unlabeled ⋯ (the
  /// Lista / Calendario button ended up there). The agent goes into the project's ⋯ menu.
  private var compactBar: Bool {
    #if os(iOS)
    sizeClass == .compact
    #else
    false
    #endif
  }

  /// Between the page's edge and what's in it, where the page itself doesn't leave it.
  private var pageInset: CGFloat {
    #if os(iOS)
    20
    #else
    0
    #endif
  }

  var body: some View {
    if let project = store.projects[projectId] {
      content(project)
    } else {
      ContentUnavailableView("Este proyecto ya no está disponible", systemImage: "list.bullet")
    }
  }

  /// Tags on this project's tasks, notes and links (what the filter offers).
  private var availableTags: [String] {
    filterTags(
      store.tasks.values.filter { $0.projectId == projectId }.flatMap(\.tags)
        + store.notes(in: projectId).flatMap { $0.tags ?? [] }
        + store.links(in: projectId).flatMap { $0.tags ?? [] }
    )
  }

  /// What it holds, whatever is filtered.
  private var kinds: Set<ProjectViewName> {
    var kinds: Set<ProjectViewName> = []
    if store.tasks.values.contains(where: { $0.projectId == projectId }) { kinds.insert(.tasks) }
    // The view it was left in stays while its things load.
    if !store.images(in: projectId).isEmpty || (savedView == ProjectViewName.images.rawValue && store.images == nil && !store.imagesFailed) { kinds.insert(.images) }
    if !store.notes(in: projectId).isEmpty { kinds.insert(.notes) }
    if !store.links(in: projectId).isEmpty || (savedView == ProjectViewName.links.rawValue && store.links == nil && !store.linksFailed) { kinds.insert(.links) }
    return kinds
  }

  /// Only images: they can also be a Canvas. A project that has nothing else shows them without choosing "Imágenes".
  private func onlyImages(_ view: ProjectViewName, _ tagKey: String?) -> Bool {
    (view == .images || view == .all && kinds == [.images]) && tagKey == nil
  }

  /// The view it was left in. A project already kept as a calendar opens there.
  private func keptView(_ kinds: Set<ProjectViewName>) -> ProjectViewName {
    ProjectViewName.shown(ProjectViewName(rawValue: savedView) ?? (asCalendar ? .tasks : nil), kinds: kinds)
  }

  /// The first view it shows is kept, once everything has loaded: a list doesn't become a mural by adding a note.
  private func viewToKeep(_ kinds: Set<ProjectViewName>) -> ProjectViewName? {
    savedView.isEmpty && !kinds.isEmpty && store.isUpToDate ? keptView(kinds) : nil
  }

  private func choose(_ view: ProjectViewName) {
    filter = nil
    nav.showingTasksIn = nil
    savedView = view.rawValue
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
    let available = availableTags
    let activeTag = nav.projectTagFilters[projectId]
    let tagKey = activeTag.map(Tags.key)
    let tagMenu = TagFilterMenu(tags: available, projectId: projectId) { coloringTags = true }
    let matches: (TaskItem) -> Bool = { (filter == nil || $0.assignedTo == filter) && Tags.matches($0.tags, tagKey) }
    let open = store.openTasks(in: projectId).filter(matches)
    let done = store.completedTasks(in: projectId).filter(matches)
    let expanded = mode == .section ? completedOpen : temporaryOpen == mode
    let now = max(clock, Date.now).timeIntervalSince1970 * 1000
    let duration = 24.0 * 60 * 60 * 1000
    let recent = mode == .inline && !expanded ? done.filter { $0.updatedAt + duration > now } : []
    let rows = recent.isEmpty ? open : (open + recent).sorted { ($0.position, $0.createdAt) > ($1.position, $1.createdAt) }
    let expiry = recent.map { $0.updatedAt + duration }.min()
    // Manual order, like the web: only the whole list (no member or tag filter) can be dragged.
    let canReorder = filter == nil && tagKey == nil && rows.count > 1
    let kinds = kinds
    // A person's tasks and one found from Search are in the list, without changing the view it was left in.
    let view = filter != nil || nav.showingTasksIn == projectId ? .tasks : keptView(kinds)
    let listing = view == .tasks || kinds.isEmpty
    let views = ProjectViewName.offered(kinds)
    let chips = views.isEmpty ? nil : ProjectViewChips(views: views, current: view, inset: pageInset, choose: choose)
    let tasksOnly = kinds == [.tasks] && store.links != nil && store.images != nil && filter == nil && tagKey == nil

    let onCanvas = onlyImages(view, tagKey) && !listing && imagesMode == .canvas && !store.images(in: projectId).isEmpty

    return Group {
      if onCanvas {
        canvasContent(chips: chips)
      } else {
        #if os(macOS)
        macContent(project: project, shared: shared, mode: mode, open: open, done: done, rows: rows, expanded: expanded, tagMenu: tagMenu, activeTag: activeTag, canReorder: canReorder, view: listing ? .tasks : view, chips: chips, isEmpty: kinds.isEmpty, tasksOnly: tasksOnly)
        #else
        if listing && asCalendar {
          PlanCalendarView(projectId: projectId, include: matches, tagMenu: tagMenu, chips: chips)
        } else {
          iosContent(project: project, shared: shared, mode: mode, open: open, done: done, rows: rows, expanded: expanded, tagMenu: tagMenu, activeTag: activeTag, canReorder: canReorder, view: listing ? .tasks : view, chips: chips, isEmpty: kinds.isEmpty, tasksOnly: tasksOnly)
        }
        #endif
      }
    }
    .onChange(of: imagesMode) { _, mode in mode.save(for: projectId) }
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
    .navigationTitle(onCanvas ? project.displayName : "")
    #else
    // The big title is the editable header; the bar shows the name once it scrolls away.
    // The calendar shows the name big above the month, so the bar stays empty there.
    .navigationTitle(onCanvas || headerScrolledAway && !(listing && asCalendar) ? project.displayName : "")
    .navigationBarTitleDisplayMode(.inline)
    #endif
    .toolbar {
      ToolbarItemGroup(placement: .a1Trailing) {
        if !compactBar {
          AgentToolbarButton(target: .project(projectId))
        }
        Button { nav.sheet = .share(projectId) } label: { Image(systemName: "square.and.arrow.up") }
          .help("Compartir")
          .accessibilityLabel("Compartir")
        Button { nav.sheet = .projectSettings(projectId) } label: { Image(systemName: "gearshape") }
          .help("Ajustes del proyecto")
          .accessibilityLabel("Ajustes del proyecto")
          .accessibilityIdentifier("project.settings")
        Menu {
          #if os(iOS)
          if listing && !asCalendar && !rows.isEmpty && nav.selectingTasksIn != projectId {
            Section {
              Button { nav.startSelectingTasks(in: projectId) } label: {
                Label("Seleccionar tareas", systemImage: "checklist")
              }
            }
          }
          #endif
          if compactBar {
            Section {
              Button { nav.sheet = .agent(.project(projectId)) } label: {
                Label("Abrir con agente…", systemImage: "sparkles")
              }
            }
          }
          ProjectMenuItems(projectId: projectId, inProject: true)
        } label: {
          Image(systemName: "ellipsis")
        }
        .menuIndicator(.hidden)
        .help("Opciones del proyecto")
        .accessibilityLabel("Opciones del proyecto")
      }
      #if os(iOS)
      // Lista / Calendario: its own capsule after the project's actions, where Próximos has it.
      if listing {
        ToolbarSpacer(.fixed, placement: .a1Trailing)
        ToolbarItem(placement: .a1Trailing) { ViewModeMenu(asCalendar: $asCalendar) }
      }
      #endif
      if nav.split {
        ToolbarSpacer(.fixed, placement: .a1Trailing)
        NewTaskToolbarItem()
      }
    }
    .refreshable { store.resume() }
    .sheet(isPresented: $coloringTags) { TagColorsSheet(projectId: projectId, tags: available) }
    .onAppear {
      nav.currentProjectId = projectId
      nav.rememberLastProject(projectId)
      completedOpen = UserDefaults.standard.bool(forKey: "a1.completedOpen.\(projectId)")
      store.markSeen(projectId)
    }
    .onChange(of: available) { _, tags in
      if !Tags.matches(tags, tagKey) { nav.projectTagFilters[projectId] = nil }
    }
    .onDisappear {
      if nav.currentProjectId == projectId { nav.currentProjectId = nil }
      if nav.selectingTasksIn == projectId { nav.stopSelectingTasks() }
      if nav.projectOnScreen != projectId { nav.projectTagFilters[projectId] = nil }
      if nav.showingTasksIn == projectId && nav.projectOnScreen != projectId { nav.showingTasksIn = nil }
      store.markSeen(projectId)
    }
    .onChange(of: asCalendar) { _, _ in
      if nav.selectingTasksIn == projectId { nav.stopSelectingTasks() }
    }
    .onChange(of: view) { _, _ in
      if nav.selectingTasksIn == projectId { nav.stopSelectingTasks() }
      headerScrolledAway = false
    }
    .onChange(of: viewToKeep(kinds), initial: true) { _, view in
      if let view { savedView = view.rawValue }
    }
    .onChange(of: completedOpen) { _, open in
      UserDefaults.standard.set(open, forKey: "a1.completedOpen.\(projectId)")
    }
  }

  /// Its images' Canvas takes the page, up to the edges; the bar shows the project's name.
  private func canvasContent(chips: ProjectViewChips?) -> some View {
    VStack(spacing: 0) {
      VStack(alignment: .leading, spacing: 8) {
        chips
        ImagesModePicker(mode: $imagesMode).padding(.horizontal, pageInset)
      }
      #if os(macOS)
      .padding(.horizontal, 20)
      #endif
      .padding(.vertical, 8)
      ImageCanvasView(place: projectId).id(projectId)
    }
    .background(Color.a1SurfaceBackground)
  }

  #if os(macOS)
  private func macContent(
    project: TaskProject, shared: Bool, mode: CompletedMode,
    open: [TaskItem], done: [TaskItem], rows: [TaskItem], expanded: Bool,
    tagMenu: TagFilterMenu, activeTag: String?, canReorder: Bool,
    view: ProjectViewName, chips: ProjectViewChips?, isEmpty: Bool, tasksOnly: Bool
  ) -> some View {
    let tagKey = activeTag.map(Tags.key)
    return ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        // Full-width cover that runs up behind the toolbar (iOS: behind the status and navigation bars).
        if let cover = project.cover {
          Menu { CoverMenuItems(project: project) } label: {
            CoverFill(cover: cover)
              .frame(maxWidth: .infinity)
              .frame(height: macCoverHeight + topInset)
              .contentShape(Rectangle())
          }
          .menuStyle(.button)
          .buttonStyle(.plain)
          .menuIndicator(.hidden)
          .help("Cambiar portada")
          .accessibilityLabel("Portada: \(cover.label). Cambiar portada")
          .padding(.top, -topInset)
        }

      VStack(alignment: .leading, spacing: 20) {
        // Header: the emoji (over the cover's edge when there is one), the big editable title, the count, and
        // shared member avatars (like macOS Reminders + A1 web).
        VStack(alignment: .leading, spacing: 10) {
          if let icon = project.icon {
            Text(icon)
              .font(.system(size: 50))
              .frame(width: 72, height: 72)
              .background(Color(nsColor: .textBackgroundColor), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
              .padding(.top, project.cover != nil ? -36 : 0)
              .padding(.bottom, -4)
              .padding(.leading, -4)
              .accessibilityHidden(true)
          }
          HStack(alignment: .firstTextBaseline, spacing: 12) {
            if project.icon == nil {
              ProjectBadge(project: project, size: 32)
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 10 }
            }
            ProjectTitleField(project: project, font: .system(size: 30, weight: .bold))
            Spacer()
            if !open.isEmpty {
              Text("\(open.count)")
                .font(.system(size: 24, weight: .medium))
                .foregroundStyle(.secondary)
                .monospacedDigit()
            }
            tagMenu
              .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 10 }
          }

          if project.description != nil {
            ProjectDescriptionField(project: project)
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

        if let tag = activeTag {
          TagFilterBanner(tag: tag, projectId: projectId) { nav.projectTagFilters[projectId] = nil }
        }

        chips

        if onlyImages(view, tagKey) { ImagesModePicker(mode: $imagesMode) }
        if view != .tasks {
          ProjectMuralView(projectId: projectId, view: view, tagKey: tagKey) { choose(.tasks) }
        } else {
          VStack(alignment: .leading, spacing: 14) {
            // Inline quick-add bar (same as A1 web on desktop).
            quickAddBar

            // Tasks
            if isEmpty {
              EmptyProjectChoices(projectId: projectId)
            } else if open.isEmpty && done.isEmpty {
              VStack(spacing: 6) {
                if tagKey != nil {
                  Text("No hay tareas con este tag.")
                    .foregroundStyle(.secondary)
                } else if let filter {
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
                macTaskStack(rows, reorderable: canReorder)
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
                    macTaskStack(done, reorderable: false)
                  }
                }
                .padding(.top, 8)
              }
              if tasksOnly { ProjectAddMore(projectId: projectId).padding(.top, 8) }
            }
          }
        }
      }
      .frame(maxWidth: nav.selectedTaskId != nil ? .infinity : 960, alignment: .leading)
      .padding(.horizontal, nav.selectedTaskId != nil ? 24 : 32)
      .padding(.top, project.cover != nil && project.icon != nil ? 0 : 20)
      .padding(.bottom, 40)
      .frame(maxWidth: .infinity)
      }
    }
    .onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.top } action: { topInset = $0 }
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
    store.addTask(title: title, to: projectId, dueDate: draftDue, assignedTo: filter, tags: nav.creationTags(in: projectId))
    draft = ""
    draftDue = nil
  }

  private func macTaskStack(_ items: [TaskItem], reorderable: Bool) -> some View {
    LazyVStack(spacing: 0) {
      ForEach(Array(items.enumerated()), id: \.element.id) { index, task in
        if reorderable {
          TaskRow(task: task, showProject: false)
            .modifier(MacTaskReorder(task: task, items: items, dragging: $draggingTaskId))
        } else {
          TaskRow(task: task, showProject: false)
        }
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
    open: [TaskItem], done: [TaskItem], rows: [TaskItem], expanded: Bool,
    tagMenu: TagFilterMenu, activeTag: String?, canReorder: Bool,
    view: ProjectViewName, chips: ProjectViewChips?, isEmpty: Bool, tasksOnly: Bool
  ) -> some View {
    let tagKey = activeTag.map(Tags.key)
    let header = iosHeader(project: project, shared: shared, tagMenu: tagMenu, activeTag: activeTag, chips: chips)
    return Group {
      if view == .tasks {
        iosTaskList(
          project: project, mode: mode, open: open, done: done, rows: rows, expanded: expanded, tagKey: tagKey,
          canReorder: canReorder, isEmpty: isEmpty, tasksOnly: tasksOnly, header: header)
      } else {
        ScrollView {
          VStack(spacing: 0) {
            header
            if onlyImages(view, tagKey) {
              ImagesModePicker(mode: $imagesMode).padding(.horizontal, pageInset).padding(.bottom, 10)
            }
            ProjectMuralView(projectId: projectId, view: view, tagKey: tagKey) { choose(.tasks) }
              .padding(.horizontal, pageInset)
              .padding(.top, 4)
              .padding(.bottom, 24)
          }
        }
      }
    }
    .background {
      GeometryReader { proxy in
        let topInset = scroll.topInset > 0 ? scroll.topInset : proxy.safeAreaInsets.top
        ZStack(alignment: .top) {
          Color.a1SurfaceBackground
          if let cover = project.cover {
            let baseHeight = topInset + visibleCoverHeight
            let height = baseHeight + max(0, -scroll.offset)
            let yOffset = scroll.offset > 0 ? -scroll.offset : 0
            CoverFill(cover: cover)
              .frame(height: height + 16)
              .offset(y: yOffset)
          }
        }
        .ignoresSafeArea()
      }
    }
    .onScrollGeometryChange(for: ScrollMetrics.self) { geo in
      ScrollMetrics(
        offset: geo.contentOffset.y + geo.contentInsets.top,
        topInset: geo.contentInsets.top
      )
    } action: { _, metrics in
      scroll = metrics
      // Past the big title (taller with a cover): the bar shows the name.
      let threshold: CGFloat = project.cover == nil ? 56 : visibleCoverHeight + 48
      headerScrolledAway = metrics.offset > threshold
    }
  }

  /// What every view of the project starts with: rows of the list, or the top of the mural.
  @ViewBuilder private func iosHeader(
    project: TaskProject, shared: Bool, tagMenu: TagFilterMenu, activeTag: String?, chips: ProjectViewChips?
  ) -> some View {
    Group {
      ProjectCoverHeader(project: project, tagMenu: tagMenu, coverHeight: visibleCoverHeight)
        .listRowBackground(Color.clear)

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
        .padding(EdgeInsets(top: 2, leading: 20, bottom: 10, trailing: 20))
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
        .padding(EdgeInsets(top: 0, leading: 20, bottom: 10, trailing: 20))
      }

      if let tag = activeTag {
        TagFilterBanner(tag: tag, projectId: projectId) { nav.projectTagFilters[projectId] = nil }
          .padding(EdgeInsets(top: 0, leading: 20, bottom: 10, trailing: 20))
      }

      chips.padding(.bottom, 10)
    }
    .listRowInsets(EdgeInsets())
    .listRowSeparator(.hidden)
    .listRowBackground(Color.a1SurfaceBackground)
  }

  private func iosTaskList(
    project: TaskProject, mode: CompletedMode, open: [TaskItem], done: [TaskItem], rows: [TaskItem], expanded: Bool,
    tagKey: String?, canReorder: Bool, isEmpty: Bool, tasksOnly: Bool, header: some View
  ) -> some View {
    List {
      header

      Section {
        if isEmpty {
          EmptyProjectChoices(projectId: projectId)
            .listRowInsets(EdgeInsets(top: 12, leading: 20, bottom: 20, trailing: 20))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.a1SurfaceBackground)
        } else if open.isEmpty && done.isEmpty {
          VStack(spacing: 6) {
            if tagKey != nil {
              Text("No hay tareas con este tag.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            } else if let filter {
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
          if rows.isEmpty {
            Text("Todo listo.")
              .font(.subheadline)
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 24)
              .listRowSeparator(.hidden)
              .listRowBackground(Color.a1SurfaceBackground)
          }
          // Long-press and drag a task to reorder it (with the subtasks closed: open ones are rows of their own).
          // In selection mode, dragging a picked task brings the other picked ones along.
          ForEach(rows) { TaskRow(task: $0, showProject: false) }
            .onMove(perform: canReorder ? { from, to in
              let together = nav.selectingTasksIn == projectId ? nav.selectedTasks : []
              store.moveTasks(rows, from: from, to: to, together: together)
            } : nil)
        }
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

      if tasksOnly && nav.selectingTasksIn != projectId {
        ProjectAddMore(projectId: projectId)
          .listRowInsets(EdgeInsets(top: 18, leading: 20, bottom: 12, trailing: 20))
          .listRowSeparator(.hidden)
          .listRowBackground(Color.a1SurfaceBackground)
      }
    }
    .listStyle(.plain)
    .environment(\.defaultMinListRowHeight, 0)
    .scrollContentBackground(.hidden)
    // Selection mode: the list's edit mode gives each task a ≡ handle to drag (a long press only drags through the
    // task menu, which is off while picking), and its actions take the tab bar's place.
    .environment(\.editMode, .constant(nav.selectingTasksIn == projectId ? .active : .inactive))
    .safeAreaInset(edge: .bottom) {
      if nav.selectingTasksIn == projectId {
        TaskSelectionBar(project: project, rows: rows, canReorder: canReorder)
          .transition(.move(edge: .bottom).combined(with: .opacity))
      }
    }
    .toolbar(nav.selectingTasksIn == projectId ? .hidden : .automatic, for: .tabBar)
    .animation(.smooth(duration: 0.25), value: nav.selectingTasksIn)
  }
  #endif
}

#if os(macOS)
/// Drag a task onto another to put it there (a line shows where), like the web's drag handle.
private struct MacTaskReorder: ViewModifier {
  @Environment(AppStore.self) private var store
  let task: TaskItem
  let items: [TaskItem]
  @Binding var dragging: TaskID?
  @State private var edge: VerticalEdge?
  @State private var height: CGFloat = 0

  func body(content: Content) -> some View {
    content
      .opacity(dragging == task.id ? 0.4 : 1)
      .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
      .onDrag {
        dragging = task.id
        return NSItemProvider(object: "a1-task:\(task.id)" as NSString)
      }
      .onDrop(of: [.plainText], delegate: Delegate(modifier: self))
      .overlay(alignment: edge == .bottom ? .bottom : .top) {
        if let edge {
          Capsule()
            .fill(Color.accentColor)
            .frame(height: 2)
            .padding(.leading, 30)
            .offset(y: edge == .top ? -1 : 1)
            .allowsHitTesting(false)
        }
      }
  }

  private struct Delegate: DropDelegate {
    let modifier: MacTaskReorder

    private func edge(_ info: DropInfo) -> VerticalEdge? {
      guard let id = modifier.dragging, id != modifier.task.id, modifier.items.contains(where: { $0.id == id }) else { return nil }
      return info.location.y < modifier.height / 2 ? .top : .bottom
    }

    func validateDrop(info: DropInfo) -> Bool { edge(info) != nil }
    func dropEntered(info: DropInfo) { modifier.edge = edge(info) }
    func dropUpdated(info: DropInfo) -> DropProposal? {
      modifier.edge = edge(info)
      return DropProposal(operation: .move)
    }
    func dropExited(info: DropInfo) { modifier.edge = nil }

    func performDrop(info: DropInfo) -> Bool {
      defer {
        modifier.edge = nil
        modifier.dragging = nil
      }
      guard let id = modifier.dragging, let edge = edge(info) else { return false }
      let rest = modifier.items.filter { $0.id != id }
      guard let target = rest.firstIndex(where: { $0.id == modifier.task.id }) else { return false }
      modifier.store.reorderTask(id, to: edge == .top ? target : target + 1, in: modifier.items)
      return true
    }
  }
}
#endif

/// What a project with nothing in it shows: all it can hold, to start with any (web: EmptyProject).
private struct EmptyProjectChoices: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("¿Qué querés agregar?")
        .font(.subheadline)
        .foregroundStyle(.secondary)
      // Four across where they fit, else two and two.
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 10) { task; note; link; image }
        VStack(spacing: 10) {
          HStack(spacing: 10) { task; note }
          HStack(spacing: 10) { link; image }
        }
      }
      .fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    // Not known to be empty until its links and images have loaded.
    .opacity(store.linksAndImagesLoaded ? 1 : 0)
  }

  private var task: some View {
    choice("Tarea", "checkmark.circle", "Algo para hacer, con fecha si hace falta.") { nav.sheet = .capture }
  }
  private var note: some View {
    choice("Nota", "note.text", "Una página para escribir y ordenar ideas.") {
      Task { if let note = await store.createNote(in: projectId) { nav.openNote(note.id) } }
    }
  }
  private var link: some View {
    choice("Link", "link", "Una página para volver a ver.") { nav.sheet = .newLink(projectId) }
  }
  private var image: some View {
    choice("Imagen", "photo", "Una foto, captura o referencia.") { nav.sheet = .newImage(projectId) }
  }

  private func choice(_ title: String, _ symbol: String, _ hint: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      VStack(alignment: .leading, spacing: 12) {
        Image(systemName: symbol)
          .font(.title3)
          .foregroundStyle(Color.accentColor)
          .frame(height: 24)
        VStack(alignment: .leading, spacing: 3) {
          Text(title).font(.body.weight(.medium))
          Text(hint)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      .multilineTextAlignment(.leading)
      .padding(14)
      .frame(minWidth: 140, idealWidth: 160, maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
      .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
    .buttonStyle(.plain)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(title)
    .accessibilityHint(hint)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("empty.\(title)")
  }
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
