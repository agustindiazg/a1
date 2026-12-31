import A1Kit
import SwiftUI

extension ProjectViewName {
  var label: String {
    switch self {
    case .all: "Todo"
    case .tasks: "Tareas"
    case .images: "Imágenes"
    case .notes: "Notas"
    case .links: "Links"
    }
  }
}

/// Everything a project has, or one kind of it (web: ProjectViewChips).
struct ProjectViewChips: View {
  let views: [ProjectViewName]
  let current: ProjectViewName
  /// Room at both ends, so the chips can run to the edge of the screen as they scroll.
  var inset: CGFloat = 0
  let choose: (ProjectViewName) -> Void

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(views, id: \.self) { view in
          let selected = view == current
          Button { choose(view) } label: {
            Text(view.label)
              .font(.subheadline.weight(selected ? .semibold : .regular))
              .foregroundStyle(selected ? Color.a1SurfaceBackground : .primary)
              .padding(.horizontal, 14)
              .padding(.vertical, verticalPadding)
              .background(selected ? Color.primary : Color.a1TertiaryFill, in: Capsule())
              // A finger's target is taller than what's drawn.
              .padding(.vertical, 4)
              .contentShape(Rectangle())
          }
          .buttonStyle(MuralChipStyle())
          .accessibilityAddTraits(selected ? .isSelected : [])
          .accessibilityIdentifier("projectView.\(view.rawValue)")
        }
      }
      .padding(.horizontal, inset)
    }
    .scrollIndicators(.hidden)
    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
  }

  private var verticalPadding: CGFloat {
    #if os(macOS)
    5
    #else
    8
    #endif
  }
}

/// What a project with only tasks can hold too, under its list.
struct ProjectAddMore: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) { title; buttons }
      VStack(alignment: .leading, spacing: 6) { title; HStack(spacing: 8) { buttons } }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var title: some View {
    Text("Sumar también").font(.footnote).foregroundStyle(.secondary).padding(.trailing, 2)
  }

  @ViewBuilder private var buttons: some View {
    button("Nota", "note.text") {
      Task {
        if let note = await store.createNote(in: projectId, tags: nav.creationTags(in: projectId)) { nav.openNote(note.id) }
      }
    }
    button("Link", "link") { nav.sheet = .newLink(projectId) }
    button("Imagen", "photo") { nav.sheet = .newImage(projectId) }
  }

  private func button(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      // Not a Label: inside a List row it's laid out as the row's own, and here its title went missing.
      HStack(spacing: 5) {
        Image(systemName: symbol).foregroundStyle(Color.accentColor)
        Text(title)
      }
      .font(.footnote.weight(.medium))
      .lineLimit(1)
      .fixedSize()
      .padding(.horizontal, 11)
      .padding(.vertical, 7)
      .background(Color.a1TertiaryFill, in: Capsule())
      .padding(.vertical, 5)
      .contentShape(Rectangle())
    }
    .buttonStyle(MuralChipStyle())
    .accessibilityLabel(title)
    .accessibilityIdentifier("addMore.\(title)")
  }
}

