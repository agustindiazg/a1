import A1Kit
import AppIntents
import SwiftUI
import WidgetKit

/// Hoy, or any list you pick in Editar widget (Asignadas a mí, a project, one of your views): what's pending
/// and what's overdue. Medium shows the tasks: the circle completes one, the title opens it, "+" adds one.
/// On the lock screen too (LockScreenWidgets.swift).
struct ListWidget: Widget {
  static let kind = "a1.list"

  var body: some WidgetConfiguration {
    AppIntentConfiguration(kind: Self.kind, intent: ListWidgetIntent.self, provider: ListProvider()) { entry in
      ListWidgetView(entry: entry)
    }
    .configurationDisplayName("Lista")
    .description("Lo pendiente y lo vencido de Hoy o de la lista que elijas.")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular, .accessoryInline])
  }
}

// MARK: - Configuration

struct ListWidgetIntent: WidgetConfigurationIntent {
  static let title: LocalizedStringResource = "Lista"
  static let description = IntentDescription("Elegí qué lista muestra el widget.")

  @Parameter(title: "Lista")
  var list: WidgetListEntity?

  var source: WidgetListSource { list?.source ?? .today }
}

/// A list to pick: "today", "assigned", "project:12" or "view:3".
struct WidgetListEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Lista"
  static let defaultQuery = WidgetListQuery()

  var id: String
  var name: String

  var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }

  static let today = WidgetListEntity(id: "today", name: "Hoy")
  static let assigned = WidgetListEntity(id: "assigned", name: "Asignadas a mí")

  var source: WidgetListSource {
    let parts = id.split(separator: ":")
    switch (parts.first, parts.count > 1 ? Int(parts[1]) : nil) {
    case ("assigned", _): return .assigned
    case let ("project", id?): return .project(id)
    case let ("view", id?): return .view(id)
    default: return .today
    }
  }

  static func project(_ p: TaskProject) -> WidgetListEntity {
    WidgetListEntity(id: "project:\(p.id)", name: [p.icon, p.name].compactMap { $0 }.joined(separator: " "))
  }

  static func view(_ v: CustomView) -> WidgetListEntity {
    WidgetListEntity(id: "view:\(v.id)", name: [v.icon, v.name].compactMap { $0 }.joined(separator: " "))
  }
}

struct WidgetListQuery: EntityQuery {
  func entities(for identifiers: [String]) async throws -> [WidgetListEntity] {
    let known = Self.all(WidgetData.cached())
    return identifiers.map { id in known.first { $0.id == id } ?? WidgetListEntity(id: id, name: "Lista") }
  }

  func suggestedEntities() async throws -> IntentItemCollection<WidgetListEntity> {
    let general = IntentItemSection<WidgetListEntity>(items: [WidgetListEntity.today, .assigned].map { IntentItem($0) })
    guard case let .ready(snapshot) = await WidgetData.load() else { return IntentItemCollection(sections: [general]) }
    let projects = Self.projects(snapshot).map(WidgetListEntity.project)
    let views = (snapshot.views ?? []).sorted { $0.position < $1.position }.map(WidgetListEntity.view)
    var sections = [general]
    if !projects.isEmpty { sections.append(IntentItemSection("Proyectos", items: projects)) }
    if !views.isEmpty { sections.append(IntentItemSection("Vistas", items: views)) }
    return IntentItemCollection(sections: sections)
  }

  func defaultResult() async -> WidgetListEntity? { .today }

  /// Not archived, in your order (like the sidebar).
  static func projects(_ s: Snapshot) -> [TaskProject] {
    s.projects.filter { !(s.prefs[$0.id]?.archived ?? false) }.sorted { ($0.position, $0.id) < ($1.position, $1.id) }
  }

  static func all(_ s: Snapshot?) -> [WidgetListEntity] {
    guard let s else { return [.today, .assigned] }
    return [.today, .assigned] + s.projects.map(WidgetListEntity.project) + (s.views ?? []).map(WidgetListEntity.view)
  }
}

// MARK: - Timeline

struct ListEntry: TimelineEntry {
  enum Content {
    case list(WidgetList)
    case signedOut
    /// The project or view is gone (deleted, or you left it).
    case gone
  }

  let date: Date
  let source: WidgetListSource
  let content: Content

  static let sample = ListEntry(
    date: .now, source: .today,
    content: .list(WidgetList(
      title: "Hoy", pending: 4, overdue: 1,
      rows: [
        .init(id: -1, title: "Llamar al contador", done: false, overdue: true, detail: "Ayer"),
        .init(id: -2, title: "Revisar propuesta de Lucía", done: false, overdue: false, detail: "Estudio"),
        .init(id: -3, title: "Pagar expensas", done: false, overdue: false, detail: "Casa"),
        .init(id: -4, title: "Comprar regalo para Juana", done: false, overdue: false, detail: "Personal"),
      ],
      addDueToday: true
    ))
  )
}

