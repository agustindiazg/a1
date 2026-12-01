import A1Kit
import SwiftUI

/// Full-screen welcome shown once, right after "Probar como invitado" creates a brand-new account,
/// in place of the app (web: GuestOnboarding.tsx). Two steps: what's worth knowing, then claiming
/// the account (skippable). Only the middle scrolls; the heading and the next step stay put.
struct GuestOnboardingView: View {
  @State private var step: Step = .features

  private enum Step { case features, claim }

  var body: some View {
    ZStack {
      switch step {
      case .features:
        OnboardingFeaturesStep { withAnimation(.smooth) { step = .claim } }
          .transition(.asymmetric(insertion: .identity, removal: .move(edge: .leading).combined(with: .opacity)))
      case .claim:
        OnboardingClaimStep()
          .transition(.move(edge: .trailing).combined(with: .opacity))
      }
    }
    .background(Color.a1GroupedBackground.ignoresSafeArea())
  }
}

// MARK: - Step 1

private struct OnboardingFeaturesStep: View {
  @Environment(AppStore.self) private var store
  let onContinue: () -> Void

  var body: some View {
    OnboardingShell(
      title: "Tu cuenta está lista.",
      subtitle: Text("Entraste como \(usernameText(store.me?.username)). Esto es lo que conviene saber antes de empezar.")
    ) {
      ScrollView {
        OnboardingColumn {
          VStack(alignment: .leading, spacing: 0) {
            Divider()
            ForEach(Array(sections.enumerated()), id: \.offset) { index, section in
              if index > 0 { Divider() }
              OnboardingSection(number: index + 1, title: section.title, detail: section.detail) { section.example }
            }
            Divider()
          }
          .padding(.vertical, 12)
        }
      }
      .scrollBounceBehavior(.basedOnSize)
    } footer: {
      StepCount(n: 1)
      Spacer()
      Button(action: onContinue) {
        Label("Continuar", systemImage: "arrow.right").labelStyle(TrailingIconLabelStyle())
      }
      .buttonStyle(.glassProminent)
      .controlSize(.large)
      .keyboardShortcut(.defaultAction)
      .accessibilityIdentifier("onboarding.continue")
    }
  }

  private struct Item {
    let title: String
    let detail: String
    let example: AnyView
  }

