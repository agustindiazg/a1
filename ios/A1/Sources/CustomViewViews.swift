import A1Kit
import SwiftUI

/// A view's icon: its emoji, else a stack on the accent color (web: CustomViewRow).
struct CustomViewBadge: View {
  let view: CustomView
  var size: CGFloat = 32

  var body: some View {
    ZStack {
      if let icon = view.icon {
        Circle().fill(Color.a1TertiaryFill)
        Text(icon).font(.system(size: size * 0.56))
      } else {
        Circle().fill(Color.accentColor)
        Image(systemName: "square.stack.fill")
          .font(.system(size: size * 0.42, weight: .semibold))
          .foregroundStyle(.white)
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

/// "Súper · Verdulería": the projects a view joins.
@MainActor
func customViewSubtitle(_ view: CustomView, store: AppStore) -> String {
  store.projects(in: view).map(\.name).joined(separator: " · ")
}

/// A view in Inicio's "Mis vistas": icon, name, its projects, and open tasks across them.
struct HomeCustomViewRow: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  #if os(iOS)
  @Environment(\.editMode) private var editMode
  private var ordering: Bool { editMode?.wrappedValue.isEditing ?? false }
  #else
  private let ordering = false
  #endif
  let view: CustomView

  var body: some View {
    HStack(spacing: 12) {
      CustomViewBadge(view: view)
      VStack(alignment: .leading, spacing: 2) {
        Text(view.name).lineLimit(1)
        let subtitle = customViewSubtitle(view, store: store)
        if !subtitle.isEmpty {
          Text(subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
      }
      Spacer(minLength: 4)
      let count = store.openTasks(in: view).count
      if count > 0 { Text("\(count)").foregroundStyle(.secondary).monospacedDigit() }
      if !ordering {
        Image(systemName: "chevron.right")
          .font(.footnote.weight(.semibold))
          .foregroundStyle(.tertiary)
          .accessibilityHidden(true)
      }
    }
    .contentShape(Rectangle())
    .onTapGesture { nav.homePath.append(.customView(view.id)) }
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("view.\(view.id)")
    .listRowBackground(Color.a1CardBackground)
    .contextMenu { CustomViewMenuItems(view: view) }
    .swipeToDelete(confirms: true) { nav.confirm = .deleteView(view.id) }
  }
}

/// A view in the iPad/Mac sidebar.
struct SidebarCustomViewRow: View {
  @Environment(AppStore.self) private var store
  let view: CustomView

  var body: some View {
    #if os(macOS)
    let badgeSize: CGFloat = 20
    let spacing: CGFloat = 8
    #else
    let badgeSize: CGFloat = 26
    let spacing: CGFloat = 10
    #endif
    HStack(spacing: spacing) {
      CustomViewBadge(view: view, size: badgeSize)
      Text(view.name).lineLimit(1)
      Spacer(minLength: 4)
      let count = store.openTasks(in: view).count
      if count > 0 { Text("\(count)").foregroundStyle(.secondary).monospacedDigit() }
    }
    .tag(Nav.Place.customView(view.id))
    .contextMenu { CustomViewMenuItems(view: view) }
  }
}

/// Edit / cover / delete a view (its ⋯, long-press and right-click).
struct CustomViewMenuItems: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let view: CustomView
  /// Inside the view's own screen, where "Abrir con agente" is a toolbar button.
  var inView = false

  var body: some View {
    Button("Editar vista", systemImage: "pencil") { nav.sheet = .editView(view.id) }
    Button("Empezar sesión…", systemImage: "timer") { nav.sheet = .session(.view(view.id)) }
    if !inView {
      Button("Abrir con agente…", systemImage: "sparkles") { nav.sheet = .agent(.view(view.id)) }
    }
    Menu {
      CoverChoices(current: view.cover) { store.setCover($0, ofView: view.id) }
    } label: {
      Label(view.cover == nil ? "Agregar portada" : "Portada", systemImage: "photo")
    }
    Divider()
    Button("Eliminar vista", systemImage: "trash", role: .destructive) { nav.confirm = .deleteView(view.id) }
  }
}

/// A custom view's page (web: SmartView "custom"): its projects' notes, links and images, then every open task
/// across them in one mixed list (each row says its project), then Completadas. Reads like a project:
/// "+" adds to the view's first project.
struct CustomViewDetailView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let viewId: ViewID

  @AppStorage private var groupByProject: Bool
  @AppStorage private var notesCollapsed: Bool
  @AppStorage private var linksCollapsed: Bool
  @AppStorage private var imagesCollapsed: Bool
  @State private var completedOpen = false
  #if os(iOS)
  private struct ScrollMetrics: Equatable {
    var offset: CGFloat = 0
    var topInset: CGFloat = 0
  }
  @State private var scroll = ScrollMetrics()
  /// With a cover, the big title lives in the header; the bar shows it only once that scrolls away.
  @State private var headerScrolledAway = false
  private let visibleCoverHeight: CGFloat = 116
  #endif

  init(viewId: ViewID) {
    self.viewId = viewId
    _groupByProject = AppStorage(wrappedValue: false, "a1.view.\(viewId).grouped")
    _notesCollapsed = AppStorage(wrappedValue: false, "a1.view.\(viewId).notesCollapsed")
    _linksCollapsed = AppStorage(wrappedValue: false, "a1.view.\(viewId).linksCollapsed")
    _imagesCollapsed = AppStorage(wrappedValue: false, "a1.view.\(viewId).imagesCollapsed")
  }

  var body: some View {
    if let view = store.customView(viewId) {
      content(view)
        #if os(iOS)
        .navigationTitle(headerScrolledAway ? [view.icon, view.name].compactMap { $0 }.joined(separator: " ") : "")
        .navigationBarTitleDisplayMode(.inline)
        #else
        .navigationTitle(view.name)
        #endif
        .toolbar {
          ToolbarItemGroup(placement: .a1Trailing) {
            AgentToolbarButton(target: .view(viewId))
            Menu {
              Toggle("Agrupar por proyecto", systemImage: "rectangle.3.group", isOn: $groupByProject)
              Divider()
              CustomViewMenuItems(view: view, inView: true)
            } label: {
              Image(systemName: "ellipsis")
            }
            .menuIndicator(.hidden)
            .accessibilityLabel("Opciones de la vista")
            .accessibilityIdentifier("view.options")
          }
          if nav.split {
            ToolbarSpacer(.fixed, placement: .a1Trailing)
          }
          NewTaskToolbarItem()
        }
        .refreshable { store.resume() }
    } else {
      ContentUnavailableView("Esta vista ya no existe", systemImage: "square.stack")
    }
  }

  private func notes(_ view: CustomView) -> [NoteMeta] {
    let ids = Set(view.projectIds)
    return store.notes.values.filter { $0.projectId.map(ids.contains) ?? false }.sorted { $0.updatedAt > $1.updatedAt }
  }

  private func links(_ view: CustomView) -> [SavedLink] {
    let ids = Set(view.projectIds)
    return store.visibleLinks.filter { $0.projectId.map(ids.contains) ?? false }
  }

  private func images(_ view: CustomView) -> [SavedImage] {
    let ids = Set(view.projectIds)
    return store.visibleImages.filter { $0.projectId.map(ids.contains) ?? false }
  }

  /// Open tasks in one mixed list, or one group per project in the view's order.
  private func taskGroups(_ view: CustomView, _ tasks: [TaskItem]) -> [(project: TaskProject?, tasks: [TaskItem])] {
    guard groupByProject else { return [(nil, tasks)] }
    return store.projects(in: view).compactMap { project in
      let mine = tasks.filter { $0.projectId == project.id }
      return mine.isEmpty ? nil : (project, mine)
    }
  }

  private func newNote(_ view: CustomView) {
    guard let first = view.projectIds.first(where: { store.projects[$0] != nil }) else { return }
    Task { if let note = await store.createNote(in: first) { nav.openNote(note.id) } }
  }

  private func newLink(_ view: CustomView) {
    nav.sheet = .newLink(view.projectIds.first(where: { store.projects[$0] != nil }))
  }

  private func newImage(_ view: CustomView) {
    nav.sheet = .newImage(view.projectIds.first(where: { store.projects[$0] != nil }))
  }

  #if os(iOS)
  /// Laid out like a project page: the cover behind the top, the emoji and big title, the joined
  /// projects' icons, then notes, links, images, tasks and Completadas as plain rows.
  private func content(_ view: CustomView) -> some View {
    let open = store.openTasks(in: view)
    let done = store.completedTasks(in: view)
    let notes = notes(view)
    let links = links(view)
    let images = images(view)
    let projects = store.projects(in: view)
    return List {
      CustomViewCoverHeader(view: view, coverHeight: visibleCoverHeight)
        .listRowInsets(EdgeInsets())
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)

      if projects.isEmpty {
        noProjects(view)
          .padding(.vertical, 32)
          .listRowSeparator(.hidden)
          .listRowBackground(Color.a1SurfaceBackground)
      } else {
        projectChips(projects)
          .listRowInsets(EdgeInsets(top: 2, leading: 20, bottom: 10, trailing: 20))
          .listRowSeparator(.hidden)
          .listRowBackground(Color.a1SurfaceBackground)

        if !notes.isEmpty {
          Section {
            sectionHeader("Notas · \(notes.count)", collapsed: $notesCollapsed) {
              addButton("Nueva nota") { newNote(view) }
            }
            if !notesCollapsed {
              ForEach(notes) { note in
                NoteRowLink(note: note, showPlace: true)
                  .listRowInsets(EdgeInsets(top: 10, leading: 20, bottom: 10, trailing: 20))
                  .listRowBackground(Color.a1SurfaceBackground)
              }
            }
          }
          .listSectionSeparator(.hidden)
        }

        if !links.isEmpty {
          Section {
            sectionHeader("Links · \(links.count)", collapsed: $linksCollapsed) {
              addButton("Nuevo link") { newLink(view) }
            }
            if !linksCollapsed {
              ForEach(links) { link in
                LinkRow(link: link, showPlace: true)
                  .listRowInsets(EdgeInsets(top: 10, leading: 20, bottom: 10, trailing: 20))
                  .listRowBackground(Color.a1SurfaceBackground)
              }
            }
          }
          .listSectionSeparator(.hidden)
        }

        if !images.isEmpty {
          Section {
            sectionHeader("Imágenes · \(images.count)", collapsed: $imagesCollapsed) {
              addButton("Nueva imagen") { newImage(view) }
            }
            if !imagesCollapsed {
              ImageStrip(images: images, inset: 20)
                .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 10, trailing: 0))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.a1SurfaceBackground)
            }
          }
          .listSectionSeparator(.hidden)
        }

        if open.isEmpty {
          VStack(spacing: 6) {
            if done.isEmpty {
              Text("Todavía no hay tareas acá.").font(.headline)
              Text("Acá aparecen las tareas de \(projects.map(\.name).formatted(.list(type: .and))).")
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            } else {
              Text("Todo listo.").font(.subheadline).foregroundStyle(.secondary)
            }
          }
          .frame(maxWidth: .infinity)
          .padding(.vertical, done.isEmpty ? 48 : 24)
          .listRowInsets(EdgeInsets(top: 0, leading: 24, bottom: 0, trailing: 24))
          .listRowSeparator(.hidden)
          .listRowBackground(Color.a1SurfaceBackground)
        } else {
          ForEach(taskGroups(view, open), id: \.project?.id) { group in
            Section {
              if let project = group.project {
                Button { nav.push(.project(project.id)) } label: {
                  HStack(spacing: 6) {
                    ProjectBadge(project: project, size: 18)
                    Text(project.name).font(.subheadline.weight(.semibold))
                    Text("\(group.tasks.count)").font(.subheadline).foregroundStyle(.tertiary)
                    Spacer(minLength: 0)
                  }
                  .foregroundStyle(.secondary)
                  .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .listRowInsets(EdgeInsets(top: 14, leading: 20, bottom: 4, trailing: 20))
                .listRowSeparator(.hidden)
                .listRowBackground(Color.a1SurfaceBackground)
              }
              ForEach(group.tasks) { TaskRow(task: $0, showProject: !groupByProject) }
            }
            .listSectionSeparator(.hidden)
          }
        }

        if !done.isEmpty {
          Section {
            Button {
              withAnimation(.easeInOut(duration: 0.2)) { completedOpen.toggle() }
            } label: {
              HStack(spacing: 6) {
                Image(systemName: completedOpen ? "chevron.down" : "chevron.right")
                  .font(.caption.weight(.semibold))
                  .frame(width: 12)
                Text("Completadas · \(done.count)")
                  .font(.subheadline.weight(.semibold))
                Spacer()
              }
              .foregroundStyle(.secondary)
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .listRowInsets(EdgeInsets(top: 18, leading: 20, bottom: 6, trailing: 20))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.a1SurfaceBackground)

            if completedOpen {
              ForEach(done) { TaskRow(task: $0, showProject: true) }
            }
          }
          .listSectionSeparator(.hidden)
        }
      }
    }
    .listStyle(.plain)
    .environment(\.defaultMinListRowHeight, 0)
    .scrollContentBackground(.hidden)
    .contentMargins(.bottom, 100, for: .scrollContent)
    .background {
      GeometryReader { proxy in
        let topInset = scroll.topInset > 0 ? scroll.topInset : proxy.safeAreaInsets.top
        ZStack(alignment: .top) {
          Color.a1SurfaceBackground
          if let cover = view.cover {
            let height = topInset + visibleCoverHeight + max(0, -scroll.offset)
            CoverFill(cover: cover)
              .frame(height: height + 16)
              .offset(y: scroll.offset > 0 ? -scroll.offset : 0)
          }
        }
        .ignoresSafeArea()
      }
    }
    .onScrollGeometryChange(for: ScrollMetrics.self) { geo in
      ScrollMetrics(offset: geo.contentOffset.y + geo.contentInsets.top, topInset: geo.contentInsets.top)
    } action: { _, metrics in
      scroll = metrics
      // Past the big title (taller with a cover): the bar shows the name.
      headerScrolledAway = metrics.offset > (view.cover == nil ? 56 : visibleCoverHeight + 48)
    }
  }

