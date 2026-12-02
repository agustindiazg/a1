import A1Kit
import Foundation
import Observation

/// Navigation + presentation state shared by every screen, so any menu (project ⋯, task long-press,
/// search actions) can open the same sheets and confirmations the web app opens with `openDialog`.
@MainActor @Observable
final class Nav {
  enum AppTab: Hashable, CaseIterable { case projects, today, notes, search, profile }

  enum DetailFocusField: Hashable { case title }

  enum ProfileRoute: Hashable { case saveAccount, editProfile, password, settings, devices, aiAssistants, apiTokens, shortcuts }

  enum Route: Hashable {
    case project(ProjectID)
    case today
    case upcoming
    case all
    case assigned
    case note(NoteID)
  }

  /// A top-level place. On iPad (regular width) it's the sidebar selection; on iPhone it maps to a
  /// tab plus a path, so menus and search can say "go here" without knowing the layout.
  enum Place: Hashable {
    case today, upcoming, all, assigned, notes, search, profile
    case project(ProjectID)

    init(_ route: Route) {
      switch route {
      case let .project(id): self = .project(id)
      case .today: self = .today
      case .upcoming: self = .upcoming
      case .all: self = .all
      case .assigned: self = .assigned
      case .note: self = .notes
      }
    }
  }

  enum Sheet: Identifiable {
    case capture
    case share(ProjectID)
    case projectSettings(ProjectID)
    case transferLeave(ProjectID)
    case editTask(TaskID)
    case dueDate(TaskID)

    var id: String {
      switch self {
      case .capture: "capture"
      case let .share(id): "share-\(id)"
      case let .projectSettings(id): "settings-\(id)"
      case let .transferLeave(id): "transfer-\(id)"
      case let .editTask(id): "edit-\(id)"
      case let .dueDate(id): "due-\(id)"
      }
    }
  }

  enum Confirm: Identifiable {
    case deleteProject(ProjectID)
    case leaveProject(ProjectID)
    case clearCompleted(ProjectID)
    case guestSignOut

    var id: String {
      switch self {
      case let .deleteProject(id): "delete-\(id)"
      case let .leaveProject(id): "leave-\(id)"
      case let .clearCompleted(id): "clear-\(id)"
      case .guestSignOut: "guest-sign-out"
      }
    }
  }

  struct Toast: Identifiable {
    let id = UUID()
    let message: String
    var actionTitle: String?
    var action: (@MainActor () -> Void)?
  }

  /// Sidebar layout (iPad at regular width, always on macOS) instead of the tab bar. Set by AppShell.
  #if os(macOS)
  private(set) var split = true
  #else
  private(set) var split = false
  #endif
  var selection: Place? = .today
  /// The detail column's stack in the sidebar layout (Profile keeps its own `profilePath`).
  var detailPath: [Route] = []
  /// Task currently expanded in the Task Detail Inspector (trailing split column on macOS/iPad, sheet on iPhone).
  var selectedTaskId: TaskID?
  /// Optional one-shot focus request when opening task details (e.g. "Editar" focuses the title).
  var detailFocusField: DetailFocusField?
  var detailFocusToken = 0

  var tab: AppTab = .projects
  var projectsPath: [Route] = []
  var todayPath: [Route] = []
  var notesPath: [Route] = []
  var searchPath: [Route] = []
  var searchQuery = ""
  var profilePath: [ProfileRoute] = []
  var sheet: Sheet?
  /// Optional prefill when opening `.capture` from Siri, Shortcuts, Quick Actions, or `a1://new`.
  var capturePrefill: QuickCaptureDraft?
  var confirm: Confirm?
  var renamingProject: ProjectID?
  var creatingProject = false
  /// The full-screen welcome, shown in place of the app right after a new guest account is created.
  var guestOnboarding = false
  var toast: Toast?
  /// The project on screen, so "+" (new task) starts there, like the web's capture sheet.
  var currentProjectId: ProjectID?

  func openCapture(_ prefill: QuickCaptureDraft? = nil) {
    capturePrefill = prefill
    sheet = .capture
  }

  func open(_ project: ProjectID) { go(.project(project)) }

  /// Shows a top-level place in whichever layout is on screen.
  func go(_ place: Place) {
    if place != selection {
      selectedTaskId = nil
      detailFocusField = nil
    }
    if split {
      selection = place
      detailPath = []
      return
    }
    switch place {
    case .today: tab = .today; todayPath = []
    case .upcoming: tab = .projects; projectsPath = [.upcoming]
    case .all: tab = .projects; projectsPath = [.all]
    case .assigned: tab = .projects; projectsPath = [.assigned]
    case let .project(id): tab = .projects; projectsPath = [.project(id)]
    case .notes: tab = .notes; notesPath = []
    case .search: tab = .search
    case .profile: tab = .profile
    }
  }

