import Foundation
import Testing
@testable import A1Kit

@Suite struct TaskSessionTests {
  private let t0 = Date(timeIntervalSince1970: 1_000_000)
  private func at(_ minutes: Double) -> Date { t0.addingTimeInterval(minutes * 60) }

  private func session(_ minutes: [Int], breakMinutes: Int = 0) -> TaskSession {
    let items = minutes.enumerated().map { TaskSession.Item(taskId: $0.offset + 1, title: "T\($0.offset + 1)", minutes: $0.element) }
    return TaskSession(userId: 7, items: items, breakMinutes: breakMinutes, now: t0)!
  }

  @Test func startsTheFirstTaskWithItsTime() {
    let s = session([30, 15])
    #expect(s.phase == .running(startedAt: t0, endsAt: at(30)))
    #expect(s.current?.taskId == 1)
    #expect(s.upcoming.map(\.taskId) == [2])
    #expect(s.estimatedEnd(now: t0) == at(45))
    #expect(TaskSession(userId: 7, items: [], breakMinutes: 0, now: t0) == nil)
  }

  @Test func completingStartsTheNextAndTheLastFinishes() {
    var s = session([30, 15])
    s.complete(now: at(20))
    #expect(s.phase == .running(startedAt: at(20), endsAt: at(35)))
    #expect(s.results.map(\.outcome) == [.done])
    #expect(abs((s.results.first?.item.spentSeconds ?? 0) - 20 * 60) < 0.01)
    s.complete(now: at(40))
    #expect(s.phase == .finished(at: at(40)))
    #expect(s.doneCount == 2 && s.totalCount == 2)
  }

  @Test func breaksComeAfterCompletingAndEndOnTheirOwn() {
    var s = session([30, 15], breakMinutes: 5)
    s.complete(now: at(30))
    #expect(s.phase == .onBreak(until: at(35)))
    #expect(s.current == nil && s.upcoming.map(\.taskId) == [2])
    let early = s.catchUp(now: at(34))
    let late = s.catchUp(now: at(50))
    #expect(!early && late)
    // The next task started when the break ended, not when the app noticed.
    #expect(s.phase == .running(startedAt: at(35), endsAt: at(50)))
  }

  @Test func skippedTasksGoLastAndAskWhenTheyComeBack() {
    var s = session([30, 15, 10])
    s.skip(now: at(5))
    #expect(s.queue.map(\.taskId) == [2, 3, 1])
    #expect(s.phase == .running(startedAt: at(5), endsAt: at(20)))
    s.complete(now: at(20))
    s.complete(now: at(30))
    #expect(s.phase == .deciding)
    #expect(s.current?.taskId == 1)
    s.doItNow(now: at(31))
    #expect(s.phase == .running(startedAt: at(31), endsAt: at(61)))
    s.complete(now: at(40))
    #expect(abs((s.results.last?.item.spentSeconds ?? 0) - 14 * 60) < 0.01) // 5 before skipping + 9 now
  }

  @Test func skippingTheOnlyTaskAsksRightAway() {
    var s = session([30])
    s.skip(now: at(1))
    #expect(s.phase == .deciding)
    s.remove(1, now: at(2))
    #expect(s.phase == .finished(at: at(2)))
    #expect(s.results.map(\.outcome) == [.removed])
  }

  @Test func theEstimateFromADecisionPutsNoBreakBeforeTheTaskAskedAbout() {
    var s = session([30], breakMinutes: 5)
    s.skip(now: at(1))
    #expect(s.phase == .deciding)
    // "Hacerla ahora" starts it at once: no break comes first.
    #expect(s.estimatedEnd(now: at(2)) == at(32))
    s = session([30, 15], breakMinutes: 5)
    s.skip(now: at(1))
    s.complete(now: at(16))
    s.endBreak(now: at(16))
    #expect(s.phase == .deciding)
    #expect(s.estimatedEnd(now: at(17)) == at(47))
  }

