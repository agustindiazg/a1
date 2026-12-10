#if os(iOS)
import A1Kit
import SwiftUI
import WidgetKit

/// Redraws the home-screen widgets when your tasks, projects or views change here (or you sign in or out).
/// The widgets load from the server themselves; this only tells them when. Invisible: put it in a background.
struct WidgetSync: View {
  @Environment(AppStore.self) private var store

  /// Cheap: changes when a task is added, removed or edited (updatedAt), or a list is renamed or recolored.
  private var signature: String {
    guard store.phase == .ready, let me = store.me else { return "\(store.phase)" }
    let latest = store.tasks.values.reduce(0) { max($0, $1.updatedAt) }
    let projects = store.orderedProjects.map { "\($0.id):\($0.name):\($0.icon ?? ""):\($0.color?.rawValue ?? "")" }
    let views = store.customViews.map { "\($0.id):\($0.name):\($0.icon ?? ""):\($0.projectIds)" }
    return "\(me.id)|\(store.tasks.count)|\(latest)|" + (projects + views).joined(separator: "|")
  }

  var body: some View {
    Color.clear
      .task(id: signature) {
        // A burst of changes (a sync, "Pasar todas a Hoy") reloads once.
        try? await Task.sleep(for: .seconds(1))
        guard !Task.isCancelled else { return }
        WidgetCenter.shared.reloadAllTimelines()
      }
  }
}
#endif
