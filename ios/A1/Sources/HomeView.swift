import A1Kit
import SwiftUI

/// "Inicio": tiles (Hoy, Próximos, Todas, Asignadas), recent notes, "Mis vistas", "Mis proyectos" with a ⋯ menu per
/// project, and "Archivados" (web: ProjectsHomeView). Which ones show, and in what order, is up to the
/// person ("Personalizar Inicio", the leading button).
struct HomeView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @AppStorage(HomeLayout.key) private var layoutRaw = ""
  @State private var archivedOpen = false
  #if os(iOS)
  /// "Ordenar": drag handles on views and projects (long-press and drag works without it too).
  @State private var editMode: EditMode = .inactive
  #endif
  /// "Mis proyectos" shows only projects with this tag (`Tags.key`).
  @State private var tagFilter: String?

  /// Consecutive tiles share one grid; every other section stands alone.
  private enum Block: Identifiable {
    case tiles([HomeSection])
    case section(HomeSection)

    var id: String {
      switch self {
      case let .tiles(sections): "tiles-" + sections.map(\.rawValue).joined(separator: "-")
      case let .section(section): section.rawValue
      }
    }
  }

  private var blocks: [Block] {
    let shown = HomeLayout.decode(layoutRaw).filter(\.visible).map(\.section).filter { section in
      switch section {
      case .assigned: store.hasSharedProject
      case .archived: !store.archivedProjects.isEmpty
      case .notes: !store.notes.isEmpty
      case .links: !store.visibleLinks.isEmpty
      default: true
      }
    }
    var blocks: [Block] = []
    for section in shown {
      if section.isTile, case let .tiles(previous)? = blocks.last {
        blocks[blocks.count - 1] = .tiles(previous + [section])
      } else {
        blocks.append(section.isTile ? .tiles([section]) : .section(section))
      }
    }
    return blocks
  }

  var body: some View {
    List {
      ForEach(blocks) { block in
        switch block {
        case let .tiles(sections): tiles(sections)
        case let .section(section): self.section(section)
        }
      }
    }
    .a1ListStyle()
    #if os(iOS)
    .listSectionSpacing(.compact)
    .environment(\.editMode, $editMode)
    #endif
    .navigationTitle("Inicio")
    .toolbar {
      ToolbarItem(placement: .a1Leading) {
        Button { nav.sheet = .customizeHome } label: { Image(systemName: "square.grid.2x2") }
          .help("Personalizar Inicio")
          .accessibilityLabel("Personalizar Inicio")
          .accessibilityIdentifier("home.customize")
      }

      ToolbarItem(placement: .a1Leading) {
        ConnectionBadge(status: store.connection)
      }
      // Search in the top bar; "+" lives in the bottom dock on iPhone and in the top bar on iPad/Mac.
      SearchToolbarItem()
      if nav.split {
        ToolbarSpacer(.fixed, placement: .a1Trailing)
        NewTaskToolbarItem()
      }
    }
  }

  /// A section title with "Ordenar" / "Listo" on the right (Apple's Edit button, like Health's
  /// "Editar" next to Favoritos): shows drag handles on the lists you can reorder.
  @ViewBuilder private func orderHeader(_ title: String, canOrder: Bool) -> some View {
    HStack {
      Text(title)
      Spacer()
      #if os(iOS)
      if canOrder || editMode.isEditing {
        Button(editMode.isEditing ? "Listo" : "Ordenar") {
          withAnimation { editMode = editMode.isEditing ? .inactive : .active }
        }
        .font(.subheadline.weight(editMode.isEditing ? .semibold : .regular))
        .textCase(nil)
        .accessibilityHint("Arrastrá las filas para cambiar el orden")
      }
      #endif
    }
  }

  // MARK: tiles

  @ViewBuilder private func tiles(_ sections: [HomeSection]) -> some View {
    Section {
      VStack(spacing: 12) {
        let rows = stride(from: 0, to: sections.count, by: 2).map { Array(sections[$0..<min($0 + 2, sections.count)]) }
        ForEach(rows, id: \.self) { row in
          if row.count == 2 {
            HStack(spacing: 12) { tile(row[0]); tile(row[1]) }
          } else {
            tile(row[0], wide: true)
          }
        }
      }
      .listRowInsets(EdgeInsets())
      .listRowBackground(Color.clear)
    }
  }

  private func tile(_ section: HomeSection, wide: Bool = false) -> some View {
    let (tint, count, route): (Color, Int, Nav.Route) = switch section {
    case .today: (.accentColor, store.todayTasks.count, .today)
    case .upcoming: (.red, store.upcomingWeekCount, .upcoming)
    case .assigned: (.purple, store.assignedToMe.count, .assigned)
    default: (.gray, store.allOpenTasks.count, .all)
    }
    return SmartTile(title: section.title, symbol: section.symbol, tint: tint, count: count, wide: wide) {
      nav.homePath.append(route)
    }
  }

  // MARK: sections

  @ViewBuilder private func section(_ section: HomeSection) -> some View {
    switch section {
    case .notes:
      // The latest notes; all of them are in Notas.
      let recent = Array(store.orderedNotes.prefix(5))
      Section {
        ForEach(recent) { NoteRowLink(note: $0) }
        if store.notes.count > recent.count {
          Button { nav.go(.notes) } label: {
            Text("Ver todas las notas (\(store.notes.count))").font(.subheadline.weight(.medium))
          }
          .foregroundStyle(Color.accentColor)
        }
      } header: {
        Text("Notas recientes")
      }
    case .links:
      // The latest links; all of them are in Links.
      let all = store.visibleLinks
      let recent = Array(all.prefix(5))
      Section {
        ForEach(recent) { LinkRow(link: $0, showPlace: true) }
        if all.count > recent.count {
          Button { nav.go(.links) } label: {
            Text("Ver todos los links (\(all.count))").font(.subheadline.weight(.medium))
          }
          .foregroundStyle(Color.accentColor)
        }
      } header: {
        Text("Links recientes")
      }
    case .views:
      Section {
        ForEach(store.customViews) { view in
          HomeCustomViewRow(view: view)
        }
        .onMove { store.moveCustomViews(from: $0, to: $1) }
        .moveDisabled(store.customViews.count < 2)
        Button { nav.sheet = .newView } label: {
          HStack(spacing: 12) {
            ZStack {
              Circle().fill(Color.accentColor.opacity(0.14))
              Image(systemName: "plus")
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(Color.accentColor)
            }
            .frame(width: 32, height: 32)
            Text("Nueva vista")
              .font(.body.weight(.medium))
          }
          .foregroundStyle(Color.accentColor)
        }
        .accessibilityIdentifier("home.newView")
      } header: {
        orderHeader("Mis vistas", canOrder: store.customViews.count > 1)
      } footer: {
        if store.customViews.isEmpty {
          Text("Uní varios proyectos en una sola lista, por ejemplo Súper y Verdulería en «Compras».")
        }
      }
    case .projects:
      let projectTags = filterTags(store.orderedProjects.flatMap(\.tags))
      let tagKey = tagFilter.flatMap { key in projectTags.contains { Tags.key($0) == key } ? key : nil }
      Section {
        if let tagKey, let tag = projectTags.first(where: { Tags.key($0) == tagKey }) {
          TagFilterBanner(tag: tag) { tagFilter = nil }
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 4, trailing: 0))
        }
        ForEach(store.orderedProjects.filter { Tags.matches($0.tags, tagKey) }) { project in
          HomeProjectRow(project: project, unread: store.hasUnread(project.id))
        }
        .onMove { store.moveProjects(from: $0, to: $1) }
        Button { nav.creatingProject = true } label: {
          HStack(spacing: 12) {
            ZStack {
              Circle().fill(Color.accentColor.opacity(0.14))
              Image(systemName: "plus")
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(Color.accentColor)
            }
            .frame(width: 32, height: 32)
            Text("Nuevo proyecto")
              .font(.body.weight(.medium))
          }
          .foregroundStyle(Color.accentColor)
        }
      } header: {
        HStack {
          orderHeader("Mis proyectos", canOrder: store.orderedProjects.count > 1)
          if !projectTags.isEmpty {
            TagFilterMenu(tags: projectTags, active: $tagFilter)
              .textCase(nil)
          }
        }
      }
    case .archived:
      Section(isExpanded: $archivedOpen) {
        ForEach(store.archivedProjects) { project in
          HomeProjectRow(project: project, unread: false)
        }
      } header: {
        Label("Archivados (\(store.archivedProjects.count))", systemImage: "archivebox")
      }
    default:
      EmptyView()
    }
  }
}

