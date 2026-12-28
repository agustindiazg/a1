import A1Kit
import SwiftUI

/// A note's links (web: NoteLinksPanel): a field to paste one, which pins it to the note, the links saved
/// with it, and the other addresses written in its text. The trailing inspector on iPad and Mac, a sheet on iPhone.
struct NoteLinksPanel: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let noteId: NoteID
  let groups: NoteLinkGroups
  /// Presented as a sheet (iPhone): titled with a close button like the task sheet, and the app's toast sits
  /// under it, so "Deshacer" shows in here.
  var asSheet = false
  var onClose: () -> Void = {}

  @State private var draft = ""
  @State private var pending = false
  @State private var error: String?

  var body: some View {
    Group {
      #if os(iOS)
      if asSheet {
        NavigationStack {
          list
            .navigationTitle("Links")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
              ToolbarItem(placement: .cancellationAction) {
                Button(action: onClose) { Image(systemName: "xmark") }
                  .accessibilityLabel("Cerrar links")
                  .accessibilityIdentifier("noteLinks.close")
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
    .accessibilityIdentifier("noteLinks.panel")
  }

  private var list: some View {
    List {
      Section {
        HStack(spacing: 8) {
          TextField("Pegá un link…", text: $draft, prompt: Text("Pegá un link…"))
            .a1PlaceholderField()
            .autocorrectionDisabled()
            #if os(iOS)
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
            .submitLabel(.done)
            #endif
            .onSubmit(add)
            .accessibilityIdentifier("noteLinks.field")
          Button(action: add) {
            Image(systemName: "plus.circle.fill").font(.title3)
          }
          .buttonStyle(.borderless)
          .disabled(pending || draft.trimmingCharacters(in: .whitespaces).isEmpty)
          .accessibilityLabel("Guardar link")
        }
        if let error {
          Text(error).font(.footnote).foregroundStyle(.red)
        }
      } header: {
        if !asSheet { Text("Links").font(.headline).foregroundStyle(.primary).textCase(nil) } // the sheet's title says it
      } footer: {
        if store.linksFailed {
          Button("No se pudieron cargar los links. Reintentar") { store.reloadLinks() }
            .buttonStyle(.borderless)
        } else if groups.count == 0 {
          Text("Pegá un link para guardarlo con esta nota. Los links que escribas en el texto también aparecen acá.")
        }
      }

      if !groups.saved.isEmpty {
        Section("Guardados") {
          ForEach(groups.saved) { link in
            NoteLinkRow(url: link.url, title: link.title, onRemove: link.pinnedNoteId == noteId ? { remove(link.id) } : nil)
          }
        }
      }
      if !groups.inText.isEmpty {
        Section("En el texto") {
          ForEach(groups.inText, id: \.url) { found in
            NoteLinkRow(url: found.url, title: found.title, onRemove: nil)
          }
        }
      }
    }
    .a1ListStyle()
  }

  private func add() {
    let submitted = draft
    let url = normalizedLinkURL(submitted)
    guard !url.isEmpty, !pending else { return }
    pending = true
    error = nil
    Task {
      defer { pending = false }
      do {
        try await store.pinLink(url, to: noteId)
        if draft == submitted { draft = "" } // a link pasted meanwhile stays
      } catch {
        self.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
      }
    }
  }

  private func remove(_ id: LinkID) {
    let undo = store.deleteLink(id, pinnedTo: noteId, refused: { nav.show($0) })
    nav.show("Link quitado", actionTitle: "Deshacer", action: undo)
  }
}

/// One address in the panel: tap opens it; a link pinned to the note can be taken out (swipe, menu, or ✕ on the Mac).
private struct NoteLinkRow: View {
  @Environment(\.openURL) private var openURL
  let url: String
  let title: String?
  let onRemove: (() -> Void)?

  private var host: String {
    guard let parts = NoteLines.openableURL(url), let host = parts.host() else { return url }
    let path = parts.path()
    return path.isEmpty || path == "/" ? host : host + path
  }

  var body: some View {
    HStack(spacing: 10) {
      Button {
        if let target = NoteLines.openableURL(url) { openURL(target) }
      } label: {
        HStack(spacing: 10) {
          LinkGlyph()
          VStack(alignment: .leading, spacing: 1) {
            Text(title ?? host).lineLimit(1).foregroundStyle(.primary)
            if let title, title != host {
              Text(host).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
            }
          }
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .help(url)
      #if os(macOS)
      if let onRemove {
        Button(action: onRemove) { Image(systemName: "xmark").font(.caption.weight(.semibold)) }
          .buttonStyle(.borderless)
          .foregroundStyle(.secondary)
          .help("Quitar link")
          .accessibilityLabel("Quitar link")
      }
      #endif
    }
    .swipeActions(edge: .trailing) {
      if let onRemove {
        Button("Quitar", systemImage: "trash", role: .destructive, action: onRemove)
      }
    }
    .contextMenu {
      if let target = NoteLines.openableURL(url) {
        Button("Abrir link", systemImage: "safari") { openURL(target) }
        ShareLink(item: target) { Label("Compartir", systemImage: "square.and.arrow.up") }
      }
      Button("Copiar URL", systemImage: "doc.on.doc") { Pasteboard.copy(url) }
      if let onRemove {
        Divider()
        Button("Quitar link", systemImage: "trash", role: .destructive, action: onRemove)
      }
    }
  }
}
