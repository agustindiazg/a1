import A1Kit
import Foundation

/// Where the widgets get your tasks: the server, signed in with the session the app leaves in the shared
/// keychain group (like the Share extension). The last answer is kept so a widget still shows something
/// offline, and a task checked in a widget shows checked right away.
enum WidgetData {
  enum Result {
    case signedOut
    case ready(Snapshot)
  }

  static func client() -> APIClient? { ShareBridge.main.loadContext()?.makeClient() }

  /// From the server, else the last one fetched.
  static func load() async -> Result {
    guard let client = client() else { return .signedOut }
    do {
      let snapshot = try await client.state()
      save(snapshot)
      return .ready(snapshot)
    } catch APIError.unauthorized {
      return .signedOut
    } catch {
      return cached().map(Result.ready) ?? .signedOut
    }
  }

  /// Checks or unchecks a task on the server, and in the kept copy so the widget redraws with it.
  static func setDone(_ id: TaskID, _ done: Bool) async throws {
    guard let client = client() else { return }
    _ = try await client.updateTask(id: id, TaskPatch(done: done))
    if var snapshot = cached(), let i = snapshot.tasks.firstIndex(where: { $0.id == id }) {
      snapshot.tasks[i].done = done
      snapshot.tasks[i].updatedAt = Date.now.timeIntervalSince1970 * 1000
      save(snapshot)
    }
  }

  // MARK: kept copy

  private static var file: URL {
    FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appending(path: "a1-widget-state.json")
  }

  static func cached() -> Snapshot? {
    (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Snapshot.self, from: $0) }
  }

  private static func save(_ snapshot: Snapshot) {
    if let data = try? JSONEncoder().encode(snapshot) { try? data.write(to: file, options: .atomic) }
  }
}
