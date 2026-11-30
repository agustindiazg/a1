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
    .listStyle(.insetGrouped)
    .overlay {
      if isEmpty(g) { empty }
    }
    .navigationTitle(kind.title)
    .toolbar { NewTaskToolbarItem() }
    .refreshable { store.resume() }
  }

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
      ContentUnavailableView("Todo despejado por hoy.", systemImage: "sun.max", description: Text("Tocá + cuando se te ocurra algo."))
    case .upcoming:
      ContentUnavailableView("Nada programado por ahora.", systemImage: "calendar",
                             description: Text("Sumale fecha a cualquier tarea para planificar tu semana."))
    case .assigned:
      ContentUnavailableView("No tenés tareas asignadas.", systemImage: "person.crop.circle.badge.checkmark",
                             description: Text("En una lista compartida, mantené presionada una tarea › Asignar a."))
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
