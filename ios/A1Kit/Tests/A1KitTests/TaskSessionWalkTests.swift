import Foundation
import Testing
@testable import A1Kit

/// Random sequences of every change a Session accepts, checking after each one that the session still
/// makes sense (the rules in TaskSession must hold whatever order the person and the notifications act in).
@Suite struct TaskSessionWalkTests {
  /// Small deterministic generator, so a failing seed can be replayed.
  private struct Rng {
    var state: UInt64
    mutating func next(_ bound: Int) -> Int {
      state = state &* 6364136223846793005 &+ 1442695040888963407
      return Int((state >> 33) % UInt64(bound))
    }
  }

  private func problem(in s: TaskSession, now: Date) -> String? {
    let ids = s.queue.map(\.taskId) + s.results.map(\.item.taskId)
    if Set(ids).count != ids.count { return "a task appears twice" }
    switch s.phase {
    case .running, .onBreak:
      if s.queue.isEmpty { return "nothing to do but not finished" }
    case .deciding:
      if s.queue.first?.skipped != true { return "asking about a task that wasn't skipped" }
    case .finished:
      break
    }
    if s.queue.isEmpty, !s.isFinished { return "empty queue, not finished" }
    if !s.isFinished, s.estimatedEnd(now: now) < now { return "ends before now" }
    let alertIds = s.alerts(now: now, announce: true).map(\.id)
    if Set(alertIds).count != alertIds.count { return "two alerts share an id: \(alertIds)" }
    return nil
  }

  @Test func rulesHoldAfterAnySequenceOfChanges() {
    for seed in 1...2000 {
      var rng = Rng(state: UInt64(seed))
      var nextId = 1
      func item() -> TaskSession.Item {
        defer { nextId += 1 }
        return TaskSession.Item(taskId: nextId, title: "T\(nextId)", minutes: 1 + rng.next(40))
      }
      var s = TaskSession(
        userId: 1, items: (0 ..< 1 + rng.next(5)).map { _ in item() },
        breakMinutes: rng.next(3) * 5, now: Date(timeIntervalSince1970: 0)
      )!
      var seconds = 0.0
      var steps: [String] = []
      for _ in 0 ..< 30 {
        seconds += Double(rng.next(40)) * 60
        let now = Date(timeIntervalSince1970: seconds)
        let ids = s.queue.map(\.taskId)
        let pick = ids.isEmpty ? 0 : ids[rng.next(ids.count)]
        let op = rng.next(11)
        s.catchUp(now: now)
        switch op {
        case 0: s.complete(now: now)
        case 1: s.skip(now: now)
        case 2: s.extend(minutes: 10, now: now)
        case 3: s.doItNow(now: now)
        case 4: s.endBreak(now: now)
        case 5: s.remove(pick, now: now)
        case 6: s.completedElsewhere(pick, now: now)
        case 7: if rng.next(6) == 0 { s.end(now: now) }
        case 8: s.add([item(), item()], now: now)
        case 9:
          let count = s.upcoming.count
          if count > 0 { s.moveUpcoming(fromOffsets: IndexSet(integer: rng.next(count)), toOffset: rng.next(count + 1)) }
        default: s.setMinutes(5, for: pick)
        }
        steps.append("\(op)")
        if let problem = problem(in: s, now: now) {
          Issue.record("seed \(seed): \(problem) after ops \(steps.joined(separator: " ")), phase \(s.phase)")
          break
        }
      }
    }
  }
}
