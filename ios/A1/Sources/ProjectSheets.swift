import A1Kit
import SwiftUI

/// Curated emoji set matching the web's PROJECT_EMOJIS for quick project customization.
private let curatedProjectEmojis = [
  "📋", "🛒", "🏠", "💼", "💡", "🎯", "⭐", "🔥",
  "✈️", "🎁", "🍳", "💪", "📚", "💻", "🐶", "🌱",
  "🎉", "❤️", "🧹", "🔧", "💰", "📅", "🎵", "🎨",
]

/// "Nuevo proyecto": bottom sheet/drawer matching CaptureSheet (× | Nuevo proyecto | ✓) with live preview,
/// color swatches, and quick emoji picker so users immediately discover project customization.
struct CreateProjectSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.dismiss) private var dismiss

  @State private var name = ""
  @State private var icon = ""
  @State private var color: ProjectColor?
  @State private var tags: [String] = []
  @State private var busy = false
  @FocusState private var nameFocused: Bool

  var body: some View {
    NavigationStack {
      Form {
        Section {
          VStack(spacing: 14) {
            ZStack {
              if !icon.isEmpty {
                Circle()
                  .fill(color?.color.opacity(0.18) ?? Color.a1TertiaryFill)
                Text(icon)
                  .font(.system(size: 34))
              } else {
                Circle()
                  .fill(color?.color ?? Color.accentColor)
                Image(systemName: "list.bullet")
                  .font(.system(size: 26, weight: .semibold))
                  .foregroundStyle(.white)
              }
            }
            .frame(width: 68, height: 68)
            .shadow(color: (color?.color ?? Color.accentColor).opacity(icon.isEmpty ? 0.25 : 0.08), radius: 8, y: 3)
            .animation(.easeInOut(duration: 0.16), value: color)
            .animation(.easeInOut(duration: 0.16), value: icon)

            TextField("Nombre del proyecto", text: $name, prompt: Text("Nombre del proyecto"))
              .a1PlaceholderField()
              .font(.title3.weight(.semibold))
              .multilineTextAlignment(.center)
              .focused($nameFocused)
              .submitLabel(.done)
              .onSubmit(submit)
              .padding(.horizontal, 12)
              .padding(.vertical, 10)
              .background(Color.a1TertiaryFill, in: RoundedRectangle(cornerRadius: 12))
          }
          .padding(.vertical, 6)
        }

        Section("Color") {
          HStack(spacing: 0) {
            Swatch(color: nil, selected: color == nil) { color = nil }.frame(maxWidth: .infinity)
            ForEach(ProjectColor.allCases, id: \.self) { c in
              Swatch(color: c, selected: color == c) { color = c }.frame(maxWidth: .infinity)
            }
          }
          .buttonStyle(.borderless)
          .padding(.vertical, 2)
        }

        Section("Ícono") {
          ProjectEmojiPicker(icon: $icon)
        }

        Section {
          TagsRow(draft: $tags, projectId: nil)
        }
      }
      .a1SheetFrame(minWidth: 440, minHeight: 460)
      .navigationTitle("Nuevo proyecto")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(role: .cancel) { dismiss() } label: { SheetButtonLabel("Cancelar", systemImage: "xmark") }
            .accessibilityLabel("Cancelar")
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(role: .confirm, action: submit) {
            SheetButtonLabel("Crear", systemImage: "checkmark", busy: busy)
          }
          .disabled(busy || name.trimmingCharacters(in: .whitespaces).isEmpty)
          .accessibilityLabel("Crear proyecto")
        }
      }
      .onAppear {
        nameFocused = true
      }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }

  private func submit() {
    let trimmed = name.trimmingCharacters(in: .whitespaces)
    guard !busy, !trimmed.isEmpty else { return }
    busy = true
    Task {
      let chosenIcon = icon.isEmpty ? nil : icon
      if let project = await store.createProject(name: trimmed, icon: chosenIcon, color: color, tags: tags) {
        dismiss()
        nav.open(project.id)
      } else {
        busy = false
      }
    }
  }
}

/// Curated emoji grid + custom emoji input shared by CreateProjectSheet and ProjectSettingsSheet.
struct ProjectEmojiPicker: View {
  @Binding var icon: String

