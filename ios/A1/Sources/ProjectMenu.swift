import A1Kit
import SwiftUI

/// The actions for one project, same as the web's ProjectMenuItems. Used by the project's ⋯ menu,
/// the ⋯ on each "Mis proyectos" row and the long-press context menu.
struct ProjectMenuItems: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let projectId: ProjectID
  /// Inside the project's own screen: share, settings and "Abrir con agente" are toolbar buttons, the title is edited in
  /// place and "+" makes notes too, so the menu leaves them out.
  var inProject = false

  var body: some View {
    if let project = store.projects[projectId] {
      let prefs = store.prefs[projectId]
      let shared = project.members.count > 1
      let isOwner = store.isOwner(projectId)
      let doneCount = store.completedTasks(in: projectId).filter { $0.id > 0 }.count

      Section {
        if !inProject {
          Button { nav.sheet = .share(projectId) } label: { Label("Compartir…", systemImage: "person.crop.circle.badge.plus") }
        }
        if !inProject {
          Button {
            Task { if let note = await store.createNote(in: projectId) { nav.openNote(note.id) } }
          } label: { Label("Nueva nota", systemImage: "square.and.pencil") }
          Button { nav.renamingProject = projectId } label: { Label("Renombrar…", systemImage: "pencil") }
        }
        Button { nav.sheet = .newImage(projectId) } label: { Label("Agregar imagen…", systemImage: "photo.badge.plus") }
        Menu {
          CoverMenuItems(project: project)
        } label: {
          Label(project.cover == nil ? "Agregar portada" : "Portada", systemImage: "photo.artframe")
        }
        if !inProject {
          Button { nav.sheet = .projectSettings(projectId) } label: { Label("Ajustes…", systemImage: "slider.horizontal.3") }
        }
        if !inProject {
          Button { nav.sheet = .agent(.project(projectId)) } label: {
            Label("Abrir con agente…", systemImage: "sparkles")
          }
        }
        Button { nav.sheet = .session(.project(projectId)) } label: { Label("Empezar sesión…", systemImage: "timer") }
        Button {
          Pasteboard.copy(store.markdown(for: projectId))
          nav.show("Proyecto copiado como Markdown")
        } label: { Label("Copiar", systemImage: "doc.on.clipboard") }
      }

      Section {
        CompletedModePicker(projectId: projectId)
        ProjectNotesStylePicker(projectId: projectId)
        if doneCount > 0 {
          Button { store.uncheckAll(in: projectId) } label: {
            Label("Desmarcar (\(doneCount))", systemImage: "arrow.counterclockwise")
          }
          Button { nav.confirm = .clearCompleted(projectId) } label: { Label("Limpiar…", systemImage: "eraser") }
        }
        if shared {
          let muted = prefs?.muted ?? false
          Button {
            store.setPrefs(projectId, ProjectPrefsPatch(muted: !muted))
            nav.show(muted ? "Se activaron las alertas de “\(project.name)”" : "Se silenciaron las alertas de “\(project.name)”")
          } label: {
            Label(muted ? "Activar alertas" : "Silenciar", systemImage: muted ? "bell" : "bell.slash")
          }
        }
      }

      // Archive sits with the ways out of a project: leave and delete.
      Section {
        let archived = prefs?.archived ?? false
        Button {
          store.setPrefs(projectId, ProjectPrefsPatch(archived: !archived))
          nav.show(archived ? "Se desarchivó “\(project.name)”" : "Se archivó “\(project.name)”")
        } label: {
          Label(archived ? "Desarchivar" : "Archivar", systemImage: archived ? "archivebox.fill" : "archivebox")
        }
        if isOwner {
          if shared {
            Button { nav.sheet = .transferLeave(projectId) } label: {
              Label("Salir…", systemImage: "rectangle.portrait.and.arrow.right")
            }
          }
          Button(role: .destructive) { nav.confirm = .deleteProject(projectId) } label: {
            Label("Eliminar…", systemImage: "trash")
          }
        } else {
          Button(role: .destructive) { nav.confirm = .leaveProject(projectId) } label: {
            Label("Salir…", systemImage: "rectangle.portrait.and.arrow.right")
          }
        }
      }
    }
  }
}

/// "Completadas ▸" (menu) / "Tareas completadas" (settings): a per-project override of the account
/// default. Only this user sees it. In the menu it's one short line; the choice is checked inside.
struct CompletedModePicker: View {
  @Environment(AppStore.self) private var store
  let projectId: ProjectID
  var inForm = false

  var body: some View {
    let defaultMode = store.me?.defaultCompleted ?? .section
    Picker(selection: Binding<CompletedMode?>(
      get: { store.prefs[projectId]?.completed ?? nil },
      set: { store.setPrefs(projectId, ProjectPrefsPatch(completed: .some($0))) }
    )) {
      Text(inForm ? "Por defecto" : "Por defecto (\(defaultMode.shortLabel))")
        .tag(CompletedMode?.none)
      ForEach(CompletedMode.allCases, id: \.self) { mode in
        Text(mode.shortLabel).tag(CompletedMode?.some(mode))
      }
    } label: {
      if inForm {
        Text("Tareas completadas")
      } else {
        Label("Completadas", systemImage: "checklist")
      }
    }
    .pickerStyle(.menu)
  }
}

extension CompletedMode {
  var label: String {
    switch self {
    case .section: "Mostrar en sección Completadas"
    case .inline: "Dejar tachadas en su lugar por 24 horas"
    case .hide: "Ocultar tareas completadas"
    }
  }

  var shortLabel: String {
    switch self {
    case .section: "En sección"
    case .inline: "Tachadas"
    case .hide: "Ocultas"
    }
  }
}
