import A1Kit
import SwiftUI
import UniformTypeIdentifiers

/// "Notas": private notes first, then each project's, newest first; searches note text on the server.
struct NotesListView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var query = ""
  @State private var results: [NoteSearchResult]?
  /// View options (the gear): one list newest first (default), or grouped by project. Saved on this device.
  @AppStorage("a1.notes.grouped") private var grouped = false

  private var byProject: [(TaskProject, [NoteMeta])] {
    store.orderedProjects.compactMap { project -> (TaskProject, [NoteMeta])? in
      let notes = store.notes(in: project.id)
      return notes.isEmpty ? nil : (project, notes)
    }
  }

  var body: some View {
    Group {
      #if os(macOS)
      macContent
      #else
      listContent
      #endif
    }
    .task(id: query) {
      let q = query.trimmingCharacters(in: .whitespaces)
      guard !q.isEmpty else { results = nil; return }
      try? await Task.sleep(for: .milliseconds(180))
      guard !Task.isCancelled else { return }
      results = (try? await store.api.searchNotes(q)) ?? results
    }
    .toolbar {
      ToolbarItem(placement: .a1Trailing) {
        Menu {
          Toggle(isOn: $grouped) { Label("Agrupar por proyecto", systemImage: "square.stack") }
        } label: {
          Image(systemName: "gearshape")
        }
        .menuIndicator(.hidden)
        .help("Opciones de vista")
        .accessibilityLabel("Opciones de vista")
        .accessibilityIdentifier("notes.viewOptions")
      }
      // iPad/Mac, or pushed on Inicio when Notas isn't in the dock: the dock's main action makes tasks there.
      if nav.split || !nav.dockTabs.contains(.notes) {
        ToolbarSpacer(.fixed, placement: .a1Trailing)
        ToolbarItem(placement: .a1Trailing) {
          Button { create(in: nil) } label: { Image(systemName: "square.and.pencil") }
            .a1PrimaryAction()
            .help("Nueva nota")
            .accessibilityLabel("Nueva nota")
        }
      }
    }
  }

  #if os(macOS)
  /// Laid out like Hoy and Todas: big title and count, the search beside it, rows with dividers.
  private var macContent: some View {
    MacPage("Notas", count: store.notes.count) {
      MacFilterField(text: $query, prompt: "Buscar notas")
    } content: {
      if let results {
        let visible = results.filter { store.notes[$0.note.id] != nil }
        if visible.isEmpty {
          MacPageEmpty("Ninguna nota coincide", systemImage: "magnifyingglass", message: "Probá con otras palabras.")
        } else {
          MacRowGroup(visible, id: \.note.id) { result in
            NoteRowLink(note: store.notes[result.note.id] ?? result.note, preview: result.snippet, showPlace: true)
          }
        }
      } else if store.notes.isEmpty {
        MacPageEmpty("Sin notas", systemImage: "note.text", message: "Tus notas y páginas van a aparecer acá.") {
          Button("Nueva nota") { create(in: nil) }
        }
      } else if !grouped {
        MacRowGroup(store.orderedNotes, id: \.id) { NoteRowLink(note: $0, showPlace: true) } footer: {
          MacAddRow("Nueva nota") { create(in: nil) }
        }
      } else {
        MacRowGroup("Privadas", systemImage: "lock", store.notes(in: nil), id: \.id) { NoteRowLink(note: $0) } footer: {
          MacAddRow("Nueva nota") { create(in: nil) }
        }
        ForEach(byProject, id: \.0.id) { project, notes in
          MacRowGroup(project.displayName, notes, id: \.id) { NoteRowLink(note: $0) }
        }
      }
    }
    .navigationTitle("")
  }
  #else
  private var listContent: some View {
    let privateNotes = store.notes(in: nil)
    let byProject = self.byProject
    return List {
      if let results {
        let visible = results.filter { store.notes[$0.note.id] != nil }
        if visible.isEmpty {
          Text("Ninguna nota coincide").foregroundStyle(.secondary)
        }
        ForEach(visible, id: \.note.id) { result in
          NoteRowLink(note: store.notes[result.note.id] ?? result.note, preview: result.snippet)
        }
      } else if store.notes.isEmpty {
        EmptyView()
      } else if !grouped {
        Section {
          ForEach(store.orderedNotes) { NoteRowLink(note: $0, showPlace: true) }
          Button { create(in: nil) } label: { Label("Nueva nota", systemImage: "plus") }
            .a1PlainListButtons()
            .foregroundStyle(Color.accentColor)
        }
      } else {
        Section {
          ForEach(privateNotes) { NoteRowLink(note: $0) }
          Button { create(in: nil) } label: { Label("Nueva nota", systemImage: "plus") }
            .a1PlainListButtons()
            .foregroundStyle(Color.accentColor)
        } header: {
          Label("Privadas", systemImage: "lock")
        }
        ForEach(byProject, id: \.0.id) { project, notes in
          Section(project.displayName) {
            ForEach(notes) { NoteRowLink(note: $0) }
          }
        }
      }
    }
    .a1ListStyle()
    #if os(iOS)
    .listSectionSpacing(.compact)
    #endif
    .overlay {
      if results == nil && store.notes.isEmpty {
        ContentUnavailableView(
          "Sin notas",
          systemImage: "note.text",
          description: Text("Tus notas y páginas van a aparecer acá.")
        )
        #if os(iOS)
        .background(Color.a1GroupedBackground)
        #endif
      }
    }
    .navigationTitle("Notas")
    .a1Searchable(text: $query, prompt: "Buscar notas")
  }
  #endif

  private func create(in projectId: ProjectID?) {
    Task {
      if let note = await store.createNote(in: projectId) { nav.openNote(note.id) }
    }
  }
}