  private let columns = Array(repeating: GridItem(.flexible(), spacing: 6), count: 8)

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      LazyVGrid(columns: columns, spacing: 8) {
        ForEach(curatedProjectEmojis, id: \.self) { emoji in
          let active = icon == emoji
          Button {
            icon = active ? "" : emoji
          } label: {
            Text(emoji)
              .font(.system(size: 22))
              .frame(width: 34, height: 34)
              .background(
                Circle().fill(active ? Color.accentColor.opacity(0.22) : Color.clear)
              )
              .overlay(
                Circle().stroke(active ? Color.accentColor : Color.clear, lineWidth: 1.5)
              )
          }
          .buttonStyle(.borderless)
          .accessibilityLabel(emoji)
          .accessibilityAddTraits(active ? .isSelected : [])
        }
      }

      HStack {
        Text("Otro emoji")
          .foregroundStyle(.secondary)
        Spacer()
        TextField("Otro emoji", text: $icon, prompt: Text("Ej. 🥑"))
          .a1PlaceholderField()
          .multilineTextAlignment(.trailing)
          .onChange(of: icon) { _, v in if v.count > 1 { icon = String(v.suffix(1)) } }
        if !icon.isEmpty {
          Button { icon = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
            .buttonStyle(.borderless)
            .accessibilityLabel("Quitar ícono")
        }
      }
    }
    .padding(.vertical, 2)
  }
}

