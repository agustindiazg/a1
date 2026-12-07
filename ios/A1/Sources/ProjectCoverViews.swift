import A1Kit
import SwiftUI

/// Notion-style project header: a gradient cover, the project's emoji overlapping it, and the project name.
extension ProjectCover {
  var label: String {
    switch self {
    case .sunset: "Atardecer"
    case .ocean: "Océano"
    case .forest: "Bosque"
    case .lavender: "Lavanda"
    case .peach: "Durazno"
    case .mint: "Menta"
    case .dusk: "Crepúsculo"
    case .sand: "Arena"
    }
  }

  private var colors: [Color] {
    switch self {
    case .sunset: [Color(red: 1.00, green: 0.62, blue: 0.27), Color(red: 0.96, green: 0.33, blue: 0.47)]
    case .ocean: [Color(red: 0.20, green: 0.78, blue: 0.85), Color(red: 0.18, green: 0.39, blue: 0.92)]
    case .forest: [Color(red: 0.40, green: 0.76, blue: 0.42), Color(red: 0.08, green: 0.45, blue: 0.40)]
    case .lavender: [Color(red: 0.78, green: 0.66, blue: 0.98), Color(red: 0.55, green: 0.42, blue: 0.93)]
    case .peach: [Color(red: 1.00, green: 0.82, blue: 0.68), Color(red: 0.98, green: 0.55, blue: 0.50)]
    case .mint: [Color(red: 0.62, green: 0.94, blue: 0.80), Color(red: 0.25, green: 0.75, blue: 0.78)]
    case .dusk: [Color(red: 0.24, green: 0.23, blue: 0.56), Color(red: 0.62, green: 0.30, blue: 0.70)]
    case .sand: [Color(red: 0.96, green: 0.89, blue: 0.74), Color(red: 0.83, green: 0.67, blue: 0.48)]
    }
  }

  var gradient: LinearGradient {
    LinearGradient(colors: colors, startPoint: .topLeading, endPoint: .bottomTrailing)
  }
}

/// The cover itself, with a soft highlight so flat gradients don't look like a plain block.
struct CoverFill: View {
  let cover: ProjectCover
  var body: some View {
    cover.gradient
      .overlay(
        RadialGradient(colors: [.white.opacity(0.28), .clear], center: .topTrailing, startRadius: 0, endRadius: 260)
      )
  }
}

/// "Portada ▸" submenu: pick a cover, or remove it. Used by the project's ⋯ menu and the header itself.
struct CoverMenuItems: View {
  @Environment(AppStore.self) private var store
  let project: TaskProject

  var body: some View {
    let id = project.id
    CoverChoices(current: project.cover) { cover in
      Task { await store.updateProject(id, ProjectUpdate(cover: .some(cover))) }
    }
  }
}

/// The covers as menu items (the current one checked), then "Quitar portada" when there is one.
struct CoverChoices: View {
  let current: ProjectCover?
  let choose: (ProjectCover?) -> Void

  var body: some View {
    ForEach(ProjectCover.allCases, id: \.self) { c in
      Button {
        choose(c)
      } label: {
        if current == c {
          Label(c.label, systemImage: "checkmark")
        } else {
          Text(c.label)
        }
      }
    }
    if current != nil {
      Divider()
      Button(role: .destructive) {
        choose(nil)
      } label: {
        Label("Quitar portada", systemImage: "xmark")
      }
    }
  }
}

/// Grid of covers for "Ajustes del proyecto".
struct CoverPicker: View {
  @Binding var cover: ProjectCover?

  var body: some View {
    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
      tile(nil)
      ForEach(ProjectCover.allCases, id: \.self) { tile($0) }
    }
    .buttonStyle(.borderless)
  }

  private func tile(_ c: ProjectCover?) -> some View {
    let selected = cover == c
    return Button { cover = c } label: {
      ZStack {
        if let c {
          CoverFill(cover: c)
        } else {
          Color.a1TertiaryFill
          Image(systemName: "circle.slash").foregroundStyle(.secondary)
        }
      }
      .frame(height: 44)
      .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .stroke(selected ? Color.primary : .clear, lineWidth: 2)
          .padding(-3)
      )
      .padding(3)
    }
    .accessibilityLabel(c?.label ?? "Sin portada")
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

#if os(iOS)
/// Top of a project: the cover if it has one (full-bleed, tap to change it), the emoji overlapping its
/// bottom edge, and the project name as a big title you can edit in place — like a Notion page.
struct ProjectCoverHeader: View {
  let project: TaskProject
  /// Visible cover height below the top bar; the cover itself is drawn behind the list so it extends
  /// behind the status bar and navigation buttons.
  var coverHeight: CGFloat = 116
  var bottomPadding: CGFloat = 14

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let cover = project.cover {
        Menu {
          CoverMenuItems(project: project)
        } label: {
          Color.clear
            .frame(maxWidth: .infinity)
            .frame(height: coverHeight)
            .contentShape(Rectangle())
        }
        .accessibilityLabel("Portada: \(cover.label). Cambiar portada")
      }

