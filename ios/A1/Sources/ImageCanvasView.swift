import A1Kit
import SwiftUI

/// A board where a project's images (or your private ones) stay where people put them (web: ImageCanvas).
struct ImageCanvasView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let model: ImageCanvasModel
  @State private var source = UUID()

  var body: some View {
    let images = store.images(in: model.place)
    ZStack(alignment: .topLeading) {
      CanvasDots(model: model)
      CanvasWorld(model: model) {
        ForEach(images) { image in
          CanvasTile(image: image, model: model, source: source)
        }
      }
      CanvasMarquee(model: model)
      CanvasInput(model: model, images: images)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .clipped()
    .background(Color.a1SurfaceBackground)
    .ignoresSafeArea()
    .background {
      Color.clear.onGeometryChange(for: Space.self) { Space(size: $0.size, insets: $0.safeAreaInsets) } action: { space in
        let (size, insets) = (space.size, space.insets)
        model.resize(
          CGSize(width: size.width + insets.leading + insets.trailing, height: size.height + insets.top + insets.bottom),
          clear: CGRect(
            x: insets.leading, y: insets.top + ImagesStageView.bar,
            width: size.width, height: max(100, size.height - ImagesStageView.bar - Self.dock)))
      }
    }
    .overlay(alignment: .bottom) { CanvasDock(model: model).padding(.bottom, Self.edge) }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("canvas")
    .onAppear {
      model.connect(store, nav)
      model.onOpen = { id in
        nav.viewer = ImageGallery(store.images(in: model.place), at: id, from: source)
      }
    }
    .onChange(of: images, initial: true) { _, images in model.show(images) }
  }

  private struct Space: Equatable { let size: CGSize; let insets: EdgeInsets }
  /// The dock is above the home indicator, where there is one.
  #if os(macOS)
  private static let edge = 12.0
  #else
  private static let edge = 4.0
  #endif
  private static let dock = edge + 52
}

/// Moves and zooms what's on the board, without making it again.
private struct CanvasWorld<Content: View>: View {
  let model: ImageCanvasModel
  @ViewBuilder let content: Content

  var body: some View {
    ZStack(alignment: .topLeading) { content }
      .frame(width: 0, height: 0, alignment: .topLeading)
      .scaleEffect(model.camera.zoom, anchor: .topLeading)
      .offset(x: model.camera.x, y: model.camera.y)
  }
}

private struct CanvasTile: View {
  @Environment(AppStore.self) private var store
  @Environment(\.imageZoom) private var zoom
  let image: SavedImage
  let model: ImageCanvasModel
  let source: UUID
  @State private var picture: CGImage?

  private struct Attempt: Equatable { let size: Double?; let online: Bool }
  private static let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)

  var body: some View {
    let box = image.boardBox
    let taken = model.held[image.id]
    let selected = model.selected.contains(image.id)
    let size = model.detail[image.id]
    Color.a1TertiaryFill
      .overlay { if let picture { Image(decorative: picture, scale: 1).resizable().scaledToFill() } }
      .frame(width: box.width, height: box.height)
      .clipShape(Self.shape)
      .overlay {
        Self.shape.strokeBorder(selected ? Color.accentColor : Color.primary.opacity(0.08), lineWidth: selected ? 4 : 1)
      }
      .modifier(ZoomSource(id: ImageTileID(source: source, image: image.id), namespace: zoom))
      .scaleEffect(taken == nil ? 1 : 1.04)
      .shadow(color: .black.opacity(taken == nil ? 0 : 0.28), radius: taken == nil ? 0 : 18, y: taken == nil ? 0 : 10)
      .accessibilityElement()
      .accessibilityLabel(image.caption ?? "Imagen")
      .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
      .accessibilityAction { model.onOpen(image.id) }
      .accessibilityIdentifier("canvas.image.\(image.id)")
      .offset(x: taken.map { $0.x + model.carried.width } ?? box.minX, y: taken.map { $0.y + model.carried.height } ?? box.minY)
      .animation(.smooth(duration: 0.35), value: image.board)
      .zIndex(taken == nil ? image.position.z : image.position.z + 1e12)
      .task(id: Attempt(size: size, online: store.connection == .live)) {
        // Far from the screen it lets go of the picture: a board can have hundreds.
        guard let size else { return picture = nil }
        if let better = try? await store.imageFiles.preview(of: image, maxPixel: size) { picture = better }
      }
  }
}

/// Dots that stay about as far apart at any zoom.
private struct CanvasDots: View {
  let model: ImageCanvasModel

  var body: some View {
    let camera = model.camera
    Canvas { context, size in
      var gap = 26 * camera.zoom
      while gap < 18 { gap *= 2 }
      let start = CGPoint(x: camera.x.truncatingRemainder(dividingBy: gap) - gap, y: camera.y.truncatingRemainder(dividingBy: gap) - gap)
      var dots = Path()
      for x in stride(from: start.x, through: size.width + gap, by: gap) {
        for y in stride(from: start.y, through: size.height + gap, by: gap) {
          dots.addRect(CGRect(x: x, y: y, width: 1.6, height: 1.6))
        }
      }
      context.fill(dots, with: .color(.primary.opacity(0.2)))
    }
    .accessibilityHidden(true)
  }
}

private struct CanvasMarquee: View {
  let model: ImageCanvasModel

  var body: some View {
    if let rect = model.marquee {
      Rectangle()
        .fill(Color.accentColor.opacity(0.12))
        .overlay { Rectangle().strokeBorder(Color.accentColor) }
        .frame(width: rect.width, height: rect.height)
        .offset(x: rect.minX, y: rect.minY)
        .accessibilityHidden(true)
    }
  }
}

private struct CanvasDock: View {
  let model: ImageCanvasModel

  var body: some View {
    HStack(spacing: 2) {
      button("Deshacer", "arrow.uturn.backward", disabled: !model.history.canUndo, action: model.undo)
      button("Rehacer", "arrow.uturn.forward", disabled: !model.history.canRedo, action: model.redo)
      Divider().frame(height: 20).padding(.horizontal, 4)
      Button(action: model.tidy) {
        HStack(spacing: 6) {
          Image(systemName: "square.grid.2x2")
          Text("Ordenar").font(.subheadline.weight(.medium))
        }
        .padding(.horizontal, 10)
        .frame(height: 40)
        .contentShape(Rectangle())
      }
      .accessibilityIdentifier("canvas.tidy")
      button("Ver todo", "arrow.up.left.and.arrow.down.right", action: model.seeAll)
    }
    .buttonStyle(.plain)
    .padding(.horizontal, 6)
    .padding(.vertical, 2)
    .fixedSize()
    .glassEffect(.regular, in: .capsule)
  }

  private func button(_ title: String, _ symbol: String, disabled: Bool = false, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol).frame(width: 40, height: 40).contentShape(Rectangle())
    }
    .opacity(disabled ? 0.3 : 1)
    .disabled(disabled)
    .help(title)
    .accessibilityLabel(title)
  }
}
