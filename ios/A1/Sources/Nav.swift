import A1Kit
import Foundation
import Observation

/// Navigation + presentation state shared by every screen, so any menu (project ⋯, task long-press,
/// search actions) can open the same sheets and confirmations the web app opens with `openDialog`.
@MainActor @Observable
final class Nav {
  /// The iPhone bottom dock tabs. iOS fits five items (four tabs plus "+"), so Inicio and Perfil are fixed
  /// and the person picks the two in between (`DockLayout`: Hoy, Notas, Links, Imágenes, a project or a view; Notas ·
  /// Links by default). Search is pushed from Inicio's top bar.
  enum AppTab: Hashable {
    case home, today, notes, links, images, profile
    /// A project of the person's own, pinned to the dock.
    case project(ProjectID)
    /// A custom view, pinned to the dock.
    case view(ViewID)

    /// Fixed name for built-in tabs; a project tab is named after its project by the view.
    var title: String {
      switch self {
      case .home: "Inicio"
      case .today: "Hoy"
      case .notes: "Notas"
      case .links: "Links"
      case .images: "Imágenes"
      case .profile: "Perfil"
      case .project: "Proyecto"
      case .view: "Vista"
      }
    }

    var symbol: String {
      switch self {
      case .home: "house"
      case .today: "calendar"
      case .notes: "note.text"
      case .links: "link"
      case .images: "photo"
      case .profile: "person.crop.circle"
      case .project: "list.bullet"
      case .view: "square.stack"
      }
    }

    var selectedSymbol: String {
      switch self {
      case .home: "house.fill"
      case .profile: "person.crop.circle.fill"
      default: symbol
      }
    }

    /// Saved form ("today", "project:12"), also the accessibility id suffix.
    var key: String {
      switch self {
      case .home: "home"
      case .today: "today"
      case .notes: "notes"
      case .links: "links"
      case .images: "images"
      case .profile: "profile"
      case let .project(id): "project:\(id)"
      case let .view(id): "view:\(id)"
      }
    }

    init?(key: String) {
      switch key {
      case "home": self = .home
      case "today": self = .today
      case "notes": self = .notes
      case "links": self = .links
      case "images": self = .images
      case "profile": self = .profile
      default:
        if key.hasPrefix("view:"), let id = Int(key.dropFirst("view:".count)) { self = .view(id); return }
        guard key.hasPrefix("project:"), let id = Int(key.dropFirst("project:".count)) else { return nil }
        self = .project(id)
      }
    }
  }

  enum DetailFocusField: Hashable { case title }

  enum ProfileRoute: Hashable { case saveAccount, editProfile, password, settings, devices, aiAssistants, apiTokens, shortcuts, calendar }

  enum Route: Hashable {
    case project(ProjectID)
    case customView(ViewID)
    case today
    case upcoming
    case all
    case assigned
    case note(NoteID)
    case search
    /// Notas, Links or Imágenes pushed on Inicio, when they aren't in the dock.
    case notesList
    case links
    case images
  }

  /// A top-level place. On iPad (regular width) it's the sidebar selection; on iPhone it maps to a
  /// tab plus a path, so menus and search can say "go here" without knowing the layout.
  enum Place: Hashable {
    case today, upcoming, all, assigned, notes, links, images, search, profile
    case project(ProjectID)
    case customView(ViewID)

