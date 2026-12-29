import A1Kit
import SwiftUI

/// A note's comments (web: NoteCommentsPanel): Markdown kept beside the text and anchored to one of its
/// lines, a payload or a log that shouldn't take room in the note. "Comentar una línea" enters comment
/// mode (a tap on a line comments it); "Escribir comentario" writes one for the cursor's line (or none).
/// Those on a line come first, in the text's order, then the loose ones. In the inspector on iPad and Mac (above or below the links), a sheet on iPhone.
struct NoteCommentsPanel: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let noteId: NoteID
  let groups: NoteCommentGroups
  let editor: NoteEditorModel
  /// The comment whose 💬 was tapped: shown first in view.
  var focused: NoteCommentID?
  var asSheet = false
  /// Comment mode is on: its row is hidden, and the empty hint says to pick a line.
  var modeOn = false
  var enterMode: () -> Void = {}
  var onClose: () -> Void = {}

  /// The comment being written in the panel, if one is.
  @State private var draft: NewCommentDraft?
  @State private var editing: NoteComment?

  var body: some View {
    Group {
      #if os(iOS)
      if asSheet {
        NavigationStack {
          list
            .navigationTitle("Comentarios")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
              ToolbarItem(placement: .cancellationAction) {
                Button(action: onClose) { Image(systemName: "xmark") }
                  .accessibilityLabel("Cerrar comentarios")
                  .accessibilityIdentifier("noteComments.close")
              }
            }
        }
      } else {
        list
      }
      #else
      list
      #endif
    }
    .overlay(alignment: .bottom) {
      if asSheet { ToastView().padding(.bottom, 12) }
    }
    .sheet(item: $editing) { comment in
      CommentEditorSheet(comment: comment, onCancel: { editing = nil }) { text in
        try await store.updateNoteComment(noteId, id: comment.id, body: text)
        editing = nil
      }
    }
    // Closed with a comment half written: it forgets its line.
    .onDisappear { if draft?.line != nil { editor.cancelCompose() } }
    .accessibilityIdentifier("noteComments.panel")
  }

  private var list: some View {
    ScrollViewReader { proxy in
      List {
        Section {
          if let draft {
            CommentComposer(draft: draft, noteId: noteId, editor: editor, onDropLine: {
              editor.cancelCompose()
              self.draft?.line = nil
            }, onDone: { self.draft = nil })
            .id(draft.id)
          } else {
            if !modeOn {
              Button(action: enterMode) {
                Label("Comentar una línea", systemImage: "plus.bubble")
              }
              .accessibilityIdentifier("noteComments.mode")
            }
            Button {
              draft = NewCommentDraft(line: editor.startCompose().map { NoteCommentGroups.anchorLabel($0.text) })
            } label: {
              Label("Escribir comentario", systemImage: "pencil")
            }
            .accessibilityIdentifier("noteComments.new")
          }
        } header: {
          if !asSheet { Text("Comentarios").font(.headline).foregroundStyle(.primary).textCase(nil) }
        } footer: {
          if store.noteCommentsFailed.contains(noteId) {
            Button("No se pudieron cargar los comentarios. Reintentar") { Task { await store.loadNoteComments(noteId) } }
              .buttonStyle(.borderless)
          } else if groups.count == 0 && draft == nil {
            Text(modeOn ? "Todavía no hay comentarios. Elegí una línea de la nota para agregar el primero." : Self.emptyHint)
          }
        }

        // Headings only tell comments on a line from loose ones: with no loose ones they'd be noise.
        let split = !groups.loose.isEmpty
        if !groups.anchored.isEmpty {
          Section {
            ForEach(groups.anchored) { item in row(item.comment, label: item.label) }
          } header: {
            if split { Text("En el texto") }
          }
        }
        if split {
          Section("Sin línea") {
            ForEach(groups.loose) { comment in row(comment, label: nil) }
          }
        }
      }
      .a1ListStyle()
      .onAppear { scroll(proxy) }
      .onChange(of: focused) { _, _ in scroll(proxy) }
    }
  }

  #if os(macOS)
  private static let emptyHint = "Usá «Comentar una línea» y elegí una línea para guardarle un comentario: un payload, un log, lo que no tenga que ocupar lugar en la nota. ⌥⌘M comenta la línea del cursor."
  #else
  private static let emptyHint = "Tocá «Comentar una línea» y elegí una línea para guardarle un comentario: un payload, un log, lo que no tenga que ocupar lugar en la nota."
  #endif

  private func scroll(_ proxy: ScrollViewProxy) {
    guard let focused else { return }
    withAnimation { proxy.scrollTo(focused, anchor: .center) }
  }

  private func row(_ comment: NoteComment, label: String?) -> some View {
    NoteCommentRow(
      comment: comment,
      label: label,
      canAttach: editor.target?.canComment == true,
      focused: comment.id == focused,
      reveal: {
        if asSheet { onClose() }
        editor.reveal(comment.id)
      },
      edit: { editing = comment },
      attach: { editor.attachComment(comment.id) },
      detach: { editor.detachComment(comment.id) },
      delete: { delete(comment) }
    )
    .id(comment.id)
  }

  private func delete(_ comment: NoteComment) {
    let undo = store.deleteNoteComment(noteId, id: comment.id)
    nav.show("Comentario eliminado", actionTitle: "Deshacer", action: undo)
  }
}

