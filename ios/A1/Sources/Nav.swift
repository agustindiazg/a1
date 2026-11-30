import A1Kit
import Foundation
import Observation

/// Navigation + presentation state shared by every screen, so any menu (list ⋯, task long-press,
/// search actions) can open the same sheets and confirmations the web app opens with `openDialog`.
@MainActor @Observable
final class Nav {
  enum AppTab: Hashable, CaseIterable { case lists, today, profile, search }

  enum ProfileRoute: Hashable { case saveAccount, editProfile, password, settings }

  enum Route: Hashable {
    case list(ListID)
    case upcoming
    case assigned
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

  var tab: AppTab = .lists
  var listsPath: [Route] = []
  var todayPath: [Route] = []
  var searchPath: [Route] = []
  var searchQuery = ""
  var profilePath: [ProfileRoute] = []
  var sheet: Sheet?
  var confirm: Confirm?
  var renamingList: ListID?
  var creatingList = false
  var toast: Toast?
  /// The list on screen, so "+" (new task) starts there, like the web's capture sheet.
  var currentListId: ListID?

  func open(_ list: ListID) {
    tab = .lists
    listsPath = [.list(list)]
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
    case .today: tab = .today
    case .upcoming: tab = .lists; listsPath = [.upcoming]
    case .assigned: tab = .lists; listsPath = [.assigned]
    case .last:
      let id = UserDefaults.standard.integer(forKey: Self.lastListKey)
      if lists[id] != nil { open(id) }
    }
  }
}
