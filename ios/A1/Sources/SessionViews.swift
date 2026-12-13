import A1Kit
import SwiftUI

// MARK: - Sources

extension SessionSource {
  @MainActor func label(_ store: AppStore) -> String {
    switch self {
    case .today: "Hoy"
    case .upcoming: "Próximos"
    case .all: "Todas"
    case .assigned: "Asignadas a mí"
    case let .project(id): store.projects[id]?.name ?? "Proyecto"
    case let .view(id): store.customView(id)?.name ?? "Vista"
    }
  }

  /// Its open tasks, in the order the list shows them.
  @MainActor func tasks(_ store: AppStore) -> [TaskItem] {
    let tasks: [TaskItem] = switch self {
    case .today: Self.sorted(store.todayTasks, key: "a1.sort.today")
    case .upcoming: store.upcomingTasks
    case .all: Self.sorted(store.allOpenTasks, key: "a1.sort.all")
    case .assigned: Self.sorted(store.assignedToMe, key: "a1.sort.assigned")
    case let .project(id): store.openTasks(in: id)
    case let .view(id): store.customView(id).map { store.openTasks(in: $0) } ?? []
    }
    return tasks.filter { $0.id > 0 }
  }

  /// Several projects in one list: each row says its project.
  var mixesProjects: Bool {
    if case .project = self { return false }
    return true
  }

  /// Hoy, Todas and Asignadas keep the sort chosen on their screen.
  private static func sorted(_ tasks: [TaskItem], key: String) -> [TaskItem] {
    (UserDefaults.standard.string(forKey: key).flatMap(TaskSort.init(rawValue:)) ?? .manual).apply(tasks)
  }
}

enum SessionTiming {
  static let minuteChoices = [5, 10, 15, 20, 25, 30, 45, 60, 90, 120]
  static let breakChoices = [0, 5, 10, 15]

  /// "12:34", "1:02:03"; overtime reads "+03:12".
  static func clock(_ seconds: Double) -> String {
    let total = Int(abs(seconds).rounded(seconds >= 0 ? .up : .down))
    let h = total / 3600, m = total % 3600 / 60, s = total % 60
    let text = h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%02d:%02d", m, s)
    return seconds < 0 ? "+\(text)" : text
  }

  static func hour(_ date: Date) -> String {
    date.formatted(.dateTime.hour().minute().locale(.app))
  }
}

// MARK: - Sheet

/// "Empezar sesión…": setting one up while there's none, the session itself once it runs.
struct SessionSheet: View {
  let source: SessionSource?

  var body: some View {
    if SessionController.shared.session != nil {
      SessionRunView()
    } else {
      SessionSetupView(source: source ?? .today)
    }
  }
}

// MARK: - Setup

