import A1Kit
import SwiftUI

extension ProjectColor {
  var color: Color {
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

struct ListIcon: View {
  let project: TaskProject
  var body: some View {
    if let icon = project.icon {
      Text(icon).frame(width: 28)
    } else {
      Image(systemName: "list.bullet.circle.fill")
        .font(.title2)
        .foregroundStyle(project.color?.color ?? .accentColor)
        .frame(width: 28)
    }
  }
}

/// The user's photo, or their initials on a stable color.
struct Avatar: View {
  @Environment(AppStore.self) private var store
  let profile: Profile
  var size: CGFloat = 24

  var body: some View {
    Group {
      if let path = profile.avatarPath, let url = URL(string: path, relativeTo: store.api.baseURL) {
        // URLSession.shared shares the default cookie storage, so the session cookie goes along.
        AsyncImage(url: url) { image in
          image.resizable().scaledToFill()
        } placeholder: {
          initials
        }
      } else {
        initials
      }
    }
    .frame(width: size, height: size)
    .clipShape(Circle())
    .accessibilityLabel(profile.name)
  }

  private var initials: some View {
    let palette: [Color] = [.blue, .green, .orange, .purple, .pink, .teal, .indigo, .red]
    return ZStack {
      palette[abs(profile.id) % palette.count].opacity(0.85)
      Text(String(profile.name.prefix(1)).uppercased())
        .font(.system(size: size * 0.45, weight: .semibold))
        .foregroundStyle(.white)
    }
  }
}

extension Locale {
  /// The UI is in Spanish (like the web's "es"), so dates are too, whatever the device language.
  static let app = Locale(identifier: "es_AR")
}

extension TaskPriority {
  var color: Color {
    switch self {
    case .none: .secondary
    case .low: .blue
    case .medium: .orange
    case .high: .red
    }
  }
}

struct DueLabel: View {
  let iso: String
  var dueTime: String? = nil
  var hasReminder: Bool = false
  var hasRecurrence: Bool = false

  var body: some View {
    HStack(spacing: 4) {
      Image(systemName: "calendar")
        .font(.caption.weight(.medium))
      Text(dueTime.map { "\(text) · \($0)" } ?? text)
        .font(.caption)
      if hasReminder {
        Image(systemName: "bell.fill")
          .font(.system(size: 9.5))
      }
      if hasRecurrence {
        Image(systemName: "repeat")
          .font(.system(size: 9.5, weight: .semibold))
      }
    }
    .foregroundStyle(DueDates.isOverdue(iso) ? Color.red : DueDates.isToday(iso) ? Color.orange : Color.secondary)
  }

  private var text: String {
    if DueDates.isToday(iso) { return "Hoy" }
    guard let date = DueDates.date(iso) else { return iso }
    let cal = Calendar.current
    if cal.isDateInTomorrow(date) { return "Mañana" }
    if cal.isDateInYesterday(date) { return "Ayer" }
    let sameYear = cal.component(.year, from: date) == cal.component(.year, from: .now)
    return date.formatted(
      sameYear ? .dateTime.day().month(.abbreviated).weekday(.abbreviated).locale(.app) : .dateTime.day().month(.abbreviated).year().locale(.app))
  }
}

/// Colored circle with the project's glyph, or its emoji on a neutral circle (web: HomeProjectRow badge).
struct ProjectBadge: View {
  let project: TaskProject
  var size: CGFloat = 32

  var body: some View {
    ZStack {
      if let icon = project.icon {
        Circle().fill(Color.a1TertiaryFill)
        Text(icon).font(.system(size: size * 0.56))
      } else {
        Circle().fill(project.color?.color ?? .accentColor)
        Image(systemName: project.members.count > 1 ? "person.2.fill" : "list.bullet")
          .font(.system(size: size * 0.42, weight: .semibold))
          .foregroundStyle(.white)
      }
    }
    .frame(width: size, height: size)
    .accessibilityHidden(true)
  }
}

struct ConnectionBadge: View {
  let status: ConnectionStatus
  var body: some View {
    switch status {
    case .live: EmptyView()
    case .connecting: ProgressView().controlSize(.small)
    case .offline:
      Image(systemName: "wifi.slash")
        .foregroundStyle(.secondary)
        .accessibilityLabel("Sin conexión")
    }
  }
}

extension TaskProject {
  var displayName: String { [icon, name].compactMap { $0 }.joined(separator: " ") }
}

/// A sheet's Cancel / Done button: an icon in the iPhone and iPad top bar, a word on the Mac, where those buttons
/// sit at the bottom of the sheet and a bare ✕ or ✓ reads as a broken button.
struct SheetButtonLabel: View {
  let title: String
  let systemImage: String
  var busy = false

  init(_ title: String, systemImage: String, busy: Bool = false) {
    self.title = title
    self.systemImage = systemImage
    self.busy = busy
  }

  var body: some View {
    if busy {
      ProgressView().controlSize(.small)
    } else {
      #if os(macOS)
      Text(title)
      #else
      Image(systemName: systemImage).accessibilityLabel(title)
      #endif
    }
  }
}

#if os(macOS)
/// A Mac page laid out like Hoy and Todas: big title and count, an optional control beside them, and the content
/// below, up to 960pt wide on the text background.
struct MacPage<Accessory: View, Content: View>: View {
  @Environment(Nav.self) private var nav
  let title: String
  var count: Int?
  @ViewBuilder let accessory: () -> Accessory
  @ViewBuilder let content: () -> Content

  init(
    _ title: String, count: Int? = nil,
    @ViewBuilder accessory: @escaping () -> Accessory = { EmptyView() },
    @ViewBuilder content: @escaping () -> Content
  ) {
    self.title = title
    self.count = count
    self.accessory = accessory
    self.content = content
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        HStack(alignment: .center, spacing: 12) {
          Text(title).font(.system(size: 26, weight: .bold))
          if let count, count > 0 {
            Text("\(count)")
              .font(.system(size: 22, weight: .medium))
              .foregroundStyle(.secondary)
              .monospacedDigit()
          }
          Spacer()
          accessory()
        }
        content()
      }
      .frame(maxWidth: nav.selectedTaskId != nil ? .infinity : 960, alignment: .leading)
      .padding(.horizontal, nav.selectedTaskId != nil ? 24 : 32)
      .padding(.top, 20)
      .padding(.bottom, 40)
      .frame(maxWidth: .infinity)
    }
    .background(Color(nsColor: .textBackgroundColor))
  }
}

