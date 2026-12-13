#if os(iOS)
import A1Kit
import EventKit
import EventKitUI
import SwiftUI

/// How Plan shows a day's events.
enum AgendaLayout: String, CaseIterable, Identifiable {
  /// Events and timed tasks in one list, by time (the default: plan the day around what's fixed).
  case timeline
  /// The events in their own section, above the day's tasks.
  case separate

  var id: String { rawValue }
}

/// A calendar the agenda can show, for the picker in Ajustes › Calendario.
struct AgendaCalendar: Identifiable, Hashable {
  var id: String
  var title: String
  var color: AgendaColor
}

/// The device's calendars (EventKit), shown read-only in Plan. Opt-in from Ajustes › Calendario, which is where
/// the permission is asked. Everything stays on this device: the choices in UserDefaults, the events in EventKit.
/// UI tests launch with `-uiTestAgenda` for a few made-up events instead (no permission prompt).
@MainActor @Observable
final class CalendarAgenda {
  static let shared = CalendarAgenda()

  static let enabledKey = "a1.agenda.enabled"
  static let layoutKey = "a1.agenda.layout"
  static let hiddenKey = "a1.agenda.hidden"

  /// The user turned it on (the permission may still have been taken away since, in iOS Settings).
  private(set) var enabled: Bool
  var layout: AgendaLayout {
    didSet { UserDefaults.standard.set(layout.rawValue, forKey: Self.layoutKey) }
  }
  /// Calendars the user unticked. Stored as hidden rather than shown, so a calendar added later shows.
  private(set) var hidden: Set<String>
  /// Bumped when the system's calendars change, so what's on screen is read again.
  private(set) var version = 0

  private let eventStore = EKEventStore()
  private let fake: Bool
  @ObservationIgnored private var cache: [String: [AgendaSlot]] = [:]
  @ObservationIgnored private var cacheVersion = -1
  /// The EventKit events behind the slots on screen, by slot id, to open one.
  @ObservationIgnored private var ekEvents: [String: EKEvent] = [:]

