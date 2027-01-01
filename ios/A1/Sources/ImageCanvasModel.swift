import A1Kit
import SwiftUI

/// What's happening on a Canvas: what it shows, what's selected and what's in your hand. The fingers and the mouse
/// (`CanvasInput`) call it with points of the screen.
@MainActor @Observable final class ImageCanvasModel {
  /// How far around the screen pictures are loaded, in screens.
  private static let ahead = 0.5
  private static let edge = 48.0
  /// Where each board was left, until the app closes.
  private static var left: [Board: BoardCamera] = [:]
  /// Everyone's private images are a board of their own.
  private struct Board: Hashable { let place: ProjectID?; let owner: UserID? }
  private var board: Board { Board(place: place, owner: images.first?.ownerId) }

  private(set) var camera = BoardCamera()
  private(set) var selected: Set<ImageID> = []
  /// Where the images in your hand were when you took them: if someone else moves one, it stays in your hand.
  private(set) var held: [ImageID: BoardPosition] = [:]
  private(set) var carried = CGSize.zero
  /// The rectangle being drawn to select, on screen.
  private(set) var marquee: CGRect?
  /// The size, in pixels, to load each picture near the screen at; the others wait.
  private(set) var detail: [ImageID: Double] = [:]
  private(set) var history = BoardHistory()

  @ObservationIgnored let place: ProjectID?
  @ObservationIgnored private(set) var images: [SavedImage] = []
  @ObservationIgnored private var store: AppStore?
  @ObservationIgnored private var nav: Nav?
  @ObservationIgnored private var screen = CGSize.zero
  /// What's free of it, between the buttons at the top and the dock.
  @ObservationIgnored private var clear = CGRect.zero
  @ObservationIgnored private var opened = false
  @ObservationIgnored private var revealing: ImageID?
  /// The point of the board an image was taken by, and where the finger is.
  @ObservationIgnored private var grip = CGPoint.zero
  @ObservationIgnored private var hand = CGPoint.zero
  @ObservationIgnored private var edgeScroll: Task<Void, Never>?
  @ObservationIgnored private var selectedBefore: Set<ImageID> = []
  @ObservationIgnored var onOpen: (ImageID) -> Void = { _ in }

  init(place: ProjectID?) { self.place = place }

  // MARK: what it shows

  func connect(_ store: AppStore, _ nav: Nav) { (self.store, self.nav) = (store, nav) }

  func show(_ images: [SavedImage]) {
    self.images = images
    let ids = Set(images.map(\.id))
    if !selected.isSubset(of: ids) { selected.formIntersection(ids) }
    if held.keys.contains(where: { !ids.contains($0) }) { letGo() }
    openIfReady()
    revealIfReady()
    loadAround()
  }

  func resize(_ size: CGSize, clear: CGRect) {
    (screen, self.clear) = (size, clear)
    openIfReady()
    loadAround()
  }

  /// A camera made for what's free of the screen, where it is.
  private func placed(_ make: ([CGRect], CGSize) -> BoardCamera) -> BoardCamera {
    let camera = make(images.map(\.boardBox), clear.size)
    return BoardCamera(x: camera.x + clear.minX, y: camera.y + clear.minY, zoom: camera.zoom)
  }

  /// Around all the images.
  var bounds: CGRect { images.reduce(CGRect.null) { $0.union($1.boardBox) } }

  private func openIfReady() {
    guard !opened, screen.width > 0, !images.isEmpty else { return }
    opened = true
    camera = Self.left[board] ?? placed(BoardCamera.opening)
  }

  func move(to camera: BoardCamera) {
    guard camera != self.camera else { return }
    self.camera = camera
    Self.left[board] = camera
    if !held.isEmpty { follow() }
    loadAround()
  }

  func pan(by delta: CGSize) { move(to: BoardCamera(x: camera.x + delta.width, y: camera.y + delta.height, zoom: camera.zoom)) }

  func seeAll() {
    withAnimation(.smooth(duration: 0.4)) { move(to: placed(BoardCamera.fitting)) }
  }

  /// Goes to an image just saved from here, if it's off the screen. It may not have arrived yet.
  func reveal(_ id: ImageID) {
    revealing = id
    revealIfReady()
  }

  private func revealIfReady() {
    guard opened, let box = images.first(where: { $0.id == revealing })?.boardBox else { return }
    revealing = nil
    withAnimation(.smooth(duration: 0.4)) { move(to: camera.revealing(box, in: clear)) }
  }

  private func loadAround() {
    guard screen.width > 0 else { return }
    let near = camera.onBoard(CGRect(origin: .zero, size: screen).insetBy(dx: -screen.width * Self.ahead, dy: -screen.height * Self.ahead))
    var next: [ImageID: Double] = [:]
    for image in images where held[image.id] != nil || image.boardBox.intersects(near) { next[image.id] = pixels(image) }
    if next != detail { detail = next }
  }

  /// Enough for its long side on screen. In steps, so a pinch doesn't load it again all the time.
  private func pixels(_ image: SavedImage) -> Double {
    #if os(macOS)
    let scale = 2.0
    #else
    let scale = 3.0
    #endif
    let side = max(image.boardBox.width, image.boardBox.height) * camera.zoom * scale
    return [100, 200, 400, 800].first { $0 >= side } ?? 1600
  }

