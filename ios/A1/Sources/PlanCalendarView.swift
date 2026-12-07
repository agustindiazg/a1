import A1Kit
import SwiftUI

#if os(iOS)
/// Próximos, or one project, as a calendar for organizing the week. A week strip (swipe for other
/// weeks, or open the month) picks a day; below it, that day's tasks (swipe sideways for the day before or
/// after) and the tasks with no date, ready to pull into it: swipe one right to schedule it on the selected day, or drag any task onto a day in the strip.
struct PlanCalendarView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.horizontalSizeClass) private var sizeClass
  /// nil: every visible project (Próximos). Set: only this project's tasks, and new ones go to it.
  var projectId: ProjectID? = nil
  /// A further filter on the tasks shown (a project's member and tag filters).
  var include: (TaskItem) -> Bool = { _ in true }
  @State private var selected = DueDates.today()
  /// The week on screen, in weeks from this one.
  @State private var weekOffset = 0
  /// The month on screen when the month grid is open, in months from this one.
  @State private var monthOffset = 0
  @State private var monthOpen = false
  @State private var undatedOpen = true
  @State private var draft = ""
  /// The day whose add field has focus (each day's page has its own).
  @FocusState private var addFocused: String?

  private static let weeks = -26...104

  var body: some View {
    let plan = Plan(store: store, projectId: projectId, include: include)
    let today = DueDates.today()
    VStack(spacing: 0) {
      header(plan: plan, today: today)
      // One page per day: swipe the tasks sideways for the previous or next day.
      TabView(selection: dayPage) {
        ForEach(Self.dayPages, id: \.self) { offset in
          dayList(Self.day(offset), plan: plan, today: today)
            .tag(offset)
        }
      }
      .tabViewStyle(.page(indexDisplayMode: .never))
    }
    .background(Color.a1GroupedBackground)
    // The strip sits right under the bar; a large title would leave a gap above it.
    .navigationBarTitleDisplayMode(.inline)
    .toolbar {
      if selected != today || weekOffset != 0 {
        ToolbarSpacer(.fixed, placement: .a1Trailing)
        ToolbarItem(placement: .a1Trailing) {
          Button("Hoy") { select(today) }
            .accessibilityIdentifier("calendar.today")
        }
      }
    }
    .sensoryFeedback(.selection, trigger: selected)
    .onChange(of: selected) { _, day in
      // Paging to another day moves the strip (and the open month) along with it.
      let week = Self.weekOffset(of: day)
      if week != weekOffset { withAnimation(.smooth(duration: 0.25)) { weekOffset = week } }
      if monthOpen, Self.monthOffset(of: day) != monthOffset {
        withAnimation(.smooth(duration: 0.25)) { monthOffset = Self.monthOffset(of: day) }
      }
    }
    .onChange(of: weekOffset) { _, offset in
      // Swiping to another week keeps the same weekday selected, like Calendar.
      let days = Self.days(ofWeek: offset)
      if !days.contains(selected), let index = Self.days(ofWeek: Self.weekOffset(of: selected)).firstIndex(of: selected) {
        selected = days[index]
      }
    }
  }

  // MARK: day pages

  /// The days the pager reaches, in days from today: as far as the week strip goes.
  private static let dayPages = (weeks.lowerBound * 7)...(weeks.upperBound * 7 + 6)

  /// The selected day as a page of the pager.
  private var dayPage: Binding<Int> {
    Binding(
      get: { Self.dayOffset(of: selected) },
      set: { selected = Self.day($0) }
    )
  }

  /// One day's page: its overdue tasks (today only), its tasks and the add row, then the undated tasks.
  private func dayList(_ day: String, plan: Plan, today: String) -> some View {
    List {
      if day == today && !plan.overdue.isEmpty {
        Section {
          ForEach(plan.overdue) { row($0, postpone: true) }
        } header: {
          HStack {
            Text("Vencidas · \(plan.overdue.count)").foregroundStyle(.red)
            Spacer()
            Button("Pasar a hoy") {
              for task in plan.overdue { store.setDueDate(task.id, today) }
            }
            .buttonStyle(.borderless)
            .font(.footnote.weight(.medium))
          }
          .textCase(nil)
        }
      }

      let dayTasks = plan.byDay[day] ?? []
      Section {
        ForEach(dayTasks) { row($0, postpone: true) }
        addRow(day)
      } header: {
        HStack {
          Text(dayTitle(day))
          Spacer()
          if !dayTasks.isEmpty {
            Text("\(dayTasks.count)").monospacedDigit()
          }
        }
        .textCase(nil)
      }

      if !plan.undated.isEmpty {
        Section {
          if undatedOpen {
            ForEach(plan.undated) { task in
              TaskRow(task: task, showProject: projectId == nil, grouped: true)
                .draggable(String(task.id))
                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                  Button { schedule(task.id, on: day) } label: {
                    Label(shortDay(day), systemImage: "calendar.badge.plus")
                  }
                  .tint(.accentColor)
                  .accessibilityIdentifier("calendar.schedule")
                }
            }
          }
        } header: {
          Button {
            withAnimation(.easeInOut(duration: 0.2)) { undatedOpen.toggle() }
          } label: {
            HStack(spacing: 6) {
              Image(systemName: undatedOpen ? "chevron.down" : "chevron.right")
                .font(.caption.weight(.semibold))
                .frame(width: 12)
              Text("Sin fecha · \(plan.undated.count)")
              Spacer()
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .textCase(nil)
        } footer: {
          if undatedOpen {
            Text("Deslizá una tarea a la derecha para programarla \(toDay(day)), o arrastrala a un día de arriba.")
          }
        }
      }
    }
    .a1ListStyle()
    .listSectionSpacing(.compact)
    // Inside the pager a list takes its margins from the page it's on, and only the first page gets the usual
    // ones (the rest end up with 8 on the left): set them, the same on every page.
    .contentMargins(.horizontal, sizeClass == .regular ? 20 : 16, for: .scrollContent)
  }

  // MARK: header

  private func header(plan: Plan, today: String) -> some View {
    VStack(spacing: 6) {
      // A project's name, big like its list view's title (the bar has no room beside its actions).
      if let projectId, let project = store.projects[projectId] {
        Text(project.displayName)
          .font(.largeTitle.bold())
          .lineLimit(2)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 20)
          .padding(.bottom, 4)
          .accessibilityAddTraits(.isHeader)
      }
      // The month's name and arrows only show with the month open; the week strip starts on today.
      if monthOpen {
        HStack {
          Text(monthTitle)
            .font(.title3.weight(.semibold))
            .accessibilityAddTraits(.isHeader)
          Spacer()
          // Previous / next month in one glass capsule, like the toolbar's.
          HStack(spacing: 0) {
            Button { withAnimation(.smooth(duration: 0.25)) { monthOffset -= 1 } } label: {
              Image(systemName: "chevron.left").frame(width: 44, height: 38).contentShape(Rectangle())
            }
            .accessibilityLabel("Mes anterior")
            Button { withAnimation(.smooth(duration: 0.25)) { monthOffset += 1 } } label: {
              Image(systemName: "chevron.right").frame(width: 44, height: 38).contentShape(Rectangle())
            }
            .accessibilityLabel("Mes siguiente")
          }
          .buttonStyle(.plain)
          .font(.body.weight(.semibold))
          .foregroundStyle(Color.accentColor)
          .glassEffect(.regular.interactive(), in: .capsule)
        }
        .padding(.horizontal, 20)
        .transition(.opacity)
      }

      weekdayLetters
        .padding(.horizontal, 8)

      if monthOpen {
        monthGrid(plan: plan, today: today)
          .padding(.horizontal, 8)
          .transition(.opacity.combined(with: .move(edge: .top)))
      } else {
        TabView(selection: $weekOffset) {
          ForEach(Self.weeks, id: \.self) { offset in
            HStack(spacing: 0) {
              ForEach(Self.days(ofWeek: offset), id: \.self) { day in
                dayCell(day, plan: plan, today: today)
              }
            }
            .padding(.horizontal, 8)
            .tag(offset)
          }
        }
        .tabViewStyle(.page(indexDisplayMode: .never))
        .frame(height: 58)
      }

      // Grabber: pull the week down to open the month, push the month up to close it (or tap it).
      Button { setMonthOpen(!monthOpen) } label: {
        Capsule()
          .fill(Color.secondary.opacity(0.35))
          .frame(width: 36, height: 5)
          .padding(.vertical, 4)
          .padding(.horizontal, 24)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(monthOpen ? "Cerrar mes" : "Ver mes")
      .accessibilityIdentifier("calendar.month")
    }
    .padding(.top, 4)
    .padding(.bottom, 6)
    .background(Color.a1GroupedBackground)
    .contentShape(Rectangle())
    .simultaneousGesture(
      DragGesture(minimumDistance: 12).onEnded { drag in
        let dx = drag.translation.width, dy = drag.translation.height
        if abs(dy) > abs(dx) {
          // Vertical: down opens the month, up closes it.
          if dy > 24, !monthOpen { setMonthOpen(true) }
          if dy < -24, monthOpen { setMonthOpen(false) }
        } else if monthOpen, abs(dx) > 40 {
          // Horizontal on the month: previous / next month (the week strip pages on its own).
          withAnimation(.smooth(duration: 0.25)) { monthOffset += dx < 0 ? 1 : -1 }
        }
      }
    )
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("calendar.header")
    .overlay(alignment: .bottom) { Divider().opacity(0.5) }
  }

  private func setMonthOpen(_ open: Bool) {
    guard open != monthOpen else { return }
    if open { monthOffset = Self.monthOffset(of: selected) }
    withAnimation(.smooth(duration: 0.3)) { monthOpen = open }
  }

  private var weekdayLetters: some View {
    HStack(spacing: 0) {
      ForEach(Self.days(ofWeek: 0), id: \.self) { day in
        // es_AR: "L M M J V S D".
        Text(Self.cal.veryShortStandaloneWeekdaySymbols[Self.cal.component(.weekday, from: Self.date(day)) - 1].uppercased())
          .font(.caption2.weight(.semibold))
          .foregroundStyle(.secondary)
          .frame(maxWidth: .infinity)
      }
    }
    .accessibilityHidden(true)
  }

  private func monthGrid(plan: Plan, today: String) -> some View {
    let first = Self.cal.date(byAdding: .month, value: monthOffset, to: Self.startOfMonth(.now))!
    let gridStart = Self.cal.dateInterval(of: .weekOfYear, for: first)!.start
    let month = Self.cal.component(.month, from: first)
    let weeks = Self.cal.range(of: .weekOfMonth, in: .month, for: first)?.count ?? 6
    return VStack(spacing: 2) {
      ForEach(0..<weeks, id: \.self) { week in
        HStack(spacing: 0) {
          ForEach(0..<7, id: \.self) { index in
            let date = Self.cal.date(byAdding: .day, value: week * 7 + index, to: gridStart)!
            dayCell(Self.iso(date), plan: plan, today: today, dimmed: Self.cal.component(.month, from: date) != month)
          }
        }
      }
    }
  }

  private func dayCell(_ day: String, plan: Plan, today: String, dimmed: Bool = false) -> some View {
    let tasks = plan.byDay[day] ?? []
    var colors: [Color] = []
    for task in tasks {
      let color = store.projects[task.projectId]?.color?.color ?? Color.accentColor
      // Across projects, one dot per project; in a project (one color), one dot per task, so they show the load.
      if projectId != nil || !colors.contains(color) { colors.append(color) }
      if colors.count == 3 { break }
    }
    return DayCell(
      number: Self.cal.component(.day, from: Self.date(day)),
      label: dayTitle(day),
      count: tasks.count,
      dots: day < today && !tasks.isEmpty ? [.red] : colors,
      isToday: day == today,
      isSelected: day == selected,
      dimmed: dimmed,
      onTap: { select(day) },
      onDrop: { id in schedule(id, on: day) }
    )
  }

  // MARK: rows

  private func row(_ task: TaskItem, postpone: Bool) -> some View {
    TaskRow(task: task, showProject: projectId == nil, hideTodayDue: true, grouped: true)
      .draggable(String(task.id))
      .swipeActions(edge: .leading, allowsFullSwipe: true) {
        if postpone, let due = task.dueDate {
          let next = Self.iso(Self.cal.date(byAdding: .day, value: 1, to: Self.date(max(due, DueDates.today())))!)
          Button { schedule(task.id, on: next) } label: {
            Label("Al día siguiente", systemImage: "arrow.turn.down.right")
          }
          .tint(.orange)
        }
      }
  }

  private func addRow(_ day: String) -> some View {
    HStack(spacing: 11) {
      Image(systemName: "plus.circle.fill")
        .font(.system(size: 22))
        .foregroundStyle(Color.accentColor)
        .frame(width: 24, height: 24)
      TextField("Agregar \(toDay(day))", text: $draft)
        .focused($addFocused, equals: day)
        .submitLabel(.done)
        .onSubmit(add)
        .accessibilityIdentifier("calendar.add")
    }
    .padding(.vertical, 10)
    .padding(.leading, 16)
    .listRowInsets(EdgeInsets())
    .listRowBackground(Color.a1CardBackground)
    // Every day's page has this row, so it's where the page tells the pager to let the rows' swipes go first.
    .background(RowSwipesFirst())
  }

  // MARK: actions

  private func select(_ day: String) {
    withAnimation(.smooth(duration: 0.25)) {
      selected = day
      weekOffset = Self.weekOffset(of: day)
      if monthOpen { monthOffset = Self.monthOffset(of: day) }
    }
  }

  private func schedule(_ id: TaskID, on day: String) {
    guard let task = store.tasks[id], task.dueDate != day else { return }
    store.setDueDate(id, day)
    nav.show("“\(task.title)” → \(shortDay(day))", actionTitle: "Deshacer") { [store] in
      store.setDueDate(id, task.dueDate)
    }
  }

  private func add() {
    let title = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !title.isEmpty, let projectId = projectId ?? store.inboxProjectId else { return }
    store.addTask(title: title, to: projectId, dueDate: selected)
    draft = ""
    addFocused = selected
  }

  // MARK: labels

  private var monthTitle: String {
    let date = monthOpen
      ? Self.cal.date(byAdding: .month, value: monthOffset, to: Self.startOfMonth(.now))!
      : Self.date(selected)
    let sameYear = Self.cal.component(.year, from: date) == Self.cal.component(.year, from: .now)
    return date.formatted(sameYear ? .dateTime.month(.wide).locale(.app) : .dateTime.month(.wide).year().locale(.app))
      .capitalizedFirst
  }

  private func dayTitle(_ iso: String) -> String {
    if DueDates.isToday(iso) { return "Hoy" }
    let date = Self.date(iso)
    if Self.cal.isDateInTomorrow(date) { return "Mañana" }
    if Self.cal.isDateInYesterday(date) { return "Ayer" }
    return date.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(.app)).capitalizedFirst
  }

  /// "Hoy", "Mañana" or "Jue 10".
  private func shortDay(_ iso: String) -> String {
    if DueDates.isToday(iso) { return "Hoy" }
    let date = Self.date(iso)
    if Self.cal.isDateInTomorrow(date) { return "Mañana" }
    return date.formatted(.dateTime.weekday(.abbreviated).day().locale(.app))
      .replacingOccurrences(of: ".", with: "")
      .replacingOccurrences(of: ",", with: "")
      .capitalizedFirst
  }

  /// "para hoy", "para mañana" or "para el jue 10".
  private func toDay(_ iso: String) -> String {
    let short = shortDay(iso)
    return DueDates.isToday(iso) || Self.cal.isDateInTomorrow(Self.date(iso)) ? "para \(short.lowercased())" : "para el \(short.lowercased())"
  }

  // MARK: dates (weeks start on Monday, like the web calendar)

  private static let cal: Calendar = {
    var cal = Calendar(identifier: .gregorian)
    cal.firstWeekday = 2
    cal.locale = .app
    cal.timeZone = .current
    return cal
  }()

  private static let formatter: DateFormatter = {
    let f = DateFormatter()
    f.calendar = Calendar(identifier: .gregorian)
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = .current
    f.dateFormat = "yyyy-MM-dd"
    return f
  }()

  private static func iso(_ date: Date) -> String { formatter.string(from: date) }
  private static func date(_ iso: String) -> Date { formatter.date(from: iso) ?? .now }

  private static func startOfWeek(_ date: Date) -> Date { cal.dateInterval(of: .weekOfYear, for: date)!.start }
  private static func startOfMonth(_ date: Date) -> Date { cal.dateInterval(of: .month, for: date)!.start }

  private static func days(ofWeek offset: Int) -> [String] {
    let start = cal.date(byAdding: .weekOfYear, value: offset, to: startOfWeek(.now))!
    return (0..<7).map { iso(cal.date(byAdding: .day, value: $0, to: start)!) }
  }

  private static func weekOffset(of day: String) -> Int {
    let days = cal.dateComponents([.day], from: startOfWeek(.now), to: startOfWeek(date(day))).day ?? 0
    return Int((Double(days) / 7).rounded())
  }

  private static func dayOffset(of day: String) -> Int {
    cal.dateComponents([.day], from: cal.startOfDay(for: .now), to: date(day)).day ?? 0
  }

  private static func day(_ offset: Int) -> String {
    iso(cal.date(byAdding: .day, value: offset, to: cal.startOfDay(for: .now))!)
  }

  private static func monthOffset(of day: String) -> Int {
    cal.dateComponents([.month], from: startOfMonth(.now), to: startOfMonth(date(day))).month ?? 0
  }
}