/// One note in a list: icon, title, a line of its text, and when it changed.
struct NoteRowLink: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let note: NoteMeta
  var preview: String?
  /// In a list that isn't grouped by project: say where the note lives.
  var showPlace = false

  private var place: String {
    note.projectId.flatMap { store.projects[$0]?.displayName } ?? "Privada"
  }

  var body: some View {
    Button { nav.openNote(note.id) } label: {
      HStack(spacing: 12) {
        NoteGlyph(note: note)
        VStack(alignment: .leading, spacing: 2) {
          Text(note.title).lineLimit(1).foregroundStyle(.primary)
          let text = preview ?? note.excerpt
          let line = showPlace ? (text.isEmpty ? place : "\(place) · \(text)") : text
          if !line.isEmpty {
            Text(line).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
          }
          if let tags = note.tags, !tags.isEmpty {
            TagPills(tags: tags, projectId: note.projectId).padding(.top, 1)
          }
        }
        Spacer(minLength: 4)
        Text(Date(timeIntervalSince1970: note.updatedAt / 1000), format: .relative(presentation: .named))
          .font(.caption)
          .foregroundStyle(.secondary)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("note.\(note.id)")
    .swipeToDelete { deleteNoteWithUndo(note.id, store: store, nav: nav) }
    .contextMenu { NoteContextMenuItems(note: note) }
  }
}

@MainActor
private func deleteNoteWithUndo(_ noteId: NoteID, store: AppStore, nav: Nav) {
  Task {
    if await store.deleteNote(noteId) {
      nav.close(note: noteId)
      nav.show("Nota eliminada", actionTitle: "Deshacer") {
        Task { await store.restoreNote(noteId) }
      }
    }
  }
}

/// Long-press / right-click menu on any note row or card: move to another project or delete (with undo).
struct NoteContextMenuItems: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let note: NoteMeta

  var body: some View {
    Menu {
      Button {
        Task { _ = await store.updateNote(note.id, projectId: .some(nil)) }
      } label: {
        Label("Privada", systemImage: note.projectId == nil ? "checkmark" : "lock")
      }
      Divider()
      ForEach(store.orderedProjects) { project in
        Button {
          Task { _ = await store.updateNote(note.id, projectId: .some(project.id)) }
        } label: {
          if note.projectId == project.id {
            Label(project.displayName, systemImage: "checkmark")
          } else {
            Text(project.displayName)
          }
        }
      }
    } label: {
      Label("Mover a", systemImage: "folder")
    }

    Button(role: .destructive) {
      deleteNoteWithUndo(note.id, store: store, nav: nav)
    } label: {
      Label("Eliminar", systemImage: "trash")
    }
  }
}

struct NoteGlyph: View {
  let note: NoteMeta
  var size: CGFloat = 30
  var body: some View {
    Group {
      if let icon = note.icon {
        Text(icon).font(.system(size: size * 0.56))
      } else {
        Image(systemName: "note.text")
          .font(.system(size: size * 0.46))
          .foregroundStyle(.secondary)
      }
    }
    .frame(width: size, height: size)
    .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: size * 0.27, style: .continuous))
  }
}

/// How a project shows its notes above its tasks: vertical rows ("Lista", default) or a compact
/// horizontal card strip ("Tarjetas", great when a project has just a few reference notes).
/// Stored per device in UserDefaults (global default + optional per-project override).
enum ProjectNotesStyle: String, CaseIterable, Identifiable {
  case list
  case cards

