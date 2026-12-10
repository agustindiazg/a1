import SwiftUI
import WidgetKit

/// A1's widget extension: the list widget (Hoy, a project or a view), the controls (Tarea, Nota, Link,
/// Sesión, Hoy) and the Session's Live Activity.
@main
struct A1WidgetsBundle: WidgetBundle {
  var body: some Widget {
    ListWidget()
    NewTaskControl()
    NewNoteControl()
    NewLinkControl()
    SessionControl()
    TodayControl()
    SessionLiveActivityWidget()
  }
}