/// A group of rows on a `MacPage`: an optional small heading (like "Vencidas" in Hoy), then the rows with
/// dividers between them.
struct MacRowGroup<Data: RandomAccessCollection, ID: Hashable, Row: View, Footer: View>: View {
  var title: String?
  var systemImage: String?
  let data: Data
  let id: KeyPath<Data.Element, ID>
  @ViewBuilder let row: (Data.Element) -> Row
  @ViewBuilder let footer: () -> Footer

  init(
    _ data: Data, id: KeyPath<Data.Element, ID>,
    @ViewBuilder row: @escaping (Data.Element) -> Row,
    @ViewBuilder footer: @escaping () -> Footer = { EmptyView() }
  ) {
    self.init(nil, systemImage: nil, data, id: id, row: row, footer: footer)
  }

  init(
    _ title: String?, systemImage: String? = nil, _ data: Data, id: KeyPath<Data.Element, ID>,
    @ViewBuilder row: @escaping (Data.Element) -> Row,
    @ViewBuilder footer: @escaping () -> Footer = { EmptyView() }
  ) {
    self.title = title
    self.systemImage = systemImage
    self.data = data
    self.id = id
    self.row = row
    self.footer = footer
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let title {
        Group {
          if let systemImage { Label(title, systemImage: systemImage) } else { Text(title) }
        }
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(.secondary)
        .padding(.horizontal, 4)
      }
      LazyVStack(spacing: 0) {
        let items = Array(data)
        ForEach(Array(items.enumerated()), id: \.offset) { index, item in
          row(item)
            .modifier(MacHoverRow())
          if index < items.count - 1 {
            Divider().padding(.leading, 50)
          }
        }
      }
      footer()
    }
  }
}

/// Row padding and a highlight under the pointer, for list rows on a `MacPage`.
struct MacHoverRow: ViewModifier {
  @State private var hovering = false

  func body(content: Content) -> some View {
    content
      .padding(.horizontal, 8)
      .padding(.vertical, 8)
      .background(hovering ? Color.primary.opacity(0.06) : .clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
      .onHover { hovering = $0 }
  }
}

/// A "+ Nueva …" line under a group of rows.
struct MacAddRow: View {
  let title: String
  let action: () -> Void

  init(_ title: String, action: @escaping () -> Void) {
    self.title = title
    self.action = action
  }

  var body: some View {
    Button(action: action) {
      Label(title, systemImage: "plus")
        .foregroundStyle(Color.accentColor)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}

/// A compact filter field for a `MacPage` header.
struct MacFilterField: View {
  @Binding var text: String
  let prompt: String
  @FocusState private var focused: Bool

  var body: some View {
    HStack(spacing: 6) {
      Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
      TextField(prompt, text: $text, prompt: Text(prompt))
        .textFieldStyle(.plain)
        .labelsHidden()
        .focused($focused)
      if !text.isEmpty {
        Button { text = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.tertiary) }
          .buttonStyle(.plain)
          .accessibilityLabel("Borrar")
      }
    }
    .padding(.horizontal, 10)
    .frame(width: 260, height: 30)
    .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 8, style: .continuous)
        .strokeBorder(focused ? Color.accentColor.opacity(0.6) : .clear, lineWidth: 1.5)
    )
  }
}

/// The empty state of a `MacPage`, placed like Hoy's.
struct MacPageEmpty<Actions: View>: View {
  let title: String
  let systemImage: String
  var message: String?
  @ViewBuilder var actions: () -> Actions

  init(_ title: String, systemImage: String, message: String? = nil, @ViewBuilder actions: @escaping () -> Actions = { EmptyView() }) {
    self.title = title
    self.systemImage = systemImage
    self.message = message
    self.actions = actions
  }

  var body: some View {
    ContentUnavailableView {
      Label(title, systemImage: systemImage)
    } description: {
      if let message { Text(message) }
    } actions: {
      actions()
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 64)
  }
}
#endif

extension View {
  /// The one swipe for removing a row, the same in every list: a red icon on the trailing edge, and a full
  /// swipe does it. `confirms`: the action asks first (an alert), so the button isn't `.destructive`, which
  /// would animate the row out before the answer. `action` nil: the row has nothing to remove.
  func swipeToDelete(
    _ title: String = "Eliminar",
    systemImage: String = "trash",
    confirms: Bool = false,
    perform action: (() -> Void)?
  ) -> some View {
    swipeActions(edge: .trailing, allowsFullSwipe: true) {
      if let action {
        Button(role: confirms ? nil : .destructive, action: action) {
          Label(title, systemImage: systemImage).labelStyle(.iconOnly)
        }
        .tint(.red)
      }
    }
  }
}
