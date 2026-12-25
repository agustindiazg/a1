import A1Kit
import SwiftUI

/// "Links" (web: LinksHomeView), with the same options as Notas: one list newest first (default) or grouped
/// by project (the gear, saved on this device); search by title or URL.
struct LinksListView: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var query = ""
  @AppStorage("a1.links.grouped") private var grouped = false

  private var needle: String { query.trimmingCharacters(in: .whitespaces).lowercased() }

  private var shown: [SavedLink] {
    let needle = needle
    return store.visibleLinks.filter {
      needle.isEmpty || $0.title.lowercased().contains(needle) || $0.url.lowercased().contains(needle)
    }
  }

  private func byProject(_ shown: [SavedLink]) -> [(TaskProject, [SavedLink])] {
    store.orderedProjects.compactMap { project -> (TaskProject, [SavedLink])? in
      let links = shown.filter { $0.projectId == project.id }
      return links.isEmpty ? nil : (project, links)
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
    .refreshable { store.reloadLinks() }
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
        .accessibilityIdentifier("links.viewOptions")
      }
      // iPad/Mac, or pushed on Inicio when Links isn't in the dock: the dock's main action makes tasks there.
      if nav.split || !nav.dockTabs.contains(.links) {
        ToolbarSpacer(.fixed, placement: .a1Trailing)
        ToolbarItem(placement: .a1Trailing) {
          Button { nav.sheet = .newLink(nil) } label: { Image(systemName: "plus") }
            .a1PrimaryAction()
            .help("Nuevo link")
            .accessibilityLabel("Nuevo link")
        }
      }
    }
  }

  #if os(macOS)
  /// Laid out like Hoy and Todas: big title and count, the search beside it, rows with dividers.
  private var macContent: some View {
    let shown = shown
    return MacPage("Links", count: store.visibleLinks.count) {
      if !store.visibleLinks.isEmpty {
        MacFilterField(text: $query, prompt: "Buscar links")
      }
    } content: {
      if store.links == nil && !store.linksFailed {
        ProgressView().frame(maxWidth: .infinity).padding(.vertical, 64)
      } else if store.links == nil {
        MacPageEmpty("No se pudieron cargar los links", systemImage: "wifi.exclamationmark") {
          Button("Reintentar") { store.reloadLinks() }
        }
      } else if store.visibleLinks.isEmpty {
        MacPageEmpty("Todavía no hay links", systemImage: "link", message: "Guardá un link para vos o compartilo con un proyecto.") {
          Button("Nuevo link") { nav.sheet = .newLink(nil) }
        }
      } else if shown.isEmpty {
        MacPageEmpty("No hay links que coincidan", systemImage: "magnifyingglass", message: "Probá con otras palabras.")
      } else if !grouped || !needle.isEmpty {
        MacRowGroup(shown, id: \.id) { LinkRow(link: $0, showPlace: true) } footer: {
          if needle.isEmpty { MacAddRow("Nuevo link") { nav.sheet = .newLink(nil) } }
        }
      } else {
        MacRowGroup("Privados", systemImage: "lock", shown.filter { $0.projectId == nil }, id: \.id) { LinkRow(link: $0) } footer: {
          MacAddRow("Nuevo link") { nav.sheet = .newLink(nil) }
        }
        ForEach(byProject(shown), id: \.0.id) { project, links in
          MacRowGroup(project.displayName, links, id: \.id) { LinkRow(link: $0) }
        }
      }
    }
    .navigationTitle("")
  }
  #else
  private var listContent: some View {
    let needle = needle
    let shown = shown
    let privateLinks = shown.filter { $0.projectId == nil }
    let byProject = byProject(shown)

    return List {
      if !needle.isEmpty && shown.isEmpty && !store.visibleLinks.isEmpty {
        Text("No hay links que coincidan.").foregroundStyle(.secondary)
      }
      if store.visibleLinks.isEmpty {
        EmptyView()
      } else if !grouped || !needle.isEmpty {
        Section {
          ForEach(shown) { LinkRow(link: $0, showPlace: true) }
          if needle.isEmpty { newLinkRow }
        }
      } else {
        Section {
          ForEach(privateLinks) { LinkRow(link: $0) }
          newLinkRow
        } header: {
          Label("Privados", systemImage: "lock")
        }
        ForEach(byProject, id: \.0.id) { project, links in
          Section(project.displayName) {
            ForEach(links) { LinkRow(link: $0) }
          }
        }
      }
    }
    .a1ListStyle()
    #if os(iOS)
    .listSectionSpacing(.compact)
    #endif
    .overlay {
      if store.links == nil && !store.linksFailed {
        ProgressView()
      } else if store.links == nil {
        ContentUnavailableView {
          Label("No se pudieron cargar los links", systemImage: "wifi.exclamationmark")
        } actions: {
          Button("Reintentar") { store.reloadLinks() }
        }
      } else if store.visibleLinks.isEmpty {
        ContentUnavailableView(
          "Todavía no hay links",
          systemImage: "link",
          description: Text("Guardá un link para vos o compartilo con un proyecto.")
        )
        #if os(iOS)
        .background(Color.a1GroupedBackground)
        #endif
      }
    }
    .navigationTitle("Links")
    .a1Searchable(text: $query, prompt: "Buscar links")
  }
  #endif

  private var newLinkRow: some View {
    Button { nav.sheet = .newLink(nil) } label: { Label("Nuevo link", systemImage: "plus") }
      .a1PlainListButtons()
      .foregroundStyle(Color.accentColor)
  }
}

