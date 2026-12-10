import A1Kit
import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// The Session on the lock screen and in the Dynamic Island. Its buttons are the notification's
/// (Completar · +10 min · Saltar, and the ones for a break or a skipped task), run by the app in the background.
struct SessionLiveActivityWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: SessionActivityAttributes.self) { context in
      SessionLockScreenView(state: context.state, display: context.state.display(stale: context.isStale))
        .activityBackgroundTint(SessionPalette.card)
        .activitySystemActionForegroundColor(.white)
        .widgetURL(SessionPalette.url)
    } dynamicIsland: { context in
      let state = context.state
      let display = state.display(stale: context.isStale)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          SessionSymbol(display: display, size: 40).padding(.leading, 4)
        }
        DynamicIslandExpandedRegion(.trailing) {
          SessionClock(display: display, size: 30, tinted: true).padding(.trailing, 4)
        }
        DynamicIslandExpandedRegion(.center) {
          VStack(alignment: .leading, spacing: 2) {
            Text(verbatim: SessionText.headline(state, display)).font(.headline).lineLimit(1)
            Text(verbatim: SessionText.islandLine(state, display))
              .font(.subheadline)
              .foregroundStyle(SessionText.isOvertime(display) ? SessionPalette.overtime : SessionPalette.islandSecondary)
              .lineLimit(1)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        DynamicIslandExpandedRegion(.bottom) {
          SessionButtons(state: state, display: display, island: true).padding(.top, 6)
        }
      } compactLeading: {
        SessionSymbol(display: display, size: 22)
      } compactTrailing: {
        SessionClock(display: display, size: 15, tinted: true, compact: state)
      } minimal: {
        SessionSymbol(display: display, size: 22)
      }
      .widgetURL(SessionPalette.url)
      .keylineTint(SessionPalette.indigoLight)
    }
  }
}

// MARK: - Lock screen

struct SessionLockScreenView: View {
  let state: SessionActivityState
  let display: SessionActivityState.Display

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 12) {
        switch display {
        case .running: EmptyView()
        default: SessionSymbol(display: display, size: 40)
        }
        VStack(alignment: .leading, spacing: 2) {
          Text(verbatim: SessionText.headline(state, display)).font(.headline).lineLimit(1)
          // The end time goes first when the line doesn't fit, then the project.
          ViewThatFits(in: .horizontal) {
            ForEach(SessionText.lockLines(state, display), id: \.self) { line in
              Text(verbatim: line).lineLimit(1)
            }
          }
          .font(.subheadline)
          .foregroundStyle(SessionText.isOvertime(display) ? SessionPalette.overtime : SessionPalette.secondary)
        }
        Spacer(minLength: 8)
        SessionClock(display: display, size: 34, tinted: false)
      }
      if case let .running(startedAt, endsAt, overtime) = display {
        if overtime {
          Capsule().fill(SessionPalette.overtime).frame(height: 4)
        } else {
          ProgressView(timerInterval: startedAt...endsAt, countsDown: false) {
            EmptyView()
          } currentValueLabel: {
            EmptyView()
          }
          .tint(SessionPalette.indigoLight)
        }
      }
      SessionButtons(state: state, display: display, island: false)
    }
    .padding(16)
    .foregroundStyle(.white)
  }
}

// MARK: - Pieces

/// The task's clock (counting down, or up past its time in orange) or the break's.
struct SessionClock: View {
  let display: SessionActivityState.Display
  let size: CGFloat
  /// The island draws the running clock in the accent; the lock screen in white.
  let tinted: Bool
  /// Compact island: words where there's no clock.
  var compact: SessionActivityState?

  var body: some View {
    switch display {
    case let .running(startedAt, endsAt, overtime):
      if overtime {
        Text("+\(Text(timerInterval: endsAt...Date.distantFuture, countsDown: false))")
          .modifier(ClockStyle(size: size, width: Self.width(size, hours: false, plus: true), color: SessionPalette.overtime))
      } else {
        Text(timerInterval: startedAt...endsAt, countsDown: true)
          .modifier(ClockStyle(
            size: size, width: Self.width(size, hours: endsAt.timeIntervalSince(startedAt) >= 3600, plus: false),
            color: tinted ? SessionPalette.indigoLight : .white
          ))
      }
    case let .onBreak(startedAt, until):
      Text(timerInterval: startedAt...until, countsDown: true)
        .modifier(ClockStyle(size: size, width: Self.width(size, hours: false, plus: false), color: .white))
    case .deciding:
      if compact != nil {
        Text("Decidir").font(.system(size: size, weight: .semibold)).foregroundStyle(SessionPalette.overtime)
      }
    case .finished:
      if let state = compact {
        Text(verbatim: "\(state.doneCount)/\(state.total)").font(.system(size: size, weight: .semibold)).monospacedDigit()
      }
    }
  }

  /// A timer text takes all the width it's offered, so it gets the width its digits need.
  static func width(_ size: CGFloat, hours: Bool, plus: Bool) -> CGFloat {
    (hours ? 3.7 : 2.8) * size + (plus ? 0.62 * size : 0) + 4
  }
}

private struct ClockStyle: ViewModifier {
  let size: CGFloat
  let width: CGFloat
  let color: Color

  func body(content: Content) -> some View {
    content
      .font(.system(size: size, weight: .semibold))
      .monospacedDigit()
      .multilineTextAlignment(.trailing)
      .foregroundStyle(color)
      .frame(width: width, alignment: .trailing)
  }
}

/// The task's progress as a ring, or the state's symbol in a circle.
struct SessionSymbol: View {
  let display: SessionActivityState.Display
  let size: CGFloat