/// A comment being written: its id is the new comment's client key (kept across retries), `line` the
/// text of the line it goes to (nil: none).
struct NewCommentDraft: Identifiable {
  let id = UUID().uuidString
  var line: String?
}

/// Writes a new comment, under its line (a popover) or in the panel: where it goes, a monospaced field,
/// and Cancelar / Agregar.
struct CommentComposer: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let draft: NewCommentDraft
  let noteId: NoteID
  let editor: NoteEditorModel
  /// Set in the panel: the ✕ beside the line saves it without one.
  var onDropLine: (() -> Void)?
  /// Saved (before `onDone`): comment mode says so.
  var onSaved: () -> Void = {}
  /// Whether something is written: a popover with text isn't closed by a tap outside it.
  var onWritten: (Bool) -> Void = { _ in }
  let onDone: () -> Void

  @State private var text = ""
  @State private var busy = false
  @State private var error: String?
  @FocusState private var focused: Bool

  private var offline: Bool { store.connection == .offline }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      anchor
      TextEditor(text: $text)
        .font(.system(.callout, design: .monospaced))
        .autocorrectionDisabled()
        #if os(iOS)
        .textInputAutocapitalization(.never)
        #endif
        .focused($focused)
        .scrollContentBackground(.hidden)
        .frame(minHeight: 70, maxHeight: 180)
        .padding(4)
        .background(RoundedRectangle(cornerRadius: 8).fill(Color.primary.opacity(0.05)))
        .accessibilityLabel(draft.line.map { $0.isEmpty ? "Comentario" : "Comentario para «\($0)»" } ?? "Comentario")
        .accessibilityIdentifier("noteComments.field")
      if offline {
        Text("Sin conexión: vas a poder guardarlo cuando vuelvas a estar en línea.").font(.footnote).foregroundStyle(.secondary)
      }
      if let error {
        Text(error).font(.footnote).foregroundStyle(.red)
      }
      HStack {
        #if os(macOS)
        Text("⌘⏎ guarda · Esc cancela").font(.caption).foregroundStyle(.secondary).lineLimit(1).accessibilityHidden(true)
        #endif
        Spacer()
        Button("Cancelar", role: .cancel, action: cancel)
          .buttonStyle(.borderless)
          .keyboardShortcut(.cancelAction)
        Button { submit() } label: {
          if busy { ProgressView().controlSize(.small) } else { Text("Agregar comentario") }
        }
        .buttonStyle(.borderedProminent)
        .keyboardShortcut(.return, modifiers: .command)
        .disabled(busy || offline || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        .accessibilityLabel("Agregar comentario")
        .accessibilityIdentifier("noteComments.save")
      }
    }
    .padding(.vertical, 4)
    .onAppear { focused = true }
    .onChange(of: text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty) { _, empty in onWritten(!empty) }
  }

  @ViewBuilder private var anchor: some View {
    if let line = draft.line {
      HStack(spacing: 4) {
        Image(systemName: "arrow.turn.down.right")
        Text(line.isEmpty ? "(línea vacía)" : line).lineLimit(1)
        if let onDropLine {
          Button(action: onDropLine) { Image(systemName: "xmark") }
            .buttonStyle(.borderless)
            .help("Guardar sin línea")
            .accessibilityLabel("Guardar sin línea")
        }
      }
      .font(.caption)
      .foregroundStyle(.secondary)
      .help("Se guarda con esta línea")
    } else {
      Text("Sin línea").font(.caption).foregroundStyle(.secondary)
    }
  }

  private func cancel() {
    if draft.line != nil { editor.cancelCompose() }
    onDone()
  }

  private func submit() {
    guard !busy else { return }
    guard text.utf8.count <= NoteComment.maxBytes else {
      error = "Es demasiado largo para un comentario (hasta 256 KB)."
      return
    }
    busy = true
    error = nil
    Task {
      defer { busy = false }
      do {
        let comment = try await store.addNoteComment(noteId, body: text, clientOpId: draft.id)
        // Meant for a line that changed meanwhile: say why it's loose.
        if draft.line != nil, !editor.finishCompose(comment.id) {
          nav.show("Se guardó sin línea: la línea cambió mientras tanto. Anclalo desde el panel.")
        }
        onSaved()
        onDone()
      } catch {
        self.error = (error as? LocalizedError)?.errorDescription ?? "No se pudo guardar."
      }
    }
  }
}

