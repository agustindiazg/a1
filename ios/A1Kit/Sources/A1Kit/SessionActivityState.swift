import Foundation

/// The buttons a Session offers outside the app (notifications and the Live Activity).
public enum SessionAction: String, Sendable, CaseIterable {
  case complete = "a1.session.complete"
  case extend = "a1.session.extend"
  case skip = "a1.session.skip"
  case doItNow = "a1.session.doItNow"
  case remove = "a1.session.remove"
  case end = "a1.session.end"
  case endBreak = "a1.session.endBreak"
}

/// What the Session's Live Activity shows: a snapshot of `TaskSession` whose dates the system counts from
/// on its own, so the lock screen keeps time while the app sleeps.
///
/// The app isn't woken when time passes, so the content also says what comes next, and the activity goes
/// stale at that moment (`TaskSession.activityStaleDate`): a task whose time is up turns orange and counts
/// up, a break that's over shows the next task's clock. Anything after that waits for the app or a button.
public struct SessionActivityState: Codable, Hashable, Sendable {
  public enum Kind: String, Codable, Hashable, Sendable {
    case running, onBreak, deciding, finished
  }

  public var kind: Kind
  /// The task on now; during a break, the one that comes next. Nil once finished.
  public var taskId: TaskID?
  public var title: String
  public var project: String?
  /// Place of `taskId` in the session (from 1), out of `total`.
  public var position: Int
  public var total: Int
  /// Running: the task's clock. Break: the break's.
  public var startedAt: Date?
  public var endsAt: Date?
  /// The minutes `taskId` gets (after a break, its clock; when deciding, "Hacerla ahora · 25 min").
  public var minutes: Int
  /// Break: the next task was skipped before, so it asks instead of starting when the break ends.
  public var nextAsks: Bool
  public var doneCount: Int
  /// Finished: how long the session took.
  public var elapsedMinutes: Int

  /// What to draw, given whether the system marked the content stale (its time passed with no update).
  public enum Display: Equatable, Sendable {
    case running(startedAt: Date, endsAt: Date, overtime: Bool)
    case onBreak(startedAt: Date, until: Date)
    case deciding
    case finished
  }

  public func display(stale: Bool) -> Display {
    switch kind {
    case .running:
      guard let startedAt, let endsAt else { return .deciding }
      return .running(startedAt: startedAt, endsAt: endsAt, overtime: stale)
    case .onBreak:
      guard let startedAt, let endsAt else { return .deciding }
      guard stale else { return .onBreak(startedAt: startedAt, until: endsAt) }
      // The break is over: the next task started when it ended (as `TaskSession.catchUp` will say).
      return nextAsks ? .deciding : .running(startedAt: endsAt, endsAt: endsAt.addingTimeInterval(Double(minutes) * 60), overtime: false)
    case .deciding:
      return .deciding
    case .finished:
      return .finished
    }
  }
}

// MARK: - Home-screen widget

extension SessionActivityState {
  /// What the Session widget shows at `date`, with no one touching the session since this state was saved.
  /// Like the Live Activity, it keeps going on its own only until something needs the person: a task's time
  /// running out (then it counts up), a break ending (the next task starts, or asks if it was skipped).
  public enum WidgetPhase: Equatable, Sendable {
    case running(startedAt: Date, endsAt: Date)
    case overtime(since: Date)
    case onBreak(startedAt: Date, until: Date)
    case deciding
    case finished
  }

  public func widgetPhase(at date: Date) -> WidgetPhase {
    switch kind {
    case .running:
      guard let startedAt, let endsAt else { return .deciding }
      return date < endsAt ? .running(startedAt: startedAt, endsAt: endsAt) : .overtime(since: endsAt)
    case .onBreak:
      guard let startedAt, let until = endsAt else { return .deciding }
      if date < until { return .onBreak(startedAt: startedAt, until: until) }
      if nextAsks { return .deciding }
      let nextEnd = until.addingTimeInterval(Double(minutes) * 60)
      return date < nextEnd ? .running(startedAt: until, endsAt: nextEnd) : .overtime(since: nextEnd)
    case .deciding:
      return .deciding
    case .finished:
      return .finished
    }
  }

  /// When `widgetPhase` changes after `date`: the widget's timeline entries.
  public func widgetChanges(after date: Date) -> [Date] {
    var dates: [Date] = []
    switch kind {
    case .running:
      if let endsAt { dates = [endsAt] }
    case .onBreak:
      if let until = endsAt {
        dates = [until]
        if !nextAsks { dates.append(until.addingTimeInterval(Double(minutes) * 60)) }
      }
    case .deciding, .finished:
      break
    }
    return dates.filter { $0 > date }
  }
}

extension TaskSession {
  /// The Live Activity's content now. `project` names a task's project when the app knows it.
  public func activityState(project: (TaskID) -> String?) -> SessionActivityState {
    let item = queue.first
    var state = SessionActivityState(
      kind: .finished, taskId: item?.taskId, title: item?.title ?? "", project: item.flatMap { project($0.taskId) },
      position: results.count + 1, total: totalCount, startedAt: nil, endsAt: nil, minutes: item?.minutes ?? 0,
      nextAsks: item?.skipped ?? false, doneCount: doneCount, elapsedMinutes: 0
    )
    switch phase {
    case let .running(startedAt, endsAt):
      state.kind = .running
      state.startedAt = startedAt
      state.endsAt = endsAt
    case let .onBreak(until):
      state.kind = .onBreak
      state.startedAt = until.addingTimeInterval(-Double(breakMinutes) * 60)
      state.endsAt = until
    case .deciding:
      state.kind = .deciding
    case let .finished(at):
      state.kind = .finished
      state.taskId = nil
      state.title = ""
      state.project = nil
      state.position = totalCount
      state.elapsedMinutes = max(1, Int(at.timeIntervalSince(startedAt) / 60))
    }
    return state
  }

  /// When the Live Activity's content stops being true without anyone touching it: the task's time is up,
  /// or the break ends.
  public var activityStaleDate: Date? {
    switch phase {
    case let .running(_, endsAt): endsAt
    case let .onBreak(until): until
    case .deciding, .finished: nil
    }
  }
}
