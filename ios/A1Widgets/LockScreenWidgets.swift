import A1Kit
import SwiftUI
import WidgetKit

// The lock screen: Lista's accessory sizes (Hoy by default, any list from Editar widget) and the "+" circle.
// White on translucent: iOS tints them itself, so no colors here.

/// Lista on the lock screen. Circular: the ring is what's done today out of the day's total, the number what's left.
/// Rectangular: the list's name and count, then the next two. Inline (above the time): the count and the next one.
struct ListAccessoryView: View {
  @Environment(\.widgetFamily) private var family
  let list: WidgetList

  private var next: [WidgetList.Row] { list.rows.filter { !$0.done } }
  private var doneToday: Int { list.rows.count - next.count }
  private var isToday: Bool { list.addDueToday }

  var body: some View {
    switch family {
    case .accessoryCircular: circular
    case .accessoryInline: inline
    default: rectangular
    }
  }

  private var circular: some View {
    let total = list.pending + doneToday
    return ZStack {
      AccessoryWidgetBackground()
      Circle().stroke(.white.opacity(0.25), lineWidth: 5)
      Circle()
        .trim(from: 0, to: total == 0 ? 0 : CGFloat(doneToday) / CGFloat(total))
        .stroke(.white, style: StrokeStyle(lineWidth: 5, lineCap: .round))
        .rotationEffect(.degrees(-90))
      VStack(spacing: -2) {
        Text("\(list.pending)")
          .font(.system(size: 20, weight: .bold))
          .minimumScaleFactor(0.6)
          .contentTransition(.numericText())
        if isToday {
          Text("hoy").font(.system(size: 10, weight: .semibold)).opacity(0.75)
        } else if let icon = list.icon {
          Text(icon).font(.system(size: 10))
        }
      }
    }
    .padding(1)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(isToday ? "\(list.pending) para hoy, \(doneToday) hechas" : "\(list.title): \(list.pending) pendientes, \(doneToday) hechas hoy")
  }

  private var rectangular: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("\(list.title) · \(list.pending)")
        .font(.system(size: 15, weight: .bold))
        .lineLimit(1)
        .widgetAccentable()
      if next.isEmpty {
        Text("Nada pendiente").opacity(0.75)
      } else {
        ForEach(next.prefix(2)) { row in
          Text(row.title).lineLimit(1)
        }
      }
    }
    .font(.system(size: 14))
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var inline: some View {
    let count = isToday
      ? (list.pending == 0 ? "Nada para hoy" : "\(list.pending) para hoy")
      : (list.pending == 0 ? "Nada en \(list.title)" : "\(list.pending) en \(list.title)")
    return Label {
      Text(next.first.map { "\(count) · \($0.title)" } ?? count)
    } icon: {
      Image(systemName: "circle")
    }
  }
}

/// Lista's lock screen sizes when there's nothing to show.
struct ListAccessoryMessage: View {
  @Environment(\.widgetFamily) private var family
  let text: String

  var body: some View {
    switch family {
    case .accessoryCircular:
      ZStack {
        AccessoryWidgetBackground()
        Text("A1").font(.system(size: 16, weight: .bold))
      }
      .accessibilityLabel(text)
    case .accessoryInline:
      Text(text)
    default:
      VStack(alignment: .leading, spacing: 0) {
        Text("A1").font(.system(size: 15, weight: .bold)).widgetAccentable()
        Text(text).font(.system(size: 13)).lineLimit(2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}

/// A "+" on the lock screen that opens Nueva tarea.
struct NewTaskAccessoryWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "a1.new", provider: NewTaskAccessoryProvider()) { _ in
      ZStack {
        AccessoryWidgetBackground()
        Image(systemName: "plus").font(.system(size: 24, weight: .semibold))
      }
      .accessibilityLabel("Nueva tarea")
      .containerBackground(.clear, for: .widget)
      .widgetURL(URL(string: "a1://new")!)
    }
    .configurationDisplayName("Nueva tarea")
    .description("Abrí Nueva tarea desde la pantalla bloqueada.")
    .supportedFamilies([.accessoryCircular])
  }
}

struct NewTaskAccessoryProvider: TimelineProvider {
  struct Entry: TimelineEntry { let date: Date }

  func placeholder(in context: Context) -> Entry { Entry(date: .now) }

  func getSnapshot(in context: Context, completion: @escaping @Sendable (Entry) -> Void) {
    completion(Entry(date: .now))
  }

  func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<Entry>) -> Void) {
    completion(Timeline(entries: [Entry(date: .now)], policy: .never))
  }
}