  /// Opens a note on top of whatever is on screen (from a project, a task, search), or in Notas.
  func openNote(_ id: NoteID) {
    if split {
      if selection == .profile || selection == nil { selection = .notes }
      detailPath.append(.note(id))
      return
    }
    switch tab {
    case .projects: projectsPath.append(.note(id))
    case .today: todayPath.append(.note(id))
    case .notes: notesPath.append(.note(id))
    case .search: searchPath.append(.note(id))
    case .profile: tab = .notes; notesPath = [.note(id)]
    }
  }

  /// A task's context: opens its note, making one (with the task inside) if it has none.
  func openTaskNote(_ id: TaskID, store: AppStore) {
    Task {
      guard let noteId = await store.noteForTask(id) else { return }
      selectTask(nil)
      openNote(noteId)
    }
  }

  /// The note is gone (deleted, lost access): don't leave it open.
  func close(note id: NoteID) {
    projectsPath.removeAll { $0 == .note(id) }
    todayPath.removeAll { $0 == .note(id) }
    notesPath.removeAll { $0 == .note(id) }
    searchPath.removeAll { $0 == .note(id) }
    detailPath.removeAll { $0 == .note(id) }
  }

  /// Selects a task to expand in the Task Detail Inspector, optionally focusing a field.
  func selectTask(_ id: TaskID?, focus: DetailFocusField? = nil) {
    selectedTaskId = id
    if id != nil, let focus {
      detailFocusField = focus
      detailFocusToken += 1
    } else {
      detailFocusField = nil
    }
  }

  /// Jumps from Search to a task's project and opens its details when in split layout.
  func openTaskFromSearch(_ task: TaskItem) {
    if split {
      selection = .project(task.projectId)
      detailPath = []
      selectTask(task.id)
    } else {
      searchPath.append(.project(task.projectId))
      selectTask(task.id)
    }
  }

  func showProfile(_ route: ProfileRoute? = nil) {
    go(.profile)
    profilePath = route.map { [$0] } ?? []
  }

  /// A search result: pushed over the results on iPhone, selected in the sidebar on iPad.
  func openFromSearch(_ route: Route) {
    if split { go(Place(route)) } else { searchPath.append(route) }
  }

  /// "Hoy" is on screen (new tasks then default to today).
  var onToday: Bool {
    if split { return selection == .today && detailPath.isEmpty }
    return (tab == .today && todayPath.isEmpty)
      || (tab == .projects && projectsPath.last == .today)
      || (tab == .search && searchPath.last == .today)
  }

  /// The project is going away (deleted, left): don't leave its screen open.
  func close(_ project: ProjectID) {
    projectsPath.removeAll { $0 == .project(project) }
    todayPath.removeAll { $0 == .project(project) }
    searchPath.removeAll { $0 == .project(project) }
    detailPath.removeAll { $0 == .project(project) }
    if selection == .project(project) { selection = .today }
  }

  /// Switches layouts (rotation, Stage Manager, Split View) keeping the same place on screen.
  func setSplit(_ value: Bool) {
    guard value != split else { return }
    let place: Place?
    if split {
      place = selection
    } else {
      switch tab {
      case .projects: place = projectsPath.last.map(Place.init)
      case .today: place = .today
      case .notes: place = .notes
      case .profile: place = .profile
      case .search: place = .search
      }
    }
    split = value
    if value {
      go(place ?? .today)
    } else if let place {
      go(place)
    } else {
      tab = .projects; projectsPath = []
    }
  }

  func reset() {
    projectsPath = []; todayPath = []; notesPath = []; searchPath = []; profilePath = []; detailPath = []
    tab = .projects; selection = .today
    selectedTaskId = nil; detailFocusField = nil
    sheet = nil
    capturePrefill = nil
    guestOnboarding = false
  }

  func show(_ message: String, actionTitle: String? = nil, action: (@MainActor () -> Void)? = nil) {
    let toast = Toast(message: message, actionTitle: actionTitle, action: action)
    self.toast = toast
    Task { @MainActor in
      try? await Task.sleep(for: .seconds(4))
      if self.toast?.id == toast.id { self.toast = nil }
    }
  }

  // MARK: start view

  private static let lastProjectKey = "a1.lastProject"

  func rememberLastProject(_ id: ProjectID) { UserDefaults.standard.set(id, forKey: Self.lastProjectKey) }

  /// Settings › Preferences › "Abrir al iniciar" (shared with the web through `Me.startView`).
  func applyStartView(_ start: StartView, projects: [ProjectID: TaskProject]) {
    switch start {
    case .today: go(.today)
    case .upcoming: go(.upcoming)
    case .assigned: go(.assigned)
    case .last:
      let id = UserDefaults.standard.integer(forKey: Self.lastProjectKey)
      if projects[id] != nil { open(id) }
    }
  }
}
