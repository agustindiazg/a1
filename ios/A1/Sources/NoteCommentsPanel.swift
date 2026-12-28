import A1Kit
import SwiftUI

/// A note's comments (web: NoteCommentsPanel): Markdown kept beside the text and anchored to one of its
/// lines, a payload or a log that shouldn't take room in the note. "Comentar “línea”" writes one for the
/// cursor's line; those on a line come first, in the text's order, then the loose ones. The trailing
/// inspector on iPad and Mac, a sheet on iPhone.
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

  @State private var draft: CommentDraft?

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
    // However it closes (Cancelar, a swipe), a comment not saved forgets its line.
    .sheet(item: $draft, onDismiss: { editor.cancelCompose() }) { draft in
      CommentEditorSheet(draft: draft, onSave: { try await save(draft, $0) }, onCancel: { self.draft = nil })
    }
    .accessibilityIdentifier("noteComments.panel")
  }

  private var list: some View {
    ScrollViewReader { proxy in
      List {
        Section {
          composeButton
        } header: {
          if !asSheet { Text("Comentarios").font(.headline).foregroundStyle(.primary).textCase(nil) }
        } footer: {
          if store.noteCommentsFailed.contains(noteId) {
            Button("No se pudieron cargar los comentarios. Reintentar") { Task { await store.loadNoteComments(noteId) } }
              .buttonStyle(.borderless)
          } else if editor.target?.canComment != true {
            Text("Poné el cursor en una línea o un título para guardarle un comentario: un payload, un log, lo que no quieras que ocupe lugar en la nota.")
          }
        }

        if !groups.anchored.isEmpty {
          Section("En el texto") {
            ForEach(groups.anchored) { item in
              row(item.comment, label: item.label)
            }
          }
        }
        if !groups.loose.isEmpty {
          Section("Sin línea") {
            ForEach(groups.loose) { comment in
              row(comment, label: nil)
            }
          }
        }
      }
      .a1ListStyle()
      .onAppear { scroll(proxy) }
      .onChange(of: focused) { _, _ in scroll(proxy) }
    }
  }

  private func scroll(_ proxy: ScrollViewProxy) {
    guard let focused else { return }
    withAnimation { proxy.scrollTo(focused, anchor: .center) }
  }

  @ViewBuilder private var composeButton: some View {
    let target = editor.target
    let label = target.map { NoteCommentGroups.anchorLabel($0.text) } ?? ""
    Button {
      if editor.startCompose() { draft = CommentDraft(kind: .new(line: label)) }
    } label: {
      Label(target?.canComment == true ? "Comentar “\(label)”" : "Comentar una línea", systemImage: "text.bubble")
        .lineLimit(1)
    }
    .disabled(target?.canComment != true)
    .accessibilityIdentifier("noteComments.compose")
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
      edit: { draft = CommentDraft(kind: .edit(comment)) },
      attach: { editor.attachComment(comment.id) },
      detach: { editor.detachComment(comment.id) },
      delete: { delete(comment) }
    )
    .id(comment.id)
  }

  private func save(_ draft: CommentDraft, _ text: String) async throws {
    switch draft.kind {
    case .new:
      let comment = try await store.addNoteComment(noteId, body: text, clientOpId: draft.id)
      if !editor.finishCompose(comment.id) {
        nav.show("Se guardó sin línea: la línea cambió mientras tanto. Anclalo desde el panel.")
      }
    case let .edit(comment):
      try await store.updateNoteComment(noteId, id: comment.id, body: text)
    }
    self.draft = nil
  }

  private func delete(_ comment: NoteComment) {
    let undo = store.deleteNoteComment(noteId, id: comment.id)
    nav.show("Comentario eliminado", actionTitle: "Deshacer", action: undo)
  }
}

/// A comment being written or edited. Its id is the new comment's client key, kept across retries.
struct CommentDraft: Identifiable {
  enum Kind {
    case new(line: String)
    case edit(NoteComment)
  }

  let id = UUID().uuidString
  let kind: Kind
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

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      if let label {
        Button(action: reveal) {
          Text(label.isEmpty ? "(línea vacía)" : label).font(.subheadline.weight(.medium)).lineLimit(1)
        }
        .buttonStyle(.plain)
        .help("Ir a la línea")
      }
      Button(action: edit) {
        Text(comment.body)
          .font(.system(.footnote, design: .monospaced))
          .lineLimit(8)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(8)
          .background(RoundedRectangle(cornerRadius: 8).fill(Color.primary.opacity(0.05)))
      }
      .buttonStyle(.plain)
      .accessibilityHint("Editar comentario")
      Text(byLine).font(.caption).foregroundStyle(.secondary).lineLimit(1)
    }
    .padding(.vertical, 2)
    .listRowBackground(focused ? Color.accentColor.opacity(0.08) : nil)
    .swipeActions(edge: .trailing) {
      Button("Eliminar", systemImage: "trash", role: .destructive, action: delete)
    }
    .contextMenu { actions }
    #if os(macOS)
    .overlay(alignment: .topTrailing) {
      Menu { actions } label: { Image(systemName: "ellipsis") }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help("Más acciones")
        .accessibilityLabel("Más acciones")
    }
    #endif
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

/// Writes a new comment or edits one: plain Markdown in a monospaced field.
private struct CommentEditorSheet: View {
  @Environment(AppStore.self) private var store
  let draft: CommentDraft
  let onSave: (String) async throws -> Void
  let onCancel: () -> Void

  @State private var text = ""
  @State private var busy = false
  @State private var error: String?
  @FocusState private var focused: Bool

  private var isNew: Bool { if case .new = draft.kind { true } else { false } }
  private var offline: Bool { store.connection == .offline }
  private var title: String {
    switch draft.kind {
    case let .new(line): line.isEmpty ? "Nuevo comentario" : "Comentario en “\(line)”"
    case .edit: "Editar comentario"
    }
  }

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
      .navigationTitle(title)
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(role: .cancel, action: onCancel) { SheetButtonLabel("Cancelar", systemImage: "xmark") }
            .accessibilityLabel("Cancelar")
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(role: .confirm) { submit() } label: {
            SheetButtonLabel(isNew ? "Agregar" : "Guardar", systemImage: "checkmark", busy: busy)
          }
          .keyboardShortcut(.return, modifiers: .command)
          .disabled(busy || offline || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
          .accessibilityLabel(isNew ? "Agregar comentario" : "Guardar comentario")
          .accessibilityIdentifier("noteComments.save")
        }
      }
    }
    .onAppear {
      if case let .edit(comment) = draft.kind { text = comment.body }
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