/// A project's things on one wall (web: ProjectMural): what to do next, then its images, notes and links, newest
/// first. Or only one kind of them.
struct ProjectMuralView: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dynamicTypeSize) private var typeSize
  let projectId: ProjectID
  let view: ProjectViewName
  /// Only what has this tag (`Tags.key`). Images have no tags, so it leaves them out.
  let tagKey: String?
  let onAllTasks: () -> Void
  @State private var width: CGFloat = 0
  @State private var source = UUID()

  private enum Thing: Identifiable {
    case note(NoteMeta), link(SavedLink), image(SavedImage)

    var id: String {
      switch self {
      case .note(let note): "note:\(note.id)"
      case .link(let link): "link:\(link.id)"
      case .image(let image): "image:\(image.id)"
      }
    }

    var createdAt: Double {
      switch self {
      case .note(let note): note.createdAt
      case .link(let link): link.createdAt
      case .image(let image): image.createdAt
      }
    }
  }

  private func shows(_ kind: ProjectViewName) -> Bool { view == .all || view == kind }

  var body: some View {
    let tasks = store.tasks.values.filter { $0.projectId == projectId }
    let summary = view == .all ? tasks.filter { Tags.matches($0.tags, tagKey) } : []
    let noteTasks = Dictionary(grouping: tasks.filter { $0.noteId != nil }) { $0.noteId! }
    let images = shows(.images) && tagKey == nil ? store.images(in: projectId) : []
    let notes = shows(.notes) ? store.notes(in: projectId).filter { Tags.matches($0.tags, tagKey) } : []
    let links = shows(.links) ? store.links(in: projectId).filter { Tags.matches($0.tags, tagKey) } : []
    let things = (images.map(Thing.image) + notes.map(Thing.note) + links.map(Thing.link))
      .sorted { $0.createdAt > $1.createdAt }

    // Very large text needs the whole width.
    let count = typeSize.isAccessibilitySize ? 1 : ProjectMural.columnCount(width: width)
    let gap: CGFloat = count < 3 ? 10 : 14
    let columnWidth = max(120, (width - gap * CGFloat(count - 1)) / CGFloat(count))
    // The tasks card sits on the first two columns.
    let span = summary.isEmpty ? 0 : min(2, count)
    let tasksHeight = 64 + 46 * Double(min(ProjectTasksCard.limit, summary.count { !$0.done }))
    let columns = ProjectMural.columns(
      heights: things.map { height(of: $0, width: columnWidth, tasks: noteTasks) },
      starts: (0..<count).map { $0 < span ? tasksHeight + gap : 0 }, gap: gap)

    let column = { (index: Int) in
      LazyVStack(spacing: gap) {
        ForEach(columns[index].map { things[$0] }) { thing in
          switch thing {
          case .note(let note): NoteCard(note: note, tasks: noteTasks[note.id] ?? [])
          case .link(let link): LinkCard(link: link)
          case .image(let image): imageCard(image, among: images)
          }
        }
      }
      .frame(maxWidth: .infinity)
    }

    Group {
      if summary.isEmpty && things.isEmpty {
        Text(tagKey == nil ? "Todavía no hay nada acá." : "No hay nada con este tag.")
          .font(.subheadline)
          .foregroundStyle(.secondary)
          .frame(maxWidth: .infinity)
          .padding(.vertical, 48)
          .opacity(store.linksAndImagesLoaded ? 1 : 0)
      } else {
        HStack(alignment: .top, spacing: gap) {
          if span > 0 {
            VStack(spacing: gap) {
              ProjectTasksCard(tasks: summary, onAll: onAllTasks)
              HStack(alignment: .top, spacing: gap) { ForEach(0..<span, id: \.self) { column($0) } }
            }
            .frame(width: columnWidth * CGFloat(span) + gap * CGFloat(span - 1))
          }
          ForEach(span..<count, id: \.self) { column($0) }
        }
      }
    }
    .frame(maxWidth: .infinity)
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
  }

  private func imageCard(_ image: SavedImage, among images: [SavedImage]) -> some View {
    ImageButton(image: image, among: images, source: source) {
      SavedImageView(image: image, maxPixel: 800)
        .aspectRatio(ratio(image), contentMode: .fit)
        .clipShape(MuralCardStyle.shape)
        .modifier(MuralHover())
    }
  }

  /// Very long or very wide pictures are cropped here; opening one shows it whole.
  private func ratio(_ image: SavedImage) -> Double { min(2, max(0.6, image.aspectRatio)) }

  /// About how tall a card will be, to keep the columns level (measuring them all would load them all).
  private func height(of thing: Thing, width: CGFloat, tasks: [NoteID: [TaskItem]]) -> Double {
    let lines = { (text: String, letter: Double, most: Int) in
      Double(min(most, max(1, Int((Double(text.count) * letter / (width - 28)).rounded(.up)))))
    }
    switch thing {
    case .image(let image):
      return width / ratio(image)
    case .note(let note):
      return 52 + (note.icon == nil ? 0 : 36) + lines(note.title, 9, 3) * 21
        + (note.excerpt.isEmpty ? 0 : lines(note.excerpt, 7.5, 5) * 20) + (tasks[note.id] == nil ? 0 : 36)
    case .link(let link):
      return (link.picture.map { width / LinkTile.ratio($0) } ?? 80) + 44 + lines(link.title, 8.5, 3) * 20 + (link.tags?.isEmpty == false ? 24 : 0)
    }
  }
}

