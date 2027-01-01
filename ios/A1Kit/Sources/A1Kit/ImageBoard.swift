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

/// Where the server left the images of a request, and where they were for it, to undo it.
public struct BoardResult: Decodable, Sendable {
  public var positions: [BoardPosition]
  public var previous: [BoardPosition]
}

extension APIClient {
  func moveOnBoard(_ projectId: ProjectID?, _ images: [BoardMove]) async throws -> BoardResult {
    struct Body: Encodable { var projectId: ProjectID?; var images: [BoardMove] }
    return try await send("POST", "/api/image-board/move", body: Body(projectId: projectId, images: images))
  }

  /// All the board's images, or only some.
  func arrangeBoard(_ projectId: ProjectID?, imageIds: [ImageID]?) async throws -> BoardResult {
    struct Body: Encodable { var projectId: ProjectID?; var imageIds: [ImageID]? }
    return try await send("POST", "/api/image-board/arrange", body: Body(projectId: projectId, imageIds: imageIds))
  }
}

/// Where images are, ahead of the list from the server (web: `image-positions.ts`): moves made here show at once, and
/// other people's arrive live.
struct BoardMoves {
  struct Place {
    var position: BoardPosition
    /// Whose board it's a place on: in another one it means nothing.
    var projectId: ProjectID?
    var since: Int
  }

  /// Moves of an image on their way. Until they're answered, what arrives live waits in `heard`.
  private struct Flight {
    var count = 1
    var base: Place
    var heard: [Place] = []
  }

  /// Goes up with every change and every request, to tell which came first.
  private var clock = 0
  private var known: [ImageID: Place] = [:]
  private var flights: [ImageID: Flight] = [:]
  /// When the list on screen was asked for.
  private var listed = 0
  /// Another one after signing out: what was still waiting belonged to that account.
  let session = UUID()
  /// One request at a time, so they arrive in order.
  var last: Task<BoardResult?, Never>?

  /// Now, to pass to `land`.
  var time: Int { clock }

  mutating func asked() -> Int { clock += 1; return clock }

  /// The place that's newer than what was asked for at `asked`.
  func place(of id: ImageID, in projectId: ProjectID?, since asked: Int) -> BoardPlace? {
    guard let place = known[id], place.projectId == projectId, place.since > asked || flights[id] != nil else { return nil }
    return place.position.place
  }

  /// A list replaces what was known before it was asked for.
  mutating func listed(_ asked: Int) {
    listed = asked
    known = known.filter { $1.since > asked || flights[$0] != nil }
  }

  private mutating func places(_ positions: [BoardPosition], _ projectId: ProjectID?) -> [Place] {
    clock += 1
    return positions.map { Place(position: $0, projectId: projectId, since: clock) }
  }

  mutating func show(_ positions: [BoardPosition], in projectId: ProjectID?) {
    for place in places(positions, projectId) { known[place.position.id] = place }
  }

  mutating func arrived(_ positions: [BoardPosition], in projectId: ProjectID?) {
    for place in places(positions, projectId) {
      let id = place.position.id
      if flights[id] == nil { known[id] = place } else { flights[id]?.heard.append(place) }
    }
  }

  mutating func takeOff(_ images: [SavedImage]) {
    for image in images {
      if flights[image.id] != nil {
        flights[image.id]?.count += 1
      } else {
        flights[image.id] = Flight(base: known[image.id] ?? Place(position: image.position, projectId: image.projectId, since: 0))
      }
    }
  }

  /// `positions` is empty if the server refused: they go back to the last place heard, or the one before.
  /// `sent` is the `time` of the request.
  mutating func land(_ ids: [ImageID], _ positions: [BoardPosition], in projectId: ProjectID?, sent time: Int) {
    let answers = places(positions, projectId)
    let answered = Dictionary(answers.map { ($0.position.id, $0) }) { $1 }
    for id in ids {
      guard var flight = flights[id] else { continue }
      var place = flight.heard.last ?? flight.base
      // Without its own event among them, what was heard came before it.
      if let answer = answered[id], !flight.heard.contains(where: { $0.position == answer.position }) { place = answer }
      flight.count -= 1
      if flight.count > 0 {
        if answered[id] != nil { (flight.base, flight.heard) = (place, []) }
        flights[id] = flight
      } else {
        flights[id] = nil
        known[id] = place
      }
    }
    // Tidying also moves images this device didn't have. What it heard of them meanwhile, live or in a list,
    // stays: if that was from before tidying, tidying's own event is still to come.
    let asked = Set(ids)
    for (id, place) in answered where !asked.contains(id) && flights[id] == nil && max(listed, known[id]?.since ?? 0) <= time { known[id] = place }
  }
}

