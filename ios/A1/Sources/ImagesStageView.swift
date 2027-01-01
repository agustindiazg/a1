import A1Kit
import SwiftUI

/// Opens a Canvas over the whole screen, with "Nuevo" beside it until it has been opened once. It floats over
/// the images. With several places, it asks which one.
struct CanvasButton: View {
  /// What the images leave free below them.
  static let room = 76.0

  @Environment(Nav.self) private var nav
  @Environment(AppStore.self) private var store
  /// Projects, or nil for your private images.
  let places: [ProjectID?]
  @AppStorage("a1.canvasSeen") private var seen = false

  var body: some View {
    Group {
      if places.count == 1 {
        Button { open(places[0]) } label: { label }
      } else {
        Menu {
          Section("Abrir el Canvas de") {
            ForEach(places, id: \.self) { place in
              if let place {
                Button(store.projects[place]?.displayName ?? "") { open(place) }
              } else {
                Button("Privadas", systemImage: "lock") { open(nil) }
              }
            }
          }
        } label: { label }
        .menuIndicator(.hidden)
      }
    }
    .buttonStyle(.plain)
    .glassEffect(.regular.interactive(), in: .capsule)
    // Above the session's line when it floats there too.
    .padding(.bottom, FloatingSessionPill.needed(split: nav.split) ? 76 : 12)
    .accessibilityLabel("Canvas")
    .accessibilityIdentifier("images.canvas")
  }

  private func open(_ id: ProjectID?) {
    seen = true
    nav.canvas = Nav.CanvasPlace(id: id)
  }

  private var label: some View {
    HStack(spacing: 6) {
      Image(systemName: "arrow.up.left.and.arrow.down.right").imageScale(.small)
      Text("Canvas")
      if !seen {
        Text("Nuevo")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(Color.accentColor)
          .padding(.horizontal, 6)
          .padding(.vertical, 2)
          .background(Color.accentColor.opacity(0.15), in: Capsule())
          .accessibilityHidden(true)
      }
    }
    .font(.subheadline.weight(.medium))
    .foregroundStyle(Color.primary)
    .padding(.horizontal, 18)
    .frame(height: 44)
    .contentShape(Capsule())
  }
}

/// A project's images, or your private ones, over the whole app: on their Canvas, or as a grid (web: ImagesStage).
struct ImagesStageView: View {
  private enum ImagesMode { case canvas, grid }
  /// What the buttons at the top take, below the status bar.
  static let bar = 60.0

  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID?
  @State private var mode = ImagesMode.canvas
  @State private var model: ImageCanvasModel
  @State private var adding = false
  #if os(iOS)
  @Namespace private var imageZoom
  #endif

  init(projectId: ProjectID?) {
    self.projectId = projectId
    _model = State(initialValue: ImageCanvasModel(place: projectId))
  }

  var body: some View {
    let images = store.images(in: projectId)
    Group {
      switch mode {
      case .canvas: ImageCanvasView(model: model)
      case .grid:
        ScrollView { ImageGrid(images: images).padding(.horizontal, 16).padding(.bottom, 16) }
          // Pictures fade as they go under the buttons.
          .safeAreaBar(edge: .top) { Color.clear.frame(height: Self.bar) }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background { Color.a1SurfaceBackground.ignoresSafeArea() }
    .overlay(alignment: .top) { controls }
    .sheet(isPresented: $adding) {
      NewImageSheet(initialProjectId: projectId, onSaved: { model.reveal($0.id) }).presentationSizing(.form)
    }
    // The project is gone, or its last image is.
    .onChange(of: images.isEmpty) { _, none in if none { nav.closeCanvas() } }
    #if os(iOS)
    .overlay(alignment: .bottom) { ToastView().padding(.bottom, mode == .canvas ? 64 : 12) }
    .environment(\.imageZoom, imageZoom)
    .fullScreenCover(item: Bindable(nav).viewer) { ImageViewer(gallery: $0).environment(\.imageZoom, imageZoom) }
    #endif
  }

  private var controls: some View {
    ZStack {
      HStack {
        Button(action: nav.closeCanvas) {
          Image(systemName: "xmark").font(.body.weight(.semibold)).frame(width: 44, height: 44).contentShape(Circle())
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle)
        .help("Cerrar")
        .accessibilityLabel("Cerrar")
        .accessibilityIdentifier("canvas.close")
        Spacer()
        Button { adding = true } label: {
          Image(systemName: "plus").font(.body.weight(.semibold)).frame(width: 44, height: 44).contentShape(Circle())
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle)
        .help("Nueva imagen")
        .accessibilityLabel("Nueva imagen")
        .accessibilityIdentifier("canvas.add")
      }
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
      .padding(6)
      .glassEffect(.regular, in: .capsule)
      .accessibilityIdentifier("images.mode")
    }
    .padding(.horizontal, 16)
    .padding(.top, 8)
    .background {
      // Escape lets go of what's selected first.
      Button("Cerrar") { if mode == .canvas, !model.selected.isEmpty { model.select(nil) } else { nav.closeCanvas() } }
        .keyboardShortcut(.cancelAction)
        .opacity(0)
        .accessibilityHidden(true)
    }
  }
}
