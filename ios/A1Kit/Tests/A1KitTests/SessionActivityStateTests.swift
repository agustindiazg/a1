import Foundation
import Testing
@testable import A1Kit

@Suite struct SessionActivityStateTests {
  private let t0 = Date(timeIntervalSince1970: 1_000_000)
  private func at(_ minutes: Double) -> Date { t0.addingTimeInterval(minutes * 60) }

  private func session(_ minutes: [Int], breakMinutes: Int = 0) -> TaskSession {
    let items = minutes.enumerated().map { TaskSession.Item(taskId: $0.offset + 1, title: "T\($0.offset + 1)", minutes: $0.element) }
    return TaskSession(userId: 7, items: items, breakMinutes: breakMinutes, now: t0)!
  }

  private let projects: (TaskID) -> String? = { $0 == 1 ? "Estudio" : nil }

  @Test func runningCarriesTheClockAndTurnsOvertimeWhenStale() {
    let s = session([30, 15])
    let state = s.activityState(project: projects)
    #expect(state.kind == .running && state.taskId == 1 && state.title == "T1" && state.project == "Estudio")
    #expect(state.position == 1 && state.total == 2)
    #expect(s.activityStaleDate == at(30))
    #expect(state.display(stale: false) == .running(startedAt: t0, endsAt: at(30), overtime: false))
    #expect(state.display(stale: true) == .running(startedAt: t0, endsAt: at(30), overtime: true))
  }

  @Test func aBreakShowsTheNextTaskAndItsClockOnceItIsOver() {
    var s = session([30, 15], breakMinutes: 5)
    s.complete(now: at(20))
    let state = s.activityState(project: projects)
    #expect(state.kind == .onBreak && state.taskId == 2 && state.title == "T2" && state.project == nil)
    #expect(state.position == 2 && state.doneCount == 1)
    #expect(s.activityStaleDate == at(25))
    #expect(state.display(stale: false) == .onBreak(startedAt: at(20), until: at(25)))
    // Same as what the session itself does when the break ends.
    s.catchUp(now: at(26))
    #expect(state.display(stale: true) == .running(startedAt: at(25), endsAt: at(40), overtime: false))
    #expect(s.phase == .running(startedAt: at(25), endsAt: at(40)))
  }

  @Test func aSkippedTaskAfterABreakAsks() {
    var s = session([30, 15], breakMinutes: 5)
    s.skip(now: at(5))
    s.complete(now: at(10))
    let state = s.activityState(project: projects)
    #expect(state.kind == .onBreak && state.taskId == 1 && state.nextAsks)
    #expect(state.display(stale: true) == .deciding)
  }

  @Test func decidingAndFinished() {
    var s = session([30, 15])
    s.skip(now: at(5))
    s.complete(now: at(10))
    let deciding = s.activityState(project: projects)
    #expect(deciding.kind == .deciding && deciding.taskId == 1 && deciding.minutes == 30)
    #expect(s.activityStaleDate == nil)
    s.remove(1, now: at(11))
    let done = s.activityState(project: projects)
    #expect(done.kind == .finished && done.taskId == nil)
    #expect(done.doneCount == 1 && done.total == 2 && done.elapsedMinutes == 11)
    #expect(done.display(stale: true) == .finished)
  }

  // MARK: widget

  @Test func theWidgetCountsDownThenUp() {
    let state = session([30, 15]).activityState(project: projects)
    #expect(state.widgetPhase(at: at(10)) == .running(startedAt: t0, endsAt: at(30)))
    #expect(state.widgetPhase(at: at(31)) == .overtime(since: at(30)))
    #expect(state.widgetChanges(after: at(10)) == [at(30)])
    #expect(state.widgetChanges(after: at(31)).isEmpty)
  }

  @Test func theWidgetGoesFromABreakToTheNextTaskAndItsOvertime() {
    var s = session([30, 15], breakMinutes: 5)
    s.complete(now: at(20))
    let state = s.activityState(project: projects)
    #expect(state.widgetPhase(at: at(22)) == .onBreak(startedAt: at(20), until: at(25)))
    #expect(state.widgetPhase(at: at(30)) == .running(startedAt: at(25), endsAt: at(40)))
    #expect(state.widgetPhase(at: at(41)) == .overtime(since: at(40)))
    #expect(state.widgetChanges(after: at(22)) == [at(25), at(40)])
  }

  @Test func theWidgetAsksAfterABreakBeforeASkippedTask() {
    var s = session([30, 15], breakMinutes: 5)
    s.skip(now: at(5))
    s.complete(now: at(10))
    let state = s.activityState(project: projects)
    #expect(state.widgetPhase(at: at(16)) == .deciding)
    #expect(state.widgetChanges(after: at(11)) == [at(15)])
  }
}