/// One screen: the tasks in the session (in order, each with its time), the times, and the ones taken out of
/// it. Every open task of the list it was opened from starts in; the person takes out what they won't do.
struct SessionSetupView: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  @AppStorage("a1.session.minutes") private var defaultMinutes = 30
  @AppStorage("a1.session.break") private var breakMinutes = 0
  let source: SessionSource
  @State private var items: [TaskSession.Item] = []
  @State private var seeded = false

  var body: some View {
    let all = source.tasks(store)
    let others = all.filter { task in !items.contains { $0.taskId == task.id } }

    NavigationStack {
      Form {
        Section {
          if items.isEmpty {
            Text(all.isEmpty ? "No hay tareas abiertas en \(source.label(store))." : "Sacaste todas. Sumalas de nuevo desde abajo.")
              .foregroundStyle(.secondary)
          }
          ForEach($items) { $item in
            itemRow($item)
              .contextMenu { rowMenu(item.taskId) }
          }
          .onMove { items.move(fromOffsets: $0, toOffset: $1) }
          .onDelete { items.remove(atOffsets: $0) }
        } header: {
          header("En la sesión", action: items.isEmpty ? nil : ("Sacar todas", "session.removeAll", { items.removeAll() }))
        } footer: {
          #if os(iOS)
          if items.count > 1 { Text("Arrastrá para cambiar el orden.") }
          #endif
        }

        Section {
          minutesPicker("Duración de cada una", minutes: $defaultMinutes)
            .onChange(of: defaultMinutes) { _, minutes in
              for index in items.indices { items[index].minutes = minutes }
            }
          Picker("Pausa entre tareas", selection: $breakMinutes) {
            ForEach(SessionTiming.breakChoices, id: \.self) { m in
              Text(m == 0 ? "Sin pausa" : TaskSession.duration(minutes: m)).tag(m)
            }
          }
        } footer: {
          if !items.isEmpty { Text(summary) }
        }

        if !others.isEmpty {
          Section {
            // Its own ids: shared with "En la sesión", the list moves the row across and it keeps this
            // section's look (no minus, no handle).
            ForEach(others, id: \.sessionOtherID) { addRow($0) }
          } header: {
            header(items.isEmpty ? "Tareas" : "Otras tareas",
                   action: ("Agregar todas", "session.addAll", { items += others.map(item) }))
          }
        }
      }
      .a1FormStyle()
      #if os(iOS)
      .environment(\.editMode, .constant(.active))
      #endif
      .navigationTitle("Nueva sesión")
      .navigationSubtitle(source.label(store))
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(role: .cancel) { dismiss() } label: { SheetButtonLabel("Cerrar", systemImage: "xmark") }
            .accessibilityLabel("Cerrar")
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Empezar") { start() }
            .disabled(items.isEmpty)
            .accessibilityIdentifier("session.start")
        }
      }
    }
    .a1SheetFrame(minWidth: 480, minHeight: 620)
    .onAppear {
      guard !seeded else { return }
      seeded = true
      items = all.map(item)
    }
  }

  private func item(_ task: TaskItem) -> TaskSession.Item {
    TaskSession.Item(taskId: task.id, title: task.title, minutes: defaultMinutes)
  }

  private func header(_ title: String, action: (String, String, () -> Void)?) -> some View {
    HStack {
      Text(title)
      Spacer()
      if let (label, identifier, run) = action {
        Button(label, action: run)
          .font(.subheadline)
          .textCase(nil)
          .buttonStyle(.borderless)
          .accessibilityIdentifier(identifier)
      }
    }
  }

  /// "Escribir propuesta   30 min ▾". iOS takes it out with the list's own minus (edit mode); the Mac has a button.
  @ViewBuilder private func itemRow(_ item: Binding<TaskSession.Item>) -> some View {
    #if os(macOS)
    HStack(spacing: 10) {
      Button { remove(item.wrappedValue.taskId) } label: {
        Image(systemName: "minus.circle.fill").symbolRenderingMode(.palette).foregroundStyle(.white, .red)
      }
      .buttonStyle(.borderless)
      .accessibilityLabel("Sacar \(item.wrappedValue.title)")
      minutesPicker(item.wrappedValue.title, minutes: item.minutes)
    }
    #else
    minutesPicker(item.wrappedValue.title, minutes: item.minutes)
    #endif
  }

  /// A task of the list not in the session yet: tapping it adds it at the end.
  private func addRow(_ task: TaskItem) -> some View {
    Button { items.append(item(task)) } label: {
      HStack(spacing: 12) {
        Image(systemName: "plus.circle.fill")
          .font(.title3)
          .symbolRenderingMode(.palette)
          .foregroundStyle(.white, .green)
        VStack(alignment: .leading, spacing: 2) {
          Text(task.title).foregroundStyle(.primary).multilineTextAlignment(.leading)
          if source.mixesProjects, let project = store.projects[task.projectId] {
            Text(project.name).font(.caption).foregroundStyle(.secondary)
          }
        }
        Spacer(minLength: 0)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Agregar \(task.title)")
    .accessibilityIdentifier("session.add.\(task.title)")
  }

  private var summary: String {
    let minutes = items.reduce(0) { $0 + $1.minutes } + breakMinutes * (items.count - 1)
    let end = Date.now.addingTimeInterval(Double(minutes) * 60)
    let count = items.count == 1 ? "1 tarea" : "\(items.count) tareas"
    return "\(count) · \(TaskSession.duration(minutes: minutes)) · terminás ~\(SessionTiming.hour(end))"
  }

  private func remove(_ id: TaskID) {
    items.removeAll { $0.taskId == id }
  }

  @ViewBuilder private func rowMenu(_ id: TaskID) -> some View {
    if let index = items.firstIndex(where: { $0.taskId == id }) {
      if index > 0 {
        Button("Subir", systemImage: "arrow.up") { items.swapAt(index, index - 1) }
      }
      if index < items.count - 1 {
        Button("Bajar", systemImage: "arrow.down") { items.swapAt(index, index + 1) }
      }
      Button("Sacar", systemImage: "minus.circle", role: .destructive) { remove(id) }
    }
  }

  private func start() {
    // Done or deleted elsewhere while this was open: left out.
    let open = items.filter { store.tasks[$0.taskId].map { !$0.done } ?? false }
    guard let me = store.me, let session = TaskSession(userId: me.id, items: open, breakMinutes: breakMinutes, now: .now) else { return }
    SessionController.shared.start(session, from: source)
  }
}

private extension TaskItem {
  var sessionOtherID: String { "other-\(id)" }
}

/// Open tasks of one list not in the session yet, with a numbered circle for the ones picked (in that order).
/// For "Agregar tareas" while a session runs.
struct SessionTaskPicker: View {
  @Environment(AppStore.self) private var store
  let source: SessionSource
  @Binding var picked: [TaskID]
  /// Already in the session: not offered.
  var excluded: Set<TaskID> = []

  var body: some View {
    let tasks = source.tasks(store).filter { !excluded.contains($0.id) }
    let ids = tasks.map(\.id)
    let allPicked = !ids.isEmpty && ids.allSatisfy(picked.contains)

    Form {
      Section {
        if tasks.isEmpty {
          Text("No quedan otras tareas abiertas en \(source.label(store)).").foregroundStyle(.secondary)
        }
        ForEach(tasks) { task in
          row(task)
        }
      } header: {
        HStack {
          Text(source.label(store))
          Spacer()
          if !tasks.isEmpty {
            Button(allPicked ? "Ninguna" : "Todas") {
              if allPicked {
                picked.removeAll { ids.contains($0) }
              } else {
                picked += ids.filter { !picked.contains($0) }
              }
            }
            .font(.subheadline)
            .textCase(nil)
            .buttonStyle(.borderless)
            .accessibilityIdentifier("session.pickAll")
          }
        }
      } footer: {
        if picked.isEmpty, !tasks.isEmpty {
          Text("Tocalas en el orden en que las vas a hacer.")
        }
      }
    }
    .a1FormStyle()
  }

  private func row(_ task: TaskItem) -> some View {
    let number = picked.firstIndex(of: task.id).map { $0 + 1 }
    return Button {
      if let index = picked.firstIndex(of: task.id) {
        picked.remove(at: index)
      } else {
        picked.append(task.id)
      }
    } label: {
      HStack(spacing: 12) {
        ZStack {
          if let number {
            Circle().fill(Color.accentColor)
            Text("\(number)").font(.caption.weight(.bold)).foregroundStyle(.white).monospacedDigit()
          } else {
            Circle().strokeBorder(Color.secondary.opacity(0.5), lineWidth: 1.5)
          }
        }
        .frame(width: 24, height: 24)
        VStack(alignment: .leading, spacing: 2) {
          Text(task.title).foregroundStyle(.primary).multilineTextAlignment(.leading)
          if source.mixesProjects, let project = store.projects[task.projectId] {
            Text(project.name).font(.caption).foregroundStyle(.secondary)
          }
        }
        Spacer(minLength: 0)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(number.map { "\(task.title), número \($0)" } ?? task.title)
    .accessibilityAddTraits(number == nil ? [] : .isSelected)
    .accessibilityIdentifier("session.pick.\(task.title)")
  }
}

/// A row with a title and its time: "Escribir propuesta        30 min ▾".
@MainActor func minutesPicker(_ title: String, minutes: Binding<Int>) -> some View {
  Picker(selection: minutes) {
    let choices = SessionTiming.minuteChoices.contains(minutes.wrappedValue)
      ? SessionTiming.minuteChoices
      : (SessionTiming.minuteChoices + [minutes.wrappedValue]).sorted()
    ForEach(choices, id: \.self) { Text(TaskSession.duration(minutes: $0)).tag($0) }
  } label: {
    Text(title).lineLimit(2)
  }
}

// MARK: - Running

/// The session on now: the current task and its clock with Completar · +10 min · Saltar, what comes next,
/// and a summary at the end.
struct SessionRunView: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  @State private var confirmEnd = false
  @State private var adding = false

  private var controller: SessionController { .shared }

  var body: some View {
    NavigationStack {
      Group {
        if let session = controller.display(now: .now) {
          content(session)
        }
      }
      .navigationTitle("Sesión")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(role: .cancel) { dismiss() } label: { SheetButtonLabel("Cerrar", systemImage: "xmark") }
            .accessibilityLabel("Cerrar")
        }
        if controller.isActive {
          ToolbarItem(placement: .a1Trailing) {
            Menu {
              Button("Agregar tareas…", systemImage: "plus") { adding = true }
              Button("Terminar sesión", systemImage: "stop", role: .destructive) { confirmEnd = true }
            } label: {
              Image(systemName: "ellipsis")
            }
            .accessibilityLabel("Más")
            .accessibilityIdentifier("session.menu")
          }
        }
      }
      .alert("¿Terminar la sesión?", isPresented: $confirmEnd) {
        Button("Cancelar", role: .cancel) {}
        Button("Terminar", role: .destructive) { controller.end() }
      } message: {
        Text("Las tareas que faltan quedan como están.")
      }
      .sheet(isPresented: $adding) { SessionAddSheet() }
    }
    .a1SheetFrame(minWidth: 480, minHeight: 640)
  }

  @ViewBuilder private func content(_ session: TaskSession) -> some View {
    Form {
      Section {
        TimelineView(.periodic(from: .now, by: 1)) { context in
          if let live = controller.display(now: context.date) {
            SessionNowCard(session: live, now: context.date)
          }
        }
      }

      if session.isFinished {
        summary(session)
      } else if !session.upcoming.isEmpty {
        Section {
          ForEach(session.upcoming) { item in
            minutesPicker(item.title, minutes: Binding(
              get: { item.minutes },
              set: { controller.setMinutes($0, for: item.taskId) }
            ))
            .contextMenu {
              Button("Sacar de la sesión", systemImage: "minus.circle", role: .destructive) { controller.remove(item.taskId) }
            }
          }
          .onMove { controller.moveUpcoming(from: $0, to: $1) }
          .onDelete { offsets in
            let ids = offsets.map { session.upcoming[$0].taskId }
            for id in ids { controller.remove(id) }
          }
        } header: {
          Text("Siguen")
        } footer: {
          Text("Terminás ~\(SessionTiming.hour(session.estimatedEnd(now: .now)))")
        }
      }

      if !session.isFinished {
        Section {
          Button { adding = true } label: { Label("Agregar tareas…", systemImage: "plus") }
            .accessibilityIdentifier("session.add")
        }
      }
    }
    .a1FormStyle()
  }

  @ViewBuilder private func summary(_ session: TaskSession) -> some View {
    Section {
      ForEach(session.results) { result in
        resultRow(result.item, done: result.outcome == .done, note: result.outcome == .done ? nil : "Sacada")
      }
      ForEach(session.queue) { item in
        resultRow(item, done: false, note: "Sin hacer")
      }
    } header: {
      Text("Resumen")
    }
    FormSubmitSection("Listo") {
      controller.discard()
      dismiss()
    }
  }

  private func resultRow(_ item: TaskSession.Item, done: Bool, note: String?) -> some View {
    HStack(spacing: 12) {
      Image(systemName: done ? "checkmark.circle.fill" : "circle.dashed")
        .foregroundStyle(done ? Color.green : Color.secondary)
      VStack(alignment: .leading, spacing: 2) {
        Text(item.title)
        if let note { Text(note).font(.caption).foregroundStyle(.secondary) }
      }
      Spacer(minLength: 8)
      if item.spentSeconds >= 60 {
        Text(TaskSession.duration(minutes: Int(item.spentSeconds / 60)))
          .font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
      }
    }
  }
}