  var body: some View {
    switch display {
    case let .running(startedAt, endsAt, overtime):
      if overtime {
        Circle().stroke(SessionPalette.overtime, lineWidth: size / 7).padding(size / 14).frame(width: size, height: size)
      } else {
        ProgressView(timerInterval: startedAt...endsAt, countsDown: false) {
          EmptyView()
        } currentValueLabel: {
          EmptyView()
        }
        .progressViewStyle(.circular)
        .tint(SessionPalette.indigoLight)
        .frame(width: size, height: size)
      }
    case .onBreak:
      badge("pause.fill", fill: SessionPalette.control, tint: .white)
    case .deciding:
      badge("arrow.counterclockwise", fill: SessionPalette.control, tint: SessionPalette.overtime)
    case .finished:
      badge("checkmark", fill: SessionPalette.indigo, tint: .white)
    }
  }

  @ViewBuilder private func badge(_ symbol: String, fill: Color, tint: Color) -> some View {
    if size >= 32 {
      Image(systemName: symbol)
        .font(.system(size: size * 0.45, weight: .semibold))
        .foregroundStyle(tint)
        .frame(width: size, height: size)
        .background(fill, in: Circle())
    } else {
      // Compact and minimal island: the symbol alone.
      Image(systemName: symbol).font(.system(size: size * 0.7, weight: .semibold)).foregroundStyle(tint)
    }
  }
}

/// The same choices as the session's notifications.
struct SessionButtons: View {
  let state: SessionActivityState
  let display: SessionActivityState.Display
  let island: Bool

  var body: some View {
    if let taskId = state.taskId {
      switch display {
      case .running:
        HStack(spacing: 8) {
          button("Completar", .complete, taskId, prominent: true)
          button("+10 min", .extend, taskId, prominent: false).frame(width: 84)
          button("Saltar", .skip, taskId, prominent: false).frame(width: 84)
        }
      case .onBreak:
        button("Empezar ya", .endBreak, taskId, prominent: true)
      case .deciding:
        HStack(spacing: 8) {
          button("Hacerla ahora · \(TaskSession.duration(minutes: state.minutes))", .doItNow, taskId, prominent: true)
          button("Sacarla", .remove, taskId, prominent: false).frame(width: 110)
        }
      case .finished:
        EmptyView()
      }
    }
  }

  private func button(_ title: String, _ action: SessionAction, _ taskId: TaskID, prominent: Bool) -> some View {
    Button(intent: SessionActivityIntent(action, taskId: taskId)) {
      Text(verbatim: title)
        .font(.subheadline.weight(.semibold))
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .foregroundStyle(.white)
        .frame(maxWidth: .infinity, minHeight: 40)
        .background(
          prominent ? SessionPalette.indigo : (island ? SessionPalette.islandControl : SessionPalette.control),
          in: Capsule()
        )
    }
    .buttonStyle(.plain)
  }
}

// MARK: - Words and colors

enum SessionText {
  static func headline(_ state: SessionActivityState, _ display: SessionActivityState.Display) -> String {
    switch display {
    case .onBreak: "Pausa"
    case .finished: "Sesión terminada"
    case .running, .deciding: state.title
    }
  }

  /// Under the title on the lock screen, longest first (the first that fits is shown).
  static func lockLines(_ state: SessionActivityState, _ display: SessionActivityState.Display) -> [String] {
    switch display {
    case let .running(_, endsAt, overtime):
      if overtime { return ["Se pasó el tiempo · \(place(state))", "Se pasó · \(place(state))"] }
      let end = "termina \(endsAt.formatted(.dateTime.hour().minute()))"
      let lines = [[state.project, place(state), end], [state.project, place(state)], [place(state), end], [place(state)]]
      return lines.map { $0.compactMap { $0 }.joined(separator: " · ") }
    default:
      return [islandLine(state, display)]
    }
  }

  /// Under the title in the expanded island (no end time: it's narrower).
  static func islandLine(_ state: SessionActivityState, _ display: SessionActivityState.Display) -> String {
    switch display {
    case let .running(_, _, overtime):
      if overtime { return "Se pasó el tiempo · \(place(state))" }
      return [state.project, place(state)].compactMap { $0 }.joined(separator: " · ")
    case .onBreak:
      return "Sigue «\(state.title)»"
    case .deciding:
      return "La habías saltado. ¿Qué hacemos?"
    case .finished:
      return "Completaste \(state.doneCount) de \(state.total) · \(TaskSession.duration(minutes: state.elapsedMinutes))"
    }
  }

  static func isOvertime(_ display: SessionActivityState.Display) -> Bool {
    if case .running(_, _, true) = display { return true }
    return false
  }

  private static func place(_ state: SessionActivityState) -> String {
    "\(state.position) de \(state.total)"
  }
}

enum SessionPalette {
  static let url = URL(string: "a1://session")!
  /// The app's accent (AccentColor).
  static let indigo = Color(hex: 0x4F46E5)
  static let indigoLight = Color(hex: 0xA5B4FC)
  static let card = Color(hex: 0x2B2940)
  static let control = Color(hex: 0x45425C)
  static let secondary = Color(hex: 0xB4B1CC)
  static let islandControl = Color(hex: 0x2C2C2E)
  static let islandSecondary = Color(hex: 0xAEAEB2)
  static let overtime = Color(hex: 0xFFB340)
}

private extension Color {
  init(hex: UInt32) {
    self.init(
      red: Double((hex >> 16) & 0xFF) / 255,
      green: Double((hex >> 8) & 0xFF) / 255,
      blue: Double(hex & 0xFF) / 255
    )
  }
}
