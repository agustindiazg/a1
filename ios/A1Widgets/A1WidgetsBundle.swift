import SwiftUI
import WidgetKit

/// A1's widget extension. For now only the Session's Live Activity; the Hoy widget and the controls come next.
@main
struct A1WidgetsBundle: WidgetBundle {
  var body: some Widget {
    SessionLiveActivityWidget()
  }
}