  private func sectionHeader<Trailing: View>(
    _ title: String, collapsed: Binding<Bool>, @ViewBuilder trailing: @escaping () -> Trailing
  ) -> some View {
    ProjectSectionHeader(title, collapsed: collapsed, trailing: trailing)
      .listRowInsets(EdgeInsets(top: 6, leading: 20, bottom: 4, trailing: 20))
      .listRowSeparator(.hidden)
      .listRowBackground(Color.a1SurfaceBackground)
  }
  #endif

  #if os(macOS)
  private func content(_ view: CustomView) -> some View {
    let open = store.openTasks(in: view)
    let done = store.completedTasks(in: view)
    let notes = notes(view)
    let links = links(view)
    let images = images(view)
    let projects = store.projects(in: view)
    return ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        if let cover = view.cover {
          Menu { CoverChoices(current: cover) { store.setCover($0, ofView: view.id) } } label: {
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

        VStack(alignment: .leading, spacing: 6) {
          HStack(alignment: .firstTextBaseline, spacing: 10) {
            if let icon = view.icon { Text(icon).font(.system(size: 24)) }
            Text(view.name).font(.system(size: 26, weight: .bold))
            Spacer()
            if !open.isEmpty {
              Text("\(open.count)").font(.system(size: 22, weight: .medium)).foregroundStyle(.secondary).monospacedDigit()
            }
          }
          projectChips(projects)
        }

        if projects.isEmpty {
          noProjects(view).frame(maxWidth: .infinity).padding(.vertical, 48)
        } else {
          if !notes.isEmpty {
            macCard("Notas · \(notes.count)", collapsed: $notesCollapsed, add: ("Nueva nota", { newNote(view) })) {
              ForEach(notes) { note in
                NoteRowLink(note: note, showPlace: true).padding(.horizontal, 12).padding(.vertical, 8)
                if note.id != notes.last?.id { Divider() }
              }
            }
          }
          if !links.isEmpty {
            macCard("Links · \(links.count)", collapsed: $linksCollapsed, add: ("Nuevo link", { newLink(view) })) {
              ForEach(links) { link in
                LinkRow(link: link, showPlace: true).padding(.horizontal, 12).padding(.vertical, 8)
                if link.id != links.last?.id { Divider() }
              }
            }
          }
          if !images.isEmpty {
            macCard("Imágenes · \(images.count)", collapsed: $imagesCollapsed, add: ("Nueva imagen", { newImage(view) })) {
              ImageStrip(images: images, inset: 10).padding(.vertical, 10)
            }
          }

          if open.isEmpty {
            Text(done.isEmpty ? "Sin tareas todavía." : "Todo listo.")
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 24)
          } else {
            ForEach(taskGroups(view, open), id: \.project?.id) { group in
              VStack(alignment: .leading, spacing: 6) {
                if let project = group.project {
                  HStack(spacing: 6) {
                    ProjectBadge(project: project, size: 16)
                    Text(project.name).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                  }
                  .padding(.horizontal, 4)
                }
                LazyVStack(spacing: 0) {
                  ForEach(Array(group.tasks.enumerated()), id: \.element.id) { index, task in
                    TaskRow(task: task, showProject: !groupByProject)
                    if index < group.tasks.count - 1 { Divider().padding(.leading, 38) }
                  }
                }
              }
            }
          }

          if !done.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
              Button {
                withAnimation(.easeInOut(duration: 0.15)) { completedOpen.toggle() }
              } label: {
                HStack(spacing: 6) {
                  Image(systemName: completedOpen ? "chevron.down" : "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .frame(width: 12)
                  Text("Completadas · \(done.count)").font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(.secondary)
              }
              .buttonStyle(.plain)
              .padding(.horizontal, 4)
              if completedOpen {
                LazyVStack(spacing: 0) {
                  ForEach(done) { TaskRow(task: $0, showProject: true) }
                }
                .opacity(0.75)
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

  private func macCard<Rows: View>(
    _ title: String, collapsed: Binding<Bool>, add: (String, () -> Void), @ViewBuilder rows: () -> Rows
  ) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      ProjectSectionHeader(title, collapsed: collapsed) {
        Button(action: add.1) {
          Image(systemName: "plus")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
            .frame(width: 22, height: 20)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(add.0)
        .accessibilityLabel(add.0)
      }
      .padding(.horizontal, 4)
      if !collapsed.wrappedValue {
        VStack(spacing: 0) { rows() }
          .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 10))
          .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.primary.opacity(0.07), lineWidth: 1))
      }
    }
  }
  #endif

  /// The joined projects as overlapping icons (like a shared project's members) and how many; each
  /// icon opens its project.
  private func projectChips(_ projects: [TaskProject]) -> some View {
    HStack(spacing: 10) {
      HStack(spacing: -6) {
        ForEach(projects.prefix(6)) { project in
          Button { nav.push(.project(project.id)) } label: {
            ProjectBadge(project: project, size: 28)
              .overlay(Circle().stroke(chipRing, lineWidth: 2))
          }
          .buttonStyle(.plain)
          .accessibilityLabel("Abrir \(project.name)")
        }
      }
      if !projects.isEmpty {
        Text(projects.count == 1 ? "1 proyecto" : "\(projects.count) proyectos")
          .font(.footnote)
          .foregroundStyle(.secondary)
      }
      Spacer(minLength: 0)
    }
  }

  /// Separates the overlapping icons, in the page's background color.
  private var chipRing: Color {
    #if os(iOS)
    Color.a1SurfaceBackground
    #else
    Color(nsColor: .textBackgroundColor)
    #endif
  }

  private func noProjects(_ view: CustomView) -> some View {
    ContentUnavailableView {
      Label("Esta vista se quedó sin proyectos", systemImage: "square.stack")
    } description: {
      Text("Editala para elegir qué proyectos unir.")
    } actions: {
      Button("Editar vista") { nav.sheet = .editView(view.id) }
    }
  }

  private func addButton(_ label: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: "plus")
        .font(.subheadline.weight(.semibold))
        .frame(width: 28, height: 24, alignment: .trailing)
        .contentShape(Rectangle())
    }
    .buttonStyle(.borderless)
    .accessibilityLabel(label)
  }
}

