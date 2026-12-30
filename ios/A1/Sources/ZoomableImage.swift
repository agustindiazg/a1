import SwiftUI

/// A picture that fits the screen and zooms: pinch, or double tap. Zoomed in, a drag moves the picture; otherwise it's
/// left to whatever is around it (the next picture, or closing the viewer).
struct ZoomableImage {
  let picture: CGImage
  /// Width over height of the saved picture: a smaller version loads first, and swapping it must not move anything.
  let aspect: CGFloat
  /// Off screen it goes back to its normal size.
  let active: Bool
  var onTap: () -> Void = {}

  /// The picture's size when it fits whole, and how far it zooms: enough to read a very long screenshot.
  static func fit(_ aspect: CGFloat, in space: CGSize) -> (size: CGSize, double: CGFloat, max: CGFloat) {
    let width = min(space.width, space.height * aspect)
    let size = CGSize(width: width, height: width / aspect)
    let fill = width > 0 ? space.width / width : 1
    let double = max(2.5, fill)
    return (size, double, max(4, double * 1.5))
  }
}

#if os(iOS)
extension ZoomableImage: UIViewRepresentable {
  func makeUIView(context: Context) -> ZoomView { ZoomView() }

  func updateUIView(_ view: ZoomView, context: Context) {
    view.onTap = onTap
    view.show(picture, aspect: aspect)
    if !active { view.setZoomScale(1, animated: false) }
  }

  final class ZoomView: UIScrollView, UIScrollViewDelegate {
    var onTap: () -> Void = {}
    private let picture = UIImageView()
    private var aspect: CGFloat = 1
    private var laidOut: CGSize = .zero

    init() {
      super.init(frame: .zero)
      delegate = self
      showsHorizontalScrollIndicator = false
      showsVerticalScrollIndicator = false
      contentInsetAdjustmentBehavior = .never
      decelerationRate = .fast
      addSubview(picture)
      let double = UITapGestureRecognizer(target: self, action: #selector(doubleTapped))
      double.numberOfTapsRequired = 2
      let single = UITapGestureRecognizer(target: self, action: #selector(tapped))
      single.require(toFail: double)
      addGestureRecognizer(double)
      addGestureRecognizer(single)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func show(_ image: CGImage, aspect: CGFloat) {
      picture.image = UIImage(cgImage: image)
      if self.aspect != aspect {
        self.aspect = aspect
        laidOut = .zero
        setNeedsLayout()
      }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      guard bounds.size != laidOut, bounds.width > 0, bounds.height > 0 else { return }
      laidOut = bounds.size
      zoomScale = 1
      let fit = ZoomableImage.fit(aspect, in: bounds.size)
      maximumZoomScale = fit.max
      picture.frame = CGRect(origin: .zero, size: fit.size)
      contentSize = fit.size
      center()
    }

    /// Keeps the picture in the middle while it's smaller than the screen.
    private func center() {
      let x = max(0, (bounds.width - contentSize.width) / 2)
      let y = max(0, (bounds.height - contentSize.height) / 2)
      contentInset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { center() }

    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
      if gesture === panGestureRecognizer, zoomScale <= 1.01 { return false }
      return super.gestureRecognizerShouldBegin(gesture)
    }

    @objc private func tapped() { onTap() }

    @objc private func doubleTapped(_ tap: UITapGestureRecognizer) {
      guard zoomScale <= 1.01 else { return setZoomScale(1, animated: true) }
      let scale = ZoomableImage.fit(aspect, in: bounds.size).double
      let point = tap.location(in: picture)
      let size = CGSize(width: bounds.width / scale, height: bounds.height / scale)
      zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: true)
    }
  }
}
#else
extension ZoomableImage: NSViewRepresentable {
  func makeNSView(context: Context) -> ZoomView { ZoomView() }

  func updateNSView(_ view: ZoomView, context: Context) { view.show(picture, aspect: aspect) }

  final class ZoomView: NSScrollView {
    private let picture = NSImageView()
    private var aspect: CGFloat = 1
    private var laidOut: CGSize = .zero

    init() {
      super.init(frame: .zero)
      contentView = CenteringClipView()
      drawsBackground = false
      contentView.drawsBackground = false
      allowsMagnification = true
      minMagnification = 1
      hasHorizontalScroller = false
      hasVerticalScroller = false
      picture.imageScaling = .scaleProportionallyUpOrDown
      documentView = picture
      let double = NSClickGestureRecognizer(target: self, action: #selector(doubleClicked))
      double.numberOfClicksRequired = 2
      addGestureRecognizer(double)
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

    func show(_ image: CGImage, aspect: CGFloat) {
      picture.image = NSImage(cgImage: image, size: .zero)
      if self.aspect != aspect {
        self.aspect = aspect
        laidOut = .zero
        needsLayout = true
      }
    }

    override func layout() {
      super.layout()
      guard frame.size != laidOut, frame.width > 0, frame.height > 0 else { return }
      laidOut = frame.size
      magnification = 1
      let fit = ZoomableImage.fit(aspect, in: frame.size)
      maxMagnification = fit.max
      picture.frame = CGRect(origin: .zero, size: fit.size)
    }

    @objc private func doubleClicked(_ click: NSClickGestureRecognizer) {
      let scale = magnification > 1.01 ? 1 : ZoomableImage.fit(aspect, in: frame.size).double
      animator().setMagnification(scale, centeredAt: click.location(in: picture))
    }
  }

  /// Keeps the picture in the middle while it's smaller than the window.
  private final class CenteringClipView: NSClipView {
    override func constrainBoundsRect(_ proposed: NSRect) -> NSRect {
      var rect = super.constrainBoundsRect(proposed)
      guard let document = documentView?.frame else { return rect }
      if rect.width > document.width { rect.origin.x = (document.width - rect.width) / 2 }
      if rect.height > document.height { rect.origin.y = (document.height - rect.height) / 2 }
      return rect
    }
  }
}
#endif
