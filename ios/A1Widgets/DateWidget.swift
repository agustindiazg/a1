import CoreText
import SwiftUI
import WidgetKit

/// Today's date, big (small): the month in red and the weekday on top, the day's number filling the rest.
/// Dark or light with the system, in Fredoka. Tapping opens Hoy. Needs no data: it only changes at midnight.
struct DateWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "a1.date", provider: DateProvider()) { entry in
      DateWidgetView(date: entry.date)
    }
    .configurationDisplayName("Fecha")
    .description("El día de hoy, bien grande.")
    .supportedFamilies([.systemSmall])
    .contentMarginsDisabled()
  }
}

struct DateEntry: TimelineEntry {
  let date: Date
}

struct DateProvider: TimelineProvider {
  func placeholder(in context: Context) -> DateEntry { DateEntry(date: .now) }

  func getSnapshot(in context: Context, completion: @escaping (DateEntry) -> Void) {
    completion(DateEntry(date: .now))
  }

  /// Today, then each of the next midnights (a week ahead, in case the system is slow to ask again).
  func getTimeline(in context: Context, completion: @escaping (Timeline<DateEntry>) -> Void) {
    let calendar = Calendar.current
    let today = calendar.startOfDay(for: .now)
    let days = (1...7).compactMap { calendar.date(byAdding: .day, value: $0, to: today) }
    completion(Timeline(entries: [DateEntry(date: .now)] + days.map(DateEntry.init), policy: .atEnd))
  }
}

enum DateWidgetColors {
  static let month = Color(hex: 0xE5533D)
  static let weekday = Color(hex: 0x8E8E93)

  static func background(_ scheme: ColorScheme) -> Color { scheme == .dark ? Color(hex: 0x2B2B2D) : .white }
  static func day(_ scheme: ColorScheme) -> Color { scheme == .dark ? .white : Color(hex: 0x1C1C1E) }
}

/// Fredoka (bundled, SIL OFL): a variable font, so its weight and width are set on its axes.
enum DateWidgetFont {
  static func fredoka(_ size: CGFloat, weight: Int, width: Int = 100) -> Font {
    let wght = 0x7767_6874, wdth = 0x7764_7468 // 'wght', 'wdth'
    let descriptor = CTFontDescriptorCreateWithAttributes([
      kCTFontFamilyNameAttribute: "Fredoka",
      kCTFontVariationAttribute: [wght: weight, wdth: width],
    ] as CFDictionary)
    return Font(CTFontCreateWithFontDescriptor(descriptor, size, nil))
  }
}

struct DateWidgetView: View {
  let date: Date

  @Environment(\.colorScheme) private var scheme

  private static let locale = Locale(identifier: "es_AR")

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 5) {
        Text(Self.part("MMM", date)).foregroundStyle(DateWidgetColors.month).widgetAccentable()
        Text(Self.part("EEE", date)).foregroundStyle(DateWidgetColors.weekday)
      }
      .font(DateWidgetFont.fredoka(23, weight: 600))
      .lineLimit(1)
      .minimumScaleFactor(0.7)

      Spacer(minLength: 0)

      // Sized to the width ("28" shrinks a little); its line height may run past the box, which is fine.
      Text(Self.part("d", date))
        .font(DateWidgetFont.fredoka(140, weight: 700, width: 112))
        .tracking(-5)
        .foregroundStyle(DateWidgetColors.day(scheme))
        .lineLimit(1)
        .minimumScaleFactor(0.5)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity)
        .frame(height: 118)
    }
    .padding(.horizontal, 8)
    .padding(.top, 20)
    .padding(.bottom, 8)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .containerBackground(DateWidgetColors.background(scheme), for: .widget)
    .widgetURL(URL(string: "a1://today")!)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(date.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(Self.locale)))
  }

  /// "DIC", "JUE", "10": uppercased, without the abbreviation's period.
  static func part(_ template: String, _ date: Date) -> String {
    let f = DateFormatter()
    f.locale = locale
    f.setLocalizedDateFormatFromTemplate(template)
    return f.string(from: date).replacingOccurrences(of: ".", with: "").uppercased(with: locale)
  }
}

#Preview(as: .systemSmall) {
  DateWidget()
} timeline: {
  DateEntry(date: .now)
  DateEntry(date: .now.addingTimeInterval(18 * 86400))
}