/// The big part: what's on now, its clock and its buttons. Redrawn every second.
private struct SessionNowCard: View {
  @Environment(AppStore.self) private var store
  let session: TaskSession
  let now: Date

  private var controller: SessionController { .shared }

  var body: some View {
    VStack(spacing: 14) {
      switch session.phase {
      case let .running(startedAt, endsAt):
        if let item = session.current {
          caption(projectLine(item))
          title(item.title)
          let remaining = endsAt.timeIntervalSince(now)
          clock(remaining, overtime: remaining < 0)
          ProgressView(value: min(1, max(0, now.timeIntervalSince(startedAt) / max(1, endsAt.timeIntervalSince(startedAt)))))
            .tint(remaining < 0 ? .orange : .accentColor)
          Text(remaining < 0 ? "Se pasó el tiempo" : "Terminás esta a las \(SessionTiming.hour(endsAt))")
            .font(.footnote).foregroundStyle(.secondary)
          VStack(spacing: 8) {
            Button { controller.complete() } label: { Text("Completar").frame(maxWidth: .infinity) }
              .buttonStyle(.borderedProminent)
              .accessibilityIdentifier("session.complete")
            HStack(spacing: 8) {
              Button { controller.skip() } label: { Text("Saltar").frame(maxWidth: .infinity) }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("session.skip")
              Button { controller.extend() } label: { Text("+10 min").frame(maxWidth: .infinity) }
                .buttonStyle(.bordered)
                .accessibilityIdentifier("session.extend")
            }
          }
          .controlSize(.large)
        }

      case let .onBreak(until):
        caption("Pausa")
        clock(until.timeIntervalSince(now), overtime: false)
        if let next = session.queue.first {
          Text("Sigue «\(next.title)»").font(.headline).multilineTextAlignment(.center)
        }
        Button { controller.endBreak() } label: { Text("Empezar ya").frame(maxWidth: .infinity) }
          .buttonStyle(.borderedProminent)
          .controlSize(.large)
          .accessibilityIdentifier("session.endBreak")

      case .deciding:
        if let item = session.current {
          caption("La habías saltado")
          title(item.title)
          Text("¿Qué hacemos?").foregroundStyle(.secondary)
          VStack(spacing: 8) {
            Button { controller.doItNow() } label: { Text("Hacerla ahora (\(TaskSession.duration(minutes: item.minutes)))").frame(maxWidth: .infinity) }
              .buttonStyle(.borderedProminent)
              .accessibilityIdentifier("session.doItNow")
            Button { controller.remove(item.taskId) } label: { Text("Sacarla de la sesión").frame(maxWidth: .infinity) }
              .buttonStyle(.bordered)
              .accessibilityIdentifier("session.removeCurrent")
            Button(role: .destructive) { controller.end() } label: { Text("Terminar sesión").frame(maxWidth: .infinity) }
              .buttonStyle(.bordered)
          }
          .controlSize(.large)
        }

      case let .finished(at):
        Image(systemName: "checkmark.seal.fill").font(.system(size: 40)).foregroundStyle(Color.accentColor)
        title("Sesión terminada")
        let minutes = Int(at.timeIntervalSince(session.startedAt) / 60)
        Text("Completaste \(session.doneCount) de \(session.totalCount) · \(TaskSession.duration(minutes: max(1, minutes)))")
          .foregroundStyle(.secondary)
      }
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 8)
  }

