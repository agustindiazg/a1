import Foundation

/// The pictures open in the viewer: the ones you were looking at when you opened it, in the order they had (web:
/// `gallery` in images.ts). One added meanwhile doesn't move you. If the one you were on is gone, the next takes its
/// place, or else the one before.
public struct ImageGallery: Sendable, Equatable, Identifiable {
  /// Stays the same as you go through it.
  public let id = UUID()
  public let ids: [ImageID]
  /// Where it was opened from, to go back there.
  public let source: UUID
  public var currentId: ImageID

  public init(_ images: [SavedImage], at current: ImageID, from source: UUID = UUID()) {
    ids = images.map(\.id)
    currentId = current
    self.source = source
  }

  /// The ones still there.
  public func images(in visible: [SavedImage]) -> [SavedImage] {
    let byId = Dictionary(visible.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    return ids.compactMap { byId[$0] }
  }

  /// Where you are in `images(in:)`. Nil when none is left.
  public func index(in images: [SavedImage]) -> Int? {
    let present = Set(images.map(\.id))
    let at = ids.firstIndex(of: currentId) ?? 0
    guard let shown = ids[at...].first(where: present.contains) ?? ids[..<at].last(where: present.contains) else { return nil }
    return images.firstIndex { $0.id == shown }
  }
}
