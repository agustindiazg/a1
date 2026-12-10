import Foundation
import Testing
@testable import A1Kit

@Suite struct WidgetListsTests {
  // Wednesday 2026-12-09, noon local time.
  private let now = Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 9, hour: 12))!
  private var ms: Double { now.timeIntervalSince1970 * 1000 }

  private func task(
    _ id: TaskID, _ title: String, project: ProjectID = 1, due: String? = nil, time: String? = nil, done: Bool = false,
    position: Double = 0, assigned: UserID? = nil, updatedAt: Double? = nil
  ) -> TaskItem {
    TaskItem(
      id: id, projectId: project, title: title, done: done, position: position, dueDate: due, dueTime: time,
      assignedTo: assigned, createdAt: 0, updatedAt: updatedAt ?? ms
    )
  }

  private func snapshot(_ tasks: [TaskItem], archived: Set<ProjectID> = [], views: [CustomView] = []) -> Snapshot {
    let me = Me(id: 7, username: "ana", guest: false, defaultCompleted: .inline, startView: .last)
    let project = { (id: ProjectID, name: String) in
      TaskProject(id: id, name: name, icon: nil, color: .orange, invitePolicy: .owner, ownerId: 7, position: Double(id), members: [])
    }
    return Snapshot(
      user: me, projects: [project(1, "Estudio"), project(2, "Casa")], tasks: tasks, notes: nil,
      prefs: Dictionary(uniqueKeysWithValues: archived.map { ($0, ProjectPrefs(archived: true)) }),
      users: [:], lastSeen: [:], onlineUserIds: [], views: views
    )
  }

  @Test func todayHasOverdueThenTodayAndWhatYouDidToday() throws {
    let s = snapshot([
      task(1, "Pagar expensas", project: 2, due: "2026-12-09"),
      task(2, "Llamar al contador", due: "2026-12-08"),
      task(3, "Reunión", due: "2026-12-09", time: "09:30"),
      task(4, "Regalo", due: "2026-12-09", done: true),
      task(5, "Hecha ayer", due: "2026-12-08", done: true, updatedAt: ms - 86_400_000),
      task(6, "Mañana", due: "2026-12-10"),
      task(7, "De otro", due: "2026-12-09", assigned: 9),
      task(8, "Archivada", project: 3, due: "2026-12-09"),
    ])
    let list = try #require(WidgetList.build(.today, from: s, now: now))
    #expect(list.title == "Hoy" && list.addDueToday && list.addProjectId == nil)
    #expect(list.pending == 3 && list.overdue == 1)
    #expect(list.rows.map(\.id) == [2, 3, 1, 4])
    #expect(list.rows.map(\.detail) == ["Ayer", "9:30", "Casa", "Estudio"])
    #expect(list.rows.map(\.done) == [false, false, false, true])
    #expect(list.rows.first?.overdue == true)
  }

  @Test func aProjectKeepsItsOrderAndShowsDates() throws {
    let s = snapshot([
      task(1, "Primera", due: "2026-12-04", position: 1),
      task(2, "Arriba", due: "2026-12-11", position: 3),
      task(3, "Sin fecha", position: 2),
      task(4, "Otra", project: 2, position: 5),
    ])
    let list = try #require(WidgetList.build(.project(1), from: s, now: now))
    #expect(list.title == "Estudio" && list.color == .orange && list.addProjectId == 1)
    #expect(list.rows.map(\.id) == [2, 3, 1])
    #expect(list.rows.map(\.detail) == ["Vie", nil, "Vie"])
    #expect(list.overdue == 1)
    #expect(WidgetList.build(.project(99), from: s, now: now) == nil)
  }

  @Test func viewsAndAssigned() throws {
    let view = CustomView(id: 5, name: "Todo", icon: "🏠", projectIds: [2, 1], position: 0, createdAt: 0)
    let s = snapshot([
      task(1, "Estudio", position: 1),
      task(2, "Casa", project: 2, due: "2026-12-25"),
      task(3, "Mía", project: 2, assigned: 7),
    ], views: [view])
    let inView = try #require(WidgetList.build(.view(5), from: s, now: now))
    #expect(inView.title == "Todo" && inView.icon == "🏠" && inView.addProjectId == 2)
    #expect(inView.rows.map(\.id) == [2, 3, 1])
    #expect(inView.rows.map(\.detail) == ["25 dic", "Casa", "Estudio"])
    let assigned = try #require(WidgetList.build(.assigned, from: s, now: now))
    #expect(assigned.rows.map(\.id) == [3])
    #expect(WidgetList.build(.view(6), from: s, now: now) == nil)
  }

  @Test func dayLabels() {
    #expect(WidgetList.dayLabel("2026-12-09", now: now) == "Hoy")
    #expect(WidgetList.dayLabel("2026-12-10", now: now) == "Mañana")
    #expect(WidgetList.dayLabel("2026-12-08", now: now) == "Ayer")
    #expect(WidgetList.dayLabel("2026-12-07", now: now) == "Lun")
    #expect(WidgetList.dayLabel("2026-11-30", now: now) == "30 nov")
  }
}
