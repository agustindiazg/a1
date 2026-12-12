import A1Kit
import SwiftUI

enum SmartKind: Hashable {
  case today, upcoming, all, assigned

  var title: String {
    switch self {
    case .today: "Hoy"
    case .upcoming: "Próximos"
    case .all: "Todas"
    case .assigned: "Asignadas a mí"
    }
  }

  var sessionSource: SessionSource {
    switch self {
    case .today: .today
    case .upcoming: .upcoming
    case .all: .all
    case .assigned: .assigned
    }
  }
}

/// How Hoy, Todas and Asignadas are ordered (web: the Manual / Prioridad / Fecha sort menu). Saved on
/// this device, one choice per view.
enum TaskSort: String, CaseIterable, Identifiable {
  case manual, priority, time

  var id: String { rawValue }

  /// "Hora" on Hoy (one day); "Fecha" where tasks span days.
  func label(for kind: SmartKind) -> String {
    switch self {
    case .manual: "Manual"
    case .priority: "Prioridad"
    case .time: kind == .today ? "Hora" : "Fecha"
    }
  }

  /// Orders tasks already in manual order (date, then position); ties keep that order.
  func apply(_ tasks: [TaskItem]) -> [TaskItem] {
    guard self != .manual else { return tasks }
    return tasks.enumerated().sorted { a, b in
      let (x, y) = (a.element, b.element)
      if self == .priority, x.priority != y.priority { return x.priority.rawValue > y.priority.rawValue }
      if self == .time {
        let kx = "\(x.dueDate ?? "9999-99-99") \(x.dueTime ?? "99:99")"
        let ky = "\(y.dueDate ?? "9999-99-99") \(y.dueTime ?? "99:99")"
        if kx != ky { return kx < ky }
        if x.priority != y.priority { return x.priority.rawValue > y.priority.rawValue }
      }
      return a.offset < b.offset
    }.map(\.element)
  }
}

