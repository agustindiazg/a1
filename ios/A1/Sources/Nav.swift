import A1Kit
import Foundation
import Observation

/// Navigation + presentation state shared by every screen, so any menu (list ⋯, task long-press,
/// search actions) can open the same sheets and confirmations the web app opens with `openDialog`.
@MainActor @Observable
final class Nav {
  enum AppTab: Hashable, CaseIterable { case lists, today, profile, search }

  enum DetailFocusField: Hashable { case title, notes }

  enum ProfileRoute: Hashable { case saveAccount, editProfile, password, settings, devices, aiAssistants, apiTokens, shortcuts }

  enum Route: Hashable {
    case list(ListID)
    case today
    case upcoming
    case all
    case assigned
  }

  /// A top-level place. On iPad (regular width) it's the sidebar selection; on iPhone it maps to a
  /// tab plus a path, so menus and search can say "go here" without knowing the layout.
  enum Place: Hashable {
    case today, upcoming, all, assigned, search, profile
    case list(ListID)

    init(_ route: Route) {
      switch route {
      case let .list(id): self = .list(id)
      case .today: self = .today
      case .upcoming: self = .upcoming
      case .all: self = .all
      case .assigned: self = .assigned
      }
    }
  }

  enum Sheet: Identifiable {
    case capture
    case share(ListID)
    case listSettings(ListID)
    case transferLeave(ListID)
    case editTask(TaskID)
    case dueDate(TaskID)

    var id: String {
      switch self {
      case .capture: "capture"
      case let .share(id): "share-\(id)"
      case let .listSettings(id): "settings-\(id)"
      case let .transferLeave(id): "transfer-\(id)"
      case let .editTask(id): "edit-\(id)"
      case let .dueDate(id): "due-\(id)"
      }
    }
  }

  enum Confirm: Identifiable {
    case deleteList(ListID)
    case leaveList(ListID)
    case clearCompleted(ListID)
    case guestSignOut

    var id: String {
      switch self {
      case let .deleteList(id): "delete-\(id)"
      case let .leaveList(id): "leave-\(id)"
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
  /// Optional one-shot focus request when opening task details (e.g. "Agregar nota" focuses the notes field).
  var detailFocusField: DetailFocusField?
  var detailFocusToken = 0

  var tab: AppTab = .lists
  var listsPath: [Route] = []
  var todayPath: [Route] = []
  var searchPath: [Route] = []
  var searchQuery = ""
  var profilePath: [ProfileRoute] = []
  var sheet: Sheet?
  /// Optional prefill when opening `.capture` from Siri, Shortcuts, Quick Actions, or `a1://new`.
  var capturePrefill: QuickCaptureDraft?
  var confirm: Confirm?
  var renamingList: ListID?
  var creatingList = false
  /// The full-screen welcome, shown in place of the app right after a new guest account is created.
  var guestOnboarding = false
  var toast: Toast?
  /// The list on screen, so "+" (new task) starts there, like the web's capture sheet.
  var currentListId: ListID?

  func openCapture(_ prefill: QuickCaptureDraft? = nil) {
    capturePrefill = prefill
    sheet = .capture
  }

  func open(_ list: ListID) { go(.list(list)) }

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
    case .upcoming: tab = .lists; listsPath = [.upcoming]
    case .all: tab = .lists; listsPath = [.all]
    case .assigned: tab = .lists; listsPath = [.assigned]
    case let .list(id): tab = .lists; listsPath = [.list(id)]
    case .search: tab = .search
    case .profile: tab = .profile
    }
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

  /// Jumps from Search to a task's list and opens its details when in split layout.
  func openTaskFromSearch(_ task: TaskItem) {
    if split {
      selection = .list(task.listId)
      detailPath = []
      selectTask(task.id)
    } else {
      searchPath.append(.list(task.listId))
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
      || (tab == .lists && listsPath.last == .today)
      || (tab == .search && searchPath.last == .today)
  }

  /// The list is going away (deleted, left): don't leave its screen open.
  func close(_ list: ListID) {
    listsPath.removeAll { $0 == .list(list) }
    todayPath.removeAll { $0 == .list(list) }
    searchPath.removeAll { $0 == .list(list) }
    detailPath.removeAll { $0 == .list(list) }
    if selection == .list(list) { selection = .today }
  }

  /// Switches layouts (rotation, Stage Manager, Split View) keeping the same place on screen.
  func setSplit(_ value: Bool) {
    guard value != split else { return }
    let place: Place?
    if split {
      place = selection
    } else {
      switch tab {
      case .lists: place = listsPath.last.map(Place.init)
      case .today: place = .today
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
      tab = .lists; listsPath = []
    }
  }

  func reset() {
    listsPath = []; todayPath = []; searchPath = []; profilePath = []; detailPath = []
    tab = .lists; selection = .today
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

  private static let lastListKey = "a1.lastList"

  func rememberLastList(_ id: ListID) { UserDefaults.standard.set(id, forKey: Self.lastListKey) }

  /// Settings › Preferences › "Abrir al iniciar" (shared with the web through `Me.startView`).
  func applyStartView(_ start: StartView, lists: [ListID: TaskList]) {
    switch start {
    case .today: go(.today)
    case .upcoming: go(.upcoming)
    case .assigned: go(.assigned)
    case .last:
      let id = UserDefaults.standard.integer(forKey: Self.lastListKey)
      if lists[id] != nil { open(id) }
    }
  }
}