  private var sections: [Item] {
    var items = [
      Item(
        title: "En vivo, en todos tus dispositivos",
        detail: "Lo que cambiás aparece al instante en tu iPhone, tu compu y para todos los del proyecto. Si perdés conexión, se pone al día apenas volvés.",
        example: AnyView(
          Text("Te dejamos un proyecto “My tasks” con un par de tareas para probar.")
            .font(.subheadline)
            .foregroundStyle(.primary.opacity(0.8))
        )
      ),
      Item(
        title: "Compartí y asigná",
        detail: "Desde el menú ⋯ de un proyecto, elegí Compartir… para mandar un link de invitación. En un proyecto compartido, asigná una tarea desde su menú con Asignar a.",
        example: AnyView(TaskRowMock())
      ),
      Item(
        title: "Planificá tus días",
        detail: "Ponele fecha a una tarea y aparece en Hoy y Próximos, de todos tus proyectos. Lo que otros te asignan cae en Asignadas a mí.",
        example: AnyView(
          HStack(spacing: 8) {
            ForEach(["Hoy", "Próximos", "Asignadas a mí"], id: \.self) { Pill(text: $0) }
          }
        )
      ),
    ]
    #if os(macOS)
    // On the Mac the keyboard is the fast path.
    items.append(Item(
      title: "Pensado para el teclado",
      detail: "Casi todo está a un atajo de distancia. Los tenés todos en la barra de menús.",
      example: AnyView(
        Grid(alignment: .leading, horizontalSpacing: 16, verticalSpacing: 8) {
          ShortcutRow(keys: ["⌘", "N"], label: "Nueva tarea")
          ShortcutRow(keys: ["⌘", "F"], label: "Buscar")
          ShortcutRow(keys: ["⌘", "1"], label: "Hoy")
        }
      )
    ))
    #else
    // On iPhone and iPad it's Siri and Shortcuts (AppIntents.swift: AddTaskIntent, OpenQuickCaptureIntent).
    items.append(Item(
      title: "Anotá con Siri",
      detail: "Pedile a Siri que agregue una tarea y la guarda en tu proyecto sin abrir la app. Las mismas acciones están en Atajos, Spotlight y el botón de Acción.",
      example: AnyView(
        VStack(alignment: .leading, spacing: 10) {
          QuoteBlock(lines: ["“Oye Siri, agregar tarea en A1”", "“Captura rápida en A1”"])
          Text("Mantené presionado el ícono de A1 para crear una tarea al toque.")
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      )
    ))
    #endif
    items.append(Item(
      title: "Conectá tu agente de IA",
      detail: "Claude, ChatGPT, Codex, Cursor o Claude Code pueden leer y manejar tus proyectos por vos.",
      example: AnyView(
        VStack(alignment: .leading, spacing: 10) {
          QuoteBlock(lines: ["“agregá leche y huevos al proyecto del súper”", "“¿qué vence esta semana?”"])
          Text("Se configura desde Perfil → Asistentes de IA.")
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      )
    ))
    return items
  }
}

// MARK: - Step 2

private struct OnboardingClaimStep: View {
  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @State private var fields = GuestAccountFields.Values()
  @State private var saving = false
  @State private var error: String?

  var body: some View {
    OnboardingShell(
      title: "Reclamá tu usuario.",
      subtitle: Text("Ahora sos \(usernameText(store.me?.username)). Elegí un usuario y una contraseña para entrar desde cualquier dispositivo y que te puedan invitar por nombre. Tus proyectos quedan como están.")
    ) {
      Form {
        GuestAccountFields(values: $fields, onSubmit: save)
      }
      .a1FormStyle()
      .scrollContentBackground(.hidden)
      .scrollBounceBehavior(.basedOnSize)
      .frame(maxWidth: onboardingColumnWidth)
      .frame(maxWidth: .infinity)
    } footer: {
      // The step count and hint drop out when the buttons need the room (iPhone).
      ViewThatFits(in: .horizontal) {
        HStack(spacing: 12) {
          StepCount(n: 2)
          Text("Podés hacerlo después desde Perfil.").font(.caption).foregroundStyle(.secondary)
          Spacer(minLength: 16)
          buttons
        }
        HStack {
          Spacer(minLength: 0)
          buttons
        }
      }
    }
    .disabled(saving)
    .alert("No se pudo guardar", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
      Button("OK", role: .cancel) {}
    } message: {
      Text(error ?? "")
    }
  }

  private var buttons: some View {
    HStack(spacing: 10) {
      Button("Ahora no") { nav.guestOnboarding = false }
        .buttonStyle(.glass)
        .controlSize(.large)
        .accessibilityIdentifier("onboarding.skip")
      Button(action: save) {
        HStack(spacing: 6) {
          if saving { ProgressView().controlSize(.small) }
          Text("Guardar y empezar")
        }
      }
      .buttonStyle(.glassProminent)
      .controlSize(.large)
      .disabled(!fields.isValid)
      .keyboardShortcut(.defaultAction)
      .accessibilityIdentifier("onboarding.save")
    }
    .fixedSize()
  }

  private func save() {
    guard fields.isValid, !saving else { return }
    saving = true
    Task {
      do {
        try await store.upgradeGuest(username: fields.cleanUsername, password: fields.password, email: fields.cleanEmail)
        nav.guestOnboarding = false
        nav.show("Cuenta guardada. De ahora en más, entrá como @\(fields.cleanUsername).")
      } catch let e {
        error = (e as? LocalizedError)?.errorDescription ?? e.localizedDescription
      }
      saving = false
    }
  }
}

// MARK: - Layout

/// Fixed heading, a body that fills (and scrolls) in between, and a fixed footer.
private struct OnboardingShell<Content: View, Footer: View>: View {
  let title: String
  let subtitle: Text
  @ViewBuilder let content: () -> Content
  @ViewBuilder let footer: () -> Footer

  var body: some View {
    VStack(spacing: 0) {
      OnboardingColumn {
        VStack(alignment: .leading, spacing: 10) {
          Text(title)
            .font(.largeTitle.bold())
            .accessibilityAddTraits(.isHeader)
          subtitle
            .font(.body)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, 32)
        .padding(.bottom, 8)
      }
      content()
        .frame(maxHeight: .infinity)
    }
    .safeAreaInset(edge: .bottom, spacing: 0) {
      VStack(spacing: 0) {
        Divider()
        OnboardingColumn {
          HStack(spacing: 12) { footer() }
            .padding(.vertical, 14)
        }
      }
      .background(.bar)
    }
  }
}

/// Readable line length for the welcome's text on wide screens (iPad, Mac).
private let onboardingColumnWidth: CGFloat = 640

/// A centered, readable-width column with the screen's side margins.
private struct OnboardingColumn<Content: View>: View {
  @ViewBuilder let content: () -> Content

  var body: some View {
    content()
      .frame(maxWidth: onboardingColumnWidth, alignment: .leading)
      .padding(.horizontal, 24)
      .frame(maxWidth: .infinity)
  }
}

private struct OnboardingSection<Example: View>: View {
  let number: Int
  let title: String
  let detail: String
  @ViewBuilder let example: () -> Example

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 16) {
      Text(String(format: "%02d", number))
        .font(.caption.monospacedDigit())
        .fontDesign(.monospaced)
        .foregroundStyle(.secondary)
        .frame(width: 22, alignment: .leading)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 6) {
        Text(title)
          .font(.headline)
          .accessibilityAddTraits(.isHeader)
        Text(detail)
          .font(.subheadline)
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
        example()
          .padding(.top, 10)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
    .padding(.vertical, 22)
  }
}

// MARK: - Examples

/// A static stand-in for a task row, so the example looks like the app rather than a bullet.
private struct TaskRowMock: View {
  var body: some View {
    HStack(spacing: 12) {
      Circle()
        .strokeBorder(.secondary.opacity(0.6), lineWidth: 1.5)
        .frame(width: 20, height: 20)
      Text("Llevar el auto al service")
        .font(.subheadline)
        .lineLimit(1)
      Spacer(minLength: 8)
      Label("Martina", systemImage: "person.crop.circle")
        .font(.caption.weight(.medium))
        .foregroundStyle(.tint)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 12)
    .frame(maxWidth: 400)
    .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    .accessibilityElement(children: .combine)
  }
}

private struct Pill: View {
  let text: String