  private init() {
    let defaults = UserDefaults.standard
    #if DEBUG
    fake = CommandLine.arguments.contains("-uiTestAgenda")
    #else
    fake = false
    #endif
    enabled = defaults.object(forKey: Self.enabledKey) as? Bool ?? fake
    layout = AgendaLayout(rawValue: defaults.string(forKey: Self.layoutKey) ?? "") ?? .timeline
    hidden = Set(defaults.stringArray(forKey: Self.hiddenKey) ?? [])
    NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: eventStore, queue: .main) { _ in
      MainActor.assumeIsolated { CalendarAgenda.shared.version += 1 }
    }
  }

  var status: EKAuthorizationStatus { EKEventStore.authorizationStatus(for: .event) }
  /// The access was refused or taken away: only iOS Settings can give it back.
  var isDenied: Bool { !fake && (status == .denied || status == .restricted || status == .writeOnly) }
  /// Plan shows events.
  var isOn: Bool { enabled && (fake || status == .fullAccess) }

  /// Turns the agenda on or off; turning it on asks for access the first time. Returns whether it's on.
  @discardableResult
  func setEnabled(_ on: Bool) async -> Bool {
    if on, !fake, status == .notDetermined {
      _ = try? await eventStore.requestFullAccessToEvents()
    }
    enabled = on && (fake || status == .fullAccess)
    UserDefaults.standard.set(enabled, forKey: Self.enabledKey)
    version += 1
    return enabled
  }

  func setShown(_ calendarId: String, _ shown: Bool) {
    if shown { hidden.remove(calendarId) } else { hidden.insert(calendarId) }
    UserDefaults.standard.set(Array(hidden), forKey: Self.hiddenKey)
    version += 1
  }

  /// The calendars to pick from, grouped by account ("Google", "iCloud"…), accounts and calendars by name.
  func calendarGroups() -> [(account: String, calendars: [AgendaCalendar])] {
    if fake { return Self.fakeCalendars }
    _ = version
    let byAccount = Dictionary(grouping: eventStore.calendars(for: .event)) { $0.source?.title ?? "Otros" }
    return byAccount
      .map { account, calendars in
        (account, calendars
          .map { AgendaCalendar(id: $0.calendarIdentifier, title: $0.title, color: Self.color($0.cgColor)) }
          .sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending })
      }
      .sorted { $0.account.localizedStandardCompare($1.account) == .orderedAscending }
  }

  /// The events that show on `day` ("yyyy-MM-dd"), from the calendars the user picked. Read once per day
  /// until something changes; reading `version` here makes the view showing them follow those changes.
  func slots(on day: String) -> [AgendaSlot] {
    let current = version
    guard isOn else { return [] }
    if cacheVersion != current {
      cache = [:]
      ekEvents = [:]
      cacheVersion = current
    }
    if let hit = cache[day] { return hit }
    let events: [AgendaEvent]
    if fake {
      events = Self.fakeEvents().filter { !hidden.contains($0.calendarId) }
    } else {
      events = fetch(day)
    }
    let slots = AgendaDay.slots(events, on: day)
    cache[day] = slots
    return slots
  }

  /// The EventKit event behind a slot, for Apple's event screen. Nil for the made-up UI-test events.
  func ekEvent(_ slotId: String) -> EKEvent? { ekEvents[slotId] }

  private func fetch(_ day: String) -> [AgendaEvent] {
    guard let start = DueDates.date(day),
          let end = Calendar.current.date(byAdding: .day, value: 1, to: start) else { return [] }
    let calendars = eventStore.calendars(for: .event).filter { !hidden.contains($0.calendarIdentifier) }
    guard !calendars.isEmpty else { return [] }
    let predicate = eventStore.predicateForEvents(withStart: start, end: end, calendars: calendars)
    return eventStore.events(matching: predicate).map { ek in
      let id = "\(ek.calendarItemIdentifier)|\(ek.startDate.timeIntervalSince1970)"
      ekEvents[id] = ek
      let location = ek.location?.trimmingCharacters(in: .whitespacesAndNewlines)
      return AgendaEvent(
        id: id,
        title: ek.title?.isEmpty == false ? ek.title : "Sin título",
        location: location?.isEmpty == false ? location : nil,
        start: ek.startDate,
        end: ek.endDate,
        isAllDay: ek.isAllDay,
        calendarId: ek.calendar.calendarIdentifier,
        color: Self.color(ek.calendar.cgColor)
      )
    }
  }

  private static func color(_ cgColor: CGColor?) -> AgendaColor {
    var r: CGFloat = 0.5, g: CGFloat = 0.5, b: CGFloat = 0.5, a: CGFloat = 1
    if let cgColor { UIColor(cgColor: cgColor).getRed(&r, green: &g, blue: &b, alpha: &a) }
    return AgendaColor(red: r, green: g, blue: b)
  }

  // MARK: UI tests

  private static let fakeCalendars: [(account: String, calendars: [AgendaCalendar])] = [
    ("Google", [
      AgendaCalendar(id: "work", title: "Trabajo", color: AgendaColor(red: 0.26, green: 0.52, blue: 0.96)),
      AgendaCalendar(id: "birthdays", title: "Cumpleaños", color: AgendaColor(red: 0.04, green: 0.5, blue: 0.26)),
    ]),
  ]

  /// Today: an all-day birthday, a stand-up at 10:00 and a review at 15:00. Tomorrow: a call at 09:00.
  private static func fakeEvents() -> [AgendaEvent] {
    let cal = Calendar.current
    let today = cal.startOfDay(for: .now)
    func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
      cal.date(byAdding: DateComponents(day: day, hour: hour, minute: minute), to: today)!
    }
    let work = fakeCalendars[0].calendars[0], birthdays = fakeCalendars[0].calendars[1]
    return [
      AgendaEvent(id: "f1", title: "Cumpleaños de Sofi", start: today, end: at(0, 23, 59), isAllDay: true,
                  calendarId: birthdays.id, color: birthdays.color),
      AgendaEvent(id: "f2", title: "Daily del estudio", location: "Google Meet", start: at(0, 10), end: at(0, 10, 30),
                  calendarId: work.id, color: work.color),
      AgendaEvent(id: "f3", title: "Revisión con cliente", location: "Oficina", start: at(0, 15), end: at(0, 16, 30),
                  calendarId: work.id, color: work.color),
      AgendaEvent(id: "f4", title: "Llamada con proveedor", start: at(1, 9), end: at(1, 9, 45),
                  calendarId: work.id, color: work.color),
    ]
  }
}

