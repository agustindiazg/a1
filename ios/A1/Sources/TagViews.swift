import A1Kit
import SwiftUI

/// Tags, built like the due date row (web: TagField): a menu of the tags already used where the item
/// lives, ✓ on the applied ones (tap to remove), then "Nuevo tag…" asks for a name.
struct TagsMenu<MenuLabel: View>: View {
  @Environment(AppStore.self) private var store
  let tags: [String]
  /// Where the item lives (nil: private), for the tags to offer.
  let projectId: ProjectID?
  let change: (_ tag: String, _ add: Bool) -> Void
  @ViewBuilder var label: () -> MenuLabel

  /// The server's list also has tags only it knows (links in other devices' caches, deleted tasks' projects).
  @State private var remote: [String] = []
  @State private var creating = false
  @State private var draft = ""

  var body: some View {
    let applied = Set(tags.map(Tags.key))
    let others = Tags.sorted(
      Tags.unique(store.localTagOptions(projectId: projectId) + remote).filter { !applied.contains(Tags.key($0)) }
    )
    let full = tags.count >= Tags.limit

    Menu {
      ForEach(tags, id: \.self) { tag in
        Button { change(tag, false) } label: { Label(tag, systemImage: "checkmark") }
          .accessibilityLabel("Quitar tag \(tag)")
      }
      ForEach(others, id: \.self) { tag in
        Button(tag) { change(tag, true) }
          .disabled(full)
      }
      if !tags.isEmpty || !others.isEmpty { Divider() }
      Button("Nuevo tag…", systemImage: "plus") {
        draft = ""
        creating = true
      }
      .disabled(full)
      if !tags.isEmpty {
        Button("Quitar tags", systemImage: "xmark", role: .destructive) {
          for tag in tags { change(tag, false) }
        }
      }
    } label: {
      label()
    }
    .task(id: projectId) { remote = await store.tagSuggestions(projectId: projectId) }
    .alert("Nuevo tag", isPresented: $creating) {
      TextField("Nombre del tag", text: $draft)
      Button("Cancelar", role: .cancel) {}
      Button("Crear") { create(matching: others) }
    }
  }

  private func create(matching others: [String]) {
    let label = String(Tags.clean(draft).prefix(Tags.maxLength))
    guard !label.isEmpty else { return }
    let key = Tags.key(label)
    guard !tags.contains(where: { Tags.key($0) == key }) else { return }
    // Typing an existing tag in another case reuses its spelling.
    change(others.first { Tags.key($0) == key } ?? label, true)
  }
}

/// A form row like "Fecha límite": label on the left, the tags and ↕ on the right.
struct TagsRow: View {
  let tags: [String]
  let projectId: ProjectID?
  let change: (_ tag: String, _ add: Bool) -> Void

  init(tags: [String], projectId: ProjectID?, change: @escaping (_ tag: String, _ add: Bool) -> Void) {
    self.tags = tags
    self.projectId = projectId
    self.change = change
  }

  /// Tags kept in a form until it's saved (new task, new project, new link).
  init(draft: Binding<[String]>, projectId: ProjectID?) {
    self.init(tags: draft.wrappedValue, projectId: projectId) { tag, add in
      if add {
        draft.wrappedValue = Tags.unique(draft.wrappedValue + [tag])
      } else {
        draft.wrappedValue.removeAll { Tags.key($0) == Tags.key(tag) }
      }
    }
  }

  var body: some View {
    LabeledContent {
      TagsMenu(tags: tags, projectId: projectId, change: change) {
        HStack(spacing: 5) {
          Text(tags.isEmpty ? "Sin tags" : tags.joined(separator: ", "))
            .foregroundStyle(tags.isEmpty ? Color.secondary : Color.primary)
            .lineLimit(1)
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

/// A pill under a title (note header): dashed when empty, filled with the tags otherwise. Same menu.
struct TagsChip: View {
  let tags: [String]
  let projectId: ProjectID?
  let change: (_ tag: String, _ add: Bool) -> Void

  var body: some View {
    TagsMenu(tags: tags, projectId: projectId, change: change) {
      HStack(spacing: 5) {
        Image(systemName: "tag")
          .font(.caption)
        Text(tags.isEmpty ? "Tags" : tags.joined(separator: ", "))
          .lineLimit(1)
      }
      .font(.footnote.weight(.medium))
      .foregroundStyle(tags.isEmpty ? Color.secondary : Color.primary)
      .padding(.horizontal, 10)
      .padding(.vertical, 5)
      .background {
        if tags.isEmpty {
          Capsule().strokeBorder(Color.secondary.opacity(0.45), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
        } else {
          Capsule().fill(Color.a1TertiaryFill)
        }
      }
      .contentShape(Capsule())
    }
    .menuIndicator(.hidden)
    .buttonStyle(.plain)
    .fixedSize()
    .accessibilityLabel(tags.isEmpty ? "Tags" : "Tags: \(tags.joined(separator: ", "))")
    .accessibilityIdentifier("tags.chip")
  }
}

/// A project's tags under its name in a list row: small, muted, one line.
struct ProjectTagsLine: View {
  let tags: [String]

  var body: some View {
    Label {
      Text(tags.joined(separator: " · ")).lineLimit(1)
    } icon: {
      Image(systemName: "tag")
    }
    .labelStyle(TightLabelStyle())
    .font(.caption)
    .foregroundStyle(.secondary)
    .accessibilityLabel("Tags: \(tags.joined(separator: ", "))")
  }
}

private struct TightLabelStyle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: 4) {
      configuration.icon.imageScale(.small)
      configuration.title
    }
  }
}

/// "Filtrar por tag" inside a filter menu (web: TagFilterItems): ✓ on the active tag, then "Quitar filtro".
struct TagFilterMenuItems: View {
  let tags: [String]
  /// The selected tag's key (`Tags.key`), or nil.
  @Binding var active: String?

  var body: some View {
    Section("Filtrar por tag") {
      ForEach(tags, id: \.self) { tag in
        let key = Tags.key(tag)
        Button {
          active = active == key ? nil : key
        } label: {
          if active == key { Label(tag, systemImage: "checkmark") } else { Label(tag, systemImage: "tag") }
        }
      }
      if active != nil {
        Button("Quitar filtro", systemImage: "xmark") { active = nil }
      }
    }
  }
}

/// The toolbar's filter button, for screens whose only filter is the tag (filled while one is on).
struct TagFilterMenu: View {
  let tags: [String]
  @Binding var active: String?

  var body: some View {
    Menu {
      TagFilterMenuItems(tags: tags, active: $active)
    } label: {
      Image(systemName: active == nil ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
    }
    .menuIndicator(.hidden)
    .help("Filtrar por tag")
    .accessibilityLabel("Filtrar por tag")
    .accessibilityIdentifier("tags.filter")
  }
}

/// While a tag filter is on (like the assignee filter's banner): which tag, and "Quitar".
struct TagFilterBanner: View {
  let tag: String
  let onClear: () -> Void

  var body: some View {
    HStack(spacing: 8) {
      Label {
        Text("Con el tag \(Text(tag).bold())")
      } icon: {
        Image(systemName: "tag")
      }
      .foregroundStyle(.secondary)
      .lineLimit(1)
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