/// One comment: the line it's on (tap to go there), its text, and a menu to copy, edit, move or delete it.
private struct NoteCommentRow: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let comment: NoteComment
  let label: String?
  let canAttach: Bool
  let focused: Bool
  let reveal: () -> Void
  let edit: () -> Void
  let attach: () -> Void
  let detach: () -> Void
  let delete: () -> Void

  private var byLine: String {
    let who = store.profile(comment.updatedBy)?.name ?? "Usuario eliminado"
    let when = Date(timeIntervalSince1970: comment.updatedAt / 1000).formatted(.relative(presentation: .named))
    return comment.updatedVia.map { "\(who) vía \($0) · \(when)" } ?? "\(who) · \(when)"
  }

  /// Payloads, logs and code read better in a fixed width; a one-line remark doesn't.
  private var looksLikeCode: Bool {
    comment.body.trimmingCharacters(in: .whitespacesAndNewlines).contains("\n") || comment.body.first.map { "{[<".contains($0) } == true
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      if let label {
        Button(action: reveal) {
          Label(label.isEmpty ? "(línea vacía)" : label, systemImage: "arrow.turn.down.right")
            .labelStyle(.titleAndIcon)
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        .buttonStyle(.borderless)
        .help("Ir a la línea")
      }
      Button(action: edit) {
        Group {
          if looksLikeCode {
            Text(comment.body)
              .font(.system(.footnote, design: .monospaced))
              .padding(.horizontal, 8)
              .padding(.vertical, 6)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(RoundedRectangle(cornerRadius: 6).fill(Color.primary.opacity(0.05)))
          } else {
            Text(comment.body).font(.callout).frame(maxWidth: .infinity, alignment: .leading)
          }
        }
        .lineLimit(8)
        .multilineTextAlignment(.leading)
        .contentShape(Rectangle())
      }
      .buttonStyle(.borderless)
      .foregroundStyle(.primary)
      .accessibilityHint("Editar comentario")
      HStack(spacing: 4) {
        Text(byLine).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
        Spacer(minLength: 4)
        Menu { actions } label: {
          Image(systemName: "ellipsis").frame(width: 24, height: 18).contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .foregroundStyle(.secondary)
        .help("Opciones del comentario")
        .accessibilityLabel("Opciones del comentario")
      }
    }
    .padding(.vertical, 2)
    .listRowBackground(focused ? Color.accentColor.opacity(0.08) : nil)
    .swipeActions(edge: .trailing) {
      Button("Eliminar", systemImage: "trash", role: .destructive, action: delete)
    }
    .contextMenu { actions }
  }

  @ViewBuilder private var actions: some View {
    Button("Copiar", systemImage: "doc.on.doc") {
      Pasteboard.copy(NoteCommentGroups.copyable(comment.body))
      nav.show("Copiado")
    }
    Button("Editar", systemImage: "pencil", action: edit)
    if label != nil {
      Button("Ir a la línea", systemImage: "arrow.right.to.line", action: reveal)
      Button("Quitar de la línea", systemImage: "link.badge.minus", action: detach)
    } else {
      Button("Anclar a la línea del cursor", systemImage: "link.badge.plus", action: attach)
        .disabled(!canAttach)
    }
    Divider()
    Button("Eliminar comentario", systemImage: "trash", role: .destructive, action: delete)
  }
}

/// Edits a comment: plain Markdown in a monospaced field.
private struct CommentEditorSheet: View {
  @Environment(AppStore.self) private var store
  let comment: NoteComment
  let onCancel: () -> Void
  let onSave: (String) async throws -> Void

  @State private var text = ""
  @State private var busy = false
  @State private var error: String?
  @FocusState private var focused: Bool

  private var offline: Bool { store.connection == .offline }