/// "Nueva vista" / "Editar vista" (web: CustomViewDialog): name, emoji, and which projects it joins.
/// The first project picked is where new tasks from the view go.
struct CustomViewSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.dismiss) private var dismiss
  /// nil: a new view.
  let viewId: ViewID?

  @State private var name = ""
  @State private var icon = ""
  @State private var cover: ProjectCover?
  @State private var picked: [ProjectID] = []
  @State private var busy = false
  @State private var error: String?
  @State private var ready = false
  @FocusState private var nameFocused: Bool

  private var chosenIcon: String? {
    let trimmed = icon.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
  }

  private var canSave: Bool {
    !busy && !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !picked.isEmpty
  }

  var body: some View {
    let existing = viewId.flatMap { store.customView($0) }
    // Archived projects only when already in the view.
    let available = store.orderedProjects + store.archivedProjects.filter { picked.contains($0.id) }
    NavigationStack {
      Form {
        Section {
          HStack(spacing: 12) {
            ZStack {
              Circle().fill(chosenIcon == nil ? Color.accentColor : Color.a1TertiaryFill)
              if let chosenIcon {
                Text(chosenIcon).font(.system(size: 22))
              } else {
                Image(systemName: "square.stack.fill").font(.system(size: 17, weight: .semibold)).foregroundStyle(.white)
              }
            }
            .frame(width: 40, height: 40)
            TextField("Nombre", text: $name, prompt: Text("Nombre (ej.: Compras)"))
              .font(.body.weight(.medium))
              .a1PlaceholderField()
              .focused($nameFocused)
              .submitLabel(.done)
              .onSubmit(save)
              .onChange(of: name) { _, v in if v.count > CustomView.nameMax { name = String(v.prefix(CustomView.nameMax)) } }
              .accessibilityIdentifier("view.name")
          }
        }

        Section("Ícono") {
          ProjectEmojiPicker(icon: $icon)
        }

        Section("Portada") {
          CoverPicker(cover: $cover)
        }

        Section {
          ForEach(available) { project in
            let on = picked.contains(project.id)
            Button {
              if on { picked.removeAll { $0 == project.id } } else if picked.count < CustomView.projectsMax { picked.append(project.id) }
            } label: {
              HStack(spacing: 12) {
                ProjectBadge(project: project, size: 26)
                Text(project.name).foregroundStyle(.primary).lineLimit(1)
                Spacer()
                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                  .font(.title3)
                  .foregroundStyle(on ? Color.accentColor : Color.secondary.opacity(0.5))
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(on ? .isSelected : [])
            .accessibilityIdentifier("view.project.\(project.id)")
          }
        } header: {
          Text("Proyectos")
        } footer: {
          if let first = picked.first.flatMap({ store.projects[$0] }) {
            Text("Las tareas nuevas desde la vista van a \(first.name).")
          } else {
            Text("Elegí los proyectos que querés ver juntos.")
          }
        }

        if let error {
          Section { Text(error).foregroundStyle(.red) }
        }
      }
      .a1SheetFrame(minWidth: 440, minHeight: 520)
      .navigationTitle(existing == nil ? "Nueva vista" : "Editar vista")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(role: .cancel) { dismiss() } label: { SheetButtonLabel("Cancelar", systemImage: "xmark") }
            .accessibilityLabel("Cancelar")
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(role: .confirm, action: save) {
            SheetButtonLabel(existing == nil ? "Crear" : "Guardar", systemImage: "checkmark", busy: busy)
          }
          .disabled(!canSave)
          .accessibilityLabel(existing == nil ? "Crear vista" : "Guardar")
          .accessibilityIdentifier("view.save")
        }
      }
      .onAppear {
        guard !ready else { return }
        ready = true
        if let existing {
          name = existing.name
          icon = existing.icon ?? ""
          cover = existing.cover
          picked = existing.projectIds
        } else {
          // From a project's screen, start with it picked.
          if let here = nav.projectOnScreen, store.projects[here] != nil { picked = [here] }
          nameFocused = true
        }
      }
    }
  }

  private func save() {
    guard canSave else { return }
    busy = true
    error = nil
    let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
    Task {
      do {
        if let viewId {
          try await store.updateCustomView(viewId, CustomViewUpdate(name: trimmed, icon: .some(chosenIcon), cover: .some(cover), projectIds: picked))
          dismiss()
        } else {
          let view = try await store.createCustomView(name: trimmed, icon: chosenIcon, cover: cover, projectIds: picked)
          dismiss()
          nav.go(.customView(view.id))
        }
      } catch {
        self.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        busy = false
      }
    }
  }
}

