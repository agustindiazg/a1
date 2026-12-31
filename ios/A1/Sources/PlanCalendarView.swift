import A1Kit
import SwiftUI

#if os(iOS)
/// Próximos, or one project, as a calendar for organizing the week. A week strip (swipe for other
/// weeks, or open the month) picks a day; below it, that day's tasks (swipe sideways for the day before or
/// after) and the tasks with no date, ready to pull into it: swipe one right to schedule it on the selected day,
/// drag it into the day's list, or drag any task onto a day in the strip.
/// In Próximos, the day also shows the device's calendar events when the agenda is on (Ajustes › Calendario):
/// by default merged with the timed tasks by hour, or in a section of their own above them.
struct PlanCalendarView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  /// nil: every visible project (Próximos). Set: only this project's tasks, and new ones go to it.
  var projectId: ProjectID? = nil
  /// A further filter on the tasks shown (a project's member and tag filters).
  var include: (TaskItem) -> Bool = { _ in true }
  var tagMenu: TagFilterMenu?
  /// The way back to the project's other views.
  var chips: ProjectViewChips?
  @State private var selected = DueDates.today()
  /// The week on screen, in weeks from this one.
  @State private var weekOffset = 0
  /// The month on screen when the month grid is open, in months from this one.
  @State private var monthOffset = 0
  @State private var monthOpen = false
  @State private var undatedOpen = true
  @State private var draft = ""
  @FocusState private var addFocused: Bool
  @State private var agenda = CalendarAgenda.shared
  @State private var openEvent: OpenAgendaEvent?

  private static let weeks = -26...104

  var body: some View {
    let plan = Plan(store: store, projectId: projectId, include: include)
    let today = DueDates.today()
    VStack(spacing: 0) {
      header(plan: plan, today: today)
      dayList(selected, plan: plan, today: today)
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
    .sheet(item: $openEvent) { open in
      AgendaEventSheet(event: open.event) { openEvent = nil }
        .ignoresSafeArea()
    }
    .onChange(of: selected) { _, day in
      // Swiping to another day moves the strip (and the open month) along with it.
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

  // MARK: day list

  /// One day: its overdue tasks (today only), its tasks and the add row, then the undated tasks. One list for
  /// every day (not a page per day): changing day only swaps the day's rows, the undated ones stay put.
  private func dayList(_ day: String, plan: Plan, today: String) -> some View {
    // Calendar events only across projects: a project doesn't live on a day.
    let slots = projectId == nil ? agenda.slots(on: day) : []
    let dayTasks = plan.byDay[day] ?? []
    return List {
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

      if slots.isEmpty {
        Section {
          ForEach(dayTasks) { row($0, postpone: true).droppingTasks { schedule($0, on: day) } }
          addRow(day)
        } header: {
          dayHeader(day, count: dayTasks.count)
        }
      } else if agenda.layout == .separate {
        Section {
          ForEach(slots) { eventRow($0, day: day) }
        } header: {
          AgendaSectionHeader(count: slots.count)
        }
        Section {
          ForEach(dayTasks) { row($0, postpone: true).droppingTasks { schedule($0, on: day) } }
          addRow(day)
        } header: {
          dayHeader(day, count: dayTasks.count)
        }
      } else {
        // Por hora: the all-day events head the day, then events and timed tasks by time; the tasks without
        // a time (and the add row) follow in their own section.
        let timed = dayTasks.filter { $0.dueTime != nil }
        let untimed = dayTasks.filter { $0.dueTime == nil }
        let entries = AgendaDay.timeline(slots, tasks: timed.map { (ref: $0.id, time: String($0.dueTime!.prefix(5))) })
        Section {
          ForEach(slots.filter(\.allDay)) { eventRow($0, day: day) }
          ForEach(entries, id: \.self) { entry in
            switch entry {
            case .event(let slot):
              eventRow(slot, day: day)
            case .task(let id):
              if let task = store.tasks[id] {
                row(task, postpone: true, time: task.dueTime.map { String($0.prefix(5)) })
                  .droppingTasks { schedule($0, on: day) }
              }
            }
          }
        } header: {
          dayHeader(day, count: dayTasks.count)
        }
        Section {
          ForEach(untimed) { row($0, postpone: true).droppingTasks { schedule($0, on: day) } }
          addRow(day)
        } header: {
          Text("Sin hora").textCase(nil)
        }
      }

      if !plan.undated.isEmpty {
        Section {
          if undatedOpen {
            ForEach(plan.undated) { task in
              TaskRow(task: task, showProject: projectId == nil, grouped: true, quickActions: false)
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
            Text("Deslizá una tarea a la derecha para programarla \(toDay(day)), o arrastrala a la lista del día o a un día de arriba.")
          }
        }
      }
    }
    .a1ListStyle()
    .listSectionSpacing(.compact)
  }

  private func dayHeader(_ day: String, count: Int) -> some View {
    HStack {
      Text(dayTitle(day))
      Spacer()
      if count > 0 {
        Text("\(count)").monospacedDigit()
      }
    }
    .textCase(nil)
  }

  private func eventRow(_ slot: AgendaSlot, day: String) -> some View {
    AgendaEventRow(slot: slot) {
      if let event = agenda.ekEvent(slot.id) { openEvent = OpenAgendaEvent(id: slot.id, event: event) }
    }
    .droppingTasks { schedule($0, on: day) }
  }

  // MARK: header

  private func header(plan: Plan, today: String) -> some View {
    VStack(spacing: 6) {
      // A project's name, big like its list view's title (the bar has no room beside its actions).
      if let projectId, let project = store.projects[projectId] {
        HStack(spacing: 8) {
          Text(project.displayName)
            .font(.largeTitle.bold())
            .lineLimit(2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
          tagMenu
        }
        .padding(.horizontal, 20)
        .padding(.bottom, chips == nil ? 4 : 0)
        chips.padding(.bottom, 4)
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

  private func row(_ task: TaskItem, postpone: Bool, time: String? = nil) -> some View {
    TaskRow(task: task, showProject: projectId == nil, hideTodayDue: true, grouped: true, leadingTime: time, quickActions: false)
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
        .focused($addFocused)
        .submitLabel(.done)
        .onSubmit(add)
        .accessibilityIdentifier("calendar.add")
    }
    .padding(.vertical, 10)
    .padding(.leading, 16)
    .listRowInsets(EdgeInsets())
    .listRowBackground(Color.a1CardBackground)
    // Every day has this row, so it's where the list gets its sideways swipe to change day.
    .background(DaySwipe { step in select(Self.adding(days: step, to: selected), animated: false) })
    .droppingTasks { schedule($0, on: day) }
  }

  // MARK: actions

  /// Not animated from a swipe: the list slides the new day in itself, and animating its rows on top of that
  /// would fight it (the strip still animates, from `onChange(of: selected)`).
  private func select(_ day: String, animated: Bool = true) {
    guard animated else { selected = day; return }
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
    store.addTask(title: title, to: projectId, dueDate: selected, tags: nav.creationTags(in: self.projectId))
    draft = ""
    addFocused = true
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

  private static func adding(days: Int, to day: String) -> String {
    iso(cal.date(byAdding: .day, value: days, to: date(day))!)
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

private extension View {
  /// A task dragged from the list (its id as text) dropped here.
  func droppingTasks(_ onDrop: @escaping (TaskID) -> Void) -> some View {
    dropDestination(for: String.self) { items, _ in
      guard let id = items.first.flatMap({ TaskID($0) }) else { return false }
      onDrop(id)
      return true
    }
  }
}

/// Swipe the day's list sideways for the next or previous day. A UIKit pan on the list itself (SwiftUI's
/// `DragGesture` would fire along with the rows' own swipes): it waits for the list's swipe-action pan, which fails
/// at once off a row, so a swipe on a task still opens its actions (schedule, postpone, delete) and a swipe anywhere
/// else (headers, the add row, the space below) changes day. The list follows the finger a little and the new day
/// slides in from that side.
private struct DaySwipe: UIViewRepresentable {
  /// +1: next day, -1: previous.
  let onSwipe: (Int) -> Void

  func makeUIView(context: Context) -> Probe { Probe() }
  func updateUIView(_ view: Probe, context: Context) {
    view.onSwipe = onSwipe
    view.install()
  }

  final class Probe: UIView {
    var onSwipe: ((Int) -> Void)?

    override func didMoveToWindow() {
      super.didMoveToWindow()
      install()
    }

    /// On the next turn: the list sets up its swipe-action recognizer along with its cells.
    func install() {
      DispatchQueue.main.async { [weak self] in
        guard let self, self.window != nil, let list = self.list else { return }
        let pan = list.gestureRecognizers?.lazy.compactMap { $0 as? DaySwipeRecognizer }.first ?? {
          let pan = DaySwipeRecognizer()
          list.addGestureRecognizer(pan)
          return pan
        }()
        pan.onSwipe = self.onSwipe
        for other in list.gestureRecognizers ?? []
        where other is UIPanGestureRecognizer && other !== pan && other !== list.panGestureRecognizer {
          pan.require(toFail: other)
        }
      }
    }

    private var list: UICollectionView? {
      var view = superview
      while let current = view {
        if let list = current as? UICollectionView { return list }
        view = current.superview
      }
      return nil
    }
  }
}

private final class DaySwipeRecognizer: UIPanGestureRecognizer, UIGestureRecognizerDelegate {
  var onSwipe: ((Int) -> Void)?

  init() {
    super.init(target: nil, action: nil)
    addTarget(self, action: #selector(handle))
    delegate = self
  }

  /// Only sideways swipes; vertical ones scroll the list.
  func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
    let velocity = velocity(in: view)
    return abs(velocity.x) > abs(velocity.y) * 1.5
  }

  func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
    other === (view as? UIScrollView)?.panGestureRecognizer
  }

  @objc private func handle() {
    guard let list = view else { return }
    let dx = translation(in: list).x
    switch state {
    case .changed:
      // Follows the finger, damped, up to 60 points.
      list.transform = CGAffineTransform(translationX: 60 * tanh(dx / 160), y: 0)
    case .ended where abs(dx) > 60 || abs(velocity(in: list).x) > 500:
      let step = dx < 0 ? 1 : -1
      onSwipe?(step)
      // The new day comes in from the side the finger moved away from.
      list.transform = CGAffineTransform(translationX: CGFloat(step) * 48, y: 0)
      list.alpha = 0.4
      UIView.animate(springDuration: 0.3, bounce: 0.1) {
        list.transform = .identity
        list.alpha = 1
      }
    case .ended, .cancelled, .failed:
      UIView.animate(springDuration: 0.3, bounce: 0.2) { list.transform = .identity }
    default:
      break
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
