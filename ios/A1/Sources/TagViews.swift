import A1Kit
import SwiftUI

extension ProjectColor {
  /// Text on a tag pill: the color pulled toward the primary text color, so it reads in light and dark.
  var tagForeground: Color { color.mix(with: .primary, by: 0.4) }
}

/// A colored dot for a menu item. Menus tint SF Symbols with the accent color, so the dot is an image
/// that keeps its own color.
func tagDot(_ color: ProjectColor) -> Image {
  #if os(macOS)
  let config = NSImage.SymbolConfiguration(paletteColors: [NSColor(color.color)])
  if let image = NSImage(systemSymbolName: "circle.fill", accessibilityDescription: nil)?.withSymbolConfiguration(config) {
    image.isTemplate = false
    return Image(nsImage: image)
  }
  #else
  if let image = UIImage(systemName: "circle.fill")?.withTintColor(UIColor(color.color), renderingMode: .alwaysOriginal) {
    return Image(uiImage: image)
  }
  #endif
  return Image(systemName: "circle.fill")
}

/// A tag as a tinted pill in its color (web: TagPill).
struct TagPill: View {
  let tag: String
  let color: ProjectColor
  var small = false

  var body: some View {
    Text(tag)
      .font(small ? .caption2.weight(.medium) : .caption.weight(.medium))
      .lineLimit(1)
      .foregroundStyle(color.tagForeground)
      .padding(.horizontal, small ? 5 : 7)
      .padding(.vertical, small ? 1.5 : 3)
      .background(color.color.opacity(0.18), in: RoundedRectangle(cornerRadius: small ? 4 : 5, style: .continuous))
  }
}

/// An item's tags as pills in one line, colored where the item lives (nil: private).
struct TagPills: View {
  @Environment(AppStore.self) private var store
  let tags: [String]
  let projectId: ProjectID?
  var small = true

  var body: some View {
    let colors = store.tagColors(projectId: projectId)
    HStack(spacing: 4) {
      ForEach(tags, id: \.self) { tag in
        TagPill(tag: tag, color: Tags.color(tag, in: colors), small: small)
          .fixedSize()
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("Tags: \(tags.joined(separator: ", "))")
  }
}

/// The colors of a place's tags, like Notion's option list: each tag with the palette under it.
struct TagColorsSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  /// The project the tags live in, or nil for your private notes and links.
  let projectId: ProjectID?
  let tags: [String]

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ForEach(tags, id: \.self) { tag in
            let key = Tags.key(tag)
            let picked = store.tagColors(projectId: projectId)?[key].flatMap(ProjectColor.init(rawValue:))
            let current = picked ?? Tags.defaultColor(key: key)
            VStack(alignment: .leading, spacing: 8) {
              HStack {
                TagPill(tag: tag, color: current)
                Spacer(minLength: 8)
                if picked != nil {
                  Button("Predeterminado") { store.setTagColor(tag, projectId: projectId, color: nil) }
                    .font(.footnote)
                    .accessibilityLabel("Color predeterminado para \(tag)")
                }
              }
              HStack(spacing: 0) {
                ForEach(ProjectColor.allCases, id: \.self) { color in
                  Swatch(color: color, selected: current == color) {
                    store.setTagColor(tag, projectId: projectId, color: color)
                  }
                  .frame(maxWidth: .infinity)
                }
              }
              .accessibilityElement(children: .contain)
              .accessibilityLabel("Color de \(tag)")
            }
            .buttonStyle(.borderless)
            .padding(.vertical, 4)
          }
        } footer: {
          Text(projectId == nil ? "Colores de los tags de tus notas y links privados." : "Todos en el proyecto ven estos colores.")
        }
      }
      .a1SheetFrame(minWidth: 420, minHeight: 420)
      .navigationTitle("Colores de tags")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button { dismiss() } label: { SheetButtonLabel("Listo", systemImage: "checkmark") }
            .accessibilityLabel("Listo")
        }
      }
    }
  }
}

/// "Nuevo tag" or "Colores de tags", asked for by a tags menu.
struct TagSheetRequest: Identifiable {
  enum Kind {
    case create(_ done: (_ tag: String, _ color: ProjectColor?) -> Void)
    case colors(_ tags: [String])
  }

  let id = UUID()
  let projectId: ProjectID?
  let kind: Kind
}