/// One link: icon, title, host (or path), and when it was saved. Tap for details; swipe or long-press for more.
struct LinkRow: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.openURL) private var openURL
  let link: SavedLink
  /// In a list that isn't grouped by project: say where the link lives.
  var showPlace = false

  private var place: String {
    link.projectId.flatMap { store.projects[$0]?.displayName } ?? "Privado"
  }

  var body: some View {
    Button { nav.sheet = .link(link.id) } label: {
      HStack(spacing: 12) {
        LinkGlyph()
        VStack(alignment: .leading, spacing: 2) {
          Text(link.title).lineLimit(1).foregroundStyle(.primary)
          let line = showPlace ? [place, link.subtitle].compactMap { $0 }.joined(separator: " · ") : link.subtitle
          if let line, !line.isEmpty {
            Text(line).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
          }
          if let tags = link.tags, !tags.isEmpty {
            TagPills(tags: tags, projectId: link.projectId).padding(.top, 1)
          }
        }
        Spacer(minLength: 4)
        Text(Date(timeIntervalSince1970: link.createdAt / 1000), format: .relative(presentation: .named))
          .font(.caption)
          .foregroundStyle(.secondary)
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("link.\(link.id)")
    .swipeToDelete { deleteLinkWithUndo(link.id) }
    .contextMenu {
      if let url = NoteLines.openableURL(link.url) {
        Button("Abrir link", systemImage: "safari") { openURL(url) }
        ShareLink(item: url) { Label("Compartir", systemImage: "square.and.arrow.up") }
      }
      Button("Copiar URL", systemImage: "doc.on.doc") { Pasteboard.copy(link.url) }
      LinkMoveMenu(link: link)
      Divider()
      Button("Eliminar link", systemImage: "trash", role: .destructive) { deleteLinkWithUndo(link.id) }
    }
  }
}

/// "Mover a": private, or any of your projects.
struct LinkMoveMenu: View {
  @Environment(AppStore.self) private var store
  let link: SavedLink

  var body: some View {
    Menu {
      Button {
        store.moveLink(link.id, to: nil)
      } label: {
        if link.projectId == nil { Label("Privado", systemImage: "checkmark") } else { Label("Privado", systemImage: "lock") }
      }
      Divider()
      ForEach(store.orderedProjects) { project in
        Button {
          store.moveLink(link.id, to: project.id)
        } label: {
          if link.projectId == project.id { Label(project.displayName, systemImage: "checkmark") } else { Text(project.displayName) }
        }
      }
    } label: {
      Label("Mover a", systemImage: "folder")
    }
  }
}

struct LinkGlyph: View {
  var body: some View {
    Image(systemName: "link")
      .font(.system(size: 14, weight: .semibold))
      .foregroundStyle(.secondary)
      .frame(width: 32, height: 32)
      .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
  }
}

/// What people type in the URL field: "example.com" becomes "https://example.com" (the server takes http(s) only).
func normalizedLinkURL(_ text: String) -> String {
  let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
  // "localhost:3000/x?next=http://b" has no scheme of its own: only a leading "name://" counts.
  if !trimmed.isEmpty, trimmed.range(of: #"^[A-Za-z][A-Za-z0-9+.-]*://"#, options: .regularExpression) == nil {
    return "https://\(trimmed)"
  }
  return trimmed
}

/// The fields of a new link, shared by "Nuevo link" and the "+" sheet's Link mode: URL, optional title,
/// where to save it (private or a project), and tags.
struct LinkFormSections: View {
  @Environment(AppStore.self) private var store
  @Binding var url: String
  @Binding var title: String
  @Binding var projectId: ProjectID?
  @Binding var tags: [String]
  var error: String?
  var urlFocused: FocusState<Bool>.Binding
  let onSubmit: () -> Void

  var body: some View {
    Section {
      TextField("URL", text: $url, prompt: Text("https://…"))
        .font(.body.weight(.medium))
        .a1PlaceholderField()
        .focused(urlFocused)
        .autocorrectionDisabled()
        #if os(iOS)
        .keyboardType(.URL)
        .textInputAutocapitalization(.never)
        #endif
        .submitLabel(.done)
        .onSubmit(onSubmit)
        .accessibilityIdentifier("link.url")
      TextField("Título", text: $title, prompt: Text("Título (opcional)"))
        .a1PlaceholderField()
        .onChange(of: title) { _, v in if v.count > 200 { title = String(v.prefix(200)) } }
    } footer: {
      if let error { Text(error).foregroundStyle(.red) }
    }

    Section {
      NavigationLink {
        ProjectPicker(selection: $projectId, noneLabel: "Privado · Solo vos")
      } label: {
        LabeledContent("Guardar en") {
          HStack(spacing: 8) {
            if let project = projectId.flatMap({ store.projects[$0] }) {
              ProjectBadge(project: project, size: 22)
              Text(project.name).foregroundStyle(.primary)
            } else {
              Image(systemName: "lock").frame(width: 22)
              Text("Privado").foregroundStyle(.primary)
            }
          }
        }
      }
      .accessibilityIdentifier("link.destination")
      TagsRow(draft: $tags, projectId: projectId)
    } footer: {
      if projectId != nil { Text("Visible para todos los miembros del proyecto.") }
    }
  }
}

/// "Nuevo link" (web: LinkEditor), from Links and a project's Links section.
struct NewLinkSheet: View {
  @Environment(Nav.self) private var nav
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let initialProjectId: ProjectID?

  @State private var url = ""
  @State private var title = ""
  @State private var projectId: ProjectID?
  @State private var tags: [String] = []
  @State private var busy = false
  @State private var error: String?
  @State private var ready = false
  @FocusState private var urlFocused: Bool

  var body: some View {
    NavigationStack {
      Form {
        LinkFormSections(
          url: $url, title: $title, projectId: $projectId, tags: $tags,
          error: error, urlFocused: $urlFocused, onSubmit: submit
        )
      }
      .a1SheetFrame(minWidth: 440, minHeight: 360)
      .navigationTitle("Nuevo link")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(role: .cancel) { dismiss() } label: { SheetButtonLabel("Cancelar", systemImage: "xmark") }
            .accessibilityLabel("Cancelar")
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(role: .confirm, action: submit) {
            SheetButtonLabel("Guardar", systemImage: "checkmark", busy: busy)
          }
          .disabled(busy || normalizedLinkURL(url).isEmpty)
          .accessibilityLabel("Guardar link")
        }
      }
      .onAppear {
        guard !ready else { return }
        ready = true
        projectId = initialProjectId.flatMap { store.projects[$0] }?.id
        tags = nav.creationTags(in: projectId)
        urlFocused = true
      }
      .onChange(of: projectId) { old, _ in nav.removeInheritedTag(from: old, tags: &tags) }
    }
    .presentationDetents([.medium, .large])
  }

  private func submit() {
    let link = normalizedLinkURL(url)
    guard !busy, !link.isEmpty else { return }
    busy = true
    error = nil
    let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    Task {
      do {
        try await store.createLink(url: link, title: trimmedTitle.isEmpty ? nil : trimmedTitle, projectId: projectId, tags: tags)
        dismiss()
      } catch {
        self.error = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        busy = false
      }
    }
  }
}