  var body: some View {
    NavigationStack {
      VStack(alignment: .leading, spacing: 8) {
        TextEditor(text: $text)
          .font(.system(.callout, design: .monospaced))
          .autocorrectionDisabled()
          #if os(iOS)
          .textInputAutocapitalization(.never)
          #endif
          .focused($focused)
          .scrollContentBackground(.hidden)
          .padding(6)
          .background(RoundedRectangle(cornerRadius: 10).fill(Color.primary.opacity(0.05)))
          .accessibilityLabel("Comentario")
          .accessibilityIdentifier("noteComments.field")
        if offline {
          Text("Sin conexión: vas a poder guardarlo cuando vuelvas a estar en línea.").font(.footnote).foregroundStyle(.secondary)
        }
        if let error {
          Text(error).font(.footnote).foregroundStyle(.red)
        }
      }
      .padding()
      .navigationTitle("Editar comentario")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(role: .cancel, action: onCancel) { SheetButtonLabel("Cancelar", systemImage: "xmark") }
            .accessibilityLabel("Cancelar")
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(role: .confirm) { submit() } label: {
            SheetButtonLabel("Guardar", systemImage: "checkmark", busy: busy)
          }
          .keyboardShortcut(.return, modifiers: .command)
          .disabled(busy || offline || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          .accessibilityLabel("Guardar comentario")
          .accessibilityIdentifier("noteComments.saveEdit")
        }
      }
    }
    .onAppear {
      text = comment.body
      focused = true
    }
    .interactiveDismissDisabled(busy)
    .a1SheetFrame(minWidth: 520, minHeight: 380)
  }

  private func submit() {
    guard !busy else { return }
    guard text.utf8.count <= NoteComment.maxBytes else {
      error = "Es demasiado largo para un comentario (hasta 256 KB)."
      return
    }
    busy = true
    error = nil
    Task {
      defer { busy = false }
      do {
        try await onSave(text)
      } catch {
        self.error = (error as? LocalizedError)?.errorDescription ?? "No se pudo guardar."
      }
    }
  }
}

/// What comment mode's bar says for a moment (web: useModeNotice): a comment was saved, a key was typed
/// in the read-only text, or the line can't take one.
struct CommentModeNotice: Equatable {
  enum Kind { case saved, typing, notHere }
  let kind: Kind
  let id = UUID()
}

/// Comment mode's bar at the bottom of the note (web: CommentModeBar): what to do, or what just happened,
/// and "Listo" to go back to editing. Esc does the same on the Mac.
struct CommentModeBar: View {
  let notice: CommentModeNotice?
  let onDone: () -> Void

  private var message: String {
    switch notice?.kind {
    case .saved: "Comentario agregado · Elegí otra línea"
    case .typing: "Estás comentando · Esc para editar"
    case .notHere: "Las tareas, los links y las líneas vacías no llevan comentarios."
    case nil:
      #if os(macOS)
      "Modo comentario · Hacé clic en una línea"
      #else
      "Modo comentario · Tocá una línea"
      #endif
    }
  }

  /// Typing or a line that can't take one: the bar nudges, so the message is noticed.
  @State private var shakes = 0

  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: notice?.kind == .saved ? "checkmark.bubble" : "plus.bubble")
        .foregroundStyle(Color.accentColor)
        .accessibilityHidden(true)
      Text(message).font(.subheadline).lineLimit(2)
      #if os(macOS)
      if notice == nil {
        Text("Esc").font(.caption.monospaced()).foregroundStyle(.secondary)
          .padding(.horizontal, 5).padding(.vertical, 1)
          .overlay(RoundedRectangle(cornerRadius: 4).stroke(.secondary.opacity(0.5)))
          .accessibilityHidden(true)
      }
      #endif
      Button("Listo", action: onDone)
        .font(.subheadline.bold())
        .accessibilityIdentifier("note.commentModeDone")
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
    .glassEffect(.regular, in: .capsule)
    .keyframeAnimator(initialValue: 0.0, trigger: shakes) { view, x in
      view.offset(x: x)
    } keyframes: { _ in
      KeyframeTrack {
        SpringKeyframe(-6, duration: 0.08)
        SpringKeyframe(6, duration: 0.08)
        SpringKeyframe(-3, duration: 0.08)
        SpringKeyframe(0, duration: 0.12)
      }
    }
    .onChange(of: notice) { _, next in if next?.kind == .typing || next?.kind == .notHere { shakes += 1 } }
    .animation(.snappy, value: notice)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("note.commentModeBar")
  }
}
