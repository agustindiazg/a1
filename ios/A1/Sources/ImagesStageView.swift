import A1Kit
import SwiftUI

/// Opens a project's Canvas over the whole screen, with "Nuevo" beside it until it has been opened once.
struct CanvasButton: View {
  @Environment(Nav.self) private var nav
  let projectId: ProjectID
  @AppStorage("a1.canvasSeen") private var seen = false

  var body: some View {
    HStack {
      Spacer(minLength: 0)
      Button {
        seen = true
        nav.canvas = Nav.CanvasPlace(id: projectId)
      } label: {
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
        .padding(.horizontal, 14)
        .frame(height: 36)
        .background(Color.a1TertiaryFill, in: Capsule())
        .contentShape(Capsule())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Canvas")
      .accessibilityIdentifier("images.canvas")
    }
  }
}

/// A project's images over the whole app, as a grid or on their Canvas (web: ImagesStage). It opens in the view it was
/// left in.
struct ImagesStageView: View {
  /// What the buttons at the top take, below the status bar.
  static let bar = 60.0

  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID
  @State private var mode: ImagesMode
  @State private var model: ImageCanvasModel
  #if os(iOS)
  @Namespace private var imageZoom
  #endif

  init(projectId: ProjectID) {
    self.projectId = projectId
    _mode = State(initialValue: .saved(for: projectId))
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
    .onChange(of: mode) { _, mode in mode.save(for: projectId) }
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