      VStack(alignment: .leading, spacing: 6) {
        if let icon = project.icon {
          Text(icon)
            .font(.system(size: 54))
            .frame(width: 76, height: 76)
            .background(Color.a1SurfaceBackground, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .padding(.top, project.cover != nil ? -38 : 8)
            .accessibilityHidden(true)
        }
        ProjectTitleField(project: project, font: .largeTitle.weight(.bold))
          .padding(.top, project.icon == nil ? (project.cover == nil ? 4 : 16) : 0)
        if project.description != nil {
          ProjectDescriptionField(project: project)
            .padding(.top, 2)
        }
        ProjectHeaderTags(project: project)
          .padding(.top, 4)
      }
      .padding(.horizontal, 20)
      .padding(.bottom, bottomPadding)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.a1SurfaceBackground)
    }
  }
}
#endif

/// The project's tags under its title, editable in place (same menu as the note header's chip). Only
/// when it has some: adding the first one is in the project's settings, so headers don't all get a pill.
struct ProjectHeaderTags: View {
  @Environment(AppStore.self) private var store
  let project: TaskProject

  var body: some View {
    if !project.tags.isEmpty {
      TagsChip(tags: project.tags, projectId: project.id) { tag, add in
        store.setTag(.project(project.id), tag, add: add)
      }
    }
  }
}

/// A project's name, edited in place (like a note's title). Saved a moment after you stop typing, on
/// Return, when it loses focus, and when you leave the screen; an empty name goes back to the current
/// one. Follows renames made elsewhere while not editing.
struct ProjectTitleField: View {
  @Environment(AppStore.self) private var store
  let project: TaskProject
  let font: Font
  /// Starts from the name once; List rows can appear again (keyboard, scrolling) and must not reset it.
  @State private var draft: String
  @State private var saveTask: Task<Void, Never>?
  @FocusState private var focused: Bool

  init(project: TaskProject, font: Font) {
    self.project = project
    self.font = font
    _draft = State(initialValue: project.name)
  }

  var body: some View {
    TextField("Nombre del proyecto", text: $draft, axis: .vertical)
      .font(font)
      .lineLimit(1...3)
      .textFieldStyle(.plain)
      .focused($focused)
      .submitLabel(.done)
      .onChange(of: project.name) { _, name in if !focused && saveTask == nil { draft = name } }
      .onChange(of: focused) { _, isFocused in if !isFocused { commit() } }
      .onSubmit { focused = false; commit() }
      .onChange(of: draft) { _, text in
        // A vertical field takes Return as a newline: treat it as "done".
        if text.contains("\n") {
          draft = text.replacingOccurrences(of: "\n", with: "")
          focused = false
          commit()
          return
        }
        saveTask?.cancel()
        saveTask = Task {
          try? await Task.sleep(for: .milliseconds(700))
          guard !Task.isCancelled else { return }
          commit()
        }
      }
      .onDisappear { commit() }
      .accessibilityAddTraits(.isHeader)
      .accessibilityIdentifier("project.title")
  }

  private func commit() {
    saveTask?.cancel()
    saveTask = nil
    let name = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !name.isEmpty else {
      if !focused { draft = project.name }
      return
    }
    guard name != store.projects[project.id]?.name else { return }
    let id = project.id
    Task { _ = await store.updateProject(id, ProjectUpdate(name: name)) }
  }
}

/// Optional project description, shown below the title only when set and edited in place.
/// Clearing it removes the description so the header stays compact.
struct ProjectDescriptionField: View {
  @Environment(AppStore.self) private var store
  let project: TaskProject
  @State private var draft: String
  @State private var saveTask: Task<Void, Never>?
  @FocusState private var focused: Bool

  init(project: TaskProject) {
    self.project = project
    _draft = State(initialValue: project.description ?? "")
  }

  var body: some View {
    TextField("Descripción", text: $draft, axis: .vertical)
      .font(.subheadline)
      .foregroundStyle(.secondary)
      .lineLimit(1...6)
      .textFieldStyle(.plain)
      .focused($focused)
      .onChange(of: project.description) { _, incoming in
        if !focused && saveTask == nil { draft = incoming ?? "" }
      }
      .onChange(of: focused) { _, isFocused in
        if !isFocused { commit() }
      }
      .onChange(of: draft) { _, text in
        if text.count > 500 {
          draft = String(text.prefix(500))
          return
        }
        saveTask?.cancel()
        saveTask = Task {
          try? await Task.sleep(for: .milliseconds(700))
          guard !Task.isCancelled else { return }
          commit()
        }
      }
      .onDisappear { commit() }
      .accessibilityIdentifier("project.description")
  }

  private func commit() {
    saveTask?.cancel()
    saveTask = nil
    let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    let next: String? = trimmed.isEmpty ? nil : trimmed
    guard next != store.projects[project.id]?.description else { return }
    let id = project.id
    Task { _ = await store.updateProject(id, ProjectUpdate(description: .some(next))) }
  }
}