/// Presents the tags menu's sheets from the root of a screen or sheet. A sheet attached to the Tags row
/// itself goes away whenever the form drops that row: the keyboard of "Nuevo tag" pushes the task sheet's
/// form up, the row leaves the screen, and the sheet closed and opened again when the row came back.
@MainActor @Observable
final class TagSheetHost {
  var request: TagSheetRequest?
}

extension EnvironmentValues {
  @Entry var tagSheetHost: TagSheetHost?
}

private struct TagSheetHosting: ViewModifier {
  @State private var host = TagSheetHost()

  func body(content: Content) -> some View {
    @Bindable var host = host
    content
      .environment(\.tagSheetHost, host)
      .sheet(item: $host.request) { request in
        switch request.kind {
        case let .create(done): NewTagSheet(projectId: request.projectId, create: done)
        case let .colors(tags): TagColorsSheet(projectId: request.projectId, tags: tags)
        }
      }
  }
}

extension View {
  /// Every screen root and sheet with a tags menu in it needs one: menus inside a sheet would otherwise
  /// reach the host of the screen under it, which can't present while that sheet is up.
  func hostsTagSheets() -> some View { modifier(TagSheetHosting()) }
}

/// Tags, built like the due date row (web: TagField): a menu of the tags already used where the item
/// lives, ✓ on the applied ones (tap to remove), then "Nuevo tag…" asks for a name and a color.
struct TagsMenu<MenuLabel: View>: View {
  @Environment(AppStore.self) private var store
  @Environment(\.tagSheetHost) private var host
  let tags: [String]
  /// Editing several items at once: the tags only some have, marked "−" (tap to add to all). `tags` are in all.
  var partial: [String] = []
  /// Where the item lives (nil: private), for the tags to offer.
  let projectId: ProjectID?
  /// False for tags kept in a form before the item exists (its place may not exist yet either).
  var editsColors = true
  let change: (_ tag: String, _ add: Bool) -> Void
  @ViewBuilder var label: () -> MenuLabel

  /// The server's list also has tags only it knows (links in other devices' caches, deleted tasks' projects).
  @State private var remote: [String] = []
  @State private var creating = false
  @State private var coloring = false

  var body: some View {
    let applied = Set((tags + partial).map(Tags.key))
    let others = Tags.sorted(
      Tags.unique(store.localTagOptions(projectId: projectId) + remote).filter { !applied.contains(Tags.key($0)) }
    )
    let full = tags.count >= Tags.limit
    let colors = store.tagColors(projectId: projectId)

    Menu {
      ForEach(tags, id: \.self) { tag in
        Button { change(tag, false) } label: { Label(tag, systemImage: "checkmark") }
          .accessibilityLabel("Quitar tag \(tag)")
      }
      ForEach(partial, id: \.self) { tag in
        Button { change(tag, true) } label: { Label(tag, systemImage: "minus") }
          .accessibilityLabel("Agregar tag \(tag) a todas")
      }
      ForEach(others, id: \.self) { tag in
        Button { change(tag, true) } label: {
          Label { Text(tag) } icon: { tagDot(Tags.color(tag, in: colors)) }
        }
        .disabled(full)
      }
      if !(tags.isEmpty && partial.isEmpty && others.isEmpty) { Divider() }
      Button("Nuevo tag…", systemImage: "plus") {
        present(.create { label, color in create(label, color: color, matching: partial + others) }) { creating = true }
      }
      .disabled(full)
      if !(tags.isEmpty && partial.isEmpty) {
        Button("Quitar tags", systemImage: "xmark", role: .destructive) {
          for tag in tags + partial { change(tag, false) }
        }
      }
      if editsColors && !(tags.isEmpty && partial.isEmpty && others.isEmpty) {
        Button("Colores de tags…", systemImage: "paintpalette") {
          present(.colors(Tags.unique(tags + partial + others))) { coloring = true }
        }
      }
    } label: {
      label()
    }
    .task(id: projectId) { remote = await store.tagSuggestions(projectId: projectId) }
    .sheet(isPresented: $coloring) {
      TagColorsSheet(projectId: projectId, tags: Tags.unique(tags + partial + others))
    }
    .sheet(isPresented: $creating) {
      NewTagSheet(projectId: projectId) { label, color in create(label, color: color, matching: partial + others) }
    }
  }

  /// From the screen's or sheet's root when there's a host; from here only as a fallback.
  private func present(_ kind: TagSheetRequest.Kind, fallback: () -> Void) {
    if let host {
      host.request = TagSheetRequest(projectId: projectId, kind: kind)
    } else {
      fallback()
    }
  }

