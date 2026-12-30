import A1Kit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// "Imágenes": every picture you saved (from the share sheet, Fotos, a file or the clipboard), newest first, each
/// at its own shape. The menu narrows it to one project or your private ones; search looks at notes and sources.
struct ImagesListView: View {
  private enum Filter: Hashable {
    case all, place(ProjectID?)
  }

  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var query = ""
  @State private var filter = Filter.all

  /// Projects with images, in your order.
  private var projects: [TaskProject] {
    let ids = Set(store.visibleImages.compactMap(\.projectId))
    return store.orderedProjects.filter { ids.contains($0.id) }
  }

  private var shown: [SavedImage] {
    let needle = query.trimmingCharacters(in: .whitespaces)
    return store.visibleImages.filter { image in
      if case let .place(id) = filter, image.projectId != id { return false }
      return needle.isEmpty || [image.caption, image.sourceUrl].contains { $0?.localizedStandardContains(needle) == true }
    }
  }

  var body: some View {
    Group {
      #if os(macOS)
      MacPage("Imágenes", count: store.visibleImages.count) {
        if !store.visibleImages.isEmpty { MacFilterField(text: $query, prompt: "Buscar imágenes") }
      } content: {
        content
      }
      .navigationTitle("")
      #else
      ScrollView {
        // Full width even when empty: a ScrollView is as wide as its content, and the empty state sits over it.
        content.frame(maxWidth: .infinity).padding(.horizontal, 16).padding(.vertical, 8)
      }
      .background(Color.a1SurfaceBackground)
      .overlay { emptyState }
      .navigationTitle("Imágenes")
      .a1Searchable(text: $query, prompt: "Buscar imágenes")
      #endif
    }
    .refreshable { store.reloadImages() }
    .toolbar {
      ToolbarItem(placement: .a1Trailing) {
        Menu {
          Picker("Mostrar", selection: $filter) {
            Label("Todas", systemImage: "photo.on.rectangle").tag(Filter.all)
            Label("Privadas", systemImage: "lock").tag(Filter.place(nil))
            ForEach(projects) { Text($0.displayName).tag(Filter.place($0.id)) }
          }
          .pickerStyle(.inline)
        } label: {
          Image(systemName: filter == .all ? "line.3.horizontal.decrease" : "line.3.horizontal.decrease.circle.fill")
        }
        .menuIndicator(.hidden)
        .help("Filtrar")
        .accessibilityLabel("Filtrar")
        .accessibilityIdentifier("images.filter")
      }
      // iPad/Mac, or pushed on Inicio when Imágenes isn't in the dock: the dock's main action makes tasks there.
      if nav.split || !nav.dockTabs.contains(.images) {
        ToolbarSpacer(.fixed, placement: .a1Trailing)
        ToolbarItem(placement: .a1Trailing) {
          Button(action: add) { Image(systemName: "plus") }
            .a1PrimaryAction()
            .help("Nueva imagen")
            .accessibilityLabel("Nueva imagen")
        }
      }
    }
    // The filtered project was deleted, or its last image moved.
    .onChange(of: store.visibleImages) { _, images in
      if case let .place(id) = filter, !images.contains(where: { $0.projectId == id }) { filter = .all }
    }
  }

  /// A new image starts in the project you're looking at.
  private func add() {
    if case let .place(id) = filter { nav.sheet = .newImage(id) } else { nav.sheet = .newImage(nil) }
  }

  @ViewBuilder private var content: some View {
    if !shown.isEmpty {
      ImageGrid(images: shown)
    } else {
      #if os(macOS)
      emptyState.frame(maxWidth: .infinity).padding(.vertical, 64)
      #endif
    }
  }

  @ViewBuilder private var emptyState: some View {
    if store.images == nil && !store.imagesFailed {
      ProgressView()
    } else if store.images == nil {
      ContentUnavailableView {
        Label("No se pudieron cargar las imágenes", systemImage: "wifi.exclamationmark")
      } actions: {
        Button("Reintentar") { store.reloadImages() }
      }
    } else if store.visibleImages.isEmpty {
      ContentUnavailableView {
        Label("Todavía no hay imágenes", systemImage: "photo")
      } description: {
        #if os(macOS)
        Text("Guardá una imagen para vos o en un proyecto.")
        #else
        Text("Compartí una imagen desde cualquier app y elegí A1, o agregala desde acá.")
        #endif
      } actions: {
        Button("Nueva imagen", action: add)
      }
    } else if shown.isEmpty {
      ContentUnavailableView("No hay imágenes que coincidan", systemImage: "magnifyingglass")
    }
  }
}

