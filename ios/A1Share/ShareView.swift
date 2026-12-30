import A1Kit
import SwiftUI

/// "Guardar link" or "Guardar imagen": what's being saved, an optional title or note, and where (Privado or
/// one of your projects), like the app's "Nuevo link" and "Nueva imagen".
struct ShareView: View {
  @Bindable var model: ShareModel
  @FocusState private var titleFocused: Bool

  var body: some View {
    NavigationStack {
      content
        .navigationTitle(model.image == nil ? "Guardar link" : "Guardar imagen")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button(role: .cancel) { model.cancel() } label: { Image(systemName: "xmark") }
              .disabled(model.phase == .saving)
              .accessibilityLabel("Cancelar")
          }
          if model.context != nil, model.url != nil || model.image != nil {
            ToolbarItem(placement: .confirmationAction) {
              Button(role: .confirm) { Task { await model.save() } } label: {
                if model.phase == .saving { ProgressView() } else { Image(systemName: "checkmark") }
              }
              .disabled(!model.canSave)
              .accessibilityLabel("Guardar")
            }
          }
        }
    }
    .interactiveDismissDisabled(model.phase == .saving)
  }

  @ViewBuilder private var content: some View {
    if model.context == nil {
      ContentUnavailableView {
        Label("Iniciá sesión en A1", systemImage: "person.crop.circle.badge.exclamationmark")
      } description: {
        Text("Abrí A1 e iniciá sesión. Después vas a poder guardar links e imágenes desde acá.")
      }
    } else if model.phase == .loading {
      ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
    } else if model.url == nil && model.image == nil {
      ContentUnavailableView {
        Label("No hay nada para guardar", systemImage: "link.badge.plus")
      } description: {
        Text("A1 guarda imágenes y links web (http o https). Probá compartiendo la página o la imagen.")
      }
    } else if case let .saved(queued) = model.phase {
      ContentUnavailableView {
        Label("Guardado", systemImage: "checkmark.circle.fill")
          .foregroundStyle(Color.accentColor)
      } description: {
        Text(queued ? "Sin conexión: se sube cuando abras A1." : "Está en \(placeName).")
      }
    } else {
      form
    }
  }

  private var form: some View {
    Form {
      if model.image == nil { linkSection } else { imageSection }

      Section("Guardar en") {
        Picker("Guardar en", selection: $model.projectId) {
          Label("Privado", systemImage: "lock").tag(ProjectID?.none)
          ForEach(model.projects) { project in
            Text([project.icon, project.name].compactMap { $0 }.joined(separator: " "))
              .tag(Optional(project.id))
          }
        }
        .pickerStyle(.inline)
        .labelsHidden()
      }

      if case let .failed(message) = model.phase {
        Section {
          Text(message).foregroundStyle(.red)
          if model.image != nil {
            Button("Reintentar", systemImage: "arrow.clockwise") { Task { await model.save() } }
          }
        }
      }
    }
    // While it saves, the place on screen is the one it goes to.
    .disabled(model.phase == .saving)
  }

  private var linkSection: some View {
    Section {
      HStack(spacing: 12) {
        Image(systemName: "link")
          .font(.system(size: 15, weight: .semibold))
          .foregroundStyle(.secondary)
          .frame(width: 32, height: 32)
          .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        VStack(alignment: .leading, spacing: 2) {
          Text(model.url?.host() ?? "").font(.body.weight(.medium)).lineLimit(1)
          Text(model.url?.absoluteString ?? "").font(.caption).foregroundStyle(.secondary).lineLimit(1)
        }
      }
      TextField("Título (opcional)", text: $model.title, axis: .vertical)
        .lineLimit(1...3)
        .focused($titleFocused)
        .submitLabel(.done)
    }
  }

  private var imageSection: some View {
    Section {
      if let thumbnail = model.thumbnail {
        Image(decorative: thumbnail, scale: 1)
          .resizable()
          .scaledToFit()
          .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
          .frame(maxWidth: .infinity, maxHeight: 220)
          .accessibilityElement()
          .accessibilityLabel("Imagen para guardar")
          .accessibilityIdentifier("share.image")
      }
      TextField("Nota (opcional)", text: $model.title, axis: .vertical)
        .lineLimit(1...4)
        .focused($titleFocused)
    } footer: {
      if let host = model.url?.host() { Text("De \(host)") }
    }
  }

  private var placeName: String {
    model.projectId.flatMap { id in model.projects.first { $0.id == id }?.name } ?? "Privado"
  }
}
