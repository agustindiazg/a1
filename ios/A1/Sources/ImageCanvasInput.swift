import A1Kit
import SwiftUI

/// The fingers, the trackpad and the mouse on a Canvas. It draws nothing: it tells the model.
struct CanvasInput {
  let model: ImageCanvasModel
  /// When they change, so does how far you can scroll.
  let images: [SavedImage]
}

#if os(iOS)
/// One finger moves around, two zoom, holding an image picks it up and a tap opens it. An empty scroll view does the
/// moving, so it feels like the system's; the board follows it.
extension CanvasInput: UIViewRepresentable {
  func makeUIView(context: Context) -> BoardScrollView { BoardScrollView(model) }

  func updateUIView(_ view: BoardScrollView, context: Context) { view.follow(model.camera) }

  final class BoardScrollView: UIScrollView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    private let model: ImageCanvasModel
    /// What zooms: empty, as big as the board.
    private let board = UIView()
    private let hold = UILongPressGestureRecognizer()
    private var around = CGRect.null
    private var laidOut = CGSize.zero
    /// The last camera both agreed on.
    private var agreed: BoardCamera?
    private var following = false

    init(_ model: ImageCanvasModel) {
      self.model = model
      super.init(frame: .zero)
      delegate = self
      showsHorizontalScrollIndicator = false
      showsVerticalScrollIndicator = false
      contentInsetAdjustmentBehavior = .never
      scrollsToTop = false
      minimumZoomScale = BoardCamera.zooms.lowerBound
      maximumZoomScale = BoardCamera.zooms.upperBound
      addSubview(board)
      hold.minimumPressDuration = 0.32
      hold.allowableMovement = 9
      hold.delegate = self
      hold.addTarget(self, action: #selector(held))
      addGestureRecognizer(hold)
      addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override func layoutSubviews() {
      super.layoutSubviews()
      if bounds.size != laidOut { follow(model.camera) }
    }

    /// Goes where the model says, unless a finger is moving it.
    func follow(_ camera: BoardCamera) {
      guard bounds.width > 0, !isTracking, !isZooming, !isDecelerating || camera != agreed else { return }
      let all = model.bounds
      guard !all.isNull, camera != agreed || all != around || bounds.size != laidOut else { return }
      following = true
      defer { following = false }
      if isDecelerating { setContentOffset(contentOffset, animated: false) } // or it would go on from there
      (agreed, around, laidOut) = (camera, all, bounds.size)
      zoomScale = 1
      board.frame = CGRect(origin: .zero, size: around.size)
      contentSize = around.size
      // You can take the board almost off the screen, not lose it.
      contentInset = UIEdgeInsets(top: bounds.height * 0.7, left: bounds.width * 0.7, bottom: bounds.height * 0.7, right: bounds.width * 0.7)
      zoomScale = camera.zoom
      contentOffset = CGPoint(x: -camera.x - around.minX * camera.zoom, y: -camera.y - around.minY * camera.zoom)
    }

    private func tell() {
      guard !following, !around.isNull else { return }
      let camera = BoardCamera(
        x: -contentOffset.x - around.minX * zoomScale, y: -contentOffset.y - around.minY * zoomScale, zoom: zoomScale)
      agreed = camera
      model.move(to: camera)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { board }
    func scrollViewDidScroll(_ scrollView: UIScrollView) { tell() }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { tell() }
    // What changed meanwhile waited for the finger.
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate: Bool) { if !willDecelerate { settle() } }
    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { settle() }
    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) { settle() }
    private func settle() { DispatchQueue.main.async { [weak self] in self.map { $0.follow($0.model.camera) } } }

    /// On screen: a scroll view's own points move with it.
    private func point(_ gesture: UIGestureRecognizer) -> CGPoint {
      let point = gesture.location(in: self)
      return CGPoint(x: point.x - bounds.minX, y: point.y - bounds.minY)
    }

    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
      if gesture === hold { return model.image(at: point(gesture)) != nil }
      return super.gestureRecognizerShouldBegin(gesture)
    }

    @objc private func tapped(_ tap: UITapGestureRecognizer) {
      if let image = model.image(at: point(tap)) { model.onOpen(image.id) }
    }