/// Columns of pictures, none cropped: each goes to the shortest column, so they stay level and near their order.
struct ImageGrid: View {
  let images: [SavedImage]
  @State private var source = UUID()
  @State private var width: CGFloat = 0

  private struct Column: Identifiable {
    let id: Int
    var images: [SavedImage] = []
    var height = 0.0
  }

  private var columns: [Column] {
    var columns = (0..<max(2, Int(width / 210))).map { Column(id: $0) }
    for image in images {
      guard let i = columns.indices.min(by: { columns[$0].height < columns[$1].height }) else { break }
      columns[i].images.append(image)
      columns[i].height += 1 / image.aspectRatio + (image.caption == nil ? 0.05 : 0.2)
    }
    return columns
  }

  var body: some View {
    HStack(alignment: .top, spacing: 10) {
      ForEach(columns) { column in
        LazyVStack(spacing: 10) {
          ForEach(column.images) { image in
            ImageButton(image: image, among: images, source: source) {
              VStack(alignment: .leading, spacing: 4) {
                SavedImageView(image: image, maxPixel: 800)
                  .aspectRatio(image.aspectRatio, contentMode: .fit)
                  .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                if let caption = image.caption {
                  Text(caption).font(.caption).foregroundStyle(.secondary).lineLimit(2).padding(.horizontal, 2)
                }
              }
            }
          }
        }
      }
    }
    .frame(maxWidth: .infinity)
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
  }
}

/// A row of pictures that scrolls sideways: a project's, a view's, or the latest ones on Inicio.
struct ImageStrip: View {
  let images: [SavedImage]
  /// What the viewer goes through, when there is more than the strip shows.
  var among: [SavedImage]?
  /// Room at both ends, so the pictures can run to the edge of the screen as they scroll.
  var inset: CGFloat = 0
  @State private var source = UUID()
  private let height: CGFloat = 120

  var body: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      LazyHStack(spacing: 8) {
        ForEach(images) { image in
          ImageButton(image: image, among: among ?? images, source: source) {
            SavedImageView(image: image, maxPixel: 600)
              .frame(width: height * min(image.aspectRatio, 1.6), height: height)
              .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
          }
        }
      }
      .padding(.horizontal, inset)
    }
    .frame(height: height)
  }
}

/// A picture you can tap to see it whole, or long-press for its actions.
private struct ImageButton<Content: View>: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.openURL) private var openURL
  @Environment(\.imageZoom) private var zoom
  let image: SavedImage
  /// The viewer goes through these.
  let among: [SavedImage]
  let source: UUID
  @ViewBuilder let content: () -> Content

  var body: some View {
    Button { nav.viewer = ImageGallery(among, at: image.id, from: source) } label: { content().contentShape(Rectangle()) }
      .buttonStyle(.plain)
      .modifier(ZoomSource(id: ImageTileID(source: source, image: image.id), namespace: zoom))
      .accessibilityLabel(image.caption ?? "Imagen")
      .accessibilityValue(image.projectId.flatMap { store.projects[$0]?.displayName } ?? "Privada")
      .accessibilityIdentifier("image.\(image.id)")
      .contextMenu {
        ImageShareLink(image: image)
        if let url = image.sourceUrl.flatMap(NoteLines.openableURL) {
          Button("Abrir origen", systemImage: "safari") { openURL(url) }
        }
        MoveMenu(projectId: image.projectId) { store.moveImage(image.id, to: $0) }
        Divider()
        Button("Eliminar imagen", systemImage: "trash", role: .destructive) {
          let undo = store.deleteImage(image.id)
          nav.show("Imagen eliminada", actionTitle: "Deshacer", action: undo)
        }
      }
  }
}

private struct ZoomSource: ViewModifier {
  let id: ImageTileID
  let namespace: Namespace.ID?

  func body(content: Content) -> some View {
    if let namespace { content.matchedTransitionSource(id: id, in: namespace) } else { content }
  }
}

/// A project's or a view's pictures: a strip that "Ver todas" opens into a grid. Its parts are rows of their own, for a
/// `List` (which loads only the ones on screen) or a stack.
struct ProjectImageRows: View {
  let images: [SavedImage]
  var inset: CGFloat = 0
  @State private var all = false
  @State private var perRow = 3
  @State private var source = UUID()

  /// With more than these, the strip offers to show them all.
  private static let enough = 3
  private let spacing: CGFloat = 4