extension AppStore {
  /// Puts images where `boardMoves` says they are.
  private func placeImages(_ ids: some Sequence<ImageID>) {
    guard var changed = images else { return }
    let ids = Set(ids)
    for i in changed.indices where ids.contains(changed[i].id) {
      if let place = boardMoves.place(of: changed[i].id, in: changed[i].projectId, since: -1) { changed[i].board = place }
    }
    images = changed
  }

  /// An `image-board` event.
  func boardChanged(_ positions: [BoardPosition], in projectId: ProjectID?) {
    boardMoves.arrived(positions, in: projectId)
    placeImages(positions.map(\.id))
  }

  /// Moves images on the Canvas, at once. The task gives where the server left them, or nil if it refused: they go back.
  @discardableResult
  public func moveOnBoard(_ projectId: ProjectID?, _ moves: [BoardMove]) -> Task<BoardResult?, Never> {
    let ids = Set(moves.map(\.id))
    let board = images(in: projectId)
    let top = board.map(\.position.z).max() ?? 0
    let moving = board.filter { ids.contains($0.id) }
    boardMoves.takeOff(moving)
    boardMoves.show(
      moves.enumerated().map { i, move in BoardPosition(id: move.id, x: move.x, y: move.y, z: move.z ?? top + Double(i) + 1) }, in: projectId)
    placeImages(ids)
    return sendBoard(projectId, moving.map(\.id)) { [api] in try await api.moveOnBoard(projectId, moves) }
  }

  /// Lines up everything on a board (for everyone who sees it), or only some images.
  @discardableResult
  public func tidyBoard(_ projectId: ProjectID?, only ids: [ImageID]? = nil) -> Task<BoardResult?, Never> {
    let moving = images(in: projectId).filter { ids?.contains($0.id) ?? true }
    boardMoves.takeOff(moving)
    return sendBoard(projectId, moving.map(\.id)) { [api] in try await api.arrangeBoard(projectId, imageIds: ids) }
  }