  private func create(_ label: String, color: ProjectColor?, matching others: [String]) {
    let key = Tags.key(label)
    // Typing an existing tag in another case reuses its spelling.
    let tag = others.first { Tags.key($0) == key } ?? label
    if !tags.contains(where: { Tags.key($0) == key }) { change(tag, true) }
    if let color { store.setTagColor(tag, projectId: projectId, color: color) }
  }
}

/// "Nuevo tag": its name and, like Notion, its color. The color is where the item lives, and stays at
/// the tag's current one (its default, or the one already picked there) unless a swatch is tapped.
struct NewTagSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let projectId: ProjectID?
  let create: (_ tag: String, _ color: ProjectColor?) -> Void
  @State private var name = ""
  @State private var picked: ProjectColor?
  @FocusState private var focused: Bool

  var body: some View {
    let label = String(Tags.clean(name).prefix(Tags.maxLength))
    let current = picked ?? Tags.color(label, in: store.tagColors(projectId: projectId))
    NavigationStack {
      Form {
        Section {
          TextField("Nombre", text: $name, prompt: Text("Nombre del tag"))
            .a1PlaceholderField()
            .focused($focused)
            .submitLabel(.done)
            .onSubmit(submit)
            .accessibilityIdentifier("tags.newName")
        }
        Section {
          VStack(alignment: .leading, spacing: 10) {
            TagPill(tag: label.isEmpty ? "Nuevo tag" : label, color: current, small: false)
              .opacity(label.isEmpty ? 0.6 : 1)
              .accessibilityHidden(true)
            HStack(spacing: 0) {
              ForEach(ProjectColor.allCases, id: \.self) { color in
                Swatch(color: color, selected: current == color) { picked = color }
                  .frame(maxWidth: .infinity)
              }
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel("Color")
          }
          .buttonStyle(.borderless)
          .padding(.vertical, 4)
        } header: {
          Text("Color")
        }
      }
      .a1SheetFrame(minWidth: 400, minHeight: 280)
      .navigationTitle("Nuevo tag")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button { dismiss() } label: { SheetButtonLabel("Cancelar", systemImage: "xmark") }
            .accessibilityLabel("Cancelar")
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(action: submit) { SheetButtonLabel("Crear", systemImage: "checkmark") }
            .accessibilityLabel("Crear")
            .disabled(label.isEmpty)
        }
      }
    }
    .presentationDetents([.medium])
    .onAppear { focused = true }
  }

  private func submit() {
    let label = String(Tags.clean(name).prefix(Tags.maxLength))
    guard !label.isEmpty else { return }
    create(label, picked)
    dismiss()
  }
}

/// A form row like "Fecha límite": label on the left, the tags and ↕ on the right.
struct TagsRow: View {
  let tags: [String]
  let projectId: ProjectID?
  var editsColors = true
  let change: (_ tag: String, _ add: Bool) -> Void

  init(tags: [String], projectId: ProjectID?, editsColors: Bool = true, change: @escaping (_ tag: String, _ add: Bool) -> Void) {
    self.tags = tags
    self.projectId = projectId
    self.editsColors = editsColors
    self.change = change
  }

  /// Tags kept in a form until it's saved (new task, note or link).
  init(draft: Binding<[String]>, projectId: ProjectID?) {
    self.init(tags: draft.wrappedValue, projectId: projectId, editsColors: false) { tag, add in
      if add {
        draft.wrappedValue = Tags.unique(draft.wrappedValue + [tag])
      } else {
        draft.wrappedValue.removeAll { Tags.key($0) == Tags.key(tag) }
      }
    }
  }

  var body: some View {
    LabeledContent {
      TagsMenu(tags: tags, projectId: projectId, editsColors: editsColors, change: change) {
        HStack(spacing: 5) {
          if tags.isEmpty {
            Text("Sin tags").foregroundStyle(.secondary)
          } else {
            TagPills(tags: tags, projectId: projectId, small: false)
          }
          Image(systemName: "chevron.up.chevron.down")
            .font(.caption2)
            .foregroundStyle(.tertiary)
        }
      }
      #if os(macOS)
      .menuStyle(.borderlessButton)
      .menuIndicator(.hidden)
      .fixedSize()
      #endif
      .accessibilityLabel(tags.isEmpty ? "Tags" : "Tags: \(tags.joined(separator: ", "))")
      .accessibilityIdentifier("tags.menu")
    } label: {
      Label("Tags", systemImage: "tag")
    }
  }
}