  var body: some View {
    let many = images.count > Self.enough
    Group {
      if all && many {
        ForEach(Array(stride(from: 0, to: images.count, by: perRow)), id: \.self) { start in
          HStack(spacing: spacing) {
            ForEach(0..<perRow, id: \.self) { column in
              if images.indices.contains(start + column) { tile(images[start + column]) } else { Color.clear.aspectRatio(1, contentMode: .fit) }
            }
          }
          .padding(.horizontal, inset)
          .listRowInsets(EdgeInsets(top: start == 0 ? 6 : spacing, leading: 0, bottom: 0, trailing: 0))
        }
      } else {
        ImageStrip(images: images, inset: inset)
          .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: many ? 0 : 10, trailing: 0))
      }
      if many {
        Button {
          withAnimation(.easeInOut(duration: 0.2)) { all.toggle() }
        } label: {
          Text(all ? "Ver menos" : "Ver todas (\(images.count))")
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Color.accentColor)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, max(inset, 4))
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { perRow = max(3, Int($0 / 150)) }
        .listRowInsets(EdgeInsets())
      }
    }
    .listRowSeparator(.hidden)
    .listRowBackground(Color.a1SurfaceBackground)
  }

  private func tile(_ image: SavedImage) -> some View {
    ImageButton(image: image, among: images, source: source) {
      Color.clear
        .aspectRatio(1, contentMode: .fit)
        .overlay { SavedImageView(image: image, maxPixel: 600) }
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }
  }
}

/// The picture itself, decoded at the size it's shown. Fills its frame; gray while it loads.
struct SavedImageView: View {
  @Environment(AppStore.self) private var store
  let image: SavedImage
  let maxPixel: Double
  @State private var loaded: CGImage?
  @State private var failed = false

  /// Coming back online tries again what couldn't load.
  private struct Attempt: Equatable { let id: ImageID; let online: Bool }

  var body: some View {
    Color.a1TertiaryFill
      .overlay {
        if let loaded {
          Image(decorative: loaded, scale: 1).resizable().scaledToFill()
        } else if failed {
          Image(systemName: "photo.badge.exclamationmark").foregroundStyle(.secondary)
        }
      }
      .clipped()
      .task(id: Attempt(id: image.id, online: store.connection == .live)) {
        guard loaded == nil else { return }
        do {
          loaded = try await store.imageFiles.thumbnail(for: image, maxPixel: maxPixel)
          failed = false
        } catch {
          if !Task.isCancelled { failed = true }
        }
      }
  }
}

/// Shares the picture (not a link to it): other people don't need an account to see it.
struct ImageShareLink: View {
  @Environment(AppStore.self) private var store
  let image: SavedImage

  var body: some View {
    ShareLink(
      item: ImageExport(image: image, files: store.imageFiles),
      preview: SharePreview(image.caption ?? "Imagen")
    ) {
      Label("Compartir", systemImage: "square.and.arrow.up")
    }
  }
}

private struct ImageExport: Transferable {
  let image: SavedImage
  let files: ImageFiles

  static var transferRepresentation: some TransferRepresentation {
    DataRepresentation(exportedContentType: .jpeg) { export in
      let data = try await export.files.data(for: export.image)
      if export.image.contentType == "image/jpeg" { return data }
      guard let converted = PreparedImage(data) else { throw CocoaError(.fileReadCorruptFile) }
      return converted.data
    }
  }
}

extension PreparedImage {
  /// Reads and scales down what a paste button handed over; nil if it isn't a readable picture.
  static func load(from provider: NSItemProvider, then done: @escaping @MainActor @Sendable (PreparedImage?) -> Void) {
    _ = provider.loadDataRepresentation(for: .image) { data, _ in
      let image = data.flatMap { PreparedImage($0) }
      Task { @MainActor in done(image) }
    }
  }
}

