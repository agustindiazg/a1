import Foundation
import Testing
@testable import A1Kit

@Suite struct AgendaTests {
  private let cal: Calendar = {
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = TimeZone(identifier: "America/Argentina/Buenos_Aires")!
    return cal
  }()
  private let blue = AgendaColor(red: 0, green: 0, blue: 1)

  private func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
    cal.date(from: DateComponents(year: 2026, month: 12, day: day, hour: hour, minute: minute))!
  }

  private func event(_ title: String, _ start: Date, _ end: Date, allDay: Bool = false) -> AgendaEvent {
    AgendaEvent(id: title, title: title, start: start, end: end, isAllDay: allDay, calendarId: "c", color: blue)
  }

  @Test func showsTheDaysEventsAllDayFirstThenByTime() {
    let events = [
      event("Revisión", at(11, 15), at(11, 16, 30)),
      event("Daily", at(11, 10), at(11, 10, 30)),
      event("Cumpleaños", at(11, 0), at(11, 23, 59), allDay: true),
      event("Ayer", at(10, 9), at(10, 10)),
      event("Mañana", at(12, 9), at(12, 10)),
    ]
    let slots = AgendaDay.slots(events, on: "2026-12-11", calendar: cal)
    #expect(slots.map(\.event.title) == ["Cumpleaños", "Daily", "Revisión"])
    #expect(slots[0].allDay && slots[0].startTime == nil)
    #expect(slots[1].startTime == "10:00" && slots[1].endTime == "10:30")
    #expect(slots[2].startTime == "15:00" && slots[2].endTime == "16:30")
  }

  @Test func eventsThatCrossMidnightShowOnEachDay() {
    let party = event("Fiesta", at(11, 22), at(12, 2))
    let trip = event("Viaje", at(10, 18), at(13, 9))
    let firstDay = AgendaDay.slots([party, trip], on: "2026-12-11", calendar: cal)
    #expect(firstDay.map(\.event.title) == ["Viaje", "Fiesta"])
    #expect(firstDay[0].allDay) // covers the whole day
    #expect(firstDay[1].startTime == "22:00" && firstDay[1].endTime == "24:00")

    let nextDay = AgendaDay.slots([party, trip], on: "2026-12-12", calendar: cal)
    #expect(nextDay.map(\.event.title) == ["Viaje", "Fiesta"])
    #expect(nextDay[1].startTime == "00:00" && nextDay[1].endTime == "02:00")

    let lastDay = AgendaDay.slots([trip], on: "2026-12-13", calendar: cal)
    #expect(lastDay.first?.startTime == "00:00" && lastDay.first?.endTime == "09:00")
  }

  @Test func anEventEndingAtMidnightStaysOnItsDay() {
    let late = event("Cierre", at(11, 23), at(12, 0))
    #expect(AgendaDay.slots([late], on: "2026-12-11", calendar: cal).count == 1)
    #expect(AgendaDay.slots([late], on: "2026-12-12", calendar: cal).isEmpty)
    let reminder = event("Aviso", at(12, 0), at(12, 0))
    #expect(AgendaDay.slots([reminder], on: "2026-12-12", calendar: cal).first?.startTime == "00:00")
    #expect(AgendaDay.slots([reminder], on: "2026-12-11", calendar: cal).isEmpty)
  }

  @Test func timelineMergesEventsAndTimedTasksByTime() {
    let slots = AgendaDay.slots([
      event("Cumpleaños", at(11, 0), at(11, 23, 59), allDay: true),
      event("Daily", at(11, 10), at(11, 10, 30)),
      event("Revisión", at(11, 15), at(11, 16, 30)),
    ], on: "2026-12-11", calendar: cal)
    let entries = AgendaDay.timeline(slots, tasks: [(ref: 1, time: "09:00"), (ref: 2, time: "10:00"), (ref: 3, time: "11:00"), (ref: 4, time: "18:00")])
    let labels = entries.map { entry -> String in
      switch entry {
      case .event(let slot): slot.event.title
      case .task(let id): "#\(id)"
      }
    }
    // The all-day event isn't in the timeline; at 10:00 the event goes before the task.
    #expect(labels == ["#1", "Daily", "#2", "#3", "Revisión", "#4"])
  }
}
