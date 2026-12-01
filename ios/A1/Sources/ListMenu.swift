import A1Kit
import SwiftUI

/// The actions for one list, same as the web's ListMenuItems. Used by the list's ⋯ menu,
/// the ⋯ on each "Mis listas" row and the long-press context menu.
struct ListMenuItems: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  let listId: ListID

  var body: some View {
    if let list = store.lists[listId] {
      let prefs = store.prefs[listId]
      let shared = list.members.count > 1
      let isOwner = store.isOwner(listId)
      let doneCount = store.completedTasks(in: listId).filter { $0.id > 0 }.count

      Section {
        Button { nav.sheet = .share(listId) } label: { Label("Compartir…", systemImage: "person.crop.circle.badge.plus") }
        Button { nav.renamingList = listId } label: { Label("Renombrar…", systemImage: "pencil") }
        Menu {
          CoverMenuItems(list: list)
        } label: {
          Label(list.cover == nil ? "Agregar portada" : "Portada", systemImage: "photo")
        }
        Button { nav.sheet = .listSettings(listId) } label: { Label("Ajustes de la lista…", systemImage: "slider.horizontal.3") }
        Button {
          Pasteboard.copy(store.markdown(for: listId))
          nav.show("Copiada como Markdown")
        } label: { Label("Copiar como Markdown", systemImage: "doc.on.clipboard") }
      }

      Section {
        CompletedModePicker(listId: listId)
        if doneCount > 0 {
          Button { store.uncheckAll(in: listId) } label: {
            Label("Desmarcar todas (\(doneCount))", systemImage: "arrow.counterclockwise")
          }
          Button { nav.confirm = .clearCompleted(listId) } label: { Label("Limpiar completadas…", systemImage: "eraser") }
        }
        if shared {
          let muted = prefs?.muted ?? false
          Button {
            store.setPrefs(listId, ListPrefsPatch(muted: !muted))
            nav.show(muted ? "Se activaron las alertas de “\(list.name)”" : "Se silenciaron las alertas de “\(list.name)”")
          } label: {
            Label(muted ? "Activar alertas en vivo" : "Silenciar alertas en vivo", systemImage: muted ? "bell" : "bell.slash")
          }
        }
        let archived = prefs?.archived ?? false
        Button {
          store.setPrefs(listId, ListPrefsPatch(archived: !archived))
          nav.show(archived ? "Se desarchivó “\(list.name)”" : "Se archivó “\(list.name)”")
        } label: {
          Label(archived ? "Desarchivar lista" : "Archivar lista", systemImage: archived ? "archivebox.fill" : "archivebox")
        }
      }

      Section {
        if isOwner {
          if shared {
            Button { nav.sheet = .transferLeave(listId) } label: {
              Label("Salir de la lista…", systemImage: "rectangle.portrait.and.arrow.right")
            }
          }
          Button(role: .destructive) { nav.confirm = .deleteList(listId) } label: {
            Label("Eliminar lista…", systemImage: "trash")
          }
        } else {
          Button(role: .destructive) { nav.confirm = .leaveList(listId) } label: {
            Label("Salir de la lista…", systemImage: "rectangle.portrait.and.arrow.right")
          }
        }
      }
    }
  }
}

/// "Tareas completadas ▸": a per-list override of the account default. Only this user sees it.
struct CompletedModePicker: View {
  @Environment(AppStore.self) private var store
  let listId: ListID
  var inForm = false

  var body: some View {
    let defaultMode = store.me?.defaultCompleted ?? .section
    Picker(selection: Binding<CompletedMode?>(
      get: { store.prefs[listId]?.completed ?? nil },
      set: { store.setPrefs(listId, ListPrefsPatch(completed: .some($0))) }
    )) {
      Text(inForm ? "Por defecto" : "Usar predeterminado (\(defaultMode.shortLabel))")
        .tag(CompletedMode?.none)
      ForEach(CompletedMode.allCases, id: \.self) { mode in
        Text(inForm ? mode.shortLabel : mode.label).tag(CompletedMode?.some(mode))
      }
    } label: {
      if inForm {
        Text("Tareas completadas")
      } else {
        Label("Tareas completadas", systemImage: "checklist")
        Text(store.prefs[listId]?.completed?.shortLabel ?? "Por defecto")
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
