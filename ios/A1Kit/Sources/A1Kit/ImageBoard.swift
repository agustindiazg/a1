import CoreGraphics
import Foundation

/// Where an image is on the Canvas (web: SavedImage.board): its top left corner. A higher `z` is above.
public struct BoardPlace: Codable, Hashable, Sendable {
  public var x: Double
  public var y: Double
  public var z: Double

  public init(x: Double, y: Double, z: Double) { (self.x, self.y, self.z) = (x, y, z) }
}

public struct BoardPosition: Codable, Hashable, Sendable, Identifiable {
  public var id: ImageID
  public var x: Double
  public var y: Double
  public var z: Double

  public init(id: ImageID, x: Double, y: Double, z: Double) { (self.id, self.x, self.y, self.z) = (id, x, y, z) }
  var place: BoardPlace { BoardPlace(x: x, y: y, z: z) }
}

/// Without `z` it goes on top.
public struct BoardMove: Encodable, Hashable, Sendable {
  public var id: ImageID
  public var x: Double
  public var y: Double
  public var z: Double?

  public init(id: ImageID, x: Double, y: Double, z: Double? = nil) { (self.id, self.x, self.y, self.z) = (id, x, y, z) }
}

struct BoardChange: Decodable, Sendable {
  var projectId: ProjectID?
  var positions: [BoardPosition]
}

extension APIClient {
  func moveOnBoard(_ projectId: ProjectID?, _ images: [BoardMove]) async throws -> BoardChange {
    struct Body: Encodable { var projectId: ProjectID?; var images: [BoardMove] }
    return try await send("POST", "/api/image-board/move", body: Body(projectId: projectId, images: images))
  }

  /// All the board's images, or only some.
  func arrangeBoard(_ projectId: ProjectID?, imageIds: [ImageID]?) async throws -> BoardChange {
    struct Body: Encodable { var projectId: ProjectID?; var imageIds: [ImageID]? }
    return try await send("POST", "/api/image-board/arrange", body: Body(projectId: projectId, imageIds: imageIds))
  }
}

/// Which places are newer than the list being loaded, and which are on their way to the server.
struct BoardMoves {
  /// Goes up with every change and every request, to tell which came first.
  private var clock = 0
  private var since: [ImageID: Int] = [:]
  private var sending: [ImageID: Int] = [:]
  /// One request at a time, so they arrive in order.
  var last: Task<[BoardPosition]?, Never>?

  mutating func asked() -> Int { clock += 1; return clock }

  mutating func changed(_ ids: some Sequence<ImageID>) {
    clock += 1
    for id in ids { since[id] = clock }
  }

  mutating func started(_ ids: [ImageID]) { for id in ids { sending[id, default: 0] += 1 } }

  mutating func settled(_ ids: [ImageID]) {
    for id in ids {
      let left = (sending[id] ?? 1) - 1
      sending[id] = left > 0 ? left : nil
    }
  }

  /// Until its move is answered, what arrives live is older than what you see.
  func isSending(_ id: ImageID) -> Bool { sending[id] != nil }

  /// The place on screen stays if it changed after `asked`.
  func keeps(_ id: ImageID, since asked: Int) -> Bool { isSending(id) || (since[id] ?? 0) > asked }
}

extension AppStore {
  func show(_ positions: [BoardPosition]) {
    let places = Dictionary(positions.map { ($0.id, $0.place) }) { $1 }
    guard var changed = images else { return }
    for i in changed.indices { if let place = places[changed[i].id] { changed[i].board = place } }
    images = changed
    boardMoves.changed(places.keys)
  }

  /// An `image-board` event.
  func boardChanged(_ positions: [BoardPosition]) { show(positions.filter { !boardMoves.isSending($0.id) }) }

  /// Moves images on the Canvas, at once. The task gives where the server left them, or nil if it refused: they go back.
  @discardableResult
  public func moveOnBoard(_ projectId: ProjectID?, _ moves: [BoardMove]) -> Task<[BoardPosition]?, Never> {
    let ids = Set(moves.map(\.id))
    let before = images(in: projectId).filter { ids.contains($0.id) }.map(\.position)
    let top = images(in: projectId).map(\.position.z).max() ?? 0
    show(moves.enumerated().map { i, move in BoardPosition(id: move.id, x: move.x, y: move.y, z: move.z ?? top + Double(i) + 1) })
    return sendBoard(before) { [api] in try await api.moveOnBoard(projectId, moves) }
  }

  /// Lines up everything on a board (for everyone who sees it), or only some images.
  @discardableResult
  public func tidyBoard(_ projectId: ProjectID?, only ids: [ImageID]? = nil) -> Task<[BoardPosition]?, Never> {
    sendBoard([]) { [api] in try await api.arrangeBoard(projectId, imageIds: ids) }
  }

  private func sendBoard(
    _ before: [BoardPosition], _ request: @escaping @Sendable () async throws -> BoardChange
  ) -> Task<[BoardPosition]?, Never> {
    let ids = before.map(\.id)
    let previous = boardMoves.last
    boardMoves.started(ids)
    let task = Task { () -> [BoardPosition]? in
      _ = await previous?.value
      do {
        let positions = try await request().positions
        boardMoves.settled(ids)
        boardChanged(positions)
        return positions
      } catch {
        boardMoves.settled(ids)
        boardChanged(before)
        reloadImages() // it may be gone, or moved by someone else
        fail(error)
        return nil
      }
    }
    boardMoves.last = task
    return task
  }
}

