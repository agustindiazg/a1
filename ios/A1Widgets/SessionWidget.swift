import A1Kit
import AppIntents
import SwiftUI
import WidgetKit

/// The Session on the home screen (small): "Empezar sesión" while there's none; the task on now with its
/// clock; the time gone over (tapping completes it); the break; a skipped task back, waiting for a decision.
/// The app saves the session in the shared keychain on every change; from there the widget works out on its
/// own when the time runs out or a break ends, like the Live Activity.
struct SessionWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "a1.session", provider: SessionProvider()) { entry in
      SessionWidgetView(entry: entry)
    }
    .configurationDisplayName("Sesión")
    .description("Empezá una sesión, o seguí la que está en curso.")
    .supportedFamilies([.systemSmall])
  }
}

struct SessionEntry: TimelineEntry {
  let date: Date
  let state: SessionActivityState?
  /// No session: how many tasks Hoy has (nil when signed out or unknown).
  var todayCount: Int?
}

struct SessionProvider: TimelineProvider {
  func placeholder(in context: Context) -> SessionEntry {
    SessionEntry(date: .now, state: nil, todayCount: 4)
  }

  func getSnapshot(in context: Context, completion: @escaping @Sendable (SessionEntry) -> Void) {
    Task { completion(await Self.timeline(now: .now).entries.first!) }
  }

  func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<SessionEntry>) -> Void) {
    Task { completion(await Self.timeline(now: .now)) }
  }

  /// A running session: now and each moment its phase changes; nothing more until the app saves a change.
  /// None: Hoy's count, refreshed like the list widget.
  static func timeline(now: Date) async -> Timeline<SessionEntry> {
    if let state = ShareBridge.main.loadSession(), state.kind != .finished {
      let dates = [now] + state.widgetChanges(after: now)
      return Timeline(entries: dates.map { SessionEntry(date: $0, state: state) }, policy: .never)
    }
    var count: Int?
    if case let .ready(snapshot) = await WidgetData.load() {
      count = WidgetList.build(.today, from: snapshot, now: now)?.pending
    }
    return Timeline(entries: [SessionEntry(date: now, state: nil, todayCount: count)], policy: .after(now.addingTimeInterval(30 * 60)))
  }
}

enum SessionWidgetColors {
  /// The design's orange for time gone over: #C93400, lighter in dark mode (the Live Activity's).
  static let overtime = Color(UIColor {
    $0.userInterfaceStyle == .dark ? UIColor(red: 1, green: 0.70, blue: 0.25, alpha: 1) : UIColor(red: 0.79, green: 0.20, blue: 0, alpha: 1)
  })
  static let idleSecondary = Color(hex: 0xE0E7FF)
}

struct SessionWidgetView: View {
  let entry: SessionEntry

  var body: some View {
    if let state = entry.state {
      Group {
        switch state.widgetPhase(at: entry.date) {
        case let .running(startedAt, endsAt):
          Running(state: state, label: "Ahora", startedAt: startedAt, endsAt: endsAt)
        case let .onBreak(startedAt, until):
          Running(state: state, label: "Pausa", startedAt: startedAt, endsAt: until, next: true)
        case let .overtime(since):
          Overtime(state: state, since: since)
        case .deciding:
          Deciding(state: state)
        case .finished:
          Idle(todayCount: nil)
        }
      }
      .containerBackground(.background, for: .widget)
      .widgetURL(SessionPalette.url)
    } else {
      Idle(todayCount: entry.todayCount)
        .containerBackground(WidgetColors.accent, for: .widget)
        .widgetURL(SessionPalette.url)
    }
  }
}

/// No session: start one (from Hoy).
private struct Idle: View {
  let todayCount: Int?

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Image(systemName: "timer").font(.system(size: 24, weight: .medium))
      Spacer(minLength: 0)
      Text("Empezar sesión").font(.system(size: 17, weight: .bold))
      Text(detail).font(.system(size: 13)).foregroundStyle(SessionWidgetColors.idleSecondary)
    }
    .foregroundStyle(.white)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }

  private var detail: String {
    switch todayCount {
    case nil: "Elegí qué hacer"
    case 0: "Nada para hoy"
    case 1: "1 tarea para hoy"
    case let n?: "\(n) tareas para hoy"
    }
  }
}

/// A task on its clock, or a break before the next one.
private struct Running: View {
  let state: SessionActivityState
  let label: String
  let startedAt: Date
  let endsAt: Date
  var next = false

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text(label).font(.system(size: 13, weight: .semibold)).foregroundStyle(WidgetColors.accent)
        Spacer()
        Text("\(state.position) de \(state.total)").font(.system(size: 12)).foregroundStyle(.secondary)
      }
      Group {
        if next {
          Text("\(Text("Sigue: ").fontWeight(.regular).foregroundStyle(.secondary))\(state.title)")
        } else {
          Text(state.title)
        }
      }
      .font(.system(size: 15, weight: .semibold))
      .lineLimit(next ? 2 : 3)
      Spacer(minLength: 0)
      Text(timerInterval: startedAt...endsAt, countsDown: true)
        .font(.system(size: 32, weight: .semibold))
        .monospacedDigit()
        .lineLimit(1)
        .minimumScaleFactor(0.6)
      ProgressView(timerInterval: startedAt...endsAt, countsDown: false, label: { EmptyView() }, currentValueLabel: { EmptyView() })
        .progressViewStyle(.linear)
        .tint(WidgetColors.accent)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }
}

/// The task's time is up: it counts up in orange, and tapping completes it (in the app, woken in the
/// background, like the Live Activity's button).
private struct Overtime: View {
  let state: SessionActivityState
  let since: Date

  var body: some View {
    Button(intent: SessionActivityIntent(.complete, taskId: state.taskId ?? 0)) {
      VStack(alignment: .leading, spacing: 6) {
        Label("Se pasó", systemImage: "timer")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(SessionWidgetColors.overtime)
        Text(state.title).font(.system(size: 15, weight: .semibold)).lineLimit(3)
        Spacer(minLength: 0)
        Text("+\(Text(timerInterval: since...Date.distantFuture, countsDown: false))")
          .font(.system(size: 32, weight: .semibold))
          .monospacedDigit()
          .lineLimit(1)
          .minimumScaleFactor(0.6)
          .foregroundStyle(SessionWidgetColors.overtime)
        Text("Tocá para completar").font(.system(size: 12)).foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityLabel("Completar \(state.title)")
  }
}

/// A skipped task came back: the app asks what to do with it.
private struct Deciding: View {
  let state: SessionActivityState

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Label("Volvió", systemImage: "arrow.counterclockwise")
        .font(.system(size: 13, weight: .semibold))
        .foregroundStyle(SessionWidgetColors.overtime)
      Text(state.title).font(.system(size: 15, weight: .semibold)).lineLimit(3)
      Spacer(minLength: 0)
      Text("La salteaste. Tocá para decidir qué hacer.")
        .font(.system(size: 12))
        .foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
  }
}
