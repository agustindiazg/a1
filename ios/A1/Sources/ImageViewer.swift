import A1Kit
import SwiftUI

extension EnvironmentValues {
  /// Ties a picture in a grid to the viewer, which grows out of it.
  @Entry var imageZoom: Namespace.ID?
}

/// A picture in one of the places that show it: the same one can be on Inicio and in Imágenes at once.
struct ImageTileID: Hashable {
  let source: UUID
  let image: ImageID
}

/// Pictures one at a time over the whole screen (a big sheet on the Mac): the ones you were looking at when you opened
/// it. Swipe, or use the arrows, to go through them; pinch or double tap to zoom; pull down to close.
struct ImageViewer: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.imageZoom) private var zoom
  /// The app's, for the details: the viewer itself is always dark.
  @Environment(\.colorScheme) private var colorScheme
  @State private var gallery: ImageGallery
  /// Follows the swipe; `gallery` decides what is shown.
  @State private var position: ImageID?
  @State private var detailsId: ImageID?
  /// A tap hides everything but the picture.
  @State private var bare = false
  /// Brought back with "Deshacer": you return to it once it's here.
  @State private var returningTo: ImageID?

  /// Both open it below the button: the Mac names the button's edge, iPad the popover's.
  #if os(macOS)
  private static let detailsEdge = Edge.bottom
  #else
  private static let detailsEdge = Edge.top
  #endif

  init(gallery: ImageGallery) {
    _gallery = State(initialValue: gallery)
    _position = State(initialValue: gallery.currentId)
  }

  var body: some View {
    let images = gallery.images(in: store.visibleImages)
    let index = gallery.index(in: images)
    ZStack {
      Color.black.ignoresSafeArea()
      if let index {
        pictures(images, index)
        #if os(iOS)
        ViewerKeys(active: detailsId == nil) { step in
          if images.indices.contains(index + step) { show(images[index + step]) }
        } onClose: {
          nav.viewer = nil
        }
        .frame(width: 0, height: 0)
        #endif
        if !bare { controls(images, index) }
      }
    }
    .overlay(alignment: .bottom) { ToastView().padding(.bottom, 84) }
    .environment(\.colorScheme, .dark)
    .onChange(of: images.map(\.id)) { _, ids in
      if ids.isEmpty { nav.viewer = nil }
      if let back = returningTo, ids.contains(back) {
        returningTo = nil
        gallery.currentId = back
      }
    }
    .onChange(of: index.map { images[$0].id }) { _, id in if position != id { position = id } }
    .onChange(of: position) { _, id in if let id, id != gallery.currentId { gallery.currentId = id } }
    #if os(macOS)
    .frame(minWidth: 960, minHeight: 660) // it opens at the minimum
    #else
    .statusBarHidden(bare)
    .modifier(GrowsFromTile(id: ImageTileID(source: gallery.source, image: index.map { images[$0].id } ?? gallery.currentId), namespace: zoom))
    #endif
  }

  @ViewBuilder private func pictures(_ images: [SavedImage], _ index: Int) -> some View {
    #if os(macOS)
    ImagePage(image: images[index], active: true).id(images[index].id).padding(.vertical, 60)
    #else
    ScrollView(.horizontal) {
      LazyHStack(spacing: 0) {
        ForEach(images) { image in
          ImagePage(image: image, active: image.id == images[index].id) {
            withAnimation(.easeInOut(duration: 0.2)) { bare.toggle() }
          }
          .containerRelativeFrame([.horizontal, .vertical])
        }
      }
      .scrollTargetLayout()
    }
    .scrollTargetBehavior(.paging)
    .scrollPosition(id: $position)
    .scrollIndicators(.hidden)
    .ignoresSafeArea()
    #endif
  }

  private func controls(_ images: [SavedImage], _ index: Int) -> some View {
    VStack(spacing: 0) {
      topBar(images[index], position: "\(index + 1) de \(images.count)")
      Spacer(minLength: 0)
      caption(images[index])
    }
    .overlay {
      if nav.split {
        HStack {
          stepButton("Imagen anterior", "chevron.left", .leftArrow, to: index > 0 ? images[index - 1] : nil)
          Spacer()
          stepButton("Imagen siguiente", "chevron.right", .rightArrow, to: index + 1 < images.count ? images[index + 1] : nil)
        }
        .padding(.horizontal, 16)
      }
    }
    .transition(.opacity)
  }

  private func topBar(_ image: SavedImage, position: String) -> some View {
    HStack(spacing: 10) {
      Text(position)
        .font(.subheadline.weight(.medium))
        .monospacedDigit()
        .foregroundStyle(.white)
        .padding(.horizontal, 14)
        .frame(height: 44)
        .glassEffect(.regular, in: .capsule)
      Spacer()
      ImageShareLink(image: image)
        .modifier(ViewerButton())
      Button { detailsId = image.id } label: { Label("Detalles", systemImage: "info") }
        .modifier(ViewerButton())
        .accessibilityIdentifier("image.details")
        // Beside the button on iPad and Mac; a sheet on iPhone.
        .popover(isPresented: Binding(get: { detailsId != nil }, set: { if !$0 { detailsId = nil } }), arrowEdge: Self.detailsEdge) {
          if let detailsId { ImageDetailSheet(imageId: detailsId) { delete(detailsId) }.environment(\.colorScheme, colorScheme) }
        }
      Button { nav.viewer = nil } label: { Label("Cerrar", systemImage: "xmark") }
        .modifier(ViewerButton())
        .accessibilityIdentifier("image.close")
        #if os(macOS)
        .keyboardShortcut(.cancelAction)
        #endif
    }
    .padding(.horizontal, 16)
    .padding(.top, 8)
  }

  private func caption(_ image: SavedImage) -> some View {
    VStack(spacing: 2) {
      if let caption = image.caption {
        Text(caption).font(.subheadline).foregroundStyle(.white).lineLimit(2)
      }
      Text(image.projectId.flatMap { store.projects[$0]?.displayName } ?? "Privada")
        .font(.caption)
        .foregroundStyle(.white.opacity(0.7))
    }
    .multilineTextAlignment(.center)
    .frame(maxWidth: .infinity)
    .padding(.horizontal, 24)
    .padding(.top, 28)
    .padding(.bottom, 12)
    // Over a light picture the text has to stay readable.
    .background { LinearGradient(colors: [.clear, .black.opacity(0.7)], startPoint: .top, endPoint: .bottom).ignoresSafeArea() }
    .allowsHitTesting(false)
  }

  private func show(_ image: SavedImage) {
    withAnimation { gallery.currentId = image.id; position = image.id }
  }

  private func stepButton(_ label: String, _ symbol: String, _ key: KeyEquivalent, to image: SavedImage?) -> some View {
    Button { if let image { show(image) } } label: { Label(label, systemImage: symbol) }
      .modifier(ViewerButton())
      #if os(macOS)
      .keyboardShortcut(key, modifiers: [])
      #endif
      .opacity(image == nil ? 0 : 1)
      // Writing a note, the arrows move the cursor.
      .disabled(image == nil || detailsId != nil)
  }

  private func delete(_ id: ImageID) {
    detailsId = nil
    let undo = store.deleteImage(id)
    nav.show("Imagen eliminada", actionTitle: "Deshacer") {
      returningTo = id
      undo()
    }
  }
}