extension SavedImage {
  /// On the Canvas every image is this wide (web: BOARD_WIDTH).
  public static let boardWidth = 250.0

  public var position: BoardPosition { BoardPosition(id: id, x: board?.x ?? 0, y: board?.y ?? 0, z: board?.z ?? 0) }

  public var boardBox: CGRect {
    CGRect(x: board?.x ?? 0, y: board?.y ?? 0, width: Self.boardWidth, height: Self.boardWidth / aspectRatio)
  }
}

/// What the screen shows of a board: its point `p` is on screen at `p * zoom + (x, y)`. The web has the same rules
/// (`web/src/lib/image-board.ts`).
public struct BoardCamera: Equatable, Sendable {
  public var x: Double
  public var y: Double
  public var zoom: Double

  public static let zooms = 0.08...2.5
  /// Opening the board never shows images smaller than this, even if it doesn't fit whole.
  static let startZoom = 0.42
  static let fitZoom = 1.2
  static let margin = 24.0

  public init(x: Double = 0, y: Double = 0, zoom: Double = 1) { (self.x, self.y, self.zoom) = (x, y, zoom) }

  public func onBoard(_ point: CGPoint) -> CGPoint { CGPoint(x: (point.x - x) / zoom, y: (point.y - y) / zoom) }

  public func onBoard(_ rect: CGRect) -> CGRect {
    CGRect(origin: onBoard(rect.origin), size: CGSize(width: rect.width / zoom, height: rect.height / zoom))
  }

  /// Zooms keeping what's under `point` in place.
  public func zoomed(by factor: Double, at point: CGPoint) -> BoardCamera {
    let board = onBoard(point)
    let zoom = min(Self.zooms.upperBound, max(Self.zooms.lowerBound, zoom * factor))
    return BoardCamera(x: point.x - board.x * zoom, y: point.y - board.y * zoom, zoom: zoom)
  }

  /// Everything, in the middle of the screen.
  public static func fitting(_ all: CGRect, in screen: CGSize) -> BoardCamera {
    guard all.width > 0, all.height > 0 else { return BoardCamera() }
    let room = min((screen.width - margin * 2) / all.width, (screen.height - margin * 2) / all.height)
    let zoom = max(zooms.lowerBound, min(fitZoom, room))
    return BoardCamera(
      x: (screen.width - all.width * zoom) / 2 - all.minX * zoom, y: (screen.height - all.height * zoom) / 2 - all.minY * zoom, zoom: zoom)
  }

  /// Where a board opens: everything if it can be seen, or else its top left corner.
  public static func opening(_ all: CGRect, in screen: CGSize) -> BoardCamera {
    let fit = fitting(all, in: screen)
    if fit.zoom >= startZoom { return fit }
    let start = { (from: Double, length: Double, room: Double) in
      length * startZoom + margin * 2 > room ? margin - from * startZoom : (room - length * startZoom) / 2 - from * startZoom
    }
    return BoardCamera(x: start(all.minX, all.width, screen.width), y: start(all.minY, all.height, screen.height), zoom: startZoom)
  }
}

/// What you did on a board during this visit, to go back on it.
public struct BoardHistory: Sendable {
  struct Step: Sendable {
    let id: Int
    let before: [BoardPosition]
    /// Nil until the server answers.
    var after: [BoardPosition]?
  }

  private var done: [Step] = []
  private var undone: [Step] = []
  private var next = 0

  public init() {}

  public var canUndo: Bool { done.last?.after != nil }
  public var canRedo: Bool { !undone.isEmpty }

  /// Kept from now, in the order things were done. Pass what it returns to `answered`.
  public mutating func record(_ before: [BoardPosition]) -> Int {
    next += 1
    done.append(Step(id: next, before: before))
    undone = []
    return next
  }

  /// Nil: the server refused it, so there's nothing to go back on.
  public mutating func answered(_ step: Int, _ after: [BoardPosition]?) {
    guard let i = done.firstIndex(where: { $0.id == step }) else { return }
    if let after { done[i].after = after } else { done.remove(at: i) }
  }

  /// `moves` leaves out images that somebody moved since; `skipped` says there were some.
  public mutating func undo(_ images: [SavedImage]) -> (moves: [BoardMove], skipped: Bool)? {
    guard let step = done.last, let after = step.after else { return nil }
    done.removeLast()
    undone.append(step)
    return Self.moves(from: after, to: step.before, images)
  }

  public mutating func redo(_ images: [SavedImage]) -> (moves: [BoardMove], skipped: Bool)? {
    guard let step = undone.popLast(), let after = step.after else { return nil }
    done.append(step)
    return Self.moves(from: step.before, to: after, images)
  }

  private static func moves(from: [BoardPosition], to: [BoardPosition], _ images: [SavedImage]) -> (moves: [BoardMove], skipped: Bool) {
    let now = Dictionary(uniqueKeysWithValues: images.map { ($0.id, $0.position) })
    let left = Dictionary(from.map { ($0.id, $0) }) { $1 }
    let moves = to.filter { position in
      guard let now = now[position.id], let left = left[position.id] else { return false }
      return now.x == left.x && now.y == left.y
    }
    return (moves.map { BoardMove(id: $0.id, x: $0.x, y: $0.y, z: $0.z) }, moves.count < to.count)
  }
}