/// "Nueva imagen": pick or paste one, with an optional note, and where to save it.
struct NewImageSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.dismiss) private var dismiss
  let initialProjectId: ProjectID?
  /// From "+": what else can be created instead.
  var kind: Binding<CaptureSheet.Kind>?

  @State private var prepared: PreparedImage?
  @State private var thumbnail: CGImage?
  @State private var photo: PhotosPickerItem?
  @State private var choosingFile = false
  @State private var preparing = false
  /// Counts the pictures chosen: only the last one may show, however long each takes to prepare.
  @State private var choice = 0
  @State private var caption = ""
  @State private var projectId: ProjectID?
  @State private var busy = false
  @State private var error: String?
  @State private var ready = false
  @State private var detent = PresentationDetent.medium

  var body: some View {
    NavigationStack {
      Form {
        #if os(macOS)
        if let kind {
          Section {
            HStack {
              Spacer(minLength: 0)
              CaptureKindPicker(kind: kind).labelsHidden()
              Spacer(minLength: 0)
            }
          }
        }
        #endif
        Section {
          if let thumbnail {
            Image(decorative: thumbnail, scale: 1)
              .resizable()
              .scaledToFit()
              .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
              .frame(maxWidth: .infinity, maxHeight: 240)
          }
          let pickTitle = prepared == nil ? "Elegir de Fotos" : "Elegir otra de Fotos"
          PhotosPicker(selection: $photo, matching: .images) {
            Label(pickTitle, systemImage: "photo.on.rectangle")
          }
          .accessibilityIdentifier("image.fromPhotos")
          Button("Elegir un archivo", systemImage: "folder") { choosingFile = true }
          PasteButton(supportedContentTypes: [.image]) { providers in
            if let provider = providers.first { paste(provider) }
          }
          if preparing { ProgressView() }
        } footer: {
          if let error { Text(error).foregroundStyle(.red) }
        }

        Section {
          TextField("Nota", text: $caption, prompt: Text("Nota (opcional)"), axis: .vertical)
            .a1PlaceholderField()
            .lineLimit(1...4)
          DestinationRow(title: "Guardar en", selection: $projectId)
        } footer: {
          if projectId != nil { Text("Visible para todos los miembros del proyecto.") }
        }
      }
      // While it uploads, what's on screen is what is being saved.
      .disabled(busy)
      .a1SheetFrame(minWidth: 440, minHeight: 420)
      .navigationTitle("Nueva imagen")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(role: .cancel) { dismiss() } label: { SheetButtonLabel("Cancelar", systemImage: "xmark") }
            .disabled(busy)
            .accessibilityLabel("Cancelar")
        }
        #if os(iOS)
        if let kind {
          ToolbarItem(placement: .principal) { CaptureKindPicker(kind: kind).disabled(busy) }
        }
        #endif
        ToolbarItem(placement: .confirmationAction) {
          Button(role: .confirm, action: submit) { SheetButtonLabel("Guardar", systemImage: "checkmark", busy: busy) }
            .disabled(busy || preparing || prepared == nil)
            .accessibilityLabel("Guardar imagen")
        }
      }
      .fileImporter(isPresented: $choosingFile, allowedContentTypes: [.image]) { result in
        guard case let .success(url) = result else { return }
        prepare {
          let scoped = url.startAccessingSecurityScopedResource()
          defer { if scoped { url.stopAccessingSecurityScopedResource() } }
          return PreparedImage(contentsOf: url)
        }
      }
      .onChange(of: photo) { _, item in
        guard let item else { return }
        photo = nil // so picking the same one again counts
        prepare { try await item.loadTransferable(type: Data.self).flatMap { PreparedImage($0) } }
      }
      .onAppear {
        guard !ready else { return }
        ready = true
        projectId = initialProjectId.flatMap { store.projects[$0] }?.id
        if let pasted = nav.pastedImage {
          nav.pastedImage = nil
          show(pasted, choice: choice)
        }
      }
    }
    .interactiveDismissDisabled(busy)
    .presentationDetents([.medium, .large], selection: $detent)
  }

  private func paste(_ provider: NSItemProvider) {
    let mine = startPreparing()
    PreparedImage.load(from: provider) { show($0, choice: mine) }
  }

  /// Scales the picture down off the main thread.
  private func prepare(_ read: @escaping @Sendable () async throws -> PreparedImage?) {
    let mine = startPreparing()
    Task {
      show(await Task.detached { try? await read() }.value, choice: mine)
    }
  }

  private func startPreparing() -> Int {
    choice += 1
    preparing = true
    return choice
  }

  private func show(_ image: PreparedImage?, choice mine: Int) {
    guard mine == choice else { return }
    preparing = false
    error = image == nil ? "No se pudo abrir esa imagen." : nil
    prepared = image
    guard let image else { return thumbnail = nil }
    detent = .large // room for the picture and, below it, the note and where to save it
    thumbnail = ImageDecoder.thumbnail(image.data, maxPixel: 900)
  }

  private func submit() {
    guard let prepared, !busy else { return }
    busy = true
    error = nil
    let note = SavedImage.clippedCaption(caption)
    Task {
      do {
        try await store.addImage(prepared, caption: note.isEmpty ? nil : note, projectId: projectId)
        dismiss()
      } catch {
        self.error = imageErrorMessage(error)
        busy = false
      }
    }
  }
}

