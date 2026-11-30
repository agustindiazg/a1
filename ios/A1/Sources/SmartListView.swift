import A1Kit
import SwiftUI

enum SmartKind: Hashable {
  case today, upcoming, assigned

  var title: String {
    switch self {
    case .today: "Hoy"
    case .upcoming: "Próximos"
    case .assigned: "Asignadas a mí"
    }
  }
}

/// Hoy · Próximos · Asignadas a mí (web: SmartView). Overdue tasks get their own section with
/// "Pasar todas a Hoy"; Próximos groups the next 7 days by day, then "Más adelante".
struct SmartListView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let kind: SmartKind

  var body: some View {
    let g = groups
    Group {
      #if os(macOS)
      macContent(g)
      #else
      iosContent(g)
      #endif
    }
    #if os(macOS)
    .navigationTitle("")
    #else
    .navigationTitle(kind.title)
    #endif
    .toolbar { NewTaskToolbarItem() }
    .refreshable { store.resume() }
  }

  #if os(macOS)
  private func macContent(_ g: Groups) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
          Text(kind.title)
            .font(.system(size: 26, weight: .bold))
          if kind == .today {
            Text(Date.now.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(.app)).capitalizedFirst)
              .font(.system(size: 15, weight: .medium))
              .foregroundStyle(.secondary)
          }
          Spacer()
          let total = totalCount(g)
          if total > 0 {
            Text("\(total)")
              .font(.system(size: 22, weight: .medium))
              .foregroundStyle(.secondary)
              .monospacedDigit()
          }
        }

        if isEmpty(g) {
          empty
            .frame(maxWidth: .infinity)
            .padding(.vertical, 64)
        } else if kind == .assigned {
          macTaskStack(g.assigned)
        } else {
          if !g.overdue.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
              HStack {
                Text("Vencidas · \(g.overdue.count)")
                  .font(.subheadline.weight(.semibold))
                  .foregroundStyle(.red)
                Spacer()
                Button("Pasar todas a Hoy") {
                  let n = store.moveOverdueToToday()
                  nav.show(n == 1 ? "Se pasó 1 tarea vencida a Hoy" : "Se pasaron \(n) tareas vencidas a Hoy")
                }
                .buttonStyle(.borderless)
                .font(.caption.weight(.medium))
              }
              .padding(.horizontal, 4)
              macTaskStack(g.overdue)
            }
          }

          if kind == .today {
            if !g.today.isEmpty {
              VStack(alignment: .leading, spacing: 6) {
                if !g.overdue.isEmpty {
                  Text("Hoy")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 4)
                }
                macTaskStack(g.today)
              }
            }
          } else {
            ForEach(g.days, id: \.day) { day in
              VStack(alignment: .leading, spacing: 6) {
                Text(dayTitle(day.day))
                  .font(.subheadline.weight(.semibold))
                  .foregroundStyle(.secondary)
                  .padding(.horizontal, 4)
                macTaskStack(day.tasks)
              }
            }
            if !g.later.isEmpty {
              VStack(alignment: .leading, spacing: 6) {
                Text("Más adelante")
                  .font(.subheadline.weight(.semibold))
                  .foregroundStyle(.secondary)
                  .padding(.horizontal, 4)
                macTaskStack(g.later)
              }
            }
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

  private func totalCount(_ g: Groups) -> Int {
    switch kind {
    case .today: g.overdue.count + g.today.count
    case .upcoming: g.overdue.count + g.days.reduce(0) { $0 + $1.tasks.count } + g.later.count
    case .assigned: g.assigned.count
    }
  }

  private func macTaskStack(_ items: [TaskItem]) -> some View {
    LazyVStack(spacing: 0) {
      ForEach(Array(items.enumerated()), id: \.element.id) { index, task in
        TaskRow(task: task, showList: true)
        if index < items.count - 1 {
          Divider().padding(.leading, 38)
        }
      }
    }
  }
  #endif

  #if os(iOS)
  private func iosContent(_ g: Groups) -> some View {
    List {
      if kind == .today {
        Section {
          Text(Date.now.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(.app)).capitalizedFirst)
            .font(.subheadline)
            .foregroundStyle(.secondary)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 4, bottom: 0, trailing: 4))
        }
      }

      if kind == .assigned {
        Section { ForEach(g.assigned) { TaskRow(task: $0, showList: true) } }
      } else {
        if !g.overdue.isEmpty {
          Section {
            ForEach(g.overdue) { TaskRow(task: $0, showList: true) }
          } header: {
            HStack {
              Text("Vencidas · \(g.overdue.count)").foregroundStyle(.red)
              Spacer()
              Button("Pasar todas a Hoy") {
                let n = store.moveOverdueToToday()
                nav.show(n == 1 ? "Se pasó 1 tarea vencida a Hoy" : "Se pasaron \(n) tareas vencidas a Hoy")
              }
              .buttonStyle(.borderless)
              .font(.footnote.weight(.medium))
              .textCase(nil)
            }
          }
        }
        if kind == .today {
          if !g.today.isEmpty {
            Section(g.overdue.isEmpty ? "" : "Hoy") { ForEach(g.today) { TaskRow(task: $0, showList: true) } }
          }
        } else {
          ForEach(g.days, id: \.day) { day in
            Section(dayTitle(day.day)) { ForEach(day.tasks) { TaskRow(task: $0, showList: true) } }
          }
          if !g.later.isEmpty {
            Section("Más adelante") { ForEach(g.later) { TaskRow(task: $0, showList: true) } }
          }
        }
      }
    }
    .a1ListStyle()
    .overlay {
      if isEmpty(g) { empty }
    }
  }
  #endif

  private struct Groups {
    var overdue: [TaskItem] = []
    var today: [TaskItem] = []
    var days: [(day: String, tasks: [TaskItem])] = []
    var later: [TaskItem] = []
    var assigned: [TaskItem] = []
  }

  private var groups: Groups {
    var g = Groups()
    let today = DueDates.today(), weekEnd = DueDates.addingDays(7)
    let visible = Set(store.orderedLists.map(\.id))
    let open = store.tasks.values.filter { !$0.done && visible.contains($0.listId) }
    let dated = open.filter { $0.dueDate != nil }
      .sorted { ($0.dueDate!, -$0.position) < ($1.dueDate!, -$1.position) }
    var byDay: [String: [TaskItem]] = [:]
    for t in dated {
      let d = t.dueDate!
      if d < today { g.overdue.append(t) }
      else if d == today { g.today.append(t); byDay[d, default: []].append(t) }
      else if d <= weekEnd { byDay[d, default: []].append(t) }
      else { g.later.append(t) }
    }
    g.days = byDay.keys.sorted().map { ($0, byDay[$0]!) }
    g.assigned = store.assignedToMe
    return g
  }

  private func isEmpty(_ g: Groups) -> Bool {
    switch kind {
    case .today: g.overdue.isEmpty && g.today.isEmpty
    case .upcoming: g.overdue.isEmpty && g.days.isEmpty && g.later.isEmpty
    case .assigned: g.assigned.isEmpty
    }
  }

  @ViewBuilder private var empty: some View {
    switch kind {
    case .today:
      #if os(macOS)
      ContentUnavailableView("Todo despejado por hoy.", systemImage: "sun.max", description: Text("Hacé clic en + o presioná ⌘N cuando se te ocurra algo."))
      #else
      ContentUnavailableView("Todo despejado por hoy.", systemImage: "sun.max", description: Text("Tocá + cuando se te ocurra algo."))
      #endif
    case .upcoming:
      ContentUnavailableView("Nada programado por ahora.", systemImage: "calendar",
                             description: Text("Sumale fecha a cualquier tarea para planificar tu semana."))
    case .assigned:
      #if os(macOS)
      ContentUnavailableView("No tenés tareas asignadas.", systemImage: "person.crop.circle.badge.checkmark",
                             description: Text("En una lista compartida, hacé clic derecho en una tarea › Asignar a."))
      #else
      ContentUnavailableView("No tenés tareas asignadas.", systemImage: "person.crop.circle.badge.checkmark",
                             description: Text("En una lista compartida, mantené presionada una tarea › Asignar a."))
      #endif
    }
  }

  private func dayTitle(_ iso: String) -> String {
    if DueDates.isToday(iso) { return "Hoy" }
    guard let date = DueDates.date(iso) else { return iso }
    if Calendar.current.isDateInTomorrow(date) { return "Mañana" }
    return date.formatted(.dateTime.weekday(.wide).day().month(.abbreviated).locale(.app)).capitalizedFirst
  }
}

extension String {
  /// "domingo, 29 de noviembre" → "Domingo, 29 de noviembre" (`.capitalized` would also give "De").
  var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}
