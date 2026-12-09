import Foundation

/// A Session: tasks picked for a stretch of work, each with its own time, done one after another. It lives
/// on the device and belongs to the person alone (no server, no agents). Its only tie to the rest of A1 is
/// completing a task: done here marks the real task done, and a task completed or deleted elsewhere leaves it.
///
/// `queue[0]` is the task on now (or the next one, during a break). Skipping sends a task to the end; when a
/// skipped task comes up again the session stops and asks what to do with it (`.deciding`).
///
/// Every change takes `now` so the rules are plain functions, tested without clocks.
public struct TaskSession: Codable, Equatable, Sendable {
  public struct Item: Codable, Equatable, Sendable, Identifiable {
    public var taskId: TaskID
    /// The title when picked, kept fresh while the app is open; notifications use it when it isn't.
    public var title: String
    public var minutes: Int
    /// Skipped at least once: coming up again asks instead of starting the clock.
    public var skipped = false
    /// Time already worked on it in earlier turns (before skipping it).
    public var spentSeconds: Double = 0

    public var id: TaskID { taskId }

    /// Its time, in seconds.
    var seconds: Double { Double(minutes) * 60 }

    public init(taskId: TaskID, title: String, minutes: Int) {
      self.taskId = taskId
      self.title = title
      self.minutes = max(1, minutes)
    }
  }

  public enum Outcome: String, Codable, Sendable {
    /// Completed, here or elsewhere.
    case done
    /// Taken out of the session (by the person, or because the task was deleted).
    case removed
  }

  public struct Result: Codable, Equatable, Sendable, Identifiable {
    public var item: Item
    public var outcome: Outcome
    public var id: TaskID { item.taskId }
  }

  public enum Phase: Codable, Equatable, Sendable {
    /// Working on `queue[0]` since `startedAt`; its time is up at `endsAt`.
    case running(startedAt: Date, endsAt: Date)
    /// Resting after a task; `queue[0]` starts at `until`.
    case onBreak(until: Date)
    /// `queue[0]` was skipped and came up again: waiting for the person to choose.
    case deciding
    case finished(at: Date)
  }

  public var userId: UserID
  public var startedAt: Date
  public var breakMinutes: Int
  public var queue: [Item]
  public var results: [Result] = []
  public var phase: Phase

  /// Nil when there's nothing to do.
  public init?(userId: UserID, items: [Item], breakMinutes: Int, now: Date) {
    var seen = Set<TaskID>()
    let items = items.filter { seen.insert($0.taskId).inserted }
    guard let first = items.first else { return nil }
    self.userId = userId
    self.startedAt = now
    self.breakMinutes = max(0, breakMinutes)
    self.queue = items
    self.phase = Self.running(first, from: now)
  }

  // MARK: reading

  public var isFinished: Bool {
    if case .finished = phase { return true }
    return false
  }

  /// The task on now: being worked on or waiting for a decision.
  public var current: Item? {
    switch phase {
    case .running, .deciding: queue.first
    case .onBreak, .finished: nil
    }
  }

  /// What comes after the current task (during a break, everything left).
  public var upcoming: [Item] {
    switch phase {
    case .running, .deciding: Array(queue.dropFirst())
    case .onBreak: queue
    case .finished: []
    }
  }

  public var doneCount: Int { results.filter { $0.outcome == .done }.count }

  /// Everything the session has had: done, taken out and still to do.
  public var totalCount: Int { results.count + queue.count }

  /// When it should end if every task takes its time (overtime pushes it).
  public func estimatedEnd(now: Date) -> Date {
    let gap = Double(breakMinutes) * 60
    var end: Date
    var rest: [Item]
    switch phase {
    case let .running(_, endsAt):
      end = max(endsAt, now)
      rest = Array(queue.dropFirst())
    case let .onBreak(until):
      end = max(until, now)
      rest = queue
      if let first = rest.first {
        end += first.seconds
        rest.removeFirst()
      }
    case .deciding:
      // "Hacerla ahora" starts the task asked about at once: no break comes before it.
      end = now + Double(queue.first?.minutes ?? 0) * 60
      rest = Array(queue.dropFirst())
    case let .finished(at):
      return at
    }
    for item in rest { end += gap + item.seconds }
    return end
  }

  // MARK: changes

