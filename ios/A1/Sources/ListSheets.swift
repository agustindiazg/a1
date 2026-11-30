import A1Kit
import SwiftUI

/// "Compartir “Lista”" (web: ShareDialog): members, invite by username, and the invite link.
struct ShareSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let listId: ListID

  @State private var query = ""
  @State private var results: [UserSearchResult] = []
  @State private var inviteToken: String?
  @State private var loadedInvite = false

  var body: some View {
    NavigationStack {
      if let list = store.lists[listId] {
        let isOwner = store.isOwner(listId)
        let canInvite = store.canInvite(listId)
        Form {
          if canInvite {
            Section {
              TextField("Buscar por usuario", text: $query)
                .noAutocapitalization()
                .autocorrectionDisabled()
              ForEach(results) { person in
                Button {
                  Task {
                    if await store.addMember(person.id, to: listId) {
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
              Text(query.isEmpty ? "Personas con las que ya compartís listas." : "Escribí el usuario exacto para invitar a alguien nuevo.")
            }
          } else {
            Section {
              Text("Solo \(store.profile(list.ownerId)?.name ?? "el dueño") puede invitar personas a esta lista.")
                .foregroundStyle(.secondary)
            }
          }

          Section("Personas · \(list.members.count)") {
            ForEach(list.members) { m in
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
                if m.id == list.ownerId { Text("Dueño").font(.caption).foregroundStyle(.secondary) }
              }
              .swipeActions {
                if isOwner && m.id != store.me?.id {
                  Button("Quitar", role: .destructive) { Task { await store.removeMember(m.id, from: listId) } }
                }
              }
            }
          }

          if canInvite {
            Section {
              if let token = inviteToken {
                let url = store.api.inviteURL(token: token)
                ShareLink(item: url, subject: Text(list.name), message: Text("Sumate a “\(list.name)” en A1")) {
                  Label("Compartir link de invitación", systemImage: "square.and.arrow.up")
                }
                Button { Pasteboard.copy(url) } label: { Label("Copiar link", systemImage: "link") }
                if isOwner {
                  Button { Task { inviteToken = try? await store.api.resetInvite(listId: listId) } } label: {
                    Label("Restablecer link", systemImage: "arrow.clockwise")
                  }
                  Button(role: .destructive) {
                    Task {
                      try? await store.api.disableInvite(listId: listId)
                      inviteToken = nil
                    }
                  } label: {
                    Label("Desactivar link", systemImage: "xmark.circle")
                  }
                }
              } else if isOwner {
                Button { Task { inviteToken = try? await store.api.resetInvite(listId: listId) } } label: {
                  Label("Crear link de invitación", systemImage: "link")
                }
              } else if loadedInvite {
                Text("Todavía no hay un link de invitación. Pedile a \(store.profile(list.ownerId)?.name ?? "el dueño") que cree uno.")
                  .foregroundStyle(.secondary)
              }
            } header: {
              Text("Link de invitación")
            } footer: {
              Text("Cualquiera con el link puede sumarse y ver y editar la lista.")
            }
          }
        }
        .a1SheetFrame(minWidth: 460, minHeight: 420)
        .navigationTitle("Compartir “\(list.name)”")
        .inlineNavigationTitle()
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Listo", role: .confirm) { dismiss() } } }
        .task(id: query) {
          guard canInvite else { return }
          try? await Task.sleep(for: .milliseconds(200))
          await search()
        }
        .task {
          guard canInvite else { return }
          inviteToken = try? await store.api.inviteToken(listId: listId)
          loadedInvite = true
        }
      } else {
        ContentUnavailableView("Esta lista ya no está disponible", systemImage: "list.bullet")
      }
    }
  }

  private func search() async {
    let q = query.trimmingCharacters(in: .whitespaces)
    let found = (try? await store.api.searchUsers(q, excludeList: listId)) ?? []
    let members = Set(store.lists[listId]?.members.map(\.id) ?? [])
    results = found.filter { !members.contains($0.id) }
  }
}

/// "Ajustes de la lista" (web: ListSettingsDialog). "Para todos": name, icon, color, who can invite.
/// "Solo para vos": completed tasks, mute, archive.
struct ListSettingsSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let listId: ListID

  @State private var name = ""
  @State private var icon = ""
  @State private var color: ListColor?
  @State private var policy: InvitePolicy = .members
  @State private var loaded = false

  var body: some View {
    NavigationStack {
      if let list = store.lists[listId] {
        let isOwner = store.isOwner(listId)
        Form {
          Section {
            TextField("Nombre", text: $name)
            HStack {
              Text("Ícono")
              Spacer()
              TextField("Emoji", text: $icon)
                .multilineTextAlignment(.trailing)
                .onChange(of: icon) { _, v in if v.count > 1 { icon = String(v.suffix(1)) } }
              if !icon.isEmpty {
                Button { icon = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary) }
                  .buttonStyle(.borderless)
                  .accessibilityLabel("Quitar ícono")
              }
            }
            VStack(alignment: .leading, spacing: 10) {
              Text("Color")
              HStack(spacing: 0) {
                Swatch(color: nil, selected: color == nil) { color = nil }.frame(maxWidth: .infinity)
                ForEach(ListColor.allCases, id: \.self) { c in
                  Swatch(color: c, selected: color == c) { color = c }.frame(maxWidth: .infinity)
                }
              }
              .buttonStyle(.borderless)
            }
            Picker("Quién puede invitar", selection: $policy) {
              Text("Cualquier miembro").tag(InvitePolicy.members)
              Text("Solo el dueño").tag(InvitePolicy.owner)
            }
            .disabled(!isOwner)
          } header: {
            Text("Para todos")
          } footer: {
            if !isOwner { Text("Solo \(store.profile(list.ownerId)?.name ?? "el dueño") puede cambiar quién invita.") }
          }

          Section {
            CompletedModePicker(listId: listId, inForm: true)
            if list.members.count > 1 {
              Toggle("Silenciar alertas en vivo", isOn: Binding(
                get: { store.prefs[listId]?.muted ?? false },
                set: { store.setPrefs(listId, ListPrefsPatch(muted: $0)) }
              ))
            }
            Toggle("Archivar lista", isOn: Binding(
              get: { store.prefs[listId]?.archived ?? false },
              set: { store.setPrefs(listId, ListPrefsPatch(archived: $0)) }
            ))
          } header: {
            Text("Solo para vos")
          }
        }
        .a1SheetFrame(minWidth: 440, minHeight: 420)
        .navigationTitle("Ajustes de la lista")
        .inlineNavigationTitle()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("Cancelar", role: .cancel) { dismiss() } }
          ToolbarItem(placement: .confirmationAction) {
            Button("Guardar", role: .confirm) { save(list) }
              .disabled(name.trimmingCharacters(in: .whitespaces).isEmpty)
          }
        }
        .onAppear {
          guard !loaded else { return }
          name = list.name
          icon = list.icon ?? ""
          color = list.color
          policy = list.invitePolicy
          loaded = true
        }
      }
    }
  }

  private func save(_ list: TaskList) {
    let trimmedName = name.trimmingCharacters(in: .whitespaces)
    let newIcon: String? = icon.isEmpty ? nil : icon
    let update = ListUpdate(
      name: trimmedName != list.name ? trimmedName : nil,
      icon: newIcon != list.icon ? .some(newIcon) : nil,
      color: color != list.color ? .some(color) : nil,
      invitePolicy: store.isOwner(list.id) && policy != list.invitePolicy ? policy : nil
    )
    dismiss()
    Task { await store.updateList(list.id, update) }
  }
}

struct Swatch: View {
  let color: ListColor?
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

/// Owner leaving a shared list: pick who takes it over (web: TransferOwnerDialog).
struct TransferLeaveSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.dismiss) private var dismiss
  let listId: ListID
  @State private var heir: UserID?

  var body: some View {
    NavigationStack {
      if let list = store.lists[listId] {
        let others = list.members.filter { $0.id != store.me?.id }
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
            Text("¿Quién queda a cargo de “\(list.name)”?")
          } footer: {
            Text("La lista pasa a esa persona y vos salís. Vas a perder el acceso hasta que alguien te la vuelva a compartir.")
          }
          Section {
            Button("Transferir y salir", role: .destructive) {
              guard let heir else { return }
              dismiss()
              nav.close(listId)
              Task { await store.leaveList(listId, transferTo: heir) }
            }
            .disabled(heir == nil)
          }
        }
        .a1SheetFrame(minWidth: 420, minHeight: 300)
        .navigationTitle("Salir de la lista")
        .inlineNavigationTitle()
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancelar", role: .cancel) { dismiss() } } }
        .onAppear { heir = heir ?? others.first?.id }
      }
    }
  }
}
