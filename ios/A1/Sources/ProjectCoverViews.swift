import A1Kit
import SwiftUI

/// Notion-style project header: a gradient cover, the project's emoji overlapping it, and the project name.
extension ProjectCover {
  var label: String {
    switch self {
    case .sunset: "Atardecer"
    case .ocean: "Océano"
    case .forest: "Bosque"
    case .lavender: "Lavanda"
    case .peach: "Durazno"
    case .mint: "Menta"
    case .dusk: "Crepúsculo"
    case .sand: "Arena"
    }
  }

  private var colors: [Color] {
    switch self {
    case .sunset: [Color(red: 1.00, green: 0.62, blue: 0.27), Color(red: 0.96, green: 0.33, blue: 0.47)]
    case .ocean: [Color(red: 0.20, green: 0.78, blue: 0.85), Color(red: 0.18, green: 0.39, blue: 0.92)]
    case .forest: [Color(red: 0.40, green: 0.76, blue: 0.42), Color(red: 0.08, green: 0.45, blue: 0.40)]
    case .lavender: [Color(red: 0.78, green: 0.66, blue: 0.98), Color(red: 0.55, green: 0.42, blue: 0.93)]
    case .peach: [Color(red: 1.00, green: 0.82, blue: 0.68), Color(red: 0.98, green: 0.55, blue: 0.50)]
    case .mint: [Color(red: 0.62, green: 0.94, blue: 0.80), Color(red: 0.25, green: 0.75, blue: 0.78)]
    case .dusk: [Color(red: 0.24, green: 0.23, blue: 0.56), Color(red: 0.62, green: 0.30, blue: 0.70)]
    case .sand: [Color(red: 0.96, green: 0.89, blue: 0.74), Color(red: 0.83, green: 0.67, blue: 0.48)]
    }
  }

  var gradient: LinearGradient {
    LinearGradient(colors: colors, startPoint: .topLeading, endPoint: .bottomTrailing)
  }
}

/// The cover itself, with a soft highlight so flat gradients don't look like a plain block.
struct CoverFill: View {
  let cover: ProjectCover
  var body: some View {
    cover.gradient
      .overlay(
        RadialGradient(colors: [.white.opacity(0.28), .clear], center: .topTrailing, startRadius: 0, endRadius: 260)
      )
  }
}

/// "Portada ▸" submenu: pick a cover, or remove it. Used by the project's ⋯ menu and the header itself.
struct CoverMenuItems: View {
  @Environment(AppStore.self) private var store
  let project: TaskProject

  var body: some View {
    ForEach(ProjectCover.allCases, id: \.self) { c in
      Button {
        Task { await store.updateProject(project.id, ProjectUpdate(cover: .some(c))) }
      } label: {
        if project.cover == c {
          Label(c.label, systemImage: "checkmark")
        } else {
          Text(c.label)
        }
      }
    }
    if project.cover != nil {
      Divider()
      Button(role: .destructive) {
        Task { await store.updateProject(project.id, ProjectUpdate(cover: .some(nil))) }
      } label: {
        Label("Quitar portada", systemImage: "xmark")
      }
    }
  }
}

/// Grid of covers for "Ajustes del proyecto".
struct CoverPicker: View {
  @Binding var cover: ProjectCover?

  var body: some View {
    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
      tile(nil)
      ForEach(ProjectCover.allCases, id: \.self) { tile($0) }
    }
    .buttonStyle(.borderless)
  }

  private func tile(_ c: ProjectCover?) -> some View {
    let selected = cover == c
    return Button { cover = c } label: {
      ZStack {
        if let c {
          CoverFill(cover: c)
        } else {
          Color.a1TertiaryFill
          Image(systemName: "circle.slash").foregroundStyle(.secondary)
        }
      }
      .frame(height: 44)
      .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .stroke(selected ? Color.primary : .clear, lineWidth: 2)
          .padding(-3)
      )
      .padding(3)
    }
    .accessibilityLabel(c?.label ?? "Sin portada")
    .accessibilityAddTraits(selected ? .isSelected : [])
  }
}

#if os(iOS)
/// Top of a project with a cover: full-bleed cover (tap to change it), the emoji overlapping its bottom
/// edge, and the project name as a big title — like a Notion page.
struct ProjectCoverHeader: View {
  let project: TaskProject
  var coverHeight: CGFloat = 150

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let cover = project.cover {
        Menu {
          CoverMenuItems(project: project)
        } label: {
          CoverFill(cover: cover)
            .frame(maxWidth: .infinity)
            .frame(height: coverHeight)
            .contentShape(Rectangle())
        }
        .accessibilityLabel("Portada: \(cover.label). Cambiar portada")
      }

      VStack(alignment: .leading, spacing: 6) {
        if let icon = project.icon {
          Text(icon)
            .font(.system(size: 54))
            .frame(width: 76, height: 76)
            .background(Color.a1SurfaceBackground, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .padding(.top, project.cover != nil ? -38 : 8)
            .accessibilityHidden(true)
        }
        Text(project.name)
          .font(.largeTitle.weight(.bold))
          .fixedSize(horizontal: false, vertical: true)
          .padding(.top, project.icon == nil ? 16 : 0)
          .accessibilityAddTraits(.isHeader)
      }
      .padding(.horizontal, 20)
    }
  }
}
#endif