  var body: some View {
    Text(text)
      .font(.caption.weight(.medium))
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .background(Color.a1CardBackground, in: Capsule())
      .overlay(Capsule().strokeBorder(.separator))
  }
}

/// Things to say or type, set off with a rule on the leading edge.
private struct QuoteBlock: View {
  let lines: [String]

  var body: some View {
    HStack(spacing: 12) {
      Capsule().fill(.separator).frame(width: 2)
      VStack(alignment: .leading, spacing: 6) {
        ForEach(lines, id: \.self) { Text($0) }
      }
      .font(.subheadline)
      .foregroundStyle(.primary.opacity(0.8))
    }
    .fixedSize(horizontal: false, vertical: true)
  }
}

private struct ShortcutRow: View {
  let keys: [String]
  let label: String

  var body: some View {
    GridRow {
      HStack(spacing: 4) {
        ForEach(keys, id: \.self) { key in
          Text(key)
            .font(.caption)
            .fontDesign(.monospaced)
            .foregroundStyle(.secondary)
            .frame(minWidth: 14)
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(.separator))
        }
      }
      Text(label)
        .font(.subheadline)
        .foregroundStyle(.primary.opacity(0.8))
    }
    .accessibilityElement(children: .combine)
  }
}

private struct StepCount: View {
  let n: Int

  var body: some View {
    Text("\(n) de 2")
      .font(.caption)
      .fontDesign(.monospaced)
      .foregroundStyle(.secondary)
      .accessibilityLabel("Paso \(n) de 2")
  }
}

private struct TrailingIconLabelStyle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    HStack(spacing: 6) {
      configuration.title
      configuration.icon
    }
  }
}

/// "@username", emphasized inside a secondary-colored sentence.
private func usernameText(_ username: String?) -> Text {
  Text("@\(username ?? "")")
    .fontWeight(.medium)
    .foregroundStyle(.primary)
}