extension AgendaColor {
  var color: Color { Color(red: red, green: green, blue: blue) }
}

// MARK: - Rows

/// The header of the events' own section ("Agenda aparte", and Hoy when it isn't sorted by time).
struct AgendaSectionHeader: View {
  let count: Int

  var body: some View {
    HStack {
      Label("Agenda", systemImage: "calendar")
      Spacer()
      Text("\(count)").monospacedDigit()
    }
    .textCase(nil)
  }
}

/// An event in Plan: its time, a bar in its calendar's color where a task has its checkbox (it isn't a task to
/// complete), and its title. Laid out like `TaskRow` with a leading time, so events and tasks line up.
/// A tap opens Apple's event screen.
struct AgendaEventRow: View {
  @AppStorage("a1.density") private var densityRaw = AppDensity.comfortable.rawValue
  let slot: AgendaSlot
  let onOpen: () -> Void

  var body: some View {
    let vPad: CGFloat = densityRaw == AppDensity.compact.rawValue ? 8 : 11
    Button(action: onOpen) {
      HStack(alignment: .top, spacing: 0) {
        times
          .frame(width: 48, alignment: .leading)
          .padding(.leading, 16)
          .padding(.top, 2)
        RoundedRectangle(cornerRadius: 2)
          .fill(slot.event.color.color)
          .frame(width: 4)
          .frame(width: 24)
          .frame(minHeight: 22)
          .padding(.horizontal, 12)
        VStack(alignment: .leading, spacing: 3) {
          Text(slot.event.title)
            .foregroundStyle(.primary)
            .fixedSize(horizontal: false, vertical: true)
          if let location = slot.event.location {
            Text(location)
              .font(.caption)
              .foregroundStyle(.secondary)
              .lineLimit(1)
          }
        }
        .padding(.top, 1)
        .frame(maxWidth: .infinity, alignment: .leading)
        .alignmentGuide(.listRowSeparatorLeading) { d in d[.leading] }
        .padding(.trailing, 16)
      }
      .padding(.vertical, vPad)
      .fixedSize(horizontal: false, vertical: true)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .listRowInsets(EdgeInsets())
    .listRowBackground(Color.a1CardBackground)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(accessibilityText)
    .accessibilityHint("Evento del calendario")
    .accessibilityAddTraits(.isButton)
    .accessibilityIdentifier("agenda.event")
  }

  @ViewBuilder private var times: some View {
    if slot.allDay {
      Text("Todo el día")
        .font(.caption.weight(.semibold))
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    } else {
      VStack(alignment: .leading, spacing: 1) {
        Text(slot.startTime ?? "")
          .font(.subheadline.weight(.semibold))
          .monospacedDigit()
        Text(slot.endTime ?? "")
          .font(.caption)
          .monospacedDigit()
          .foregroundStyle(.secondary)
      }
    }
  }

  private var accessibilityText: String {
    let when = slot.allDay ? "todo el día" : "de \(slot.startTime ?? "") a \(slot.endTime ?? "")"
    return [slot.event.title, when, slot.event.location].compactMap { $0 }.joined(separator: ", ")
  }
}

/// An event to open in Apple's event screen.
struct OpenAgendaEvent: Identifiable {
  let id: String
  let event: EKEvent
}

/// Apple's screen for one event (details, and a way to open it in Calendario), read-only.
struct AgendaEventSheet: UIViewControllerRepresentable {
  let event: EKEvent
  let onDone: () -> Void