private struct ViewerButton: ViewModifier {
  func body(content: Content) -> some View {
    content
      .labelStyle(ViewerIcon())
      .buttonStyle(.plain)
  }

  private struct ViewerIcon: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
      configuration.icon
        .font(.system(size: 17, weight: .medium))
        .foregroundStyle(.white)
        .frame(width: 44, height: 44)
        .contentShape(.circle)
        .glassEffect(.regular.interactive(), in: .circle)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel { _ in configuration.title }
    }
  }
}

#if os(iOS)
/// The arrows and Escape of a keyboard on iPad. As a `keyboardShortcut` they'd rarely arrive: the system takes them
/// first, to scroll and to move the focus.
private struct ViewerKeys: UIViewRepresentable {
  /// Off while a note is being written, where the arrows move the cursor.
  let active: Bool
  let onStep: (Int) -> Void
  let onClose: () -> Void

  func makeUIView(context: Context) -> KeyView { KeyView() }

  func updateUIView(_ view: KeyView, context: Context) {
    view.onStep = onStep
    view.onClose = onClose
    view.active = active
  }

  final class KeyView: UIView {
    var onStep: (Int) -> Void = { _ in }
    var onClose: () -> Void = {}
    var active = false {
      didSet { if active != oldValue { listen() } }
    }

    override var canBecomeFirstResponder: Bool { active }

    override var keyCommands: [UIKeyCommand]? {
      [UIKeyCommand.inputLeftArrow, UIKeyCommand.inputRightArrow, UIKeyCommand.inputEscape].map { input in
        let command = UIKeyCommand(input: input, modifierFlags: [], action: #selector(pressed))
        command.wantsPriorityOverSystemBehavior = true
        return command
      }
    }

    override func didMoveToWindow() {
      super.didMoveToWindow()
      listen()
    }

    private func listen() {
      // After the update: the note may still be letting go of the keyboard.
      Task { [weak self] in
        guard let self, active, window != nil else { return }
        becomeFirstResponder()
      }
    }

    @objc private func pressed(_ command: UIKeyCommand) {
      switch command.input {
      case UIKeyCommand.inputLeftArrow: onStep(-1)
      case UIKeyCommand.inputRightArrow: onStep(1)
      default: onClose()
      }
    }
  }
}

private struct GrowsFromTile: ViewModifier {
  let id: ImageTileID
  let namespace: Namespace.ID?

  func body(content: Content) -> some View {
    if let namespace { content.navigationTransition(.zoom(sourceID: id, in: namespace)) } else { content }
  }
}
#endif

/// One picture in the viewer: the size grids use shows first, then all of it.
private struct ImagePage: View {
  @Environment(AppStore.self) private var store
  let image: SavedImage
  let active: Bool
  var onTap: () -> Void = {}
  @State private var picture: CGImage?
  @State private var failed = false

  private struct Attempt: Equatable { let id: ImageID; let online: Bool }

  var body: some View {
    ZStack {
      if let picture {
        ZoomableImage(
          picture: picture, aspect: CGFloat(max(image.width, 1)) / CGFloat(max(image.height, 1)), active: active, onTap: onTap
        )
      } else if failed {
        ContentUnavailableView("No se pudo cargar la imagen", systemImage: "wifi.exclamationmark").onTapGesture(perform: onTap)
      } else {
        ProgressView().tint(.white)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(image.caption ?? "Imagen")
    .accessibilityAddTraits(.isImage)
    .accessibilityIdentifier("image.full")
    .task(id: Attempt(id: image.id, online: store.connection == .live)) {
      do {
        if picture == nil { picture = try await store.imageFiles.preview(of: image, maxPixel: 800) }
        failed = false
        if max(image.width, image.height) > 800 {
          picture = try await store.imageFiles.thumbnail(for: image, maxPixel: Double(max(image.width, image.height)))
        }
      } catch {
        if !Task.isCancelled, picture == nil { failed = true }
      }
    }
  }
}