/// Cards answer the finger, and on the Mac the pointer.
private struct MuralCardStyle: ButtonStyle {
  static let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .contentShape(Self.shape)
      #if os(iOS)
      .contentShape(.contextMenuPreview, Self.shape)
      #endif
      .opacity(configuration.isPressed ? 0.8 : 1)
      .modifier(MuralHover())
  }
}

private struct MuralChipStyle: ButtonStyle {
  @State private var hovering = false

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .opacity(configuration.isPressed ? 0.6 : hovering ? 0.8 : 1)
      .onHover { hovering = $0 }
  }
}

private struct MuralHover: ViewModifier {
  #if os(macOS)
  @State private var hovering = false
  #endif

  func body(content: Content) -> some View {
    #if os(macOS)
    content
      .shadow(color: .black.opacity(hovering ? 0.18 : 0), radius: 6, y: 2)
      .onHover { hovering = $0 }
    #else
    content
    #endif
  }
}

extension ProjectColor {
  /// A note's paper (web: --paper-*), always read in dark ink.
  fileprivate func paper(_ scheme: ColorScheme) -> Color {
    let dark = scheme == .dark
    return switch self {
    case .gray, .blue: Color(hex: dark ? 0x9fcaee : 0xbcdffc)
    case .red: Color(hex: dark ? 0xf0a196 : 0xffb8ad)
    case .orange: Color(hex: dark ? 0xf2b779 : 0xffcb94)
    case .yellow: Color(hex: dark ? 0xf2cf5b : 0xffe07a)
    case .green: Color(hex: dark ? 0xa3d6b3 : 0xbfe9cc)
    case .purple: Color(hex: dark ? 0xb9adf5 : 0xd3c8ff)
    case .pink: Color(hex: dark ? 0xf2aecb : 0xffcae0)
    }
  }
}

extension Color {
  fileprivate init(hex: UInt32) {
    self.init(red: Double(hex >> 16 & 0xff) / 255, green: Double(hex >> 8 & 0xff) / 255, blue: Double(hex & 0xff) / 255)
  }
}

/// The text styles of the cards: a Mac's are smaller, so its cards go one step up.
private enum MuralFont {
  #if os(macOS)
  static let title = Font.title3.weight(.semibold)
  static let text = Font.body
  static let small = Font.callout
  #else
  static let title = Font.callout.weight(.semibold)
  static let text = Font.subheadline
  static let small = Font.caption
  #endif
}

private struct NoteCard: View {
  @Environment(Nav.self) private var nav
  @Environment(\.colorScheme) private var scheme
  let note: NoteMeta
  /// The ones written in it.
  let tasks: [TaskItem]
  private let ink = Color(hex: 0x1f1d17)