/// Lista or Calendario, as its own toolbar button: the icon is the view on screen, and the menu shows both
/// with a check on the current one. Próximos and every project use it.
struct ViewModeMenu: View {
  @Binding var asCalendar: Bool

  var body: some View {
    Menu {
      Picker("Ver como", selection: $asCalendar.animation(.smooth(duration: 0.25))) {
        Label("Lista", systemImage: "list.bullet").tag(false)
        Label("Calendario", systemImage: "calendar").tag(true)
      }
      .pickerStyle(.inline)
    } label: {
      Image(systemName: asCalendar ? "calendar" : "list.bullet")
        .contentTransition(.symbolEffect(.replace))
    }
    .menuIndicator(.hidden)
    .accessibilityLabel("Vista")
    .accessibilityValue(asCalendar ? "Calendario" : "Lista")
    .accessibilityIdentifier("action.viewMode")
  }
}

/// The day pager and the task rows both take horizontal swipes. Left alone the pager wins and a row's swipe
/// actions (schedule, postpone, delete) never open. Placed inside a day's `List`, this makes the pager's pan wait
/// for the list's swipe-action pan, which fails at once off a row: a swipe on a task opens its actions, and a swipe
/// anywhere else (headers, the add row, the empty space below) turns the page.
private struct RowSwipesFirst: UIViewRepresentable {
  func makeUIView(context: Context) -> Probe { Probe() }
  func updateUIView(_ view: Probe, context: Context) {}