  func image(at point: CGPoint) -> SavedImage? {
    let point = camera.onBoard(point)
    return images.filter { $0.boardBox.contains(point) }.max { $0.position.z < $1.position.z }
  }

  // MARK: selecting

  func select(_ id: ImageID?, adding: Bool = false) {
    guard let id else {
      if !adding { selected = [] }
      return
    }
    if adding { selected.formSymmetricDifference([id]) } else { selected = [id] }
  }

  func selectAll() { selected = Set(images.map(\.id)) }

  func drawMarquee(from: CGPoint, to: CGPoint, adding: Bool) {
    if marquee == nil { selectedBefore = adding ? selected : [] }
    let rect = CGRect(x: min(from.x, to.x), y: min(from.y, to.y), width: abs(from.x - to.x), height: abs(from.y - to.y))
    marquee = rect
    let area = camera.onBoard(rect)
    selected = selectedBefore.union(images.filter { $0.boardBox.intersects(area) }.map(\.id))
  }

  func endMarquee() { marquee = nil }

  // MARK: moving images

  /// Takes the image, and those selected with it, by `point`.
  func take(_ id: ImageID, at point: CGPoint) {
    let ids = selected.contains(id) ? selected : [id]
    (grip, hand) = (camera.onBoard(point), point)
    carried = .zero
    withAnimation(.snappy(duration: 0.18)) {
      held = Dictionary(uniqueKeysWithValues: images.filter { ids.contains($0.id) }.map { ($0.id, $0.position) })
    }
  }

  func carry(to point: CGPoint) {
    guard !held.isEmpty else { return }
    hand = point
    follow()
    scrollAtEdges()
  }

  private func follow() {
    let now = camera.onBoard(hand)
    carried = CGSize(width: now.x - grip.x, height: now.y - grip.y)
  }

  /// Near an edge the board goes on, so an image can go further than the screen.
  private func scrollAtEdges() {
    guard edgeScroll == nil, edgePush != .zero else { return }
    edgeScroll = Task { [weak self] in
      while !Task.isCancelled, let self, !self.held.isEmpty, self.edgePush != .zero {
        self.pan(by: self.edgePush)
        try? await Task.sleep(for: .milliseconds(16))
      }
      if !Task.isCancelled { self?.edgeScroll = nil }
    }
  }

  private var edgePush: CGSize {
    func push(_ at: Double, _ start: Double, _ end: Double) -> Double {
      if at < start + Self.edge { return min(5, (start + Self.edge - at) / 10) }
      if at > end - Self.edge { return -min(5, (at - end + Self.edge) / 10) }
      return 0
    }
    return CGSize(width: push(hand.x, 0, screen.width), height: push(hand.y, clear.minY, clear.maxY))
  }

  func drop() {
    let (from, by) = (Array(held.values), carried)
    move(from, by: by)
    letGo()
  }

  /// Without moving anything.
  func letGo() {
    edgeScroll?.cancel()
    edgeScroll = nil
    withAnimation(.snappy(duration: 0.18)) { held = [:] }
    carried = .zero
  }

  func nudge(x: Double, y: Double) {
    move(images.filter { selected.contains($0.id) }.map(\.position), by: CGSize(width: x, height: y))
  }

  private func move(_ from: [BoardPosition], by delta: CGSize) {
    let (x, y) = (delta.width.rounded(), delta.height.rounded())
    guard let store, !from.isEmpty, x != 0 || y != 0 else { return }
    // From the lowest to the highest, so they keep the order they had among them.
    let moves = from.sorted { $0.z < $1.z }.map { BoardMove(id: $0.id, x: $0.x.rounded() + x, y: $0.y.rounded() + y) }
    record(store.moveOnBoard(place, moves))
  }

  private func record(_ request: Task<BoardResult?, Never>, then done: @escaping (_ step: Int) -> Void = { _ in }) {
    let step = history.record()
    Task {
      let result = await request.value
      history.answered(step, result)
      if result?.positions.isEmpty == false { done(step) }
    }
  }

  /// Everything, or the selected images if there are several.
  func tidy() {
    guard let store, !images.isEmpty else { return }
    let some = selected.count > 1 ? selected : nil
    record(store.tidyBoard(place, only: some.map(Array.init))) { [weak self] step in
      guard let self else { return }
      if some == nil {
        self.show(store.images(in: self.place))
        self.seeAll()
      }
      let shared = (self.place.flatMap { store.projects[$0] }?.members.count ?? 0) > 1
      if shared { self.nav?.show("Quedó ordenado para todo el proyecto", actionTitle: "Deshacer") { self.undo(tidying: step) } }
    }
  }

  /// From the message, which may still be there after doing something else.
  private func undo(tidying step: Int) {
    if history.isLast(step) { undo() } else if history.canStillUndo(step) { nav?.show("Hiciste otros cambios después: deshacelos primero.") }
  }

  func undo() { apply(history.undo(images)) }
  func redo() { apply(history.redo(images)) }

  private func apply(_ travel: BoardHistory.Travel?) {
    guard let travel, let store else { return }
    if travel.skipped { nav?.show("Algunas imágenes quedaron igual: se movieron después.") }
    guard !travel.moves.isEmpty else { return }
    let request = store.moveOnBoard(place, travel.moves)
    Task { if await request.value == nil { history.refused(travel) } }
  }
}