  private func projectLine(_ item: TaskSession.Item) -> String {
    let position = session.results.count + 1
    let project = store.tasks[item.taskId].flatMap { store.projects[$0.projectId]?.name }
    return [project, "\(position) de \(session.totalCount)"].compactMap { $0 }.joined(separator: " · ")
  }

  private func caption(_ text: String) -> some View {
    Text(text).font(.subheadline).foregroundStyle(.secondary)
  }

  private func title(_ text: String) -> some View {
    Text(text).font(.title2.weight(.bold)).multilineTextAlignment(.center)
      .accessibilityIdentifier("session.current")
  }

  private func clock(_ seconds: Double, overtime: Bool) -> some View {
    Text(SessionTiming.clock(seconds))
      .font(.system(size: 56, weight: .semibold, design: .rounded))
      .monospacedDigit()
      .foregroundStyle(overtime ? Color.orange : Color.primary)
      .contentTransition(.numericText(countsDown: true))
      .accessibilityIdentifier("session.clock")
  }
}

/// "Agregar tareas…" while a session runs: the rest of the list it was started from.
private struct SessionAddSheet: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(AppStore.self) private var store
  @AppStorage("a1.session.minutes") private var defaultMinutes = 30
  @State private var picked: [TaskID] = []

  var body: some View {
    let session = SessionController.shared.session
    let excluded = Set((session?.queue.map(\.taskId) ?? []) + (session?.results.map(\.id) ?? []))
    NavigationStack {
      SessionTaskPicker(source: SessionController.shared.source, picked: $picked, excluded: excluded)
        .navigationTitle("Agregar tareas")
        .inlineNavigationTitle()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(role: .cancel) { dismiss() } label: { SheetButtonLabel("Cerrar", systemImage: "xmark") }
              .accessibilityLabel("Cerrar")
          }
          ToolbarItem(placement: .confirmationAction) {
            Button(picked.isEmpty ? "Agregar" : "Agregar (\(picked.count))") {
              SessionController.shared.add(picked.compactMap { id in
                store.tasks[id].map { TaskSession.Item(taskId: $0.id, title: $0.title, minutes: defaultMinutes) }
              })
              dismiss()
            }
            .disabled(picked.isEmpty)
          }
        }
    }
    .a1SheetFrame(minWidth: 480, minHeight: 560)
  }
}