struct ListProvider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> ListEntry { .sample }

  func snapshot(for configuration: ListWidgetIntent, in context: Context) async -> ListEntry {
    if context.isPreview, WidgetData.client() == nil { return .sample }
    return Self.entry(await WidgetData.load(), configuration.source, at: .now)
  }

  /// Now and at midnight (Hoy moves on by itself); refreshed every half hour, and whenever the app changes something.
  func timeline(for configuration: ListWidgetIntent, in context: Context) async -> Timeline<ListEntry> {
    let result = await WidgetData.load()
    let now = Date.now
    let midnight = Calendar.current.startOfDay(for: now.addingTimeInterval(86_400))
    return Timeline(
      entries: [now, midnight].map { Self.entry(result, configuration.source, at: $0) },
      policy: .after(now.addingTimeInterval(30 * 60))
    )
  }

  static func entry(_ result: WidgetData.Result, _ source: WidgetListSource, at date: Date) -> ListEntry {
    switch result {
    case .signedOut:
      return ListEntry(date: date, source: source, content: .signedOut)
    case let .ready(snapshot):
      let list = WidgetList.build(source, from: snapshot, now: date)
      return ListEntry(date: date, source: source, content: list.map(ListEntry.Content.list) ?? .gone)
    }
  }
}

// MARK: - Completing from the widget

/// The circle in the medium widget. Runs in the widget, against the server.
struct ToggleTaskIntent: AppIntent {
  static let title: LocalizedStringResource = "Completar tarea"
  static let isDiscoverable = false

  @Parameter(title: "Tarea") var taskId: Int
  @Parameter(title: "Hecha") var done: Bool

  init() {}

  init(taskId: TaskID, done: Bool) {
    self.taskId = taskId
    self.done = done
  }

  func perform() async throws -> some IntentResult {
    try await WidgetData.setDone(taskId, done)
    return .result()
  }
}

// MARK: - Views

enum WidgetLinks {
  static func list(_ source: WidgetListSource) -> URL {
    switch source {
    case .today: URL(string: "a1://today")!
    case .assigned: URL(string: "a1://assigned")!
    case let .project(id): URL(string: "a1://project/\(id)")!
    case let .view(id): URL(string: "a1://view/\(id)")!
    }
  }

  static func task(_ id: TaskID) -> URL { URL(string: "a1://task/\(id)")! }

  static func add(_ list: WidgetList) -> URL {
    var items: [String] = []
    if let id = list.addProjectId { items.append("project=\(id)") }
    if list.addDueToday { items.append("due=today") }
    return URL(string: "a1://new" + (items.isEmpty ? "" : "?" + items.joined(separator: "&")))!
  }
}

enum WidgetColors {
  /// The app's accent (AccentColor). Color.accentColor in a widget is the system blue.
  static let accent = Color(hex: 0x4F46E5)
  /// The design's red: #D70015 in light mode, a softer one in dark.
  static let overdue = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 1, green: 0.41, blue: 0.38, alpha: 1) : UIColor(red: 0.84, green: 0, blue: 0.08, alpha: 1) })
  static let ring = Color(UIColor.tertiaryLabel)
}

struct ListWidgetView: View {
  @Environment(\.widgetFamily) private var family
  let entry: ListEntry

  private var isAccessory: Bool {
    [.accessoryCircular, .accessoryRectangular, .accessoryInline].contains(family)
  }

  var body: some View {
    Group {
      if isAccessory {
        switch entry.content {
        case let .list(list): ListAccessoryView(list: list)
        case .signedOut: ListAccessoryMessage(text: "Iniciá sesión en A1")
        case .gone: ListAccessoryMessage(text: "Elegí otra lista")
        }
      } else {
        content
      }
    }
    .containerBackground(isAccessory ? AnyShapeStyle(.clear) : AnyShapeStyle(.background), for: .widget)
    .widgetURL(WidgetLinks.list(entry.source))
  }

  @ViewBuilder private var content: some View {
    Group {
      switch entry.content {
      case let .list(list):
        switch family {
        case .systemSmall: SmallList(list: list)
        case .systemLarge: MediumList(list: list, maxRows: 11, rowHeight: 28)
        default: MediumList(list: list, maxRows: 4, rowHeight: 26)
        }
      case .signedOut:
        Message(title: "A1", text: "Abrí A1 e iniciá sesión para ver tus tareas.")
      case .gone:
        Message(title: "Lista", text: "Esta lista ya no está. Mantené presionado el widget para elegir otra.")
      }
    }
  }
}

/// The list's name, with the project's color dot when it has one.
private struct ListTitle: View {
  let list: WidgetList
  var size: CGFloat
  var tinted: Bool

