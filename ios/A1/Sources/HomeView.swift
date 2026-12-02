import A1Kit
import SwiftUI

/// "Inicio": smart tiles, the latest notes (if turned on in Preferencias), "Mis proyectos" with a ⋯ menu per project, and "Archivados" (web: ProjectsHomeView).
struct HomeView: View {
  /// Settings › Preferencias: the latest notes on Inicio (off for now; this device only).
  static let showsNotesKey = "a1.homeShowsNotes"
  @AppStorage(HomeView.showsNotesKey) private var showsNotes = false
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var archivedOpen = false

  var body: some View {
    List {
      Section {
        VStack(spacing: 12) {
          HStack(spacing: 12) {
            SmartTile(title: "Hoy", symbol: "calendar", tint: .accentColor, count: store.todayTasks.count) {
              nav.homePath.append(.today)
            }
            SmartTile(title: "Próximos", symbol: "calendar.badge.clock", tint: .red, count: store.upcomingWeekCount) {
              nav.homePath.append(.upcoming)
            }
          }
          if store.hasSharedProject {
            HStack(spacing: 12) {
              SmartTile(title: "Todas", symbol: "tray.fill", tint: .gray, count: store.allOpenTasks.count) {
                nav.homePath.append(.all)
              }
              SmartTile(title: "Asignadas a mí", symbol: "person.crop.circle.badge.checkmark", tint: .purple,
                        count: store.assignedToMe.count) {
                nav.homePath.append(.assigned)
              }
            }
          } else {
            SmartTile(title: "Todas", symbol: "tray.fill", tint: .gray,
                      count: store.allOpenTasks.count, wide: true) {
              nav.homePath.append(.all)
            }
          }
        }
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
      }

      // The latest notes; all of them are in Notas.
      let recent = showsNotes ? Array(store.orderedNotes.prefix(5)) : []
      if !recent.isEmpty {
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
      }

      Section("Mis proyectos") {
        ForEach(store.orderedProjects) { project in
          HomeProjectRow(project: project, unread: store.hasUnread(project.id))
        }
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
      }

      if !store.archivedProjects.isEmpty {
        Section(isExpanded: $archivedOpen) {
          ForEach(store.archivedProjects) { project in
            HomeProjectRow(project: project, unread: false)
          }
        } header: {
          Label("Archivados (\(store.archivedProjects.count))", systemImage: "archivebox")
        }
      }
    }
    .a1ListStyle()
    #if os(iOS)
    .listSectionSpacing(.compact)
    #endif
    .navigationTitle("Inicio")
    .toolbar {
      ToolbarItem(placement: .a1Leading) {
        ConnectionBadge(status: store.connection)
      }
      // Search and "+": two separate glass buttons, neither filled.
      SearchToolbarItem()
      ToolbarSpacer(.fixed, placement: .a1Trailing)
      NewTaskToolbarItem(prominent: false)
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

  var body: some View {
    HStack(spacing: 8) {
      // A tap gesture, not a Button: a Button makes the List highlight the whole row gray while it's swiped.
      HStack(spacing: 12) {
        ProjectBadge(project: project)
        Text(project.name).lineLimit(1)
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