// MARK: - Bar while it runs

/// One line for the running session (above the tab bar on iPhone, floating in the split layout). Opens it.
struct SessionPill: View {
  @Environment(Nav.self) private var nav

  var body: some View {
    TimelineView(.periodic(from: .now, by: 1)) { context in
      if let session = SessionController.shared.display(now: context.date) {
        let line = Self.line(session, now: context.date)
        Button { nav.sheet = .session(nil) } label: {
          HStack(spacing: 10) {
            Image(systemName: line.symbol)
              .foregroundStyle(line.overtime ? Color.orange : Color.accentColor)
            Text(line.text).lineLimit(1)
            Spacer(minLength: 8)
            if let clock = line.clock {
              Text(clock)
                .monospacedDigit()
                .foregroundStyle(line.overtime ? Color.orange : Color.secondary)
            }
          }
          .font(.subheadline.weight(.medium))
          .padding(.horizontal, 16)
          .frame(maxHeight: .infinity)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("session.pill")
      }
    }
  }

  private static func line(_ s: TaskSession, now: Date) -> (symbol: String, text: String, clock: String?, overtime: Bool) {
    switch s.phase {
    case let .running(_, endsAt):
      let remaining = endsAt.timeIntervalSince(now)
      return ("timer", s.current?.title ?? "", SessionTiming.clock(remaining), remaining < 0)
    case let .onBreak(until):
      return ("cup.and.saucer", "Pausa · sigue \(s.queue.first?.title ?? "")", SessionTiming.clock(until.timeIntervalSince(now)), false)
    case .deciding:
      return ("questionmark.circle", "¿Qué hacemos con «\(s.current?.title ?? "")»?", nil, true)
    case .finished:
      return ("checkmark.seal", "Sesión terminada · \(s.doneCount) de \(s.totalCount)", nil, false)
    }
  }
}

extension View {
  /// iPhone: the session's line as the tab bar's accessory (iOS 26.1+), like a mini player.
  @ViewBuilder func sessionAccessory() -> some View {
    #if os(iOS)
    if #available(iOS 26.1, *) {
      tabViewBottomAccessory(isEnabled: SessionController.shared.session != nil) { SessionPill() }
    } else {
      self
    }
    #else
    self
    #endif
  }
}

/// Where the line floats instead: the split layout (iPad, Mac), and iPhones before iOS 26.1.
struct FloatingSessionPill: View {
  @Environment(Nav.self) private var nav

  static func needed(split: Bool) -> Bool {
    guard SessionController.shared.session != nil else { return false }
    #if os(iOS)
    if !split, #available(iOS 26.1, *) { return false }
    #endif
    return true
  }

  var body: some View {
    SessionPill()
      .frame(height: 48)
      .frame(maxWidth: 420)
      .glassEffect(.regular.interactive(), in: .capsule)
      .padding(.horizontal, 16)
  }
}
