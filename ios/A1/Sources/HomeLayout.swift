import A1Kit
import SwiftUI

/// A part of Inicio that can be shown, hidden and reordered ("Personalizar Inicio").
enum HomeSection: String, CaseIterable, Codable, Identifiable {
  case today, upcoming, all, assigned, notes, projects, archived

  var id: String { rawValue }

  var title: String {
    switch self {
    case .today: "Hoy"
    case .upcoming: "Próximos"
    case .all: "Todas"
    case .assigned: "Asignadas a mí"
    case .notes: "Notas recientes"
    case .projects: "Mis proyectos"
    case .archived: "Archivados"
    }
  }

  var symbol: String {
    switch self {
    case .today: "calendar"
    case .upcoming: "calendar.badge.clock"
    case .all: "tray.fill"
    case .assigned: "person.crop.circle.badge.checkmark"
    case .notes: "note.text"
    case .projects: "list.bullet"
    case .archived: "archivebox"
    }
  }

  /// Shown as a tile; consecutive tiles share the two-column grid.
  var isTile: Bool { [.today, .upcoming, .all, .assigned].contains(self) }

  /// "Mis proyectos" is Inicio's minimum: it can move, never hide.
  var alwaysVisible: Bool { self == .projects }

  /// Only some accounts have it to show (Asignadas needs a shared project; Archivados, an archived one).
  var note: String? {
    switch self {
    case .projects: "Siempre visible"
    case .assigned: "Si tenés proyectos compartidos"
    case .archived: "Si tenés proyectos archivados"
    default: nil
    }
  }
}

struct HomeLayoutItem: Codable, Hashable {
  var section: HomeSection
  var visible: Bool
}

/// Inicio's sections, in order, each shown or hidden. Saved on this device (UserDefaults, as JSON).
enum HomeLayout {
  static let key = "a1.home.layout"

  static let defaults: [HomeLayoutItem] = [
    .init(section: .today, visible: true),
    .init(section: .upcoming, visible: true),
    .init(section: .all, visible: true),
    .init(section: .assigned, visible: true),
    .init(section: .notes, visible: false),
    .init(section: .projects, visible: true),
    .init(section: .archived, visible: true),
  ]

  /// The saved layout; sections added in a later version appear where the defaults put them.
  static func decode(_ raw: String) -> [HomeLayoutItem] {
    guard let data = raw.data(using: .utf8),
          let saved = try? JSONDecoder().decode([HomeLayoutItem].self, from: data), !saved.isEmpty else {
      return initial()
    }
    var items = saved
      .filter { item in HomeSection.allCases.contains(item.section) }
      .map { $0.section.alwaysVisible ? HomeLayoutItem(section: $0.section, visible: true) : $0 }
    var seen = Set(items.map(\.section))
    for (index, item) in defaults.enumerated() where !seen.contains(item.section) {
      items.insert(item, at: min(index, items.count))
      seen.insert(item.section)
    }
    return items
  }

  static func encode(_ items: [HomeLayoutItem]) -> String {
    (try? JSONEncoder().encode(items)).map { String(decoding: $0, as: UTF8.self) } ?? ""
  }

  /// Before this existed, "Notas recientes en Inicio" was a switch in Preferencias: keep its choice.
  private static func initial() -> [HomeLayoutItem] {
    let notesOn = UserDefaults.standard.bool(forKey: "a1.homeShowsNotes")
    return defaults.map { $0.section == .notes ? .init(section: .notes, visible: notesOn) : $0 }
  }
}

/// "Personalizar Inicio": a switch per section and drag handles to reorder. Changes apply live.
struct HomeCustomizeSheet: View {
  @Environment(\.dismiss) private var dismiss
  @AppStorage(HomeLayout.key) private var layoutRaw = ""
  @State private var items: [HomeLayoutItem] = []

  var body: some View {
    NavigationStack {
      List {
        Section {
          ForEach($items, id: \.section) { $item in
            Toggle(isOn: Binding(get: { item.visible || item.section.alwaysVisible }, set: { item.visible = $0 })) {
              VStack(alignment: .leading, spacing: 2) {
                Label(item.section.title, systemImage: item.section.symbol)
                if let note = item.section.note {
                  Text(note).font(.caption).foregroundStyle(.secondary)
                }
              }
            }
            .disabled(item.section.alwaysVisible)
            .accessibilityIdentifier("home.section.\(item.section.rawValue)")
          }
          .onMove { items.move(fromOffsets: $0, toOffset: $1) }
        } footer: {
          Text("Arrastrá para cambiar el orden. Se guarda en este dispositivo.")
        }
        Section {
          Button("Restablecer") { items = HomeLayout.defaults }
        }
      }
      #if os(iOS)
      .environment(\.editMode, .constant(.active))
      #endif
      .navigationTitle("Personalizar Inicio")
      #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("Listo", role: .confirm) { dismiss() } }
      }
      .onAppear { items = HomeLayout.decode(layoutRaw) }
      .onChange(of: items) { _, next in layoutRaw = HomeLayout.encode(next) }
    }
    .presentationDetents([.medium, .large])
  }
}