/// Hoy · Próximos · Todas · Asignadas a mí (web: SmartView). Overdue tasks get their own section with
/// "Pasar todas a Hoy"; Próximos groups the next 7 days by day, then "Más adelante"; Todas shows every
/// task in one unified project with a collapsible Completed section. On iOS, Hoy also shows today's calendar
/// events (Ajustes › Calendario): mixed with the tasks by hour when sorted by Hora, else in a section above them.
struct SmartListView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let kind: SmartKind
  @State private var completedTodayOpen = false
  @State private var completedAllOpen = false
  @AppStorage("a1.sort.today") private var todaySortRaw = TaskSort.manual.rawValue
  @AppStorage("a1.sort.all") private var allSortRaw = TaskSort.manual.rawValue
  @AppStorage("a1.sort.assigned") private var assignedSortRaw = TaskSort.manual.rawValue
  /// Próximos as a list (by day) or as a calendar for organizing the week (iPhone and iPad). Saved on this device.
  @AppStorage("a1.upcoming.calendar") private var upcomingAsCalendar = false
  #if os(iOS)
  @State private var agenda = CalendarAgenda.shared
  @State private var openEvent: OpenAgendaEvent?
  #endif

  private var showsCalendar: Bool {
    #if os(iOS)
    kind == .upcoming && upcomingAsCalendar
    #else
    false
    #endif
  }

  /// This view's sort choice, or nil where there's no sort menu (Próximos is grouped by day).
  private var sortRaw: Binding<String>? {
    switch kind {
    case .today: $todaySortRaw
    case .all: $allSortRaw
    case .assigned: $assignedSortRaw
    case .upcoming: nil
    }
  }

  private var sort: TaskSort { sortRaw.flatMap { TaskSort(rawValue: $0.wrappedValue) } ?? .manual }

  private var todaySubtitle: String {
    Date.now
      .formatted(.dateTime.weekday(.abbreviated).day().month(.abbreviated).locale(.app))
      .replacingOccurrences(of: ".", with: "")
      .capitalizedFirst
  }

  var body: some View {
    let g = groups
    Group {
      #if os(macOS)
      macContent(g)
      #else
      if showsCalendar {
        PlanCalendarView()
      } else {
        iosContent(g)
      }
      #endif
    }
    #if os(macOS)
    .navigationTitle("")
    #else
    .navigationTitle(kind.title)
    .modifier(OptionalNavigationSubtitle(subtitle: kind == .today ? todaySubtitle : nil))
    #endif
    .toolbar {
      #if os(iOS)
      if kind == .upcoming {
        ToolbarItem(placement: .a1Trailing) { ViewModeMenu(asCalendar: $upcomingAsCalendar) }
      }
      #endif
      if let sortRaw {
        ToolbarItem(placement: .a1Trailing) {
          Menu {
            Picker("Ordenar", selection: sortRaw) {
              ForEach(TaskSort.allCases) { Text($0.label(for: kind)).tag($0.rawValue) }
            }
            Section {
              Button("Empezar sesión…", systemImage: "timer") { nav.sheet = .session(kind.sessionSource) }
                .accessibilityIdentifier("action.startSession")
            }
          } label: {
            Image(systemName: "line.3.horizontal.decrease")
          }
          .menuIndicator(.hidden)
          .help("Ordenar")
          .accessibilityLabel("Ordenar")
          .accessibilityIdentifier("action.sort")
        }
        if nav.split {
          ToolbarSpacer(.fixed, placement: .a1Trailing)
        }
      }
      NewTaskToolbarItem()
    }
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
            Text(todaySubtitle)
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
        } else if kind == .all {
          if g.allOpen.isEmpty {
            Text("Todo listo.")
              .foregroundStyle(.secondary)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 24)
          } else {
            macTaskStack(g.allOpen)
          }
          if !g.allDone.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
              Button {
                withAnimation(.easeInOut(duration: 0.15)) { completedAllOpen.toggle() }
              } label: {
                HStack(spacing: 6) {
                  Image(systemName: completedAllOpen ? "chevron.down" : "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .frame(width: 12)
                  Text("Completadas · \(g.allDone.count)")
                    .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(.secondary)
              }
              .buttonStyle(.plain)
              .padding(.horizontal, 4)

              if completedAllOpen {
                macTaskStack(g.allDone)
                  .opacity(0.75)
              }
            }
            .padding(.top, 8)
          }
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
                Button("Pasar a hoy") {
                  let n = store.moveOverdueToToday()
                  nav.show(n == 1 ? "Se pasó 1 tarea vencida a Hoy" : "Se pasaron \(n) tareas vencidas a Hoy")
                }
                .buttonStyle(.borderless)
                .font(.caption.weight(.medium))
              }
              .padding(.horizontal, 4)
              macTaskStack(g.overdue, hideTodayDue: kind == .today)
            }
          }

          if kind == .today {
            if g.overdue.isEmpty && g.today.isEmpty && !g.completedToday.isEmpty {
              VStack(spacing: 4) {
                Text("Listo por hoy.")
                  .font(.headline)
                Text("Completaste todo lo que tenías programado.")
                  .font(.subheadline)
                  .foregroundStyle(.secondary)
              }
              .frame(maxWidth: .infinity)
              .padding(.vertical, 36)
            } else if !g.today.isEmpty {
              VStack(alignment: .leading, spacing: 6) {
                if !g.overdue.isEmpty {
                  Text("Para hoy")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 4)
                }
                macTaskStack(g.today, hideTodayDue: true)
              }
            }

            if !g.completedToday.isEmpty {
              VStack(alignment: .leading, spacing: 6) {
                Button {
                  withAnimation(.easeInOut(duration: 0.15)) { completedTodayOpen.toggle() }
                } label: {
                  HStack(spacing: 6) {
                    Image(systemName: completedTodayOpen ? "chevron.down" : "chevron.right")
                      .font(.caption2.weight(.semibold))
                      .frame(width: 12)
                    Text("Completadas hoy · \(g.completedToday.count)")
                      .font(.subheadline.weight(.semibold))
                  }
                  .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 4)

                if completedTodayOpen {
                  macTaskStack(g.completedToday, hideTodayDue: true)
                    .opacity(0.75)
                }
              }
              .padding(.top, 8)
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
    case .all: g.allOpen.count
    case .assigned: g.assigned.count
    }
  }

  private func macTaskStack(_ items: [TaskItem], hideTodayDue: Bool = false) -> some View {
    LazyVStack(spacing: 0) {
      ForEach(Array(items.enumerated()), id: \.element.id) { index, task in
        TaskRow(task: task, showProject: true, hideTodayDue: hideTodayDue)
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
      if kind == .all {
        if !g.allOpen.isEmpty {
          Section {
            ForEach(g.allOpen) { TaskRow(task: $0, showProject: true, grouped: true) }
          }
        } else if !g.allDone.isEmpty {
          Section {
            ContentUnavailableView {
              Label("Todo listo", systemImage: "checkmark.circle")
            } description: {
              Text("Completaste todas tus tareas.")
            }
            .listRowBackground(Color.clear)
          }
        }

        if !g.allDone.isEmpty {
          Section {
            if completedAllOpen {
              ForEach(g.allDone) { task in
                TaskRow(task: task, showProject: true, grouped: true)
                  .opacity(0.75)
              }
            }
          } header: {
            Button {
              withAnimation(.easeInOut(duration: 0.2)) { completedAllOpen.toggle() }
            } label: {
              HStack(spacing: 6) {
                Image(systemName: completedAllOpen ? "chevron.down" : "chevron.right")
                  .font(.caption.weight(.semibold))
                  .frame(width: 12)
                Text("Completadas · \(g.allDone.count)")
                Spacer()
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .textCase(nil)
          }
        }
      } else if kind == .assigned {
        if !g.assigned.isEmpty {
          Section {
            ForEach(g.assigned) { TaskRow(task: $0, showProject: true, grouped: true) }
          }
        }
      } else {
        if !g.overdue.isEmpty {
          Section {
            ForEach(g.overdue) { TaskRow(task: $0, showProject: true, hideTodayDue: kind == .today, grouped: true) }
          } header: {
            HStack {
              Text("Vencidas · \(g.overdue.count)")
                .foregroundStyle(.red)
              Spacer()
              Button("Pasar a hoy") {
                let n = store.moveOverdueToToday()
                nav.show(n == 1 ? "Se pasó 1 tarea vencida a Hoy" : "Se pasaron \(n) tareas vencidas a Hoy")
              }
              .buttonStyle(.borderless)
              .font(.footnote.weight(.medium))
            }
            .textCase(nil)
          }
        }

        if kind == .today {
          let slots = todaySlots
          let byHour = !slots.isEmpty && sort == .time && agenda.layout == .timeline
          if !slots.isEmpty && !byHour {
            Section {
              ForEach(slots) { eventRow($0) }
            } header: {
              AgendaSectionHeader(count: slots.count)
            }
          }
          if g.overdue.isEmpty && g.today.isEmpty && !g.completedToday.isEmpty && slots.isEmpty {
            Section {
              ContentUnavailableView {
                Label("Listo por hoy", systemImage: "checkmark.circle")
              } description: {
                Text("Completaste todo lo que tenías programado.")
              }
              .listRowBackground(Color.clear)
            }
          } else if byHour {
            todayByHour(g, slots: slots)
          } else if !g.today.isEmpty {
            Section {
              ForEach(g.today) { TaskRow(task: $0, showProject: true, hideTodayDue: true, grouped: true) }
            } header: {
              if !g.overdue.isEmpty {
                Text("Para hoy").textCase(nil)
              }
            }
          }

          if !g.completedToday.isEmpty {
            Section {
              if completedTodayOpen {
                ForEach(g.completedToday) { task in
                  TaskRow(task: task, showProject: true, hideTodayDue: true, grouped: true)
                    .opacity(0.75)
                }
              }
            } header: {
              Button {
                withAnimation(.easeInOut(duration: 0.2)) { completedTodayOpen.toggle() }
              } label: {
                HStack(spacing: 6) {
                  Image(systemName: completedTodayOpen ? "chevron.down" : "chevron.right")
                    .font(.caption.weight(.semibold))
                    .frame(width: 12)
                  Text("Completadas hoy · \(g.completedToday.count)")
                  Spacer()
                }
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .textCase(nil)
            }
          }
        } else {
          ForEach(g.days, id: \.day) { day in
            Section {
              ForEach(day.tasks) { TaskRow(task: $0, showProject: true, grouped: true) }
            } header: {
              Text(dayTitle(day.day)).textCase(nil)
            }
          }
          if !g.later.isEmpty {
            Section {
              ForEach(g.later) { TaskRow(task: $0, showProject: true, grouped: true) }
            } header: {
              Text("Más adelante").textCase(nil)
            }
          }
        }
      }
    }
    .a1ListStyle()
    .listSectionSpacing(.compact)
    .overlay {
      if isEmpty(g) && todaySlots.isEmpty {
        empty
          .background(Color.a1GroupedBackground)
      }
    }
    .sheet(item: $openEvent) { open in
      AgendaEventSheet(event: open.event) { openEvent = nil }
        .ignoresSafeArea()
    }
  }

  /// Hoy's calendar events (Ajustes › Calendario); none elsewhere or with the agenda off.
  private var todaySlots: [AgendaSlot] {
    kind == .today ? agenda.slots(on: DueDates.today()) : []
  }

  /// Hoy sorted by Hora with the agenda "por hora": the all-day events first, then events and timed tasks by
  /// time, like a day in Próximos' calendar; the tasks without a time follow in "Sin hora".
  @ViewBuilder private func todayByHour(_ g: Groups, slots: [AgendaSlot]) -> some View {
    let timed = g.today.filter { $0.dueTime != nil }
    let untimed = g.today.filter { $0.dueTime == nil }
    let entries = AgendaDay.timeline(slots, tasks: timed.map { (ref: $0.id, time: String($0.dueTime!.prefix(5))) })
    Section {
      ForEach(slots.filter(\.allDay)) { eventRow($0) }
      ForEach(entries, id: \.self) { entry in
        switch entry {
        case .event(let slot):
          eventRow(slot)
        case .task(let id):
          if let task = store.tasks[id] {
            TaskRow(
              task: task, showProject: true, hideTodayDue: true, grouped: true,
              leadingTime: task.dueTime.map { String($0.prefix(5)) }
            )
          }
        }
      }
    } header: {
      if !g.overdue.isEmpty {
        Text("Para hoy").textCase(nil)
      }
    }
    if !untimed.isEmpty {
      Section {
        ForEach(untimed) { TaskRow(task: $0, showProject: true, hideTodayDue: true, grouped: true) }
      } header: {
        Text("Sin hora").textCase(nil)
      }
    }
  }

  private func eventRow(_ slot: AgendaSlot) -> some View {
    AgendaEventRow(slot: slot) {
      if let event = agenda.ekEvent(slot.id) { openEvent = OpenAgendaEvent(id: slot.id, event: event) }
    }
  }
  #endif

  private struct Groups {
    var overdue: [TaskItem] = []
    var today: [TaskItem] = []
    var completedToday: [TaskItem] = []
    var days: [(day: String, tasks: [TaskItem])] = []
    var later: [TaskItem] = []
    var allOpen: [TaskItem] = []
    var allDone: [TaskItem] = []
    var assigned: [TaskItem] = []
  }

  private var groups: Groups {
    var g = Groups()
    if kind == .all {
      g.allOpen = sort.apply(store.allOpenTasks)
      g.allDone = store.allCompletedTasks
      return g
    }
    let today = DueDates.today(), weekEnd = DueDates.addingDays(7)
    let visible = Set(store.orderedProjects.map(\.id))
    let myId = store.me?.id
    let cal = Calendar.current

    let allVisible = store.tasks.values.filter { visible.contains($0.projectId) }
    let open = allVisible.filter { !$0.done }
    let dated = open.filter { $0.dueDate != nil }
      .sorted { ($0.dueDate!, -$0.position) < ($1.dueDate!, -$1.position) }
    var byDay: [String: [TaskItem]] = [:]
    for t in dated {
      let d = t.dueDate!
      let mineOrUnassigned = t.assignedTo == nil || t.assignedTo == myId
      if d < today {
        if kind != .today || mineOrUnassigned { g.overdue.append(t) }
      } else if d == today {
        if mineOrUnassigned { g.today.append(t) }
        byDay[d, default: []].append(t)
      } else if d <= weekEnd {
        byDay[d, default: []].append(t)
      } else {
        g.later.append(t)
      }
    }
    g.days = byDay.keys.sorted().map { ($0, byDay[$0]!) }
    g.assigned = kind == .assigned ? sort.apply(store.assignedToMe) : store.assignedToMe
    if kind == .today {
      g.completedToday = allVisible
        .filter {
          $0.done
            && ($0.assignedTo == nil || $0.assignedTo == myId)
            && DueDates.isDueByToday($0.dueDate)
            && cal.isDateInToday(Date(timeIntervalSince1970: $0.updatedAt / 1000))
        }
        .sorted { $0.updatedAt > $1.updatedAt }
      g.overdue = sort.apply(g.overdue)
      g.today = sort.apply(g.today)
    }
    return g
  }

  private func isEmpty(_ g: Groups) -> Bool {
    switch kind {
    case .today: g.overdue.isEmpty && g.today.isEmpty && g.completedToday.isEmpty
    case .upcoming: g.overdue.isEmpty && g.days.isEmpty && g.later.isEmpty
    case .all: g.allOpen.isEmpty && g.allDone.isEmpty
    case .assigned: g.assigned.isEmpty
    }
  }

  @ViewBuilder private var empty: some View {
    switch kind {
    case .today:
      ContentUnavailableView(
        "Sin tareas para hoy",
        systemImage: "sun.max",
        description: Text("Las tareas con fecha de hoy van a aparecer acá.")
      )
    case .upcoming:
      ContentUnavailableView(
        "Nada programado",
        systemImage: "calendar",
        description: Text("Las tareas con fecha futura van a aparecer acá.")
      )
    case .all:
      ContentUnavailableView(
        "Sin tareas",
        systemImage: "tray",
        description: Text("Todas tus tareas abiertas van a aparecer acá.")
      )
    case .assigned:
      ContentUnavailableView(
        "Sin tareas asignadas",
        systemImage: "person.crop.circle.badge.checkmark",
        description: Text("Las tareas que te asignen van a aparecer acá.")
      )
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

#if os(iOS)
private struct OptionalNavigationSubtitle: ViewModifier {
  let subtitle: String?

  func body(content: Content) -> some View {
    if let subtitle {
      content.navigationSubtitle(subtitle)
    } else {
      content
    }
  }
}
#endif
