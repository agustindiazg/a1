import AppIntents
import SwiftUI
import WidgetKit

// Controls for Centro de control, the lock screen and the Action button: each opens A1 on a place.
// Link starts with the URL you copied (CaptureSheet); Sesión opens the one running, or "Nueva sesión".

struct NewTaskControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    A1Control.configuration(kind: "a1.control.task", title: "Tarea", symbol: "plus.circle", place: .task,
                            description: "Abre A1 para crear una tarea.")
  }
}

struct NewNoteControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    A1Control.configuration(kind: "a1.control.note", title: "Nota", symbol: "doc.text", place: .note,
                            description: "Abre A1 para escribir una nota.")
  }
}

struct NewLinkControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    A1Control.configuration(kind: "a1.control.link", title: "Link", symbol: "link", place: .link,
                            description: "Guarda en A1 el link que copiaste.")
  }
}

struct SessionControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    A1Control.configuration(kind: "a1.control.session", title: "Sesión", symbol: "timer", place: .session,
                            description: "Abre la sesión en curso, o empezá una.")
  }
}

struct TodayControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    A1Control.configuration(kind: "a1.control.today", title: "Hoy", symbol: "calendar", place: .today,
                            description: "Abre Hoy en A1.")
  }
}

@MainActor
enum A1Control {
  static func configuration(
    kind: String, title: LocalizedStringResource, symbol: String, place: A1Place, description: LocalizedStringResource
  ) -> some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: kind) {
      ControlWidgetButton(action: OpenA1Intent(place)) {
        Label(title, systemImage: symbol)
      }
    }
    .displayName(title)
    .description(description)
  }
}