/// The details of the image in the viewer: its note (saved when you close), where it lives, its source and delete.
struct ImageDetailSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  let imageId: ImageID
  let onDelete: () -> Void
  @State private var caption = ""
  /// The note as it was on opening: closing saves only what you changed, not over someone else's edit.
  @State private var openedCaption = ""
  @State private var ready = false

  var body: some View {
    NavigationStack {
      Group {
        if let image = store.image(imageId) {
          form(image)
        } else {
          ContentUnavailableView("Esta imagen ya no está disponible", systemImage: "photo")
        }
      }
      .a1SheetFrame(minWidth: 380, minHeight: 290)
      .navigationTitle("Detalles")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(role: .confirm) { dismiss() } label: { SheetButtonLabel("Listo", systemImage: "checkmark") }
            .accessibilityLabel("Listo")
        }
      }
    }
    .onAppear {
      guard !ready else { return }
      ready = true
      openedCaption = store.image(imageId)?.caption ?? ""
      caption = store.takeUnsavedImageCaption(imageId) ?? openedCaption
    }
    #if os(iOS)
    .frame(minWidth: nav.split ? 380 : nil, minHeight: nav.split ? 400 : nil) // a popover is as big as its content
    .presentationDetents([.medium, .large])
    #endif
    .onDisappear { if caption != openedCaption { store.setImageCaption(imageId, caption) } }
  }

  /// The note goes with the move, so closing doesn't send it again over what someone else wrote meanwhile.
  private func move(_ image: SavedImage, to projectId: ProjectID?) {
    let (saved, sent) = (openedCaption, caption)
    guard let moved = store.moveImage(image.id, to: projectId, caption: sent == saved ? nil : sent) else { return }
    openedCaption = sent
    Task { openedCaption = await moved.value ? sent : saved }
  }

  private func form(_ image: SavedImage) -> some View {
    Form {
      Section {
        TextField("Nota", text: $caption, prompt: Text("Agregar una nota"), axis: .vertical)
          .a1PlaceholderField()
          .lineLimit(1...6)
          .accessibilityIdentifier("image.caption")
      }

      Section {
        DestinationRow(title: "Guardada en", selection: Binding(
          get: { image.projectId },
          set: { move(image, to: $0) }
        ))
        if let url = image.sourceUrl.flatMap(NoteLines.openableURL) {
          Button("Abrir \(image.sourceHost ?? "origen")", systemImage: "safari") { openURL(url) }
        }
      } footer: {
        Text(image.projectId == nil ? "Solo vos ves esta imagen." : "Visible para todos los miembros del proyecto.")
      }

      Section {
        Button(role: .destructive, action: onDelete) {
          Label("Eliminar imagen", systemImage: "trash").foregroundStyle(.red) // the icon too
        }
      }
    }
  }
}

/// A project's images, above its tasks (iPhone/iPad list). Shows nothing until the project has one.
struct ProjectImagesSection: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID
  @Binding var collapsed: Bool

  var body: some View {
    let images = store.images(in: projectId)
    if !images.isEmpty {
      Section {
        ProjectSectionHeader("Imágenes · \(images.count)", collapsed: $collapsed) {
          Button { nav.sheet = .newImage(projectId) } label: {
            Image(systemName: "plus")
              .font(.subheadline.weight(.semibold))
              .frame(width: 28, height: 24, alignment: .trailing)
              .contentShape(Rectangle())
          }
          .buttonStyle(.borderless)
          .accessibilityLabel("Nueva imagen")
        }
        .listRowInsets(EdgeInsets(top: 6, leading: 20, bottom: 4, trailing: 20))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.a1SurfaceBackground)

        if !collapsed {
          ProjectImageRows(images: images, inset: 20)
        }
      }
      .listSectionSeparator(.hidden)
    }
  }
}

/// macOS project page: the project's images in a strip, under its links.
struct ProjectImagesStack: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID
  @Binding var collapsed: Bool

  var body: some View {
    let images = store.images(in: projectId)
    if !images.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        ProjectSectionHeader("Imágenes · \(images.count)", collapsed: $collapsed) {
          Button { nav.sheet = .newImage(projectId) } label: {
            Image(systemName: "plus")
              .font(.caption.weight(.semibold))
              .foregroundStyle(.secondary)
              .frame(width: 22, height: 20)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .help("Nueva imagen")
          .accessibilityLabel("Nueva imagen")
        }
        .padding(.horizontal, 4)

        if !collapsed { ProjectImageRows(images: images) }
      }
    }
  }
}