  var body: some View {
    let done = tasks.count(where: \.done)
    Button { nav.openNote(note.id) } label: {
      VStack(alignment: .leading, spacing: 6) {
        if let icon = note.icon {
          Text(icon).font(.title2).accessibilityHidden(true)
        }
        Text(note.title).font(MuralFont.title).lineLimit(3)
        if !note.excerpt.isEmpty {
          Text(note.excerpt).font(MuralFont.text).lineLimit(5).opacity(0.8)
        }
        if !tasks.isEmpty {
          Capsule()
            .fill(.black.opacity(0.12))
            .overlay {
              Capsule().fill(ink).scaleEffect(x: Double(done) / Double(tasks.count), anchor: .leading)
            }
            .clipShape(Capsule())
            .frame(height: 6)
            .padding(.top, 4)
            .accessibilityHidden(true)
          Text("\(done) de \(tasks.count) hechas").font(MuralFont.small.weight(.medium))
        }
        Text(footer).font(MuralFont.small).opacity(0.75).lineLimit(2)
      }
      .multilineTextAlignment(.leading)
      .foregroundStyle(ink)
      .padding(14)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(ProjectMural.noteColor(note.id).paper(scheme), in: MuralCardStyle.shape)
    }
    .buttonStyle(MuralCardStyle())
    .accessibilityIdentifier("note.\(note.id)")
    .contextMenu { NoteContextMenuItems(note: note) }
  }

  private var footer: String {
    let updated = Date(timeIntervalSince1970: note.updatedAt / 1000)
      .formatted(.relative(presentation: .named).locale(.app))
    return ([updated] + (note.tags ?? []).map { "#\($0)" }).joined(separator: "  ")
  }
}

/// The picture its page offers, or the site's initial when there is none or it can't load.
private struct LinkTile: View {
  @Environment(AppStore.self) private var store
  let link: SavedLink
  let site: String
  @State private var loaded: CGImage?
  @State private var failed = false

  static func ratio(_ picture: LinkPicture) -> Double { min(2, max(1, picture.aspectRatio)) }

  var body: some View {
    Group {
      if let picture = link.picture, !failed {
        // White behind it: many are logos on a transparent background.
        (loaded == nil ? Color.a1TertiaryFill : .white)
          .aspectRatio(Self.ratio(picture), contentMode: .fit)
          .overlay {
            if let loaded { Image(decorative: loaded, scale: 1).resizable().scaledToFill() }
          }
          .clipped()
      } else {
        let color = ProjectMural.siteColor(site).color
        Text(site.prefix(1).uppercased())
          .font(.system(size: 36, weight: .bold))
          .foregroundStyle(color)
          .frame(maxWidth: .infinity)
          .frame(height: 80)
          .background(color.opacity(0.2))
      }
    }
    .accessibilityHidden(true)
    // Coming back online tries again what couldn't load.
    .task(id: store.connection == .live) {
      guard let picture = link.picture, loaded == nil else { return }
      do {
        loaded = try await store.linkPreviews.thumbnail(for: picture, maxPixel: 800)
        failed = false
      } catch {
        if !Task.isCancelled { failed = true }
      }
    }
  }
}

private struct LinkCard: View {
  @Environment(Nav.self) private var nav
  @Environment(\.openURL) private var openURL
  let link: SavedLink

  /// The Mac's page and window backgrounds look the same: there the card needs a tint of its own.
  private var cardFill: Color {
    #if os(macOS)
    Color.primary.opacity(0.05)
    #else
    Color.a1DetailHeaderBackground
    #endif
  }

