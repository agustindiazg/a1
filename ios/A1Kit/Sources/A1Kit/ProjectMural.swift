import Foundation

/// What a project's page can show: everything in it (the mural), or one kind of thing (web: project-mural.ts).
public enum ProjectViewName: String, CaseIterable, Sendable {
  case all, tasks, images, notes, links

  /// The views a project offers: none to choose from until it holds two kinds of things.
  public static func offered(_ kinds: Set<ProjectViewName>) -> [ProjectViewName] {
    kinds.count < 2 ? [] : allCases.filter { $0 == .all || kinds.contains($0) }
  }

  /// The view to show: the one wanted while the project has something for it, else all of it, or the list if it's
  /// only tasks.
  public static func shown(_ wanted: ProjectViewName?, kinds: Set<ProjectViewName>) -> ProjectViewName {
    if kinds == [.tasks] { return .tasks }
    guard let wanted, kinds.contains(wanted) else { return .all }
    return wanted
  }
}

/// How the mural picks and arranges its cards. The colors use the web's formulas, so a note or a link looks the same
/// everywhere.
public enum ProjectMural {
  /// What to do next: by date (then priority), and then in the list's own order.
  public static func nextTasks(_ tasks: [TaskItem], limit: Int) -> [TaskItem] {
    let due = { (task: TaskItem) in task.dueDate.map { "\($0) \(task.dueTime ?? "99:99")" } ?? "9999-99-99 99:99" }
    return Array(tasks.sorted { a, b in
      if due(a) != due(b) { return due(a) < due(b) }
      if a.priority != b.priority { return a.priority.rawValue > b.priority.rawValue }
      return (a.position, a.createdAt) > (b.position, b.createdAt)
    }.prefix(limit))
  }

  private static let papers = ProjectColor.allCases.filter { $0 != .gray }

  /// A note's paper: always the same one for a note, and different for the ones created next to it.
  public static func noteColor(_ id: NoteID) -> ProjectColor { papers[abs(id) % papers.count] }

  /// The site a link goes to, as people say it.
  public static func site(of url: String) -> String {
    let host = URL(string: url)?.host()?.lowercased() ?? url
    return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
  }

  /// A site's tile: the same color for all its links.
  public static func siteColor(_ site: String) -> ProjectColor {
    let color = Tags.defaultColor(key: site)
    return color == .gray ? .blue : color
  }

  public static func columnCount(width: Double) -> Int { width < 520 ? 2 : width < 820 ? 3 : 4 }

  /// Deals cards out by index, each to the column that ends highest. `starts` is the height each column already has.
  public static func columns(heights: [Double], starts: [Double], gap: Double) -> [[Int]] {
    var ends = starts
    var columns = starts.map { _ in [Int]() }
    for (i, height) in heights.enumerated() {
      guard let column = ends.indices.min(by: { ends[$0] < ends[$1] }) else { break }
      columns[column].append(i)
      ends[column] += height + gap
    }
    return columns
  }
}
