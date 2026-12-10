import SwiftUI
import WidgetKit

/// A1's widget extension: the list widget (Hoy, a project or a view; also on the lock screen), the lock screen's
/// "+", the Session widget, the controls
/// (Tarea, Nota, Link, Sesión, Hoy) and the Session's Live Activity.
@main
struct A1WidgetsBundle: WidgetBundle {
  var body: some Widget {
    ListWidget()
    SessionWidget()
    NewTaskAccessoryWidget()
    NewTaskControl()
    NewNoteControl()
    NewLinkControl()
    SessionControl()
    TodayControl()
    SessionLiveActivityWidget()
  }
}
