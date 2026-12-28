import A1Kit
import SwiftUI

/// A note's comments (web: NoteCommentsPanel): Markdown kept beside the text and anchored to one of its
/// lines, a payload or a log that shouldn't take room in the note. "Agregar un comentario" writes one
/// for the cursor's line (or none); those on a line come first, in the text's order, then the loose
/// ones. In the inspector on iPad and Mac (above or below the links), a sheet on iPhone.
struct NoteCommentsPanel: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let noteId: NoteID
  let groups: NoteCommentGroups
  let editor: NoteEditorModel
  /// The comment whose 💬 was tapped: shown first in view.
  var focused: NoteCommentID?
  var asSheet = false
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
            Button {
              draft = NewCommentDraft(line: editor.startCompose().map { NoteCommentGroups.anchorLabel($0.text) })
            } label: {
              Label("Agregar un comentario", systemImage: "plus.bubble")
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
            Text(Self.emptyHint)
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
  private static let emptyHint = "Pasá el mouse por una línea y hacé clic en el 💬 de su margen para guardarle un comentario: un payload, un log, lo que no tenga que ocupar lugar en la nota."
  #else
  private static let emptyHint = "Tocá una línea y después el 💬 que aparece en su margen para guardarle un comentario: un payload, un log, lo que no tenga que ocupar lugar en la nota."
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
        .accessibilityLabel("Comentario")
        .accessibilityIdentifier("noteComments.field")
      if offline {
        Text("Sin conexión: el comentario se puede guardar cuando vuelva.").font(.footnote).foregroundStyle(.secondary)
      }
      if let error {
        Text(error).font(.footnote).foregroundStyle(.red)
      }
      HStack {
        Spacer()
        Button("Cancelar", role: .cancel, action: cancel)
          .buttonStyle(.borderless)
          .keyboardShortcut(.cancelAction)
        Button { submit() } label: {
          if busy { ProgressView().controlSize(.small) } else { Text("Agregar") }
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
          Text("Sin conexión: el comentario se puede guardar cuando vuelva.").font(.footnote).foregroundStyle(.secondary)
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