struct SmartTile: View {
  let title: String
  let symbol: String
  let tint: Color
  let count: Int
  var wide = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Group {
        if wide {
          HStack(spacing: 12) {
            icon
            Text(title)
              .font(.subheadline.weight(.semibold))
              .foregroundStyle(.secondary)
              .lineLimit(1)
            Spacer()
            Text("\(count)")
              .font(.title2.bold())
              .foregroundStyle(.primary)
              .monospacedDigit()
          }
        } else {
          VStack(alignment: .leading, spacing: 10) {
            HStack {
              icon
              Spacer()
              Text("\(count)")
                .font(.title2.bold())
                .foregroundStyle(.primary)
                .monospacedDigit()
            }
            Text(title)
              .font(.subheadline.weight(.semibold))
              .foregroundStyle(.secondary)
          }
        }
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(title), \(count)")
  }

  private var icon: some View {
    Image(systemName: symbol)
      .font(.system(size: 15, weight: .semibold))
      .foregroundStyle(.white)
      .frame(width: 32, height: 32)
      .background(tint, in: Circle())
  }
}

struct HomeProjectRow: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let project: TaskProject
  let unread: Bool
  #if os(iOS)
  @Environment(\.editMode) private var editMode
  private var ordering: Bool { editMode?.wrappedValue.isEditing ?? false }
  #else
  private let ordering = false
  #endif

  var body: some View {
    HStack(spacing: 8) {
      // A tap gesture, not a Button: a Button makes the List highlight the whole row gray while it's swiped.
      HStack(spacing: 12) {
        ProjectBadge(project: project)
        VStack(alignment: .leading, spacing: 2) {
          Text(project.name).lineLimit(1)
          if !project.tags.isEmpty {
            ProjectTagsLine(project: project)
          }
        }
        .layoutPriority(1) // the name gets its width before the trailing count and buttons
        if project.members.count > 1 {
          Image(systemName: "person.2.fill").font(.caption).foregroundStyle(.secondary)
        }
        Spacer(minLength: 4)
        if unread { Circle().fill(Color.accentColor).frame(width: 8, height: 8).accessibilityLabel("Actividad nueva") }
        let count = store.openTasks(in: project.id).count
        if count > 0 { Text("\(count)").foregroundStyle(.secondary).monospacedDigit() }
      }
      .contentShape(Rectangle())
      .onTapGesture { nav.homePath.append(.project(project.id)) }
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isButton)

      // While ordering, only the drag handle sits on the right (like Recordatorios).
      if !ordering {
        Menu {
          ProjectMenuItems(projectId: project.id)
        } label: {
          Image(systemName: "ellipsis")
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .frame(width: 28, height: 28)
            .contentShape(Rectangle())
        }
        .tint(.secondary)
        .accessibilityLabel("Opciones de \(project.name)")

        Image(systemName: "chevron.right")
          .font(.footnote.weight(.semibold))
          .foregroundStyle(.tertiary)
          .accessibilityHidden(true)
      }
    }
    .contextMenu { ProjectMenuItems(projectId: project.id) }
    // Explicit, like task rows: with the default background the swiped row turns gray.
    .listRowBackground(Color.a1CardBackground)
    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
      // Not role: .destructive — that animates the row out before the confirmation is answered.
      if store.isOwner(project.id) {
        Button { nav.confirm = .deleteProject(project.id) } label: {
          Label("Eliminar", systemImage: "trash").labelStyle(.iconOnly)
        }
        .tint(.red)
      } else {
        Button { nav.confirm = .leaveProject(project.id) } label: {
          Label("Salir", systemImage: "rectangle.portrait.and.arrow.right").labelStyle(.iconOnly)
        }
        .tint(.red)
      }
    }
  }
}
