import Testing

@testable import A1Kit

@Suite struct ProjectMuralTests {
  @Test func offersTheViewsOfWhatItHolds() {
    #expect(ProjectViewName.offered([]).isEmpty)
    #expect(ProjectViewName.offered([.tasks]).isEmpty)
    #expect(ProjectViewName.offered([.links, .tasks]) == [.all, .tasks, .links])
  }

  @Test func opensWhereItWasLeft() {
    #expect(ProjectViewName.shown(nil, kinds: [.tasks, .notes]) == .all)
    #expect(ProjectViewName.shown(.tasks, kinds: [.tasks, .notes]) == .tasks)
    #expect(ProjectViewName.shown(.images, kinds: [.tasks, .notes]) == .all) // its last image is gone
    #expect(ProjectViewName.shown(nil, kinds: [.tasks]) == .tasks)
    #expect(ProjectViewName.shown(.all, kinds: [.tasks]) == .tasks)
    #expect(ProjectViewName.shown(nil, kinds: [.notes]) == .all)
    #expect(ProjectViewName.shown(nil, kinds: []) == .all)
  }

  @Test func nextTasksGoByDateThenOrder() {
    func task(_ title: String, _ position: Double, due: String? = nil, time: String? = nil) -> TaskItem {
      TaskItem(id: Int(position), projectId: 1, title: title, done: false, position: position, dueDate: due, dueTime: time, createdAt: 0, updatedAt: 0)
    }
    let tasks = [
      task("top", 9), task("later", 1, due: "2027-02-01"), task("second", 8),
      task("all day", 3, due: "2027-01-02"), task("morning", 2, due: "2027-01-02", time: "09:00"),
    ]
    #expect(ProjectMural.nextTasks(tasks, limit: 4).map(\.title) == ["morning", "all day", "later", "top"])
  }

  /// The same values as test/web-project-mural.test.ts: a note or a link looks the same on the web.
  @Test func colorsMatchTheWeb() {
    #expect([1, 2, 7, 12, -3].map { ProjectMural.noteColor($0).rawValue } == ["orange", "yellow", "red", "purple", "green"])
    #expect(ProjectMural.site(of: "https://www.Example.com/a?b") == "example.com")
    #expect(ProjectMural.site(of: "https://docs.example.com") == "docs.example.com")
    let sites = ["example.com", "maps.google.com", "ikea.com", "pinterest.com"]
    #expect(sites.map { ProjectMural.siteColor($0).rawValue } == ["purple", "blue", "green", "purple"])
  }

  @Test func eachCardGoesToTheColumnThatEndsHighest() {
    #expect(ProjectMural.columns(heights: [50, 80, 30], starts: [0, 0], gap: 10) == [[0, 2], [1]])
    #expect(ProjectMural.columns(heights: [50, 50], starts: [100, 100, 0], gap: 10) == [[], [], [0, 1]])
    #expect(ProjectMural.columns(heights: [], starts: [0, 0], gap: 10) == [[], []])
  }
}