  var body: some View {
    HStack(spacing: 6) {
      if let color = list.color {
        Circle().fill(color.swatch).frame(width: 10, height: 10).widgetAccentable()
      } else if let icon = list.icon {
        Text(icon).font(.system(size: size - 2))
      }
      Text(list.title)
        .font(.system(size: size, weight: tinted ? .semibold : .bold))
        .foregroundStyle(tinted ? list.color?.swatch ?? WidgetColors.accent : Color.primary)
        .lineLimit(1)
        .widgetAccentable(tinted)
    }
  }
}

private struct SmallList: View {
  let list: WidgetList

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ListTitle(list: list, size: 13, tinted: true)
      HStack(alignment: .firstTextBaseline, spacing: 6) {
        Text("\(list.pending)")
          .font(.system(size: 40, weight: .bold))
          .tracking(-1)
          .contentTransition(.numericText())
        Text(list.pending == 1 ? "pendiente" : "pendientes")
          .font(.system(size: 13))
          .foregroundStyle(.secondary)
      }
      Spacer(minLength: 4)
      if let next = list.rows.first(where: { !$0.done }) {
        Text(next.title)
          .font(.system(size: 14, weight: .medium))
          .lineLimit(2)
      } else {
        Text("Nada pendiente")
          .font(.system(size: 14, weight: .medium))
          .foregroundStyle(.secondary)
      }
      if list.overdue > 0 {
        Text(list.overdue == 1 ? "1 vencida" : "\(list.overdue) vencidas")
          .font(.system(size: 12, weight: .semibold))
          .foregroundStyle(WidgetColors.overdue)
          .padding(.top, 4)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

/// Medium and large: the header with "+", then as many rows as fit (large says how many more there are).
private struct MediumList: View {
  let list: WidgetList
  let maxRows: Int
  let rowHeight: CGFloat

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      HStack {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
          ListTitle(list: list, size: 15, tinted: false)
          Text("\(list.pending)").font(.system(size: 13)).foregroundStyle(.secondary)
        }
        Spacer()
        Link(destination: WidgetLinks.add(list)) {
          Image(systemName: "plus")
            .font(.system(size: 13, weight: .bold))
            .foregroundStyle(.white)
            .frame(width: 26, height: 26)
            .background(Circle().fill(WidgetColors.accent))
            .widgetAccentable()
        }
        .accessibilityLabel(list.addProjectId == nil ? "Nueva tarea" : "Nueva tarea en \(list.title)")
      }
      .frame(height: rowHeight)

      if list.rows.isEmpty {
        Spacer()
        Text("Nada pendiente")
          .font(.system(size: 14))
          .foregroundStyle(.secondary)
          .frame(maxWidth: .infinity)
        Spacer()
      } else {
        let overflow = list.rows.count > maxRows
        let shown = list.rows.prefix(overflow && maxRows > 4 ? maxRows - 1 : maxRows)
        ForEach(shown) { row in
          TaskLine(row: row).frame(height: rowHeight)
        }
        if overflow, maxRows > 4 {
          Text("y \(list.rows.count - shown.count) más")
            .font(.system(size: 13))
            .foregroundStyle(.secondary)
            .padding(.leading, 36)
            .frame(height: rowHeight)
        }
        Spacer(minLength: 0)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

private struct TaskLine: View {
  let row: WidgetList.Row

  var body: some View {
    HStack(spacing: 10) {
      Button(intent: ToggleTaskIntent(taskId: row.id, done: !row.done)) {
        ZStack {
          if row.done {
            Circle().fill(WidgetColors.accent).widgetAccentable()
            Image(systemName: "checkmark")
              .font(.system(size: 9, weight: .heavy))
              .foregroundStyle(.white)
          } else {
            Circle().strokeBorder(row.overdue ? WidgetColors.overdue : WidgetColors.ring, lineWidth: 1.5)
          }
        }
        .frame(width: 18, height: 18)
        .frame(width: 26, height: 26)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .padding(.horizontal, -4)
      .accessibilityLabel(row.done ? "Desmarcar \(row.title)" : "Completar \(row.title)")

      Link(destination: WidgetLinks.task(row.id)) {
        HStack(spacing: 8) {
          Text(row.title)
            .font(.system(size: 14))
            .strikethrough(row.done)
            .foregroundStyle(row.done ? .secondary : .primary)
            .lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
          if let detail = row.detail {
            Text(detail)
              .font(.system(size: 12))
              .foregroundStyle(row.overdue ? WidgetColors.overdue : .secondary)
              .lineLimit(1)
          }
        }
      }
    }
  }
}

private struct Message: View {
  let title: String
  let text: String

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(WidgetColors.accent)
      Spacer(minLength: 0)
      Text(text).font(.system(size: 13)).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
  }
}

extension ProjectColor {
  /// The same colors as the app's project badges.
  var swatch: Color {
    switch self {
    case .gray: .gray
    case .red: .red
    case .orange: .orange
    case .yellow: .yellow
    case .green: .green
    case .blue: .blue
    case .purple: .purple
    case .pink: .pink
    }
  }
}