    init(_ route: Route) {
      switch route {
      case let .project(id): self = .project(id)
      case let .customView(id): self = .customView(id)
      case .today: self = .today
      case .upcoming: self = .upcoming
      case .all: self = .all
      case .assigned: self = .assigned
      case .note, .notesList: self = .notes
      case .links: self = .links
      case .images: self = .images
      case .search: self = .search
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
    case customizeHome
    /// "Nuevo link", starting in this project (nil: private).
    case newLink(ProjectID?)
    case link(LinkID)
    /// "Nueva imagen", starting in this project (nil: private).
    case newImage(ProjectID?)
    /// "Nueva vista", or editing one.
    case newView
    case editView(ViewID)
    /// "Abrir con agente…" on a project or a view.
    case agent(AgentTarget)
    /// "Empezar sesión…" (picking from this list), or the session already running.
    case session(SessionSource?)

    var id: String {
      switch self {
      case .capture: "capture"
      case let .share(id): "share-\(id)"
      case let .projectSettings(id): "settings-\(id)"
      case let .transferLeave(id): "transfer-\(id)"
      case let .editTask(id): "edit-\(id)"
      case let .dueDate(id): "due-\(id)"
      case .customizeHome: "customize-home"
      case let .newLink(id): "new-link-\(id.map(String.init) ?? "private")"
      case let .link(id): "link-\(id)"
      case let .newImage(id): "new-image-\(id.map(String.init) ?? "private")"
      case .newView: "new-view"
      case let .editView(id): "edit-view-\(id)"
      case let .agent(.project(id)): "agent-project-\(id)"
      case let .agent(.view(id)): "agent-view-\(id)"
      case .session: "session"
      }
    }
  }

  enum Confirm: Identifiable {
    case deleteProject(ProjectID)
    case deleteView(ViewID)
    case leaveProject(ProjectID)
    case clearCompleted(ProjectID)
    case guestSignOut

    var id: String {
      switch self {
      case let .deleteProject(id): "delete-\(id)"
      case let .deleteView(id): "delete-view-\(id)"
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

  var tab: AppTab = .home
  /// The dock's middle tabs (between Inicio and Perfil), as chosen in "Personalizar Inicio".
  private(set) var dockMiddle: [AppTab] = DockLayout.load()
  /// Every tab in the dock, in order.
  var dockTabs: [AppTab] { [.home] + dockMiddle + [.profile] }

  func setDock(_ middle: [AppTab]) {
    dockMiddle = DockLayout.normalized(middle)
    DockLayout.save(dockMiddle)
    if !dockTabs.contains(tab) { tab = .home }
  }
  var homePath: [Route] = []
  var todayPath: [Route] = []
  var notesPath: [Route] = []
  var linksPath: [Route] = []
  var imagesPath: [Route] = []
  /// Each pinned project tab's stack.
  var projectTabPaths: [ProjectID: [Route]] = [:]
  /// Each pinned view tab's stack.
  var viewTabPaths: [ViewID: [Route]] = [:]
  var searchQuery = ""
  var profilePath: [ProfileRoute] = []
  var sheet: Sheet?
  /// The pictures open full screen.
  var viewer: ImageGallery?
  /// The project whose images (nil: your private ones) take the whole app, on their Canvas or as a grid.
  var canvas: CanvasPlace?
  struct CanvasPlace: Identifiable { let id: ProjectID? }

  func closeCanvas() {
    guard canvas != nil else { return }
    (canvas, viewer) = (nil, nil)
  }

  /// A picture pasted in "+", for the "Nueva imagen" it opens.
  var pastedImage: PreparedImage?
  /// Optional prefill when opening `.capture` from Siri, Shortcuts, Quick Actions, or `a1://new`.
  var capturePrefill: QuickCaptureDraft?
  var confirm: Confirm?
  var renamingProject: ProjectID?
  var creatingProject = false
  /// The full-screen welcome, shown in place of the app right after a new guest account is created.
  var guestOnboarding = false
  /// Administración replaces the app (its own tabs) until "Volver a A1". Only shown to super admins.
  var admin = false
  var toast: Toast?
  /// The project on screen, so "+" (new task) starts there, like the web's capture sheet.
  var currentProjectId: ProjectID?
  /// The project whose list of tasks is up for now, whatever view it was left in (a task found from Search).
  var showingTasksIn: ProjectID?
  /// Shared by each project's list, calendar and creation sheets. Keep the tag's original spelling.
  var projectTagFilters: [ProjectID: String] = [:]
  /// iOS: the project whose task list is picking tasks ("Seleccionar"), and the ones picked.
  var selectingTasksIn: ProjectID?
  var selectedTasks: Set<TaskID> = []

  func startSelectingTasks(in projectId: ProjectID, with taskId: TaskID? = nil) {
    selectingTasksIn = projectId
    selectedTasks = taskId.map { [$0] } ?? []
  }

  func stopSelectingTasks() {
    selectingTasksIn = nil
    selectedTasks = []
  }

  func toggleSelected(_ taskId: TaskID) {
    if selectedTasks.contains(taskId) { selectedTasks.remove(taskId) } else { selectedTasks.insert(taskId) }
  }

  func creationTags(in projectId: ProjectID?) -> [String] {
    guard let projectId, let tag = projectTagFilters[projectId] else { return [] }
    return [tag]
  }

  /// Changing the destination drops the filter default, keeping tags added by hand.
  func removeInheritedTag(from projectId: ProjectID?, tags: inout [String]) {
    guard let projectId, let tag = projectTagFilters[projectId] else { return }
    tags.removeAll { Tags.key($0) == Tags.key(tag) }
  }

  func openCapture(_ prefill: QuickCaptureDraft? = nil) {
    capturePrefill = prefill
    guard !split, selectedTaskId != nil else { sheet = .capture; return }
    // A task's sheet is open (iPhone; say, from a widget): it has to close before another sheet can show.
    selectTask(nil)
    Task { @MainActor in
      try? await Task.sleep(for: .milliseconds(500))
      sheet = .capture
    }
  }

  func open(_ project: ProjectID) { go(.project(project)) }

  /// Shows a top-level place in whichever layout is on screen.
  func go(_ place: Place) {
    closeCanvas()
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
    case .today where !dockTabs.contains(.today): tab = .home; homePath = [.today]
    case .notes where !dockTabs.contains(.notes): tab = .home; homePath = [.notesList]
    case .links where !dockTabs.contains(.links): tab = .home; homePath = [.links]
    case .images where !dockTabs.contains(.images): tab = .home; homePath = [.images]
    case .today: tab = .today; todayPath = []
    case .upcoming: tab = .home; homePath = [.upcoming]
    case .all: tab = .home; homePath = [.all]
    case .assigned: tab = .home; homePath = [.assigned]
    case let .project(id) where dockTabs.contains(.project(id)): tab = .project(id); projectTabPaths[id] = []
    case let .project(id): tab = .home; homePath = [.project(id)]
    case let .customView(id) where dockTabs.contains(.view(id)): tab = .view(id); viewTabPaths[id] = []
    case let .customView(id): tab = .home; homePath = [.customView(id)]
    case .notes: tab = .notes; notesPath = []
    case .links: tab = .links; linksPath = []
    case .images: tab = .images; imagesPath = []
    case .search: openSearch()
    case .profile: tab = .profile
    }
  }

  /// The stack of the tab on screen (iPhone). Profile has its own routes, so it pushes onto Inicio.
  private var currentPath: [Route] {
    get {
      switch tab {
      case .home: homePath
      case .today: todayPath
      case .notes: notesPath
      case .links: linksPath
      case .images: imagesPath
      case .profile: []
      case let .project(id): projectTabPaths[id] ?? []
      case let .view(id): viewTabPaths[id] ?? []
      }
    }
    set {
      switch tab {
      case .home: homePath = newValue
      case .today: todayPath = newValue
      case .notes: notesPath = newValue
      case .links: linksPath = newValue
      case .images: imagesPath = newValue
      case .profile: tab = .home; homePath = newValue
      case let .project(id): projectTabPaths[id] = newValue
      case let .view(id): viewTabPaths[id] = newValue
      }
    }
  }

  /// Search (the magnifying glass in the top bar): pushed over the screen you're on, so Back returns there.
  /// On iPad and Mac it's in the sidebar.
  func openSearch() {
    closeCanvas()
    if split { selection = .search; detailPath = []; return }
    if currentPath.last != .search { currentPath.append(.search) }
  }

  /// Opens a note on top of whatever is on screen (from a project, a task, search), or in Notas.
  func openNote(_ id: NoteID) {
    closeCanvas()
    if split {
      if selection == .profile || selection == nil { selection = .notes }
      detailPath.append(.note(id))
      return
    }
    if tab == .profile {
      if dockTabs.contains(.notes) { tab = .notes; notesPath = [.note(id)] } else { tab = .home; homePath = [.note(id)] }
    } else {
      currentPath.append(.note(id))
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
    homePath.removeAll { $0 == .note(id) }
    todayPath.removeAll { $0 == .note(id) }
    notesPath.removeAll { $0 == .note(id) }
    linksPath.removeAll { $0 == .note(id) }
    imagesPath.removeAll { $0 == .note(id) }
    detailPath.removeAll { $0 == .note(id) }
    for key in projectTabPaths.keys { projectTabPaths[key]?.removeAll { $0 == .note(id) } }
    for key in viewTabPaths.keys { viewTabPaths[key]?.removeAll { $0 == .note(id) } }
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
    showingTasksIn = task.projectId
    if split {
      selection = .project(task.projectId)
      detailPath = []
      selectTask(task.id)
    } else {
      currentPath.append(.project(task.projectId))
      selectTask(task.id)
    }
  }

  func showProfile(_ route: ProfileRoute? = nil) {
    go(.profile)
    profilePath = route.map { [$0] } ?? []
  }

  /// A search result: pushed over the results on iPhone, selected in the sidebar on iPad.
  func openFromSearch(_ route: Route) { push(route) }

  /// Opens a place on top of the screen you're on (iPhone), or selects it in the sidebar (iPad, Mac).
  func push(_ route: Route) {
    closeCanvas()
    if split { go(Place(route)) } else { currentPath.append(route) }
  }

  /// The project on screen, read from the navigation itself (not from views appearing), so "+" starts there.
  var projectOnScreen: ProjectID? {
    if split {
      if case let .project(id)? = detailPath.last { return id }
      if detailPath.isEmpty, case let .project(id)? = selection { return id }
      return nil
    }
    if case let .project(id)? = currentPath.last { return id }
    if currentPath.isEmpty, case let .project(id) = tab { return id }
    return nil
  }

  /// The custom view on screen, so "+" starts in its first project.
  var viewOnScreen: ViewID? {
    if split {
      if case let .customView(id)? = detailPath.last { return id }
      if detailPath.isEmpty, case let .customView(id)? = selection { return id }
      return nil
    }
    if case let .customView(id)? = currentPath.last { return id }
    if currentPath.isEmpty, case let .view(id) = tab { return id }
    return nil
  }

  /// Where "Empezar sesión…" picks from when started from the menu bar: the project, view or list on screen.
  var sessionSourceOnScreen: SessionSource? {
    if let id = projectOnScreen { return .project(id) }
    if let id = viewOnScreen { return .view(id) }
    guard split, detailPath.isEmpty else { return onToday ? .today : nil }
    switch selection {
    case .today: return .today
    case .upcoming: return .upcoming
    case .all: return .all
    case .assigned: return .assigned
    default: return nil
    }
  }

  /// "Hoy" is on screen (new tasks then default to today).
  var onToday: Bool {
    if split { return selection == .today && detailPath.isEmpty }
    return (tab == .today && todayPath.isEmpty) || currentPath.last == .today
  }

  /// "Notas" list is on screen on iPhone (so the dock's main action creates a note directly).
  var onNotesRoot: Bool {
    !split && tab == .notes && notesPath.isEmpty
  }

  /// "Links" list is on screen on iPhone (so the dock's main action saves a new link).
  var onLinksRoot: Bool {
    !split && tab == .links && linksPath.isEmpty
  }

  /// "Imágenes" is on screen on iPhone (so the dock's main action saves a new image).
  var onImagesRoot: Bool {
    !split && tab == .images && imagesPath.isEmpty
  }

  /// A note editor is on top of the active stack on iPhone (hides the bottom dock for full editing height).
  var isEditingNote: Bool {
    guard !split, case .note = currentPath.last else { return false }
    return true
  }

  /// Switches tabs on iPhone, or pops the current tab's stack back to root when tapped again.
  func selectTab(_ target: AppTab) {
    if tab == target {
      switch target {
      case .home: homePath = []
      case .today: todayPath = []
      case .notes: notesPath = []
      case .links: linksPath = []
      case .images: imagesPath = []
      case .profile: profilePath = []
      case let .project(id): projectTabPaths[id] = []
      case let .view(id): viewTabPaths[id] = []
      }
    } else {
      tab = target
    }
    syncCurrentProject()
  }

  /// Keeps `currentProjectId` aligned with the active tab's top route when switching tabs.
  func syncCurrentProject() {
    guard !split else { return }
    if case let .project(id) = currentPath.last {
      currentProjectId = id
    } else if case let .project(id) = tab, currentPath.isEmpty {
      currentProjectId = id
    } else {
      currentProjectId = nil
    }
  }

  /// The project is going away (deleted, left): don't leave its screen open.
  func close(_ project: ProjectID) {
    homePath.removeAll { $0 == .project(project) }
    todayPath.removeAll { $0 == .project(project) }
    notesPath.removeAll { $0 == .project(project) }
    linksPath.removeAll { $0 == .project(project) }
    imagesPath.removeAll { $0 == .project(project) }
    detailPath.removeAll { $0 == .project(project) }
    projectTabPaths[project] = nil
    if tab == .project(project) { tab = .home }
    if selection == .project(project) { selection = .today }
  }

  /// The view was deleted: don't leave its screen open, and take it out of the dock.
  func close(view: ViewID) {
    homePath.removeAll { $0 == .customView(view) }
    todayPath.removeAll { $0 == .customView(view) }
    notesPath.removeAll { $0 == .customView(view) }
    linksPath.removeAll { $0 == .customView(view) }
    imagesPath.removeAll { $0 == .customView(view) }
    detailPath.removeAll { $0 == .customView(view) }
    for key in projectTabPaths.keys { projectTabPaths[key]?.removeAll { $0 == .customView(view) } }
    viewTabPaths[view] = nil
    if dockMiddle.contains(.view(view)) { setDock(dockMiddle.filter { $0 != .view(view) }) }
    if selection == .customView(view) { selection = .today }
  }

  /// Switches layouts (rotation, Stage Manager, Split View) keeping the same place on screen.
  func setSplit(_ value: Bool) {
    guard value != split else { return }
    let place: Place?
    if split {
      place = selection
    } else {
      switch tab {
      case .home: place = homePath.last.map(Place.init)
      case .today: place = .today
      case .notes: place = .notes
      case .links: place = .links
      case .images: place = .images
      case .profile: place = .profile
      case let .project(id): place = projectTabPaths[id]?.last.map(Place.init) ?? .project(id)
      case let .view(id): place = viewTabPaths[id]?.last.map(Place.init) ?? .customView(id)
      }
    }
    split = value
    if value {
      go(place ?? .today)
    } else if let place {
      go(place)
    } else {
      tab = .home; homePath = []
    }
  }

  func reset() {
    homePath = []; todayPath = []; notesPath = []; linksPath = []; imagesPath = []; profilePath = []; detailPath = []; projectTabPaths = [:]; viewTabPaths = [:]
    tab = .home; selection = .today
    selectedTaskId = nil; detailFocusField = nil
    sheet = nil
    viewer = nil; canvas = nil
    capturePrefill = nil
    pastedImage = nil
    projectTagFilters = [:]
    guestOnboarding = false
    admin = false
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

/// Which tabs sit between Inicio and Perfil in the iPhone dock: Hoy, Notas, Links, Imágenes, projects or views. Saved on this device.
enum DockLayout {
  static let key = "a1.dock.middle"
  /// Inicio · Notas · Links · Perfil (Hoy is a tile in Inicio).
  static let defaults: [Nav.AppTab] = [.notes, .links]
  /// The built-in ones that can be picked, in dock order (projects go after them).
  static let builtIns: [Nav.AppTab] = [.today, .notes, .links, .images]
  /// Four tabs plus "+" is all iOS shows before folding the rest into "Más".
  static let maxMiddle = 2

  static func load() -> [Nav.AppTab] {
    guard let raw = UserDefaults.standard.string(forKey: key) else { return defaults }
    return normalized(raw.split(separator: ",").compactMap { Nav.AppTab(key: String($0)) })
  }

  static func save(_ middle: [Nav.AppTab]) {
    UserDefaults.standard.set(middle.map(\.key).joined(separator: ","), forKey: key)
  }

  /// Built-ins in dock order, then views and projects in the order they were picked; at most `maxMiddle`,
  /// no Inicio/Perfil.
  static func normalized(_ middle: [Nav.AppTab]) -> [Nav.AppTab] {
    var pinned: [Nav.AppTab] = []
    for tab in middle where !pinned.contains(tab) {
      switch tab {
      case .project, .view: pinned.append(tab)
      default: break
      }
    }
    return Array((builtIns.filter(middle.contains) + pinned).prefix(maxMiddle))
  }
}