  final class Probe: UIView {
    override func didMoveToWindow() {
      super.didMoveToWindow()
      guard window != nil else { return }
      // The list sets up its swipe recognizer with its cells; link on the next turn.
      DispatchQueue.main.async { [weak self] in self?.link() }
    }

    private func link() {
      var list: UIScrollView?
      var view = superview
      while let current = view {
        if let scroll = current as? UIScrollView {
          if scroll.isPagingEnabled, let list {
            for recognizer in list.gestureRecognizers ?? []
            where recognizer is UIPanGestureRecognizer && recognizer !== list.panGestureRecognizer {
              scroll.panGestureRecognizer.require(toFail: recognizer)
            }
            return
          }
          if list == nil, !scroll.isPagingEnabled { list = scroll }
        }
        view = current.superview
      }
    }
  }
}

/// The open tasks the calendar shows, grouped once per render.
private struct Plan {
  var byDay: [String: [TaskItem]] = [:]
  var overdue: [TaskItem] = []
  var undated: [TaskItem] = []

  @MainActor init(store: AppStore, projectId: ProjectID?, include: (TaskItem) -> Bool) {
    let visible = projectId.map { Set([$0]) } ?? Set(store.orderedProjects.map(\.id))
    let myId = store.me?.id
    let today = DueDates.today()
    for task in store.tasks.values where !task.done && visible.contains(task.projectId) && include(task) {
      if let due = task.dueDate {
        byDay[due, default: []].append(task)
        if due < today { overdue.append(task) }
      } else if projectId != nil || task.assignedTo == nil || task.assignedTo == myId {
        // Across projects, only undated tasks that are yours to plan; in a project, all of them.
        undated.append(task)
      }
    }
    // Timed tasks first, by time; then by priority and manual order.
    let order: (TaskItem, TaskItem) -> Bool = {
      ($0.dueTime ?? "99:99", -$0.priority.rawValue, -$0.position) < ($1.dueTime ?? "99:99", -$1.priority.rawValue, -$1.position)
    }
    for (day, tasks) in byDay { byDay[day] = tasks.sorted(by: order) }
    overdue.sort { ($0.dueDate!, $0.dueTime ?? "99:99") < ($1.dueDate!, $1.dueTime ?? "99:99") }
    undated.sort { (-$0.priority.rawValue, -$0.createdAt) < (-$1.priority.rawValue, -$1.createdAt) }
  }
}

