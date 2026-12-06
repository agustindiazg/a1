import A1Kit
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The share sheet's "A1": hosts `ShareView` and hands it what was shared.
@objc(ShareViewController)
final class ShareViewController: UIViewController {
  private lazy var model = ShareModel(
    bridge: .main,
    done: { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) },
    cancel: { [weak self] in
      self?.extensionContext?.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
    }
  )

  override func viewDidLoad() {
    super.viewDidLoad()
    let host = UIHostingController(rootView: ShareView(model: model))
    addChild(host)
    host.view.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(host.view)
    NSLayoutConstraint.activate([
      host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      host.view.topAnchor.constraint(equalTo: view.topAnchor),
      host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    host.didMove(toParent: self)

    let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
    Task { await model.load(items) }
  }
}

/// What the sheet shows and does: the link, an optional title, where to save it, and saving.
@MainActor @Observable
final class ShareModel {
  enum Phase: Equatable {
    case loading
    case editing
    case saving
    /// `queued`: offline, so it waits for the app.
    case saved(queued: Bool)
    case failed(String)
  }

  private static let lastProjectKey = "a1.share.lastProject"

  let bridge: ShareBridge
  let context: ShareContext?
  let done: () -> Void
  let cancel: () -> Void

  var phase: Phase = .loading
  var url: URL?
  var title = ""
  /// nil: private (only you see it).
  var projectId: ProjectID?

  var projects: [ShareContext.Project] { context?.projects ?? [] }

  var canSave: Bool {
    switch phase {
    case .editing, .failed: url != nil && context != nil
    default: false
    }
  }

  init(bridge: ShareBridge, done: @escaping () -> Void, cancel: @escaping () -> Void) {
    self.bridge = bridge
    context = bridge.loadContext()
    self.done = done
    self.cancel = cancel
    // Where you saved the last one, while that project is still yours.
    let last = UserDefaults.standard.integer(forKey: Self.lastProjectKey)
    projectId = context?.projects.contains { $0.id == last } == true ? last : nil
  }

  func load(_ items: [NSExtensionItem]) async {
    for item in items {
      for provider in item.attachments ?? [] {
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier),
           let found = await Self.loadURL(provider), SharedURL.isWeb(found) {
          url = found
        } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier),
                  let text = await Self.loadText(provider) {
          url = SharedURL.find(in: text)
        }
        if url != nil { break }
      }
      if let url {
        // Safari and others pass the page title alongside the URL.
        let suggested = (item.attributedContentText?.string ?? item.attributedTitle?.string ?? "")
          .trimmingCharacters(in: .whitespacesAndNewlines)
        if !suggested.isEmpty, SharedURL.find(in: suggested) == nil, suggested.count <= 200 { title = suggested }
        break
      }
    }
    phase = .editing
  }

  func save() async {
    guard canSave, let context, let url else { return }
    phase = .saving
    UserDefaults.standard.set(projectId ?? 0, forKey: Self.lastProjectKey)
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let name = trimmed.isEmpty ? nil : String(trimmed.prefix(200))
    do {
      _ = try await context.makeClient().createLink(url: url.absoluteString, title: name, projectId: projectId)
      phase = .saved(queued: false)
    } catch APIError.unauthorized {
      phase = .failed("Tu sesión venció. Abrí A1 e iniciá sesión de nuevo.")
      return
    } catch let APIError.http(_, message) {
      phase = .failed(message)
      return
    } catch {
      // Offline or the server is unreachable: the app sends it next time it opens.
      bridge.addPending(PendingLink(url: url.absoluteString, title: name, projectId: projectId))
      phase = .saved(queued: true)
    }
    try? await Task.sleep(for: .milliseconds(900))
    done()
  }

  private static func loadURL(_ provider: NSItemProvider) async -> URL? {
    await withCheckedContinuation { continuation in
      _ = provider.loadObject(ofClass: URL.self) { url, _ in continuation.resume(returning: url) }
    }
  }

  private static func loadText(_ provider: NSItemProvider) async -> String? {
    await withCheckedContinuation { continuation in
      _ = provider.loadObject(ofClass: String.self) { text, _ in continuation.resume(returning: text) }
    }
  }
}