  var id: String { rawValue }

  var label: String {
    switch self {
    case .list: "Lista"
    case .cards: "Tarjetas"
    }
  }

  static let defaultKey = "a1.projectNotesStyle.default"
  static func overrideKey(for projectId: ProjectID) -> String { "a1.projectNotesStyle.\(projectId)" }

  static func defaultStyle(from raw: String) -> ProjectNotesStyle {
    ProjectNotesStyle(rawValue: raw) ?? .list
  }

  static func effective(defaultRaw: String, overrideRaw: String) -> ProjectNotesStyle {
    ProjectNotesStyle(rawValue: overrideRaw) ?? defaultStyle(from: defaultRaw)
  }
}

/// Per-project notes style picker ("Por defecto" / "Lista" / "Tarjetas"), used in Ajustes del proyecto
/// ("Solo para vos") and the project's ⋯ menu.
struct ProjectNotesStylePicker: View {
  let projectId: ProjectID
  var inForm = false
  @AppStorage(ProjectNotesStyle.defaultKey) private var defaultRaw = ProjectNotesStyle.list.rawValue
  @AppStorage private var overrideRaw: String

  init(projectId: ProjectID, inForm: Bool = false) {
    self.projectId = projectId
    self.inForm = inForm
    _overrideRaw = AppStorage(wrappedValue: "", ProjectNotesStyle.overrideKey(for: projectId))
  }

  var body: some View {
    let defaultStyle = ProjectNotesStyle.defaultStyle(from: defaultRaw)
    Picker(selection: Binding<ProjectNotesStyle?>(
      get: { ProjectNotesStyle(rawValue: overrideRaw) },
      set: { overrideRaw = $0?.rawValue ?? "" }
    )) {
      Text(inForm ? "Por defecto" : "Por defecto (\(defaultStyle.label))")
        .tag(ProjectNotesStyle?.none)
      ForEach(ProjectNotesStyle.allCases) { style in
        Text(style.label).tag(ProjectNotesStyle?.some(style))
      }
    } label: {
      if inForm {
        Text("Vista de notas")
      } else {
        Label("Vista de notas", systemImage: "rectangle.grid.1x2")
      }
    }
    .pickerStyle(.menu)
  }
}

/// Collapsible section header used inside a project for "Notas · N" and "Tareas · N" (matching
/// "Completadas · N"). Tapping toggles the section; an optional trailing action (e.g. "+") sits on the right.
struct ProjectSectionHeader<Trailing: View>: View {
  let title: String
  @Binding var collapsed: Bool
  @ViewBuilder let trailing: () -> Trailing

  init(_ title: String, collapsed: Binding<Bool>, @ViewBuilder trailing: @escaping () -> Trailing) {
    self.title = title
    self._collapsed = collapsed
    self.trailing = trailing
  }

  var body: some View {
    HStack(spacing: 8) {
      Button {
        withAnimation(.easeInOut(duration: 0.18)) { collapsed.toggle() }
      } label: {
        HStack(spacing: 6) {
          Image(systemName: collapsed ? "chevron.right" : "chevron.down")
            .font(.caption.weight(.semibold))
            .frame(width: 12)
          Text(title)
            .font(.subheadline.weight(.semibold))
        }
        .foregroundStyle(.secondary)
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(title)
      .accessibilityValue(collapsed ? "Contraída" : "Expandida")

      Spacer(minLength: 4)
      trailing()
    }
  }
}

extension ProjectSectionHeader where Trailing == EmptyView {
  init(_ title: String, collapsed: Binding<Bool>) {
    self.init(title, collapsed: collapsed) { EmptyView() }
  }
}

/// Compact horizontal strip of note cards (option B) with a "+ Nueva" card at the end.
struct ProjectNotesCardStrip: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID
  let notes: [NoteMeta]
  var horizontalPadding: CGFloat = 20

  private var cardWidth: CGFloat {
    #if os(macOS)
    196
    #else
    172
    #endif
  }

  private var cardFill: Color {
    #if os(macOS)
    Color.a1CardBackground
    #else
    Color.a1DetailHeaderBackground
    #endif
  }