/// "Compartir “Proyecto”" (web: ShareDialog): members, invite by username, and the invite link.
struct ShareSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let projectId: ProjectID

  @State private var query = ""
  @State private var results: [UserSearchResult] = []
  @State private var inviteToken: String?
  @State private var loadedInvite = false

  var body: some View {
    NavigationStack {
      if let project = store.projects[projectId] {
        let isOwner = store.isOwner(projectId)
        let canInvite = store.canInvite(projectId)
        Form {
          if canInvite {
            Section {
              TextField("Buscar por usuario", text: $query, prompt: Text("Buscar por usuario"))
                .a1PlaceholderField()
                .noAutocapitalization()
                .autocorrectionDisabled()
              ForEach(results) { person in
                Button {
                  Task {
                    if await store.addMember(person.id, to: projectId) {
                      query = ""
                      await search()
                    }
                  }
                } label: {
                  HStack(spacing: 12) {
                    Avatar(profile: person.profile, size: 30)
                    VStack(alignment: .leading) {
                      Text(person.profile.name)
                      Text("@\(person.username)").font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Image(systemName: "plus.circle.fill").foregroundStyle(Color.accentColor)
                  }
                }
                .tint(.primary)
              }
            } header: {
              Text("Invitar personas")
            } footer: {
              Text(query.isEmpty ? "Personas con las que ya compartís proyectos." : "Escribí el usuario exacto para invitar a alguien nuevo.")
            }
          } else {
            Section {
              Text("Solo \(store.profile(project.ownerId)?.name ?? "el dueño") puede invitar personas a este proyecto.")
                .foregroundStyle(.secondary)
            }
          }

          Section("Personas · \(project.members.count)") {
            ForEach(project.members) { m in
              HStack(spacing: 12) {
                Avatar(profile: m, size: 32)
                  .overlay(alignment: .bottomTrailing) {
                    if m.id != store.me?.id && store.onlineUsers.contains(m.id) {
                      Circle().fill(.green).frame(width: 9, height: 9).overlay(Circle().stroke(.background, lineWidth: 2))
                    }
                  }
                VStack(alignment: .leading) {
                  Text(m.id == store.me?.id ? "\(m.name) (vos)" : m.name)
                  Text("@\(m.username)").font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if m.id == project.ownerId { Text("Dueño").font(.caption).foregroundStyle(.secondary) }
              }
              .swipeActions {
                if isOwner && m.id != store.me?.id {
                  Button("Quitar", role: .destructive) { Task { await store.removeMember(m.id, from: projectId) } }
                }
              }
            }
          }

          if canInvite {
            Section {
              if let token = inviteToken {
                let url = store.api.inviteURL(token: token)
                ShareLink(item: url, subject: Text(project.name), message: Text("Sumate a “\(project.name)” en A1")) {
                  Label("Compartir link de invitación", systemImage: "square.and.arrow.up")
                }
                Button { Pasteboard.copy(url) } label: { Label("Copiar link", systemImage: "link") }
                if isOwner {
                  Button { Task { inviteToken = try? await store.api.resetInvite(projectId: projectId) } } label: {
                    Label("Restablecer link", systemImage: "arrow.clockwise")
                  }
                  Button(role: .destructive) {
                    Task {
                      try? await store.api.disableInvite(projectId: projectId)
                      inviteToken = nil
                    }
                  } label: {
                    Label("Desactivar link", systemImage: "xmark.circle")
                  }
                }
              } else if isOwner {
                Button { Task { inviteToken = try? await store.api.resetInvite(projectId: projectId) } } label: {
                  Label("Crear link de invitación", systemImage: "link")
                }
              } else if loadedInvite {
                Text("Todavía no hay un link de invitación. Pedile a \(store.profile(project.ownerId)?.name ?? "el dueño") que cree uno.")
                  .foregroundStyle(.secondary)
              }
            } header: {
              Text("Link de invitación")
            } footer: {
              Text("Cualquiera con el link puede sumarse y ver y editar el proyecto.")
            }
          }
        }
        .a1SheetFrame(minWidth: 460, minHeight: 420)
        .navigationTitle("Compartir “\(project.name)”")
        .inlineNavigationTitle()
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo", role: .confirm) { dismiss() } } }
        .task(id: query) {
          guard canInvite else { return }
          try? await Task.sleep(for: .milliseconds(200))
          await search()
        }
        .task {
          guard canInvite else { return }
          inviteToken = try? await store.api.inviteToken(projectId: projectId)
          loadedInvite = true
        }
      } else {
        ContentUnavailableView("Este proyecto ya no está disponible", systemImage: "list.bullet")
      }
    }
  }

  private func search() async {
    let q = query.trimmingCharacters(in: .whitespaces)
    let found = (try? await store.api.searchUsers(q, excludeProject: projectId)) ?? []
    let members = Set(store.projects[projectId]?.members.map(\.id) ?? [])
    results = found.filter { !members.contains($0.id) }
  }
}

/// "Ajustes del proyecto" (web: ProjectSettingsDialog). "Para todos": name, icon, color, cover, who can invite.
/// "Solo para vos": completed tasks, mute, archive.
struct ProjectSettingsSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let projectId: ProjectID

  @State private var name = ""
  @State private var descriptionText = ""
  @State private var icon = ""
  @State private var color: ProjectColor?
  @State private var cover: ProjectCover?
  @State private var policy: InvitePolicy = .members
  @State private var tags: [String] = []
  @State private var loaded = false

  var body: some View {
    NavigationStack {
      if let project = store.projects[projectId] {
        let isOwner = store.isOwner(projectId)
        Form {
          Section {
            TextField("Nombre", text: $name, prompt: Text("Nombre del proyecto"))
              .a1PlaceholderField()
            TextField("Descripción", text: $descriptionText, prompt: Text("Descripción (opcional)"), axis: .vertical)
              .lineLimit(2...5)
              .a1PlaceholderField()
              .onChange(of: descriptionText) { _, v in
                if v.count > 500 { descriptionText = String(v.prefix(500)) }
              }
            TagsRow(draft: $tags, projectId: projectId)
            VStack(alignment: .leading, spacing: 10) {
              Text("Ícono")
              ProjectEmojiPicker(icon: $icon)
            }
            VStack(alignment: .leading, spacing: 10) {
              Text("Color")
              HStack(spacing: 0) {
                Swatch(color: nil, selected: color == nil) { color = nil }.frame(maxWidth: .infinity)
                ForEach(ProjectColor.allCases, id: \.self) { c in
                  Swatch(color: c, selected: color == c) { color = c }.frame(maxWidth: .infinity)
                }
              }
              .buttonStyle(.borderless)
            }
            VStack(alignment: .leading, spacing: 10) {
              Text("Portada")
              CoverPicker(cover: $cover)
            }
            Picker("Quién puede invitar", selection: $policy) {
              Text("Cualquier miembro").tag(InvitePolicy.members)
              Text("Solo el dueño").tag(InvitePolicy.owner)
            }
            .disabled(!isOwner)
          } header: {
            Text("Para todos")
          } footer: {
            if !isOwner { Text("Solo \(store.profile(project.ownerId)?.name ?? "el dueño") puede cambiar quién invita.") }
          }

          Section {
            CompletedModePicker(projectId: projectId, inForm: true)
            ProjectNotesStylePicker(projectId: projectId, inForm: true)
            if project.members.count > 1 {
              Toggle("Silenciar alertas en vivo", isOn: Binding(
                get: { store.prefs[projectId]?.muted ?? false },
                set: { store.setPrefs(projectId, ProjectPrefsPatch(muted: $0)) }
              ))
            }
            Toggle("Archivar proyecto", isOn: Binding(
              get: { store.prefs[projectId]?.archived ?? false },
              set: { store.setPrefs(projectId, ProjectPrefsPatch(archived: $0)) }
            ))
          } header: {
            Text("Solo para vos")
          }
        }
        .a1SheetFrame(minWidth: 440, minHeight: 420)
        .navigationTitle("Ajustes del proyecto")
        .inlineNavigationTitle()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Cancelar", role: .cancel) { dismiss() } }
          ToolbarItem(placement: .confirmationAction) {
            Button("Guardar", role: .confirm) { save(project) }
              .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
          }
        }
        .onAppear {
          guard !loaded else { return }
          name = project.name
          descriptionText = project.description ?? ""
          icon = project.icon ?? ""
          color = project.color
          cover = project.cover
          policy = project.invitePolicy
          tags = project.tags
          loaded = true
        }
      }
    }
  }

  private func save(_ project: TaskProject) {
    let trimmedName = name.trimmingCharacters(in: .whitespaces)
    let trimmedDesc = descriptionText.trimmingCharacters(in: .whitespacesAndNewlines)
    let newDescription: String? = trimmedDesc.isEmpty ? nil : trimmedDesc
    let newIcon: String? = icon.isEmpty ? nil : icon
    let update = ProjectUpdate(
      name: trimmedName != project.name ? trimmedName : nil,
      description: newDescription != project.description ? .some(newDescription) : nil,
      icon: newIcon != project.icon ? .some(newIcon) : nil,
      color: color != project.color ? .some(color) : nil,
      cover: cover != project.cover ? .some(cover) : nil,
      invitePolicy: store.isOwner(project.id) && policy != project.invitePolicy ? policy : nil
    )
    // Tags go one at a time (like the web), so a teammate's edits to other tags aren't overwritten.
    let before = Set(project.tags.map(Tags.key)), after = Set(tags.map(Tags.key))
    for tag in project.tags where !after.contains(Tags.key(tag)) { store.setTag(.project(project.id), tag, add: false) }
    for tag in tags where !before.contains(Tags.key(tag)) { store.setTag(.project(project.id), tag, add: true) }
    dismiss()
    Task { await store.updateProject(project.id, update) }
  }
}