/// One day in the week strip or the month grid: its number, up to three dots (one per project with tasks
/// that day; red when they're overdue), and a drop target for dragged tasks.
private struct DayCell: View {
  let number: Int
  let label: String
  let count: Int
  let dots: [Color]
  let isToday: Bool
  let isSelected: Bool
  var dimmed = false
  let onTap: () -> Void
  let onDrop: (TaskID) -> Void
  @State private var targeted = false

  var body: some View {
    VStack(spacing: 4) {
      Text("\(number)")
        .font(.system(size: 17, weight: isToday || isSelected ? .semibold : .regular))
        .monospacedDigit()
        .foregroundStyle(foreground)
        .frame(width: 36, height: 36)
        .background {
          Circle().fill(isSelected ? (isToday ? Color.accentColor : Color.primary) : .clear)
        }
      HStack(spacing: 3) {
        ForEach(Array(dots.enumerated()), id: \.offset) { _, color in
          Circle().fill(color).frame(width: 5, height: 5)
        }
      }
      .frame(height: 5)
    }
    .padding(.vertical, 3)
    .frame(maxWidth: .infinity)
    .background {
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .fill(Color.accentColor.opacity(targeted ? 0.2 : 0))
    }
    .scaleEffect(targeted ? 1.08 : 1)
    .animation(.snappy(duration: 0.15), value: targeted)
    .opacity(dimmed && !isSelected ? 0.35 : 1)
    .contentShape(Rectangle())
    .onTapGesture(perform: onTap)
    .dropDestination(for: String.self) { items, _ in
      guard let id = items.first.flatMap({ TaskID($0) }) else { return false }
      onDrop(id)
      return true
    } isTargeted: { targeted = $0 }
    .accessibilityElement()
    .accessibilityLabel(label)
    .accessibilityValue(count == 0 ? "Sin tareas" : count == 1 ? "1 tarea" : "\(count) tareas")
    .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
  }

  private var foreground: Color {
    if isSelected { return isToday ? .white : Color(.systemBackground) }
    return isToday ? .accentColor : .primary
  }
}
#endif
