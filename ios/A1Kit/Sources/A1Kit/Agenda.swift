import Foundation

/// A calendar event from the device's calendars (EventKit), shown read-only in Plan. Plain data, so a day's
/// layout can be worked out and tested without EventKit.
public struct AgendaEvent: Identifiable, Hashable, Sendable {
  /// Unique per occurrence (a recurring event repeats its EventKit identifier).
  public var id: String
  public var title: String
  public var location: String?
  public var start: Date
  public var end: Date
  public var isAllDay: Bool
  public var calendarId: String
  /// The calendar's color, 0…1 per channel.
  public var color: AgendaColor

  public init(id: String, title: String, location: String? = nil, start: Date, end: Date, isAllDay: Bool = false,
              calendarId: String, color: AgendaColor) {
    self.id = id
    self.title = title
    self.location = location
    self.start = start
    self.end = end
    self.isAllDay = isAllDay
    self.calendarId = calendarId
    self.color = color
  }
}

public struct AgendaColor: Hashable, Sendable {
  public var red: Double
  public var green: Double
  public var blue: Double
  public init(red: Double, green: Double, blue: Double) {
    self.red = red
    self.green = green
    self.blue = blue
  }
}

/// One event as it shows on one day. An event that covers the whole day (all-day, or timed and running from
/// before the day until after it) shows as all-day; one that started the day before shows from 00:00, and one
/// that ends the day after shows until 24:00.
public struct AgendaSlot: Identifiable, Hashable, Sendable {
  public var event: AgendaEvent
  public var allDay: Bool
  /// "HH:mm" on this day; nil for all-day.
  public var startTime: String?
  public var endTime: String?
  public var id: String { event.id }
}

/// One line of a day in the "por hora" layout: an event or a task with a time.
public enum AgendaEntry<TaskRef: Hashable & Sendable>: Hashable, Sendable {
  case event(AgendaSlot)
  case task(TaskRef)
}

public enum AgendaDay {
  /// The events that show on `day` ("yyyy-MM-dd"), all-day ones first (by title), then by start time.
  public static func slots(_ events: [AgendaEvent], on day: String, calendar: Calendar = .current) -> [AgendaSlot] {
    guard let dayStart = date(day, calendar: calendar),
          let dayEnd = calendar.date(byAdding: .day, value: 1, to: dayStart) else { return [] }
    var slots: [AgendaSlot] = []
    for event in events {
      // On the day when it overlaps it; an instant event (start == end) when it falls inside it.
      let overlaps = event.start < dayEnd && (event.end > dayStart || (event.end == event.start && event.start >= dayStart))
      guard overlaps else { continue }
      if event.isAllDay || (event.start <= dayStart && event.end >= dayEnd) {
        slots.append(AgendaSlot(event: event, allDay: true, startTime: nil, endTime: nil))
      } else {
        let start = event.start < dayStart ? "00:00" : time(event.start, calendar: calendar)
        let end = event.end >= dayEnd ? "24:00" : time(event.end, calendar: calendar)
        slots.append(AgendaSlot(event: event, allDay: false, startTime: start, endTime: end))
      }
    }
    return slots.sorted { a, b in
      if a.allDay != b.allDay { return a.allDay }
      if a.allDay { return a.event.title.localizedStandardCompare(b.event.title) == .orderedAscending }
      return (a.startTime!, a.endTime!, a.event.title) < (b.startTime!, b.endTime!, b.event.title)
    }
  }

  /// The day "por hora": timed events and tasks with a time ("HH:mm"), merged by time. At the same minute
  /// the event comes first; tasks keep the order they're given in. All-day slots are left out (they head the day).
  public static func timeline<TaskRef>(_ slots: [AgendaSlot], tasks: [(ref: TaskRef, time: String)]) -> [AgendaEntry<TaskRef>] {
    let timed = slots.filter { !$0.allDay }
    var entries: [AgendaEntry<TaskRef>] = []
    var e = 0, t = 0
    while e < timed.count || t < tasks.count {
      if t == tasks.count || (e < timed.count && timed[e].startTime! <= tasks[t].time) {
        entries.append(.event(timed[e]))
        e += 1
      } else {
        entries.append(.task(tasks[t].ref))
        t += 1
      }
    }
    return entries
  }

  private static func date(_ day: String, calendar: Calendar) -> Date? {
    let parts = day.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3 else { return nil }
    return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
  }

  private static func time(_ date: Date, calendar: Calendar) -> String {
    let c = calendar.dateComponents([.hour, .minute], from: date)
    return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
  }
}