/// A link's details (web: LinkDetails): title and URL, where it's saved (tap to move), tags, open, delete.
struct LinkDetailSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  @Environment(\.openURL) private var openURL
  let linkId: LinkID
  @State private var confirmDelete = false

  var body: some View {
    NavigationStack {
      Group {
        if let link = store.link(linkId) {
          form(link)
        } else {
          ContentUnavailableView("Este link ya no está disponible", systemImage: "link")
        }
      }
      .a1SheetFrame(minWidth: 440, minHeight: 380)
      .navigationTitle("Detalle del link")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button(role: .confirm) { dismiss() } label: { SheetButtonLabel("Listo", systemImage: "checkmark") }
            .accessibilityLabel("Listo")
        }
      }
    }
    .presentationDetents([.medium, .large])
  }

  private func form(_ link: SavedLink) -> some View {
    let destination = Binding<ProjectID?>(
      get: { link.projectId },
      set: { store.moveLink(link.id, to: $0) }
    )
    return Form {
      Section {
        HStack(alignment: .top, spacing: 12) {
          LinkGlyph()
          VStack(alignment: .leading, spacing: 4) {
            Text(link.title)
              .font(.title3.weight(.semibold))
            Text(link.url)
              .font(.subheadline)
              .foregroundStyle(.secondary)
              .textSelection(.enabled)
          }
        }
        .padding(.vertical, 2)
        if let url = NoteLines.openableURL(link.url) {
          Button("Abrir link", systemImage: "safari") { openURL(url) }
          ShareLink(item: url) { Label("Compartir", systemImage: "square.and.arrow.up") }
        }
      }

      Section {
        NavigationLink {
          ProjectPicker(selection: destination, noneLabel: "Privado · Solo vos")
        } label: {
          LabeledContent("Guardado en") {
            HStack(spacing: 8) {
              if let project = link.projectId.flatMap({ store.projects[$0] }) {
                ProjectBadge(project: project, size: 22)
                Text(project.name).foregroundStyle(.primary)
              } else {
                Image(systemName: "lock").frame(width: 22)
                Text("Privado").foregroundStyle(.primary)
              }
            }
          }
        }
        TagsRow(tags: link.tags ?? [], projectId: link.projectId) { tag, add in
          store.setTag(.link(link.id), tag, add: add)
        }
      } footer: {
        Text(link.projectId == nil ? "Solo vos ves este link." : "Visible para todos los miembros del proyecto.")
      }

      Section {
        Button("Eliminar link", systemImage: "trash", role: .destructive) { confirmDelete = true }
      }
    }
    .alert("Eliminar link", isPresented: $confirmDelete) {
      Button("Eliminar", role: .destructive) {
        store.deleteLink(link.id)
        dismiss()
      }
      Button("Cancelar", role: .cancel) {}
    } message: {
      Text("El link se eliminará para todos los que pueden verlo.")
    }
  }
}