  var body: some View {
    ScrollView(.horizontal, showsIndicators: false) {
      HStack(spacing: 10) {
        ForEach(notes) { note in
          Button { nav.openNote(note.id) } label: {
            VStack(alignment: .leading, spacing: 6) {
              HStack(spacing: 6) {
                NoteGlyph(note: note, size: 24)
                Spacer(minLength: 4)
                Text(Date(timeIntervalSince1970: note.updatedAt / 1000), format: .relative(presentation: .numeric, unitsStyle: .abbreviated))
                  .font(.caption2)
                  .foregroundStyle(.tertiary)
                  .lineLimit(1)
              }
              Text(note.title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
              Text(note.excerpt.isEmpty ? "Nota vacía" : note.excerpt)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
              Spacer(minLength: 0)
            }
            .padding(11)
            .frame(width: cardWidth, height: 106, alignment: .topLeading)
            .background(cardFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
              RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color.primary.opacity(0.07), lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
          }
          .buttonStyle(.plain)
          .accessibilityIdentifier("note.\(note.id)")
          .contextMenu { NoteContextMenuItems(note: note) }
        }

        Button {
          Task { if let note = await store.createNote(in: projectId, tags: nav.creationTags(in: projectId)) { nav.openNote(note.id) } }
        } label: {
          VStack(spacing: 6) {
            Image(systemName: "plus")
              .font(.system(size: 16, weight: .semibold))
            Text("Nueva")
              .font(.caption.weight(.medium))
          }
          .foregroundStyle(Color.accentColor)
          .frame(width: 76, height: 106)
          .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .stroke(Color.primary.opacity(0.14), style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
          )
          .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Nueva nota")
      }
      .padding(.horizontal, horizontalPadding)
      .padding(.vertical, 4)
    }
  }
}

/// A project's notes, as a collapsible section above its tasks (list rows or horizontal cards).
/// Nothing renders until the project has at least one note.
struct ProjectNotesSection: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID
  let style: ProjectNotesStyle
  /// Only notes with this tag (`Tags.key`), when the project's tag filter is on.
  var tagFilter: String? = nil
  @Binding var collapsed: Bool

  var body: some View {
    let notes = store.notes(in: projectId).filter { Tags.matches($0.tags, tagFilter) }
    if !notes.isEmpty {
      Section {
        ProjectSectionHeader("Notas · \(notes.count)", collapsed: $collapsed) {
          Button {
            Task { if let note = await store.createNote(in: projectId, tags: nav.creationTags(in: projectId)) { nav.openNote(note.id) } }
          } label: {
            Image(systemName: "plus")
              .font(.subheadline.weight(.semibold))
              .frame(width: 28, height: 24, alignment: .trailing)
              .contentShape(Rectangle())
          }
          .buttonStyle(.borderless)
          .accessibilityLabel("Nueva nota")
        }
        .listRowInsets(EdgeInsets(top: 6, leading: 20, bottom: 4, trailing: 20))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.a1SurfaceBackground)

        if !collapsed {
          switch style {
          case .list:
            ForEach(notes) { note in
              NoteRowLink(note: note)
                .listRowInsets(EdgeInsets(top: 10, leading: 20, bottom: 10, trailing: 20))
                .listRowBackground(Color.a1SurfaceBackground)
            }
          case .cards:
            ProjectNotesCardStrip(projectId: projectId, notes: notes)
              .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 8, trailing: 0))
              .listRowSeparator(.hidden)
              .listRowBackground(Color.a1SurfaceBackground)
          }
        }
      }
      .listSectionSeparator(.hidden)
    }
  }
}

/// macOS project page (a plain stack, not a List): the project's notes above its tasks, collapsible
/// and switchable between vertical rows and horizontal cards.
struct ProjectNotesStack: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID
  let style: ProjectNotesStyle
  /// Only notes with this tag (`Tags.key`), when the project's tag filter is on.
  var tagFilter: String? = nil
  @Binding var collapsed: Bool

  var body: some View {
    let notes = store.notes(in: projectId).filter { Tags.matches($0.tags, tagFilter) }
    if !notes.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        ProjectSectionHeader("Notas · \(notes.count)", collapsed: $collapsed) {
          Button {
            Task { if let note = await store.createNote(in: projectId, tags: nav.creationTags(in: projectId)) { nav.openNote(note.id) } }
          } label: {
            Image(systemName: "plus")
              .font(.caption.weight(.semibold))
              .foregroundStyle(.secondary)
              .frame(width: 22, height: 20)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .help("Nueva nota")
          .accessibilityLabel("Nueva nota")
        }
        .padding(.horizontal, 4)

        if !collapsed {
          switch style {
          case .list:
            VStack(spacing: 0) {
              ForEach(notes) { note in
                NoteRowLink(note: note).padding(.horizontal, 12).padding(.vertical, 8)
                if note.id != notes.last?.id { Divider() }
              }
            }
            .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.primary.opacity(0.07), lineWidth: 1))
          case .cards:
            ProjectNotesCardStrip(projectId: projectId, notes: notes, horizontalPadding: 0)
          }
        }
      }
    }
  }
}

