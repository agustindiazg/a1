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

/// What the sheet shows and does: the link or the picture, an optional title or note, where to save it, and saving.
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
  /// The link to save; with an image, the page it came from (when the app said).
  var url: URL?
  /// The link's title, or the image's note.
  var title = ""
  var image: PreparedImage?
  private(set) var thumbnail: CGImage?
  /// nil: private (only you see it).
  var projectId: ProjectID?

  var projects: [ShareContext.Project] { context?.projects ?? [] }

  var canSave: Bool {
    switch phase {
    case .editing, .failed: (url != nil || image != nil) && context != nil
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
    // Signed out: nothing can be saved, so don't read a picture for nothing.
    guard context != nil else { return phase = .editing }
    for provider in items.flatMap({ $0.attachments ?? [] }) where image == nil {
      image = await Self.loadImage(provider)
    }
    thumbnail = image.flatMap { ImageDecoder.thumbnail($0.data, maxPixel: 900) }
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
      if url != nil {
        // An image's note is yours to write: the page's title isn't one.
        if image != nil { break }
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
    guard canSave, let context else { return }
    phase = .saving
    UserDefaults.standard.set(projectId ?? 0, forKey: Self.lastProjectKey)
    let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
    if let image {
      await save(image, note: trimmed, with: context.makeClient())
    } else if let url {
      await save(url, title: trimmed, in: context)
    }
    guard case .saved = phase else { return }
    try? await Task.sleep(for: .milliseconds(900))
    done()
  }

  /// Offline there's no queue for pictures: the sheet stays open and offers to try again.
  private func save(_ image: PreparedImage, note: String, with client: APIClient) async {
    do {
      _ = try await client.uploadImage(
        image, caption: note.isEmpty ? nil : String(note.prefix(SavedImage.captionMax)),
        sourceUrl: url?.absoluteString, projectId: projectId
      )
      phase = .saved(queued: false)
    } catch {
      phase = .failed(imageErrorMessage(error))
    }
  }

  private func save(_ url: URL, title trimmed: String, in context: ShareContext) async {
    let name = trimmed.isEmpty ? nil : String(trimmed.prefix(200))
    do {
      _ = try await context.makeClient().createLink(url: url.absoluteString, title: name, projectId: projectId)
      phase = .saved(queued: false)
    } catch APIError.unauthorized {
      phase = .failed("Tu sesión venció. Abrí A1 e iniciá sesión de nuevo.")
    } catch let APIError.http(_, message) {
      phase = .failed(message)
    } catch {
      // Offline or the server is unreachable: the app sends it next time it opens.
      bridge.addPending(PendingLink(url: url.absoluteString, title: name, projectId: projectId))
      phase = .saved(queued: true)
    }
  }

  /// Read from the file the other app hands over, scaled down as it's decoded: a full photo doesn't fit in
  /// an extension's memory. Some apps (a screenshot being edited) only pass a UIImage.
  private static func loadImage(_ provider: NSItemProvider) async -> PreparedImage? {
    guard provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) else { return nil }
    let fromFile: PreparedImage? = await withCheckedContinuation { continuation in
      _ = provider.loadFileRepresentation(forTypeIdentifier: UTType.image.identifier) { file, _ in
        // The file is gone once this returns.
        continuation.resume(returning: file.flatMap { PreparedImage(contentsOf: $0) })
      }
    }
    if let fromFile { return fromFile }
    guard provider.canLoadObject(ofClass: UIImage.self) else { return nil }
    return await withCheckedContinuation { continuation in
      _ = provider.loadObject(ofClass: UIImage.self) { object, _ in
        continuation.resume(returning: (object as? UIImage)?.jpegData(compressionQuality: 0.95).flatMap { PreparedImage($0) })
      }
    }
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