#if os(iOS)
/// Top of a view's page, like `ProjectCoverHeader`: the cover (tap to change it), the emoji overlapping
/// its bottom edge, and the view's name as the big title.
struct CustomViewCoverHeader: View {
  @Environment(AppStore.self) private var store
  let view: CustomView
  var coverHeight: CGFloat = 116

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let cover = view.cover {
        Menu {
          CoverChoices(current: cover) { store.setCover($0, ofView: view.id) }
        } label: {
          Color.clear
            .frame(maxWidth: .infinity)
            .frame(height: coverHeight)
            .contentShape(Rectangle())
        }
        .accessibilityLabel("Portada: \(cover.label). Cambiar portada")
      }

      VStack(alignment: .leading, spacing: 6) {
        if let icon = view.icon {
          Text(icon)
            .font(.system(size: 54))
            .frame(width: 76, height: 76)
            .background(Color.a1SurfaceBackground, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .padding(.top, view.cover != nil ? -38 : 8)
            .accessibilityHidden(true)
        }
        Text(view.name)
          .font(.largeTitle.weight(.bold))
          .lineLimit(3)
          .padding(.top, view.icon == nil ? (view.cover == nil ? 4 : 16) : 0)
          .accessibilityAddTraits(.isHeader)
      }
      .padding(.horizontal, 20)
      .padding(.bottom, 10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.a1SurfaceBackground)
    }
  }
}
#endif