  func makeUIViewController(context: Context) -> UINavigationController {
    let controller = EKEventViewController()
    controller.event = event
    controller.allowsEditing = false
    controller.allowsCalendarPreview = true
    controller.delegate = context.coordinator
    return UINavigationController(rootViewController: controller)
  }

  func updateUIViewController(_ controller: UINavigationController, context: Context) {}

  func makeCoordinator() -> Coordinator { Coordinator(onDone: onDone) }

  final class Coordinator: NSObject, EKEventViewDelegate {
    let onDone: () -> Void
    init(onDone: @escaping () -> Void) { self.onDone = onDone }
    func eventViewController(_ controller: EKEventViewController, didCompleteWith action: EKEventViewAction) {
      onDone()
    }
  }
}

// MARK: - Ajustes › Calendario

struct CalendarSettingsView: View {
  @State private var agenda = CalendarAgenda.shared
  @State private var asking = false
  @Environment(\.openURL) private var openURL

  var body: some View {
    List {
      Section {
        Toggle(isOn: Binding(
          get: { agenda.isOn },
          set: { on in
            asking = true
            Task {
              await agenda.setEnabled(on)
              asking = false
            }
          }
        )) {
          Label { Text("Mostrar eventos en Próximos") } icon: { Image(systemName: "calendar") }
        }
        .disabled(asking)
        .accessibilityIdentifier("agenda.toggle")
        if agenda.isDenied {
          Button("Permitir acceso en Ajustes del iPhone") {
            if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
          }
        }
      } footer: {
        if agenda.isDenied {
          Text("A1 no tiene acceso a tus calendarios. Podés dárselo en Ajustes del iPhone › Apps › A1 › Calendarios.")
        } else {
          Text("Tus eventos se ven en Próximos, en la vista de calendario. Se leen de los calendarios de este iPhone: A1 no los guarda ni los manda a ningún lado.")
        }
      }

      if agenda.isOn {
        Section {
          Picker("Cómo se muestra el día", selection: $agenda.layout) {
            VStack(alignment: .leading, spacing: 2) {
              Text("Todo junto, por hora")
              Text("Eventos y tareas con hora, intercalados").font(.footnote).foregroundStyle(.secondary)
            }
            .tag(AgendaLayout.timeline)
            VStack(alignment: .leading, spacing: 2) {
              Text("Agenda aparte")
              Text("Los eventos en una sección arriba de las tareas").font(.footnote).foregroundStyle(.secondary)
            }
            .tag(AgendaLayout.separate)
          }
          .pickerStyle(.inline)
          .labelsHidden()
        } header: {
          Text("Cómo se muestra el día")
        }

        ForEach(agenda.calendarGroups(), id: \.account) { group in
          Section(group.account) {
            ForEach(group.calendars) { calendar in
              let shown = !agenda.hidden.contains(calendar.id)
              Button {
                agenda.setShown(calendar.id, !shown)
              } label: {
                HStack(spacing: 14) {
                  Circle().fill(calendar.color.color).frame(width: 12, height: 12)
                  Text(calendar.title).foregroundStyle(.primary)
                  Spacer()
                  if shown {
                    Image(systemName: "checkmark")
                      .font(.body.weight(.semibold))
                      .foregroundStyle(Color.accentColor)
                  }
                }
                .contentShape(Rectangle())
              }
              .buttonStyle(.plain)
              .accessibilityAddTraits(shown ? .isSelected : [])
            }
          }
        }

        Section {} footer: {
          Text("¿No aparece tu cuenta de Google? Agregala en Ajustes del iPhone › Apps › Calendario › Cuentas del calendario.")
        }
      }
    }
    .a1ListStyle()
    .navigationTitle("Calendario")
    .inlineNavigationTitle()
  }
}
#endif
