import A1Kit
import SwiftUI

/// "Grilla | Canvas", with "Nuevo" beside it until the Canvas has been opened once.
struct ImagesModePicker: View {
  @Binding var mode: ImagesMode
  @AppStorage("a1.canvasSeen") private var seen = false

  var body: some View {
    HStack(spacing: 8) {
      Picker("Vista", selection: $mode) {
        Text("Grilla").tag(ImagesMode.grid)
        Text("Canvas").tag(ImagesMode.canvas)
      }
      .pickerStyle(.segmented)
      .labelsHidden()
      #if os(macOS)
      .fixedSize()
      #else
      .frame(width: 190)
      #endif
      .accessibilityIdentifier("images.mode")
      if !seen {
        Text("Nuevo")
          .font(.caption.weight(.semibold))
          .foregroundStyle(Color.accentColor)
          .padding(.horizontal, 8)
          .padding(.vertical, 3)
          .background(Color.accentColor.opacity(0.15), in: Capsule())
          .accessibilityHidden(true)
      }
      Spacer(minLength: 0)
    }
    .onChange(of: mode, initial: true) { _, mode in if mode == .canvas { seen = true } }
  }
}

/// A board where a project's images (or your private ones) stay where people put them (web: ImageCanvas).
struct ImageCanvasView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  /// The ones a search found; the others fade.
  let matches: Set<ImageID>?
  @State private var model: ImageCanvasModel
  @State private var source = UUID()

  init(place: ProjectID?, matches: Set<ImageID>? = nil) {
    self.matches = matches
    _model = State(initialValue: ImageCanvasModel(place: place))
  }

  var body: some View {
    let images = store.images(in: model.place)
    ZStack(alignment: .topLeading) {
      CanvasDots(model: model)
      CanvasWorld(model: model) {
        ForEach(images) { image in
          CanvasTile(image: image, model: model, source: source, dimmed: matches.map { !$0.contains(image.id) } ?? false)
        }
      }
      CanvasMarquee(model: model)
      CanvasInput(model: model, images: images)
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    .clipped()
    .background(Color.a1SurfaceBackground)
    .overlay(alignment: .top) { Divider() }
    .onGeometryChange(for: Space.self) { Space(size: $0.size, bottom: $0.safeAreaInsets.bottom) } action: { space in
      model.resize(CGSize(width: space.size.width, height: space.size.height + space.bottom), covered: space.bottom + 64)
    }
    .ignoresSafeArea(edges: .bottom)
    .overlay(alignment: .bottom) { CanvasDock(model: model).padding(.bottom, 12) }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("canvas")
    .onAppear {
      model.connect(store, nav)
      model.onOpen = { id in
        let among = store.images(in: model.place)
        let found = among.filter { model.matches?.contains($0.id) ?? true }
        nav.viewer = ImageGallery(found.contains { $0.id == id } ? found : among, at: id, from: source)
      }
    }
    .onChange(of: matches, initial: true) { _, matches in model.matches = matches }
    .onChange(of: images, initial: true) { _, images in model.show(images) }
  }

  private struct Space: Equatable { let size: CGSize; let bottom: CGFloat }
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
  let dimmed: Bool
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
      .opacity(dimmed ? 0.15 : 1)
      .animation(.easeOut(duration: 0.2), value: dimmed)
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
