import A1Kit
import SwiftUI

/// "Notas": private notes first, then each project's, newest first; searches note text on the server.
struct NotesListView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var query = ""
  @State private var results: [NoteSearchResult]?
  /// View options (the gear): one list newest first (default), or grouped by project. Saved on this device.
  @AppStorage("a1.notes.grouped") private var grouped = false

  var body: some View {
    let privateNotes = store.notes(in: nil)
    let byProject = store.orderedProjects.compactMap { project -> (TaskProject, [NoteMeta])? in
      let notes = store.notes(in: project.id)
      return notes.isEmpty ? nil : (project, notes)
    }
    List {
      if let results {
        if results.isEmpty {
          Text("Ninguna nota coincide").foregroundStyle(.secondary)
        }
        ForEach(results, id: \.note.id) { result in
          NoteRowLink(note: store.notes[result.note.id] ?? result.note, preview: result.snippet)
        }
      } else if store.notes.isEmpty {
        ContentUnavailableView {
          Label("Todavía no hay notas", systemImage: "note.text")
        } description: {
          Text("Las notas son páginas en Markdown para planes, actas o ideas. Las líneas con casilla se vuelven tareas.")
        } actions: {
          Button("Nueva nota") { create(in: nil) }
            .buttonStyle(.borderedProminent)
        }
        .listRowBackground(Color.clear)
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
    .navigationTitle("Notas")
    .a1Searchable(text: $query, prompt: "Buscar notas")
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
      ToolbarSpacer(.fixed, placement: .a1Trailing)
      ToolbarItem(placement: .a1Trailing) {
        Button { create(in: nil) } label: { Image(systemName: "square.and.pencil") }
          .a1PrimaryAction()
          .help("Nueva nota")
          .accessibilityLabel("Nueva nota")
      }
    }
  }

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
  }
}

struct NoteGlyph: View {
  let note: NoteMeta
  var body: some View {
    Group {
      if let icon = note.icon {
        Text(icon)
      } else {
        Image(systemName: "note.text").foregroundStyle(.secondary)
      }
    }
    .frame(width: 30, height: 30)
    .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
  }
}

/// A project's notes, as a section above its tasks. Nothing until the project has one.
struct ProjectNotesSection: View {
  @Environment(AppStore.self) private var store
  let projectId: ProjectID

  var body: some View {
    let notes = store.notes(in: projectId)
    if !notes.isEmpty {
      Section("Notas") {
        ForEach(notes) { NoteRowLink(note: $0) }
      }
    }
  }
}

/// macOS project page (a plain stack, not a List): the project's notes above its tasks.
struct ProjectNotesStack: View {
  @Environment(AppStore.self) private var store
  let projectId: ProjectID

  var body: some View {
    let notes = store.notes(in: projectId)
    if !notes.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        Text("Notas").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
        VStack(spacing: 0) {
          ForEach(notes) { note in
            NoteRowLink(note: note).padding(.horizontal, 12).padding(.vertical, 8)
            if note.id != notes.last?.id { Divider() }
          }
        }
        .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 10))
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
  @FocusState private var titleFocused: Bool

  var body: some View {
    let meta = store.notes[noteId] ?? loaded?.meta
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
          }
          NoteEditor(model: editor, initialBody: loaded.body, onChange: { sync?.edited() })
            .frame(maxHeight: .infinity)
            .accessibilityIdentifier("note.editor")
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .frame(maxWidth: 760, alignment: .leading)
        .frame(maxWidth: .infinity)
      } else {
        ProgressView()
      }
    }
    .background(Color.a1SurfaceBackground)
    #if os(iOS)
    .navigationBarTitleDisplayMode(.inline)
    #endif
    // Every action in sight (three fit next to Back on an iPhone): move, share, delete.
    .toolbar {
      ToolbarItem(placement: .a1Trailing) {
        Menu { moveItems(meta) } label: { Image(systemName: "folder") }
          .menuIndicator(.hidden)
          .help("Mover a")
          .accessibilityLabel("Mover a")
      }
      ToolbarItem(placement: .a1Trailing) {
        ShareLink(item: markdownForSharing(), preview: SharePreview(title.isEmpty ? "Nota" : title)) {
          Image(systemName: "square.and.arrow.up")
        }
        .help("Compartir como Markdown")
        .accessibilityLabel("Compartir como Markdown")
      }
      ToolbarItem(placement: .a1Trailing) {
        // No confirmation: deleting shows "Deshacer".
        Button(role: .destructive) { delete() } label: { Image(systemName: "trash") }
          .help("Eliminar nota")
          .accessibilityLabel("Eliminar nota")
      }
    }
    .task { await load() }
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

  private func markdownForSharing() -> String {
    let body = editor.body() ?? loaded?.body ?? ""
    let plain = body.replacingOccurrences(of: #" \^t\d+(?=\s*$)"#, with: "", options: .regularExpression)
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
        load: { [editor] body in editor.load(body) },
        saved: { [store] saved in store.noteSaved(saved) },
        status: { status = $0 },
        conflict: { [nav] in nav.show("Alguien editó las mismas líneas. Se guardó tu versión; la otra queda en el historial.") }
      ))
      self.sync = sync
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
