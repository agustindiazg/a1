import CoreGraphics
import Foundation
import Observation

/// The picture being added in "Nueva imagen" and what goes with it. It outlives the form, so changing "+" to a
/// task and back keeps it.
@MainActor @Observable
public final class ImageDraft {
  public private(set) var prepared: PreparedImage?
  public private(set) var thumbnail: CGImage?
  public private(set) var preparing = false
  public var error: String?
  public var caption = ""
  public var projectId: ProjectID?
  /// The form sets the starting project only once.
  public var started = false
  /// Counts the pictures chosen: only the last one may show, however long each takes to prepare.
  private var choice = 0

  public init() {}

  /// Call before reading a picture; pass what it returns to `show`.
  public func startPreparing() -> Int {
    choice += 1
    preparing = true
    error = nil
    return choice
  }

  /// Nil is a picture that couldn't be read: the one chosen before stays.
  public func show(_ image: PreparedImage?, choice mine: Int) {
    guard mine == choice else { return }
    preparing = false
    guard let image else { return error = "No se pudo abrir esa imagen." }
    error = nil
    prepared = image
    thumbnail = ImageDecoder.thumbnail(image.data, maxPixel: 900)
  }

  /// Reads and scales the picture down off the main thread.
  public func prepare(_ read: @escaping @Sendable () async throws -> PreparedImage?) {
    let mine = startPreparing()
    Task {
      show(await Task.detached { try? await read() }.value, choice: mine)
    }
  }

  /// Back to no picture, also if one was being read. The note stays.
  public func removeImage() {
    choice += 1
    preparing = false
    error = nil
    prepared = nil
    thumbnail = nil
  }
}