/// A project's links, above its tasks (iPhone/iPad list). Shows nothing until the project has one.
struct ProjectLinksSection: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID
  var tagFilter: String? = nil
  @Binding var collapsed: Bool

  var body: some View {
    let links = store.links(in: projectId).filter { Tags.matches($0.tags, tagFilter) }
    if !links.isEmpty {
      Section {
        ProjectSectionHeader("Links · \(links.count)", collapsed: $collapsed) {
          Button { nav.sheet = .newLink(projectId) } label: {
            Image(systemName: "plus")
              .font(.subheadline.weight(.semibold))
              .frame(width: 28, height: 24, alignment: .trailing)
              .contentShape(Rectangle())
          }
          .buttonStyle(.borderless)
          .accessibilityLabel("Nuevo link")
        }
        .listRowInsets(EdgeInsets(top: 6, leading: 20, bottom: 4, trailing: 20))
        .listRowSeparator(.hidden)
        .listRowBackground(Color.a1SurfaceBackground)

        if !collapsed {
          ForEach(links) { link in
            LinkRow(link: link)
              .listRowInsets(EdgeInsets(top: 10, leading: 20, bottom: 10, trailing: 20))
              .listRowBackground(Color.a1SurfaceBackground)
          }
        }
      }
      .listSectionSeparator(.hidden)
    }
  }
}

/// macOS project page: the project's links in a card, like its notes.
struct ProjectLinksStack: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID
  var tagFilter: String? = nil
  @Binding var collapsed: Bool

  var body: some View {
    let links = store.links(in: projectId).filter { Tags.matches($0.tags, tagFilter) }
    if !links.isEmpty {
      VStack(alignment: .leading, spacing: 6) {
        ProjectSectionHeader("Links · \(links.count)", collapsed: $collapsed) {
          Button { nav.sheet = .newLink(projectId) } label: {
            Image(systemName: "plus")
              .font(.caption.weight(.semibold))
              .foregroundStyle(.secondary)
              .frame(width: 22, height: 20)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .help("Nuevo link")
          .accessibilityLabel("Nuevo link")
        }
        .padding(.horizontal, 4)

        if !collapsed {
          VStack(spacing: 0) {
            ForEach(links) { link in
              LinkRow(link: link).padding(.horizontal, 12).padding(.vertical, 8)
              if link.id != links.last?.id { Divider() }
            }
          }
          .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 10))
          .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.primary.opacity(0.07), lineWidth: 1))
        }
      }
    }
  }
}

extension LinkRow {
  /// Like tasks and notes: deleted at once, with "Deshacer" in the toast.
  fileprivate func deleteLinkWithUndo(_ id: LinkID) {
    let undo = store.deleteLink(id)
    nav.show("Link eliminado", actionTitle: "Deshacer", action: undo)
  }
}