/// A pill under a title (note header): dashed "Tags" when empty, just the tag pills otherwise. Same menu.
struct TagsChip: View {
  let tags: [String]
  let projectId: ProjectID?
  let change: (_ tag: String, _ add: Bool) -> Void

  var body: some View {
    TagsMenu(tags: tags, projectId: projectId, change: change) {
      HStack(spacing: 5) {
        if tags.isEmpty {
          Image(systemName: "tag")
            .font(.caption)
          Text("Tags")
        } else {
          TagPills(tags: tags, projectId: projectId, small: false)
        }
      }
      .font(.footnote.weight(.medium))
      .foregroundStyle(Color.secondary)
      .padding(.horizontal, tags.isEmpty ? 10 : 0)
      .padding(.vertical, tags.isEmpty ? 5 : 2)
      .background {
        if tags.isEmpty {
          Capsule().strokeBorder(Color.secondary.opacity(0.45), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
        }
      }
      .contentShape(Rectangle())
    }
    .menuIndicator(.hidden)
    .buttonStyle(.plain)
    .fixedSize()
    .accessibilityLabel(tags.isEmpty ? "Tags" : "Tags: \(tags.joined(separator: ", "))")
    .accessibilityIdentifier("tags.chip")
  }
}

/// The project title's tag menu. Selection uses the normalized key, display keeps the original spelling.
struct TagFilterMenu: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let tags: [String]
  let projectId: ProjectID
  let onEditColors: () -> Void

  var body: some View {
    if !tags.isEmpty {
      let colors = store.tagColors(projectId: projectId)
      let active = nav.projectTagFilters[projectId].map(Tags.key)
      Menu {
        Section("Filtrar por tag") {
          ForEach(tags, id: \.self) { tag in
            let key = Tags.key(tag)
            Button {
              nav.projectTagFilters[projectId] = active == key ? nil : tag
            } label: {
              if active == key {
                Label(tag, systemImage: "checkmark")
              } else {
                Label { Text(tag) } icon: { tagDot(Tags.color(tag, in: colors)) }
              }
            }
          }
          if active != nil {
            Button("Quitar filtro", systemImage: "xmark") { nav.projectTagFilters[projectId] = nil }
          }
          Button("Colores de tags…", systemImage: "paintpalette", action: onEditColors)
        }
      } label: {
        HStack(spacing: 5) {
          Image(systemName: "line.3.horizontal.decrease")
          Text("Tags")
        }
        .font(.subheadline.weight(.semibold))
        .foregroundStyle(active == nil ? Color.accentColor : .white)
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(Color.accentColor.opacity(active == nil ? 0.1 : 1), in: Capsule())
        #if os(iOS)
        .frame(minHeight: 44)
        #endif
        .contentShape(Rectangle())
      }
      #if os(macOS)
      .menuStyle(.button)
      #endif
      .buttonStyle(.plain)
      .menuIndicator(.hidden)
      .fixedSize()
      .help("Filtrar por tag")
      .accessibilityLabel("Filtrar por tag")
      .accessibilityIdentifier("tags.filter")
    }
  }
}

/// While a tag filter is on (like the assignee filter's banner): which tag, and "Quitar".
struct TagFilterBanner: View {
  @Environment(AppStore.self) private var store
  let tag: String
  /// Where the tag lives, for its color (nil: its default color).
  var projectId: ProjectID?
  let onClear: () -> Void

  var body: some View {
    HStack(spacing: 8) {
      Text("Con el tag")
        .foregroundStyle(.secondary)
      TagPill(tag: tag, color: Tags.color(tag, in: projectId.flatMap { store.tagColors(projectId: $0) }))
      Spacer(minLength: 4)
      Button(action: onClear) {
        HStack(spacing: 4) {
          Text("Quitar")
          Image(systemName: "xmark.circle.fill")
        }
        .font(.footnote.weight(.medium))
      }
      .buttonStyle(.borderless)
    }
    .font(.footnote)
    .padding(.horizontal, 12)
    .padding(.vertical, 8)
    .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
  }
}

/// These tags once each, alphabetical (what a filter bar offers).
func filterTags(_ values: some Sequence<String>) -> [String] {
  Tags.sorted(Tags.unique(values))
}