  /// A break that's over starts the next task (at the time the break ended). True if anything changed.
  @discardableResult
  public mutating func catchUp(now: Date) -> Bool {
    guard case let .onBreak(until) = phase, now >= until else { return false }
    begin(at: until)
    return true
  }

  /// The current task is done.
  public mutating func complete(now: Date) {
    guard case .running = phase, var item = queue.first else { return }
    item.spentSeconds += workedSeconds(now: now)
    queue.removeFirst()
    results.append(Result(item: item, outcome: .done))
    advance(now: now, afterWork: true)
  }

  /// Leaves the current task for the end. It asks before starting it again.
  public mutating func skip(now: Date) {
    guard case .running = phase, var item = queue.first else { return }
    item.spentSeconds += workedSeconds(now: now)
    item.skipped = true
    queue.removeFirst()
    queue.append(item)
    begin(at: now)
  }

  /// More time for the current task, counted from its end (or from now, once it's over).
  public mutating func extend(minutes: Int, now: Date) {
    guard case let .running(startedAt, endsAt) = phase else { return }
    phase = .running(startedAt: startedAt, endsAt: max(endsAt, now).addingTimeInterval(Double(minutes) * 60))
  }

  /// A skipped task that came up again: start it now.
  public mutating func doItNow(now: Date) {
    guard case .deciding = phase, let item = queue.first else { return }
    phase = Self.running(item, from: now)
  }

  /// Ends a break early.
  public mutating func endBreak(now: Date) {
    guard case .onBreak = phase else { return }
    begin(at: now)
  }

  /// Takes a task out of the session, current or upcoming. The task itself doesn't change.
  public mutating func remove(_ taskId: TaskID, now: Date) {
    leave(taskId, outcome: .removed, now: now)
  }

  /// The task was completed outside the session (another screen, device or person).
  public mutating func completedElsewhere(_ taskId: TaskID, now: Date) {
    leave(taskId, outcome: .done, now: now)
  }

  /// Stops here. What's left stays undone.
  public mutating func end(now: Date) {
    if !queue.isEmpty { queue[0].spentSeconds += workedSeconds(now: now) }
    phase = .finished(at: now)
  }

  /// Appends tasks at the end (ones already in the session are left where they are).
  public mutating func add(_ items: [Item], now: Date) {
    guard !isFinished else { return }
    var seen = Set(queue.map(\.taskId))
    queue += items.filter { seen.insert($0.taskId).inserted }
  }

  /// Reorders what comes after the current task (offsets as in `upcoming`).
  public mutating func moveUpcoming(fromOffsets source: IndexSet, toOffset destination: Int) {
    let base = queue.count - upcoming.count
    let rest = Array(queue[base...])
    let moving = source.filter { $0 < rest.count }.map { rest[$0] }
    var kept = rest.enumerated().filter { !source.contains($0.offset) }.map(\.element)
    let insertAt = destination - source.filter { $0 < destination }.count
    kept.insert(contentsOf: moving, at: max(0, min(insertAt, kept.count)))
    queue.replaceSubrange(base..., with: kept)
  }

  /// Changes how long a task that hasn't started yet will take.
  public mutating func setMinutes(_ minutes: Int, for taskId: TaskID) {
    guard let index = queue.firstIndex(where: { $0.taskId == taskId }) else { return }
    queue[index].minutes = max(1, minutes)
  }

  /// Keeps titles in step with the tasks.
  public mutating func retitle(_ titles: [TaskID: String]) {
    for index in queue.indices {
      if let title = titles[queue[index].taskId], !title.isEmpty { queue[index].title = title }
    }
  }

  private mutating func leave(_ taskId: TaskID, outcome: Outcome, now: Date) {
    guard !isFinished, let index = queue.firstIndex(where: { $0.taskId == taskId }) else { return }
    let isCurrent = index == 0 && current != nil
    var item = queue.remove(at: index)
    if isCurrent { item.spentSeconds += workedSeconds(now: now) }
    results.append(Result(item: item, outcome: outcome))
    if isCurrent {
      advance(now: now, afterWork: outcome == .done)
    } else if queue.isEmpty {
      phase = .finished(at: now)
    }
  }