  var body: some View {
    let site = ProjectMural.site(of: link.url)
    // Without a title of its own, a link is its site and its page.
    let untitled = link.title == link.host
    let line = untitled ? link.subtitle : site
    Button {
      if let url = NoteLines.openableURL(link.url) { openURL(url) } else { nav.sheet = .link(link.id) }
    } label: {
      VStack(alignment: .leading, spacing: 0) {
        LinkTile(link: link, site: site).id(link.preview)
        VStack(alignment: .leading, spacing: 3) {
          Text(untitled ? site : link.title).font(MuralFont.text.weight(.semibold)).lineLimit(3)
          if let line {
            Text(line).font(MuralFont.small).foregroundStyle(.secondary).lineLimit(1)
          }
          if let tags = link.tags, !tags.isEmpty {
            TagPills(tags: tags, projectId: link.projectId)
              .frame(maxWidth: .infinity, alignment: .leading)
              .clipped()
              .padding(.top, 3)
          }
        }
        .multilineTextAlignment(.leading)
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(cardFill)
      .clipShape(MuralCardStyle.shape)
      // The page is white, and so are many pictures.
      .overlay { MuralCardStyle.shape.strokeBorder(Color.primary.opacity(0.1)) }
    }
    .buttonStyle(MuralCardStyle())
    .accessibilityHint("Abre el link")
    .accessibilityIdentifier("link.\(link.id)")
    .contextMenu {
      Button("Detalles", systemImage: "info.circle") { nav.sheet = .link(link.id) }
      LinkMenuItems(link: link)
    }
  }
}

/// What to do next in the project, and the way to its whole list.
private struct ProjectTasksCard: View {
  static let limit = 3
  /// How long a task checked here stays, crossed out, before the next one takes its place.
  private static let checkedStay = Duration.milliseconds(1500)

  @Environment(AppStore.self) private var store
  @Environment(\.colorScheme) private var scheme
  let tasks: [TaskItem]
  let onAll: () -> Void
  @State private var checked: Set<TaskID> = []

  var body: some View {
    let open = tasks.count { !$0.done }
    let next = ProjectMural.nextTasks(tasks.filter { !$0.done || checked.contains($0.id) }, limit: Self.limit)
    let accent = Color(hex: scheme == .dark ? 0xb4b7ff : 0x4338ca)
    VStack(alignment: .leading, spacing: 2) {
      HStack {
        Text("Tareas").font(MuralFont.title).accessibilityAddTraits(.isHeader)
        Spacer()
        Button(action: onAll) {
          Text(open > 0 ? "Ver todas (\(open))" : "Ver todas")
            .font(MuralFont.text.weight(.medium))
            .foregroundStyle(accent)
            .padding(8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(-8)
        .accessibilityIdentifier("mural.allTasks")
      }
      .padding(.bottom, 4)
      if next.isEmpty {
        Text("Todo listo.").font(MuralFont.text).foregroundStyle(.secondary)
      }
      ForEach(next) { task in
        NextTaskRow(task: task, accent: accent) { check(task) }
      }
    }
    .padding(16)
    .background(Color(hex: scheme == .dark ? 0x2b2c4f : 0xe6e5ff), in: MuralCardStyle.shape)
    .animation(.default, value: next.map(\.id))
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("mural.tasks")
  }

  private func check(_ task: TaskItem) {
    store.toggle(task.id)
    guard !task.done else { return }
    checked.insert(task.id)
    Task {
      try? await Task.sleep(for: Self.checkedStay)
      checked.remove(task.id)
    }
  }
}

private struct NextTaskRow: View {
  @Environment(Nav.self) private var nav
  let task: TaskItem
  let accent: Color
  let onCheck: () -> Void

  var body: some View {
    HStack(alignment: .top, spacing: 0) {
      Button(action: onCheck) {
        Image(systemName: task.done ? "checkmark.circle.fill" : "circle")
          .font(.system(size: 20))
          .foregroundStyle(task.done ? accent : .secondary)
          .contentTransition(.symbolEffect(.replace))
          .padding(.vertical, 8)
          .padding(.leading, 8)
          .padding(.trailing, 10)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .padding(.leading, -8)
      .accessibilityLabel("\(task.done ? "Reabrir" : "Completar") \(task.title)")

      Button { nav.selectTask(task.id) } label: {
        VStack(alignment: .leading, spacing: 2) {
          Text(task.title)
            .font(MuralFont.text.weight(.medium))
            .strikethrough(task.done)
            .foregroundStyle(task.done ? .secondary : .primary)
            .lineLimit(2)
            .multilineTextAlignment(.leading)
          if let due = task.dueDate, !task.done { DueLabel(iso: due, dueTime: task.dueTime) }
        }
        .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
    }
    .contextMenu { TaskMenuItems(task: task) }
  }
}