  private func sendBoard(
    _ projectId: ProjectID?, _ ids: [ImageID], _ request: @escaping @Sendable () async throws -> BoardResult
  ) -> Task<BoardResult?, Never> {
    let (session, previous, time) = (boardMoves.session, boardMoves.last, boardMoves.time)
    let nothing = BoardResult(positions: [], previous: [])
    let task = Task { () -> BoardResult? in
      _ = await previous?.value
      guard boardMoves.session == session else { return nothing }
      do {
        let result = try await request()
        guard boardMoves.session == session else { return nothing }
        boardMoves.land(ids, result.positions, in: projectId, sent: time)
        placeImages(ids + result.positions.map(\.id))
        return result
      } catch {
        guard boardMoves.session == session else { return nothing }
        boardMoves.land(ids, [], in: projectId, sent: time)
        placeImages(ids)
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

  /// Moves the least needed to see all of `box` in `free`, a part of the screen.
  public func revealing(_ box: CGRect, in free: CGRect) -> BoardCamera {
    func shift(_ from: Double, _ length: Double, _ room: Double) -> Double {
      if from < Self.margin { return Self.margin - from }
      let over = from + length + Self.margin - room
      return over > 0 ? -min(over, from - Self.margin) : 0
    }
    return BoardCamera(
      x: x + shift(box.minX * zoom + x - free.minX, box.width * zoom, free.width),
      y: y + shift(box.minY * zoom + y - free.minY, box.height * zoom, free.height), zoom: zoom)
  }

  /// The same camera, or the one that shows the image nearest to its middle if it would show none.
  private func notEmpty(_ boxes: [CGRect], in screen: CGSize) -> BoardCamera {
    let seen = onBoard(CGRect(origin: .zero, size: screen))
    guard !boxes.contains(where: { $0.intersects(seen) }) else { return self }
    let away = { (box: CGRect) in
      hypot(max(0, abs(box.midX - seen.midX) - box.width / 2), max(0, abs(box.midY - seen.midY) - box.height / 2))
    }
    guard let nearest = boxes.min(by: { away($0) < away($1) }) else { return self }
    return BoardCamera(x: screen.width / 2 - nearest.midX * zoom, y: screen.height / 2 - nearest.midY * zoom, zoom: zoom)
  }

  static func around(_ boxes: [CGRect]) -> CGRect { boxes.reduce(.null) { $0.union($1) } }

  /// Everything, in the middle of the screen.
  public static func fitting(_ boxes: [CGRect], in screen: CGSize) -> BoardCamera {
    let all = around(boxes)
    guard all.width > 0, all.height > 0 else { return BoardCamera() }
    let room = min((screen.width - margin * 2) / all.width, (screen.height - margin * 2) / all.height)
    let zoom = max(zooms.lowerBound, min(fitZoom, room))
    let camera = BoardCamera(
      x: (screen.width - all.width * zoom) / 2 - all.minX * zoom, y: (screen.height - all.height * zoom) / 2 - all.minY * zoom, zoom: zoom)
    return camera.notEmpty(boxes, in: screen) // they may be too far apart
  }

  /// Where a board opens: everything if it can be seen, or else its top left corner.
  public static func opening(_ boxes: [CGRect], in screen: CGSize) -> BoardCamera {
    let all = around(boxes)
    let fit = fitting(boxes, in: screen)
    if fit.zoom >= startZoom { return fit }
    let start = { (from: Double, length: Double, room: Double) in
      length * startZoom + margin * 2 > room ? margin - from * startZoom : (room - length * startZoom) / 2 - from * startZoom
    }
    return BoardCamera(x: start(all.minX, all.width, screen.width), y: start(all.minY, all.height, screen.height), zoom: startZoom)
      .notEmpty(boxes, in: screen)
  }
}

/// What you did on a board during this visit, to go back on it.
public struct BoardHistory: Sendable {
  struct Step: Sendable {
    let id: Int
    /// Nil until the server answers.
    var moved: BoardResult?

    /// The part that undoing (or redoing) moved: going back on that leaves the rest alone too.
    func only(_ moves: [BoardMove]) -> Step? {
      guard let moved, !moves.isEmpty else { return nil }
      let ids = Set(moves.map(\.id))
      let part = BoardResult(positions: moved.positions.filter { ids.contains($0.id) }, previous: moved.previous.filter { ids.contains($0.id) })
      return Step(id: id, moved: part)
    }
  }

  /// Going back on a step, or doing it again.
  public struct Travel: Sendable {
    /// Leaves out images that somebody moved since.
    public let moves: [BoardMove]
    /// There were some.
    public let skipped: Bool
    let step: Int
    let undoing: Bool
    /// The last thing done by then.
    let newest: Int
  }

  private var done: [Step] = []
  private var undone: [Step] = []
  private var next = 0

  public init() {}

  public var canUndo: Bool { done.last?.moved != nil }
  public var canRedo: Bool { !undone.isEmpty }

  /// Kept from now, in the order things were done. Pass what it returns to `answered`.
  public mutating func record() -> Int {
    next += 1
    done.append(Step(id: next))
    undone = []
    return next
  }

  /// Without a result, or with an empty one, nothing moved: there's nothing to go back on.
  public mutating func answered(_ step: Int, _ result: BoardResult?) {
    guard let i = done.firstIndex(where: { $0.id == step }) else { return }
    if let result, !result.positions.isEmpty { done[i].moved = result } else { done.remove(at: i) }
  }

  public func isLast(_ step: Int) -> Bool { done.last?.id == step }
  public func canStillUndo(_ step: Int) -> Bool { done.contains { $0.id == step } }

  public mutating func undo(_ images: [SavedImage]) -> Travel? {
    guard let step = done.last, let moved = step.moved else { return nil }
    done.removeLast()
    let travel = travel(step.id, undoing: true, from: moved.positions, to: moved.previous, images)
    if let part = step.only(travel.moves) { undone.append(part) }
    return travel
  }

  public mutating func redo(_ images: [SavedImage]) -> Travel? {
    guard let step = undone.popLast(), let moved = step.moved else { return nil }
    let travel = travel(step.id, undoing: false, from: moved.previous, to: moved.positions, images)
    if let part = step.only(travel.moves) { done.append(part) }
    return travel
  }

  /// The server didn't take an undo or a redo: it can be tried again, unless something else was done meanwhile.
  public mutating func refused(_ travel: Travel) {
    if travel.undoing {
      guard let i = undone.firstIndex(where: { $0.id == travel.step }) else { return }
      done.append(undone.remove(at: i))
      done.sort { $0.id < $1.id }
    } else {
      guard let i = done.firstIndex(where: { $0.id == travel.step }) else { return }
      let step = done.remove(at: i)
      guard next == travel.newest else { return }
      undone.append(step)
      undone.sort { $0.id > $1.id }
    }
  }

  private func travel(_ step: Int, undoing: Bool, from: [BoardPosition], to: [BoardPosition], _ images: [SavedImage]) -> Travel {
    let now = Dictionary(images.map { ($0.id, $0.position) }) { $1 }
    let left = Dictionary(from.map { ($0.id, $0) }) { $1 }
    let moves = to.filter { position in
      guard let now = now[position.id], let left = left[position.id] else { return false }
      return now.x == left.x && now.y == left.y
    }
    return Travel(moves: moves.map { BoardMove(id: $0.id, x: $0.x, y: $0.y, z: $0.z) }, skipped: moves.count < to.count, step: step,
      undoing: undoing, newest: next)
  }
}