    @objc private func held(_ hold: UILongPressGestureRecognizer) {
      let point = point(hold)
      switch hold.state {
      case .began:
        guard let image = model.image(at: point) else { return }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        model.take(image.id, at: point)
      case .changed: model.carry(to: point)
      case .ended: model.drop()
      case .cancelled, .failed: model.letGo()
      default: break
      }
    }
  }
}
#else
/// The trackpad or the wheel moves around, a pinch (or ⌘ and the wheel) zooms. Dragging moves images, or selects from an
/// empty place; a double click opens one.
extension CanvasInput: NSViewRepresentable {
  func makeNSView(context: Context) -> BoardView { BoardView(model) }
  func updateNSView(_ view: BoardView, context: Context) {}

  final class BoardView: NSView {
    private static let slop = 4.0
    private let model: ImageCanvasModel
    private enum Drag { case none, image, marquee }
    private var drag = Drag.none
    private var start = CGPoint.zero
    private var under: ImageID?

    init(_ model: ImageCanvasModel) {
      self.model = model
      super.init(frame: .zero)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func isAccessibilityElement() -> Bool { false }

    private func point(_ event: NSEvent) -> CGPoint { convert(event.locationInWindow, from: nil) }
    private func adds(_ event: NSEvent) -> Bool { !event.modifierFlags.isDisjoint(with: [.shift, .command]) }

    override func mouseDown(with event: NSEvent) {
      window?.makeFirstResponder(self)
      drag = .none
      start = point(event)
      under = model.image(at: start)?.id
    }

    override func mouseDragged(with event: NSEvent) {
      let at = point(event)
      if drag == .none {
        guard hypot(at.x - start.x, at.y - start.y) > Self.slop else { return }
        if let under {
          drag = .image
          if !model.selected.contains(under) { model.select(under, adding: adds(event)) }
          model.take(under, at: start)
        } else {
          drag = .marquee
        }
      }
      if drag == .image { model.carry(to: at) } else { model.drawMarquee(from: start, to: at, adding: adds(event)) }
    }

    override func mouseUp(with event: NSEvent) {
      switch drag {
      case .image: model.drop()
      case .marquee: model.endMarquee()
      case .none:
        if let under, event.clickCount == 2, !adds(event) { model.onOpen(under) } else { model.select(under, adding: adds(event)) }
      }
      drag = .none
    }

    override func scrollWheel(with event: NSEvent) {
      let step = event.hasPreciseScrollingDeltas ? 1.0 : 16
      if event.modifierFlags.contains(.command) {
        model.move(to: model.camera.zoomed(by: exp(max(-40, min(40, event.scrollingDeltaY * step)) * 0.01), at: point(event)))
      } else {
        model.pan(by: CGSize(width: event.scrollingDeltaX * step, height: event.scrollingDeltaY * step))
      }
    }

    override func magnify(with event: NSEvent) {
      model.move(to: model.camera.zoomed(by: 1 + event.magnification, at: point(event)))
    }

    override func keyDown(with event: NSEvent) {
      let far = event.modifierFlags.contains(.shift) ? 50.0 : 10
      switch event.specialKey {
      case .leftArrow: model.nudge(x: -far, y: 0)
      case .rightArrow: model.nudge(x: far, y: 0)
      case .upArrow: model.nudge(x: 0, y: -far)
      case .downArrow: model.nudge(x: 0, y: far)
      case .carriageReturn, .enter: if model.selected.count == 1, let id = model.selected.first { model.onOpen(id) }
      default: super.keyDown(with: event)
      }
    }

    override func cancelOperation(_ sender: Any?) { model.select(nil) }

    /// Before the menus, which would undo a text field's typing.
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
      guard window?.firstResponder === self, event.modifierFlags.contains(.command) else { return false }
      switch event.charactersIgnoringModifiers?.lowercased() {
      case "z": if event.modifierFlags.contains(.shift) { model.redo() } else { model.undo() }
      case "a": model.selectAll()
      case "0": model.seeAll()
      default: return false
      }
      return true
    }
  }
}
#endif