struct Swatch: View {
  let color: ProjectColor?
  let selected: Bool
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      ZStack {
        Circle().fill(color?.color ?? Color.accentColor).frame(width: 24, height: 24)
        if color == nil { Image(systemName: "circle.slash").font(.caption2).foregroundStyle(.white) }
        if selected { Circle().stroke(Color.primary, lineWidth: 2).frame(width: 31, height: 31) }
      }
      .frame(width: 32, height: 32)
    }
    .accessibilityLabel(color?.rawValue ?? "Sin color")
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

/// Owner leaving a shared project: pick who takes it over (web: TransferOwnerDialog).
struct TransferLeaveSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.dismiss) private var dismiss
  let projectId: ProjectID
  @State private var heir: UserID?

  var body: some View {
    NavigationStack {
      if let project = store.projects[projectId] {
        let others = project.members.filter { $0.id != store.me?.id }
        Form {
          Section {
            Picker("Nuevo dueño", selection: $heir) {
              ForEach(others) { m in
                HStack { Avatar(profile: m, size: 26); Text(m.name) }.tag(UserID?.some(m.id))
              }
            }
            .pickerStyle(.inline)
            .labelsHidden()
          } header: {
            Text("¿Quién queda a cargo de “\(project.name)”?")
          } footer: {
            Text("El proyecto pasa a esa persona y vos salís. Vas a perder el acceso hasta que alguien te la vuelva a compartir.")
          }
          Section {
            Button("Transferir y salir", role: .destructive) {
              guard let heir else { return }
              dismiss()
              nav.close(projectId)
              Task { await store.leaveProject(projectId, transferTo: heir) }
            }
            .disabled(heir == nil)
          }
        }
        .a1SheetFrame(minWidth: 420, minHeight: 300)
        .navigationTitle("Salir del proyecto")
        .inlineNavigationTitle()
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancelar", role: .cancel) { dismiss() } } }
        .onAppear { heir = heir ?? others.first?.id }
      }
    }
  }
}