  private mutating func advance(now: Date, afterWork: Bool) {
    if queue.isEmpty {
      phase = .finished(at: now)
    } else if afterWork, breakMinutes > 0 {
      phase = .onBreak(until: now.addingTimeInterval(Double(breakMinutes) * 60))
    } else {
      begin(at: now)
    }
  }

  private mutating func begin(at date: Date) {
    guard let item = queue.first else {
      phase = .finished(at: date)
      return
    }
    phase = item.skipped ? .deciding : Self.running(item, from: date)
  }

  private static func running(_ item: Item, from date: Date) -> Phase {
    .running(startedAt: date, endsAt: date.addingTimeInterval(item.seconds))
  }

  /// Time spent on the current task in this turn (nothing unless it's running).
  private func workedSeconds(now: Date) -> Double {
    guard case let .running(startedAt, _) = phase else { return 0 }
    return max(0, now.timeIntervalSince(startedAt))
  }

  // MARK: notifications

  /// What to tell the person, and when, for the session as it is now. `announce` adds a notification right
  /// away for what just started (used when the change came from a notification, with the app out of sight).
  public func alerts(now: Date, announce: Bool) -> [SessionAlert] {
    switch phase {
    case let .running(_, endsAt):
      guard let item = queue.first else { return [] }
      var out: [SessionAlert] = []
      if announce {
        out.append(SessionAlert(
          kind: .started, taskId: item.taskId, at: now,
          title: "Ahora: \(item.title)", body: "Tenés \(Self.duration(minutes: item.minutes)). Te aviso cuando termine."
        ))
      }
      if endsAt > now {
        out.append(SessionAlert(
          kind: .timeUp, taskId: item.taskId, at: endsAt,
          title: "¿Terminaste «\(item.title)»?", body: "Se terminó el tiempo."
        ))
      }
      let nudge = endsAt.addingTimeInterval(Self.nudgeAfter)
      if nudge > now {
        out.append(SessionAlert(
          kind: .nudge, taskId: item.taskId, at: nudge,
          title: "¿Seguís con «\(item.title)»?", body: "Pasaron 5 minutos del tiempo."
        ))
      }
      return out

    case let .onBreak(until):
      var out: [SessionAlert] = []
      if announce, let next = queue.first {
        out.append(SessionAlert(
          kind: .rest, taskId: next.taskId, at: now,
          title: "Pausa de \(Self.duration(minutes: breakMinutes))", body: "Después sigue «\(next.title)»."
        ))
      }
      // What starts when the break ends, planned now (the app may not be running then).
      var after = self
      after.begin(at: until)
      return out + after.alerts(now: until, announce: true)

    case .deciding:
      guard announce, let item = queue.first else { return [] }
      return [SessionAlert(
        kind: .decide, taskId: item.taskId, at: now,
        title: "Volvés a «\(item.title)»", body: "La habías saltado. ¿Qué hacemos?"
      )]

    case .finished:
      guard announce else { return [] }
      return [SessionAlert(
        kind: .finished, taskId: nil, at: now,
        title: "Sesión terminada", body: "Completaste \(doneCount) de \(totalCount)."
      )]
    }
  }

  /// How long after the time is up the second reminder comes.
  public static let nudgeAfter: TimeInterval = 5 * 60

  /// "25 min", "1 h", "1 h 30 min".
  public static func duration(minutes: Int) -> String {
    let h = minutes / 60, m = minutes % 60
    if h == 0 { return "\(m) min" }
    return m == 0 ? "\(h) h" : "\(h) h \(m) min"
  }
}

/// One notification a session wants delivered.
public struct SessionAlert: Equatable, Sendable {
  public enum Kind: String, Sendable {
    /// A task started (announced when the app is out of sight).
    case started
    /// The task's time is up: Completar · +10 min · Saltar.
    case timeUp
    /// Still no answer a while after the time was up.
    case nudge
    /// A break started.
    case rest
    /// A skipped task came up again: what do we do?
    case decide
    case finished
  }

  public var kind: Kind
  public var taskId: TaskID?
  public var at: Date
  public var title: String
  public var body: String

  /// Stable per kind and task, so replanning replaces rather than duplicates.
  public var id: String { "\(Self.prefix)\(kind.rawValue).\(taskId.map(String.init) ?? "-")" }

  public static let prefix = "a1.session."
}