/// One note: title, where it lives, and its Markdown, saved as you type.
struct NoteDetailView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.scenePhase) private var scenePhase
  let noteId: NoteID

  @State private var loaded: Note?
  @State private var missing = false
  @State private var title = ""
  @State private var status: NoteSync.Status = .saved
  @State private var sync: NoteSync?
  @State private var editor = NoteEditorModel()
  @State private var exportDoc: MarkdownExportDocument?
  @State private var showExporter = false
  /// The text as of the last pause in typing: the links panel lists the addresses in it.
  @State private var bodyText = ""
  @State private var bodyRefresh: Task<Void, Never>?
  /// iPad and Mac remember which panels are open beside the note (links, comments or both, one above
  /// the other); on an iPhone each is a sheet opened on demand.
  @AppStorage("noteLinksPanel") private var linksDocked = false
  @AppStorage("noteCommentsPanel") private var commentsDocked = false
  @State private var linksSheet = false
  @State private var commentsSheet = false
  /// The comment whose 💬 was tapped, brought into view in the panel.
  @State private var focusedComment: NoteCommentID?
  /// The comment being written under its line (a popover beside its 💬), and where that 💬 is.
  @State private var inlineDraft: NewCommentDraft?
  @State private var inlineAnchor: CGRect = .zero
  /// The popover's comment has text: only Cancelar (Esc) or saving closes it, not a tap outside.
  @State private var inlineWritten = false
  /// Comment mode (web: useCommentMode): the text is read-only, and a tap (click) on a line comments it.
  @State private var commentMode = false
  @State private var modeNotice: CommentModeNotice?
  #if os(iOS)
  @Environment(\.horizontalSizeClass) private var sizeClass
  #endif
  @FocusState private var titleFocused: Bool

  /// On an iPhone (compact width) the inspector is a sheet.
  private var linksSheetMode: Bool {
    #if os(iOS)
    return sizeClass == .compact
    #else
    return false
    #endif
  }

  private var linksShown: Binding<Bool> { linksSheetMode ? $linksSheet : $linksDocked }

  private var commentsShown: Binding<Bool> { linksSheetMode ? $commentsSheet : $commentsDocked }

  /// The inspector beside the note (iPad and Mac): the docked panels, one above the other.
  private var inspectorShown: Binding<Bool> {
    Binding { !linksSheetMode && (linksDocked || commentsDocked) } set: { if !$0 { linksDocked = false; commentsDocked = false } }
  }

  private func openComment(_ id: NoteCommentID) {
    focusedComment = id
    commentsShown.wrappedValue = true
  }

  /// A 💬 in the margin of the line at `offset`, or ⌥⌘M for the cursor's (nil): opens the line's
  /// comment, or a popover beside the 💬 to write one. A line that can't take one says which can.
  private func composeInline(at offset: Int?) {
    guard let here = editor.lineTarget(at: offset) else { return }
    if let id = here.commentId { return openComment(id) }
    guard here.canComment else {
      if commentMode { return modeNotice = .init(kind: .notHere) }
      return nav.show("Las tareas, los links y las líneas vacías no llevan comentarios.")
    }
    guard let target = editor.startCompose(at: offset), let rect = editor.pendingMarginRect() else {
      focusedComment = nil
      commentsShown.wrappedValue = true
      return
    }
    inlineAnchor = rect
    inlineDraft = NewCommentDraft(line: NoteCommentGroups.anchorLabel(target.text))
  }

  /// Entering comment mode shows what's already there: the docked panel opens when the note has
  /// comments (a sheet would cover the text, so it closes). Leaving it goes back to editing.
  private func setCommentMode(_ on: Bool) {
    guard on != commentMode else { return }
    commentMode = on
    editor.commentMode = on
    modeNotice = nil
    guard on else { return }
    titleFocused = false
    if linksSheetMode {
      linksSheet = false
      commentsSheet = false
    } else if !(store.noteComments[noteId] ?? []).isEmpty {
      commentsDocked = true
    }
  }

  private var modeBarHidden: Bool {
    !commentMode || inlineDraft != nil || linksSheet || commentsSheet
  }

  var body: some View {
    let meta = store.notes[noteId] ?? loaded?.meta
    let groups = store.noteLinks(noteId, body: bodyText) // once per update: the toolbar count and the panel
    let comments = NoteCommentGroups(comments: store.noteComments[noteId] ?? [], body: bodyText)
    Group {
      if missing {
        ContentUnavailableView("Esta nota ya no está disponible", systemImage: "note.text")
      } else if let loaded {
        // The editor scrolls itself and takes the rest of the screen.
        VStack(alignment: .leading, spacing: 8) {
          placeButton(meta)
          TextField("Sin título", text: $title, axis: .vertical)
            .font(.system(.title, weight: .bold))
            .lineLimit(1...3)
            .focused($titleFocused)
            .onSubmit { commitTitle(); editor.focus() }
            .accessibilityIdentifier("note.title")
          if let meta {
            Text("\(editedLine(meta)) · \(statusLabel)")
              .font(.footnote)
              .foregroundStyle(.secondary)
            TagsChip(tags: meta.tags ?? [], projectId: meta.projectId) { tag, add in
              store.setTag(.note(noteId), tag, add: add)
            }
          }
          NoteEditor(model: editor, initialBody: loaded.body, onChange: {
            sync?.edited()
            bodyRefresh?.cancel()
            bodyRefresh = Task {
              try? await Task.sleep(for: .milliseconds(400))
              guard !Task.isCancelled else { return }
              bodyText = editor.body() ?? bodyText
            }
          })
            .frame(maxHeight: .infinity)
            .accessibilityIdentifier("note.editor")
            // The 💬s sit in the editor's margin, left of the text: the text stays in line with the title.
            #if os(iOS)
            .padding(.leading, -NoteTextView.margin)
            #else
            .padding(.horizontal, -NoteNSTextView.margin)
            #endif
            .popover(item: $inlineDraft, attachmentAnchor: .rect(.rect(inlineAnchor)), arrowEdge: .top) { draft in
              CommentComposer(draft: draft, noteId: noteId, editor: editor, onSaved: {
                if commentMode { modeNotice = .init(kind: .saved) }
              }, onWritten: { inlineWritten = $0 }, onDone: { inlineDraft = nil })
                .padding(12)
                .frame(width: 340)
                .presentationCompactAdaptation(.popover)
                .interactiveDismissDisabled(inlineWritten)
            }
            .onChange(of: inlineDraft?.id) { old, new in
              inlineWritten = false
              // Dismissed without saving (a click outside): it forgets its line.
              if old != nil, new == nil { editor.cancelCompose() }
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .frame(maxWidth: 760, alignment: .leading)
        .frame(maxWidth: .infinity)
        .overlay(alignment: .bottom) {
          if !modeBarHidden {
            CommentModeBar(notice: modeNotice) { setCommentMode(false) }
              .padding(.bottom, 12)
              .transition(.move(edge: .bottom).combined(with: .opacity))
          }
        }
        .animation(.snappy, value: modeBarHidden)
      } else {
        ProgressView()
      }
    }
    .background(Color.a1SurfaceBackground)
    #if os(iOS)
    .navigationBarTitleDisplayMode(.inline)
    .toolbarVisibility(.hidden, for: .tabBar)
    #endif
    // Next to Back on an iPhone: comments, links, the rest in ⋯, and delete.
    .toolbar {
      ToolbarItemGroup(placement: .a1Trailing) {
        let commentCount = comments.count
        Button { commentsShown.wrappedValue.toggle() } label: {
          HStack(spacing: 3) {
            Image(systemName: "text.bubble")
            if commentCount > 0 { Text("\(commentCount)").font(.footnote.monospacedDigit()) }
          }
        }
        .disabled(loaded == nil)
        .help("Comentarios")
        .accessibilityLabel(commentCount > 0 ? "Comentarios (\(commentCount))" : "Comentarios")
        .accessibilityIdentifier("note.comments")

        // A toolbar button beside the panels on iPad and Mac; on an iPhone, in ⋯ and the comments sheet.
        if !linksSheetMode {
          Button { setCommentMode(!commentMode) } label: {
            Image(systemName: commentMode ? "plus.bubble.fill" : "plus.bubble")
          }
          .disabled(loaded == nil)
          .help(commentMode ? "Volver a editar" : "Comentar una línea")
          .accessibilityLabel(commentMode ? "Volver a editar" : "Comentar una línea")
          .accessibilityIdentifier("note.commentMode")
        }

        let linkCount = groups.count
        Button { linksShown.wrappedValue.toggle() } label: {
          HStack(spacing: 3) {
            Image(systemName: "link")
            if linkCount > 0 { Text("\(linkCount)").font(.footnote.monospacedDigit()) }
          }
        }
        .disabled(loaded == nil)
        .help("Links")
        .accessibilityLabel(linkCount > 0 ? "Links (\(linkCount))" : "Links")
        .accessibilityIdentifier("note.links")

        Menu {
          if linksSheetMode {
            Button(commentMode ? "Volver a editar" : "Comentar una línea", systemImage: "plus.bubble") { setCommentMode(!commentMode) }
              .disabled(loaded == nil)
          }
          Button("Comentar esta línea", systemImage: "text.bubble") { composeInline(at: nil) }
            .keyboardShortcut("m", modifiers: [.command, .option])
            .disabled(loaded == nil)
          Menu { moveItems(meta) } label: { Label("Mover a", systemImage: "folder") }
          Button("Descargar como Markdown", systemImage: "square.and.arrow.down") {
            exportDoc = MarkdownExportDocument(markdown: markdownForExport())
            showExporter = true
          }
          .disabled(loaded == nil)
        } label: {
          Image(systemName: "ellipsis")
        }
        .menuIndicator(.hidden)
        .help("Más acciones")
        .accessibilityLabel("Más acciones")

        // No confirmation: deleting shows "Deshacer".
        Button { delete() } label: { Image(systemName: "trash") }
          .help("Eliminar nota")
          .accessibilityLabel("Eliminar nota")
      }
    }
    // A real sheet on an iPhone, like the task's: an inspector shown as a sheet can't hold its own NavigationStack.
    .inspector(isPresented: inspectorShown) {
      VStack(spacing: 0) {
        if linksDocked { NoteLinksPanel(noteId: noteId, groups: groups) }
        if linksDocked && commentsDocked { Divider() }
        if commentsDocked {
          NoteCommentsPanel(noteId: noteId, groups: comments, editor: editor, focused: focusedComment, modeOn: commentMode, enterMode: {
            setCommentMode(true)
          })
        }
      }
      .inspectorColumnWidth(min: 260, ideal: 300, max: 420)
    }
    .sheet(isPresented: $linksSheet) {
      NoteLinksPanel(noteId: noteId, groups: groups, asSheet: true) { linksSheet = false }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
    // The comment brought into view stands out for a moment, then reads like the others.
    .task(id: modeNotice?.id) {
      guard modeNotice != nil, (try? await Task.sleep(for: .seconds(2.5))) != nil else { return }
      modeNotice = nil
    }
    .task(id: focusedComment) {
      guard focusedComment != nil, (try? await Task.sleep(for: .seconds(2.5))) != nil else { return }
      focusedComment = nil
    }
    .sheet(isPresented: $commentsSheet, onDismiss: { focusedComment = nil }) {
      NoteCommentsPanel(noteId: noteId, groups: comments, editor: editor, focused: focusedComment, asSheet: true, modeOn: commentMode, enterMode: {
        setCommentMode(true)
      }) { commentsSheet = false }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
    .fileExporter(
      isPresented: $showExporter,
      document: exportDoc,
      contentType: MarkdownExportDocument.markdownType,
      defaultFilename: exportFilename
    ) { result in
      if case .success = result {
        nav.show("Nota descargada")
      }
    }
    .task {
      await load()
      await store.loadNoteComments(noteId)
    }
    .onChange(of: store.noteComments[noteId], initial: true) { _, list in
      if let list { editor.knownComments = Set(list.map(\.id)) }
    }
    .onChange(of: titleFocused) { _, focused in if !focused { commitTitle() } }
    .onChange(of: meta?.revision ?? 0) { _, revision in
      Task { await sync?.remoteChanged(revision) }
    }
    .onChange(of: meta?.title) { _, next in
      if !titleFocused, let next { title = next }
    }
    .onChange(of: scenePhase) { _, phase in
      if phase != .active { Task { await sync?.flush() } }
    }
    .onChange(of: store.notes[noteId] == nil) { _, gone in
      // Deleted elsewhere (or access lost): leave.
      if gone && loaded != nil { nav.close(note: noteId) }
    }
    .onDisappear {
      setCommentMode(false)
      store.closeNoteComments(noteId)
      bodyRefresh?.cancel()
      let sync = self.sync
      Task { await sync?.flush(); sync?.close() }
    }
  }

  private var statusLabel: String {
    switch status {
    case .saved: "Guardado"
    case .pending: "Sin guardar"
    case .saving: "Guardando…"
    case .offline: "Sin conexión"
    case .error: "No se pudo guardar"
    }
  }

  private func editedLine(_ meta: NoteMeta) -> String {
    let who = meta.updatedBy == store.me?.id ? "vos" : (store.profile(meta.updatedBy)?.name ?? "Usuario eliminado")
    let when = Date(timeIntervalSince1970: meta.updatedAt / 1000).formatted(.relative(presentation: .named))
    if let via = meta.updatedVia { return "Editado por \(who) vía \(via) \(when)" }
    return "Editado por \(who) \(when)"
  }

  @ViewBuilder private func placeButton(_ meta: NoteMeta?) -> some View {
    if let projectId = meta?.projectId, let project = store.projects[projectId] {
      Button { nav.open(projectId) } label: {
        Label(project.displayName, systemImage: "folder").font(.subheadline)
      }
      .buttonStyle(.plain)
      .foregroundStyle(.secondary)
    } else {
      Label("Privada", systemImage: "lock").font(.subheadline).foregroundStyle(.secondary)
    }
  }

  /// "Mover a": private, or one of your projects (the current place is checked).
  @ViewBuilder private func moveItems(_ meta: NoteMeta?) -> some View {
    Button { move(to: .some(nil)) } label: {
      Label("Privada", systemImage: meta?.projectId == nil ? "checkmark" : "lock")
    }
    Divider()
    ForEach(store.orderedProjects) { project in
      Button { move(to: .some(project.id)) } label: {
        if meta?.projectId == project.id { Label(project.displayName, systemImage: "checkmark") } else { Text(project.displayName) }
      }
    }
  }

  private var exportFilename: String {
    let cleaned = title
      .replacingOccurrences(of: #"[\\/:*?"<>|]+"#, with: "-", options: .regularExpression)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return "\(cleaned.isEmpty ? "nota" : cleaned).md"
  }

  private func markdownForExport() -> String {
    let body = editor.body() ?? loaded?.body ?? ""
    let plain = body.replacingOccurrences(of: #" \^[tlc]\d+(?=\s*$)"#, with: "", options: .regularExpression)
    return "# \(title)\n\n\(plain)"
  }

  private func load() async {
    guard loaded == nil else { return }
    do {
      let note = try await store.api.note(id: noteId)
      title = note.meta.title
      store.noteSaved(note)
      let sync = NoteSync(api: store.api, note: note, io: .init(
        read: { [editor] in editor.body() ?? note.body },
        load: { [editor] body in
          editor.load(body)
          bodyText = body
        },
        saved: { [store] saved in store.noteSaved(saved) },
        status: { status = $0 },
        conflict: { [nav] in nav.show("Alguien editó las mismas líneas. Se guardó tu versión; la otra queda en el historial.") }
      ))
      self.sync = sync
      // Anchoring a comment edits the body: saved like typing.
      editor.onAnchorsChanged = { [editor] in
        sync.edited()
        bodyText = editor.body() ?? bodyText
      }
      editor.onOpenComment = { openComment($0) }
      editor.onComposeAt = { composeInline(at: $0) }
      editor.onLeaveMode = { setCommentMode(false) }
      editor.onTypeInMode = { modeNotice = .init(kind: .typing) }
      editor.onCommentsLoosened = { [editor, nav] in
        nav.show("El comentario quedó sin línea.", actionTitle: "Deshacer") { editor.undo() }
      }
      bodyText = note.body
      loaded = note
    } catch {
      missing = true
    }
  }

  private func commitTitle() {
    let next = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let meta = store.notes[noteId] else { return }
    guard !next.isEmpty else { title = meta.title; return }
    guard next != meta.title else { return }
    Task {
      if let saved = await store.updateNote(noteId, title: next) { sync?.adopt(saved) }
    }
  }

  private func move(to projectId: ProjectID??) {
    Task {
      await sync?.flush()
      if let saved = await store.updateNote(noteId, projectId: projectId) { sync?.adopt(saved) }
    }
  }

  private func delete() {
    Task {
      await sync?.flush()
      sync?.close()
      if await store.deleteNote(noteId) {
        nav.close(note: noteId)
        nav.show("Nota eliminada", actionTitle: "Deshacer") { Task { await store.restoreNote(noteId) } }
      }
    }
  }
}

private struct MarkdownExportDocument: FileDocument {
  static let markdownType = UTType(filenameExtension: "md") ?? .plainText
  static var readableContentTypes: [UTType] { [markdownType, .plainText] }
  var data: Data

  init(markdown: String) {
    self.data = Data(markdown.utf8)
  }

  init(configuration: ReadConfiguration) throws {
    self.data = configuration.file.regularFileContents ?? Data()
  }

  func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
    FileWrapper(regularFileWithContents: data)
  }
}