  @Test func extendingCountsFromTheEndOrFromNow() {
    var s = session([30])
    s.extend(minutes: 10, now: at(10))
    #expect(s.phase == .running(startedAt: t0, endsAt: at(40)))
    s.extend(minutes: 10, now: at(45))
    #expect(s.phase == .running(startedAt: t0, endsAt: at(55)))
  }

  @Test func tasksLeaveWhenCompletedOrDeletedElsewhere() {
    var s = session([30, 15, 10])
    s.completedElsewhere(3, now: at(5))
    #expect(s.queue.map(\.taskId) == [1, 2])
    #expect(s.phase == .running(startedAt: t0, endsAt: at(30)))
    s.remove(1, now: at(6))
    #expect(s.phase == .running(startedAt: at(6), endsAt: at(21)))
    s.completedElsewhere(2, now: at(7))
    #expect(s.phase == .finished(at: at(7)))
    #expect(s.results.map(\.outcome) == [.done, .removed, .done])
  }

  @Test func addingAndReorderingWhatsNext() {
    var s = session([30, 15])
    s.add([.init(taskId: 2, title: "dup", minutes: 5), .init(taskId: 9, title: "T9", minutes: 20)], now: at(1))
    #expect(s.queue.map(\.taskId) == [1, 2, 9])
    s.moveUpcoming(fromOffsets: [1], toOffset: 0)
    #expect(s.queue.map(\.taskId) == [1, 9, 2])
    s.setMinutes(45, for: 9)
    #expect(s.queue[1].minutes == 45)
  }

  @Test func endingKeepsWhatsLeftUndone() {
    var s = session([30, 15])
    s.end(now: at(10))
    #expect(s.isFinished && s.queue.count == 2 && s.doneCount == 0)
    s.add([.init(taskId: 5, title: "x", minutes: 5)], now: at(11))
    #expect(s.queue.count == 2)
  }

  @Test func plansTimeUpAndANudge() {
    let s = session([30])
    let alerts = s.alerts(now: t0, announce: false)
    #expect(alerts.map(\.kind) == [.timeUp, .nudge])
    #expect(alerts.map(\.at) == [at(30), at(35)])
    #expect(alerts.first?.id == "a1.session.timeUp.1")
    #expect(s.alerts(now: at(31), announce: false).map(\.kind) == [.nudge])
    #expect(s.alerts(now: t0, announce: true).first?.kind == .started)
  }

  @Test func aBreakPlansWhatComesAfterIt() {
    var s = session([30, 15], breakMinutes: 5)
    s.complete(now: at(30))
    let alerts = s.alerts(now: at(30), announce: true)
    #expect(alerts.map(\.kind) == [.rest, .started, .timeUp, .nudge])
    #expect(alerts.map(\.at) == [at(30), at(35), at(50), at(55)])
  }

  @Test func decidingAndFinishingOnlyAnnounce() {
    var s = session([30])
    s.skip(now: at(1))
    #expect(s.alerts(now: at(1), announce: false).isEmpty)
    #expect(s.alerts(now: at(1), announce: true).map(\.kind) == [.decide])
    s.doItNow(now: at(2))
    s.complete(now: at(3))
    #expect(s.alerts(now: at(3), announce: true).map(\.body) == ["Completaste 1 de 1."])
  }

  @Test func roundTripsThroughJSON() throws {
    var s = session([30, 15], breakMinutes: 5)
    s.complete(now: at(30))
    let back = try JSONDecoder().decode(TaskSession.self, from: JSONEncoder().encode(s))
    #expect(back == s)
  }

  @Test func durationsReadNaturally() {
    #expect(TaskSession.duration(minutes: 25) == "25 min")
    #expect(TaskSession.duration(minutes: 60) == "1 h")
    #expect(TaskSession.duration(minutes: 90) == "1 h 30 min")
  }
}
