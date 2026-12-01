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
