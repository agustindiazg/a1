import A1Kit
import SwiftUI

/// "Listas": smart tiles, "Mis listas" with a ⋯ menu per list, and "Archivadas" (web: ListsHomeView).
struct ListsHomeView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var archivedOpen = false

  var body: some View {
    List {
      Section {
        VStack(spacing: 12) {
          HStack(spacing: 12) {
            SmartTile(title: "Hoy", symbol: "calendar", tint: .accentColor, count: store.todayTasks.count) {
              nav.listsPath.append(.today)
            }
            SmartTile(title: "Próximos", symbol: "calendar.badge.clock", tint: .red, count: store.upcomingWeekCount) {
              nav.listsPath.append(.upcoming)
            }
          }
          if store.hasSharedList {
            HStack(spacing: 12) {
              SmartTile(title: "Todas", symbol: "tray.fill", tint: .gray, count: store.allOpenTasks.count) {
                nav.listsPath.append(.all)
              }
              SmartTile(title: "Asignadas a mí", symbol: "person.crop.circle.badge.checkmark", tint: .purple,
                        count: store.assignedToMe.count) {
                nav.listsPath.append(.assigned)
              }
            }
          } else {
            SmartTile(title: "Todas", symbol: "tray.fill", tint: .gray,
                      count: store.allOpenTasks.count, wide: true) {
              nav.listsPath.append(.all)
            }
          }
        }
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
      }

      Section("Mis listas") {
        ForEach(store.orderedLists) { list in
          HomeListRow(list: list, unread: store.hasUnread(list.id))
        }
        Button { nav.creatingList = true } label: {
          HStack(spacing: 12) {
            ZStack {
              Circle().fill(Color.accentColor.opacity(0.14))
              Image(systemName: "plus")
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(Color.accentColor)
            }
            .frame(width: 32, height: 32)
            Text("Nueva lista")
              .font(.body.weight(.medium))
          }
          .foregroundStyle(Color.accentColor)
        }
      }

      if !store.archivedLists.isEmpty {
        Section(isExpanded: $archivedOpen) {
          ForEach(store.archivedLists) { list in
            HomeListRow(list: list, unread: false)
          }
        } header: {
          Label("Archivadas (\(store.archivedLists.count))", systemImage: "archivebox")
        }
      }
    }
    .a1ListStyle()
    #if os(iOS)
    .listSectionSpacing(.compact)
    #endif
    .navigationTitle("Listas")
    .toolbar {
      ToolbarItem(placement: .a1Leading) {
        ConnectionBadge(status: store.connection)
      }
      NewTaskToolbarItem()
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

struct HomeListRow: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let list: TaskList
  let unread: Bool

  var body: some View {
    HStack(spacing: 8) {
      // A tap gesture, not a Button: a Button makes the List highlight the whole row gray while it's swiped.
      HStack(spacing: 12) {
        ListBadge(list: list)
        Text(list.name).lineLimit(1)
        if list.members.count > 1 {
          Image(systemName: "person.2.fill").font(.caption).foregroundStyle(.secondary)
        }
        Spacer(minLength: 4)
        if unread { Circle().fill(Color.accentColor).frame(width: 8, height: 8).accessibilityLabel("Actividad nueva") }
        let count = store.openTasks(in: list.id).count
        if count > 0 { Text("\(count)").foregroundStyle(.secondary).monospacedDigit() }
      }
      .contentShape(Rectangle())
      .onTapGesture { nav.listsPath.append(.list(list.id)) }
      .accessibilityElement(children: .combine)
      .accessibilityAddTraits(.isButton)

      Menu {
        ListMenuItems(listId: list.id)
      } label: {
        Image(systemName: "ellipsis")
          .font(.subheadline)
          .foregroundStyle(.secondary)
          .frame(width: 28, height: 28)
          .contentShape(Rectangle())
      }
      .tint(.secondary)
      .accessibilityLabel("Opciones de \(list.name)")

      Image(systemName: "chevron.right")
        .font(.footnote.weight(.semibold))
        .foregroundStyle(.tertiary)
        .accessibilityHidden(true)
    }
    .contextMenu { ListMenuItems(listId: list.id) }
    // Explicit, like task rows: with the default background the swiped row turns gray.
    .listRowBackground(Color.a1CardBackground)
    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
      // Not role: .destructive — that animates the row out before the confirmation is answered.
      if store.isOwner(list.id) {
        Button { nav.confirm = .deleteList(list.id) } label: {
          Label("Eliminar", systemImage: "trash").labelStyle(.iconOnly)
        }
        .tint(.red)
      } else {
        Button { nav.confirm = .leaveList(list.id) } label: {
          Label("Salir", systemImage: "rectangle.portrait.and.arrow.right").labelStyle(.iconOnly)
        }
        .tint(.red)
      }
    }
  }
}
