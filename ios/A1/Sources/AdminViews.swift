import A1Kit
import Charts
import SwiftUI

/// Administración (owner panel), like the web's /admin: it replaces the whole app with its own tabs
/// (Resumen · Usuarios · Actividad) and "Volver a A1" goes back to the main app. Opened from Perfil,
/// only for accounts with `superAdmin`; the server checks the permission on every request.
struct AdminRootView: View {
  @Environment(Nav.self) private var nav
  @State private var tab = DockTab.summary
  @State private var usersFilter = AdminUserFilter.all

  /// `.backToApp` is never selected: like "+" in the app's dock, choosing it runs an action (leave Administración).
  private enum DockTab: Hashable { case summary, users, activity, backToApp }

  private var selection: Binding<DockTab> {
    Binding(get: { tab }, set: { next in
      if next == .backToApp { nav.admin = false } else { tab = next }
    })
  }

  private var exitRole: TabRole {
    if #available(iOS 27.0, macOS 27.0, *) { return .prominent }
    return .search
  }

  var body: some View {
    TabView(selection: selection) {
      Tab("Resumen", systemImage: "chart.bar.xaxis", value: DockTab.summary) {
        NavigationStack {
          AdminSummaryView(openUsers: { filter in usersFilter = filter; tab = .users })
        }
      }
      Tab("Usuarios", systemImage: "person.2", value: DockTab.users) {
        NavigationStack { AdminUsersView(filter: $usersFilter) }
      }
      Tab("Actividad", systemImage: "clock.arrow.circlepath", value: DockTab.activity) {
        NavigationStack { AdminActivityView() }
      }
      Tab(value: DockTab.backToApp, role: exitRole) {
        Color.clear
      } label: {
        Label("Volver a A1", systemImage: "house")
          .labelStyle(.iconOnly)
          .accessibilityIdentifier("admin-back")
      }
    }
    .tabViewStyle(.sidebarAdaptable)
  }
}

private func describe(_ error: Error) -> String {
  (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
}

private let utcDay: DateFormatter = {
  let f = DateFormatter()
  f.calendar = Calendar(identifier: .gregorian)
  f.locale = Locale(identifier: "en_US_POSIX")
  f.timeZone = .gmt
  f.dateFormat = "yyyy-MM-dd"
  return f
}()

private var shortUTCDate: Date.FormatStyle {
  var style = Date.FormatStyle.dateTime.day().month(.abbreviated)
  style.timeZone = .gmt
  return style
}

// MARK: - Resumen

struct AdminSummaryView: View {
  @Environment(AppStore.self) private var store
  let openUsers: (AdminUserFilter) -> Void
  @State private var days = 7
  @State private var summary: AdminSummary?
  @State private var recent: [AdminUser] = []
  @State private var error: String?
  @State private var chartSeries: Series?

  var body: some View {
    List {
      Section {
        VStack(spacing: 16) {
          Picker("Período", selection: $days) {
            Text("7 días").tag(7)
            Text("30 días").tag(30)
          }
          .pickerStyle(.segmented)
          if let summary, error == nil {
            MetricTiles(summary: summary, openUsers: openUsers, showSeries: { chartSeries = $0 })
          }
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
      }

      if let error {
        Section {
          Text(error).foregroundStyle(.red)
          Button("Reintentar") { Task { await load() } }
        }
      } else if let summary {
        Section {
          ActivityChart(history: summary.history, only: $chartSeries)
        } header: {
          Text("Actividad del producto")
        } footer: {
          let partial = (utcDay.date(from: summary.history.first?.day ?? "")?.timeIntervalSince1970 ?? .infinity) * 1000 < summary.metricsStarted
          Text("Creaciones diarias en UTC, incluidas las que después se eliminaron."
            + (partial ? " Antes del \(Date(timeIntervalSince1970: summary.metricsStarted / 1000).formatted(shortUTCDate)) el histórico es parcial." : ""))
        }
        Section {
          ForEach(recent.prefix(5)) { AdminUserRow(user: $0) }
          Button("Ver todos los usuarios") { openUsers(.all) }
        } header: {
          Text("Últimas cuentas")
        }
      } else {
        Section { ProgressView().frame(maxWidth: .infinity) }
          .listRowBackground(Color.clear)
      }
    }
    .a1ListStyle()
    .navigationTitle("Resumen")
    .refreshable { await load() }
    .task(id: days) { await load() }
  }

  private func load() async {
    do {
      async let s = store.api.adminSummary(days: days)
      async let r = store.api.adminUsers()
      (summary, recent) = try await (s, r.users)
      error = nil
    } catch is CancellationError {
    } catch {
      self.error = describe(error)
    }
  }
}

/// The four totals, drawn like Inicio's smart tiles (SmartTile): tinted circle, count, title, plus one detail line.
private struct MetricTiles: View {
  let summary: AdminSummary
  let openUsers: (AdminUserFilter) -> Void
  let showSeries: (Series) -> Void

  var body: some View {
    let t = summary.totals, b = summary.breakdown
    Grid(horizontalSpacing: 12, verticalSpacing: 12) {
      GridRow {
        MetricTile(title: "Registradas", symbol: "person.crop.circle.badge.checkmark", tint: Series.users.color,
                   count: t.users - b.guests, detail: "de \(t.users.formatted()) cuentas") { openUsers(.registered) }
        MetricTile(title: "Invitadas", symbol: "person.2.fill", tint: .gray,
                   count: b.guests, detail: "sin contraseña") { openUsers(.guests) }
      }
      GridRow {
        MetricTile(title: "Tareas", symbol: "checklist", tint: Series.tasks.color,
                   count: t.tasks, detail: "\(b.openTasks.formatted()) pendientes") { showSeries(.tasks) }
        MetricTile(title: "Notas", symbol: "note.text", tint: Series.notes.color,
                   count: t.notes, detail: "\((t.notes - b.projectNotes).formatted()) privadas") { showSeries(.notes) }
      }
    }
  }
}

private struct MetricTile: View {
  let title: String
  let symbol: String
  let tint: Color
  let count: Int
  let detail: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      VStack(alignment: .leading, spacing: 10) {
        HStack {
          Image(systemName: symbol)
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(.white)
            .frame(width: 32, height: 32)
            .background(tint, in: Circle())
          Spacer()
          Text(count.formatted())
            .font(.title2.bold())
            .foregroundStyle(.primary)
            .monospacedDigit()
            .contentTransition(.numericText())
        }
        VStack(alignment: .leading, spacing: 1) {
          Text(title)
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.secondary)
          Text(detail)
            .font(.caption)
            .foregroundStyle(.tertiary)
            .lineLimit(1)
        }
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.a1CardBackground, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
    .buttonStyle(.plain)
    .accessibilityLabel("\(title), \(count), \(detail)")
  }
}

private enum Series: String, CaseIterable, Identifiable {
  case users = "Cuentas", tasks = "Tareas", notes = "Notas"
  var id: Self { self }
  var color: Color {
    switch self {
    case .users: .blue
    case .tasks: .orange
    case .notes: .purple
    }
  }
  func value(_ day: AdminSummary.Day) -> Int {
    switch self {
    case .users: day.users
    case .tasks: day.tasks
    case .notes: day.notes
    }
  }
}

private struct ActivityChart: View {
  let history: [AdminSummary.Day]
  @Binding var only: Series?
  @State private var selected: Date?

  private struct Point: Identifiable {
    var date: Date
    var series: Series
    var value: Int
    var id: String { "\(series.rawValue)-\(date.timeIntervalSince1970)" }
  }

  var body: some View {
    let shown = only.map { [$0] } ?? Series.allCases
    let points = history.flatMap { day in
      shown.compactMap { s in utcDay.date(from: day.day).map { Point(date: $0, series: s, value: s.value(day)) } }
    }
    let selectedDay = selected.flatMap { date in
      history.min { abs((utcDay.date(from: $0.day) ?? .distantPast).timeIntervalSince(date)) < abs((utcDay.date(from: $1.day) ?? .distantPast).timeIntervalSince(date)) }
    }

    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 6) {
        ForEach(Series.allCases) { s in
          Button {
            only = only == s ? nil : s
          } label: {
            HStack(spacing: 5) {
              Circle().fill(s.color).frame(width: 8, height: 8)
              Text(s.rawValue).font(.footnote)
            }
            .padding(.horizontal, 9).padding(.vertical, 5)
            .background(only == s ? AnyShapeStyle(.fill.secondary) : AnyShapeStyle(.clear), in: .capsule)
            .opacity(only == nil || only == s ? 1 : 0.45)
          }
          .buttonStyle(.plain)
          .accessibilityAddTraits(only == s ? .isSelected : [])
        }
      }

      Chart {
        ForEach(points) { p in
          AreaMark(x: .value("Día", p.date, unit: .day), y: .value(p.series.rawValue, p.value))
            .foregroundStyle(by: .value("Serie", p.series.rawValue))
            .opacity(0.18)
            .interpolationMethod(.monotone)
            .position(by: .value("Serie", p.series.rawValue))
          LineMark(x: .value("Día", p.date, unit: .day), y: .value(p.series.rawValue, p.value))
            .foregroundStyle(by: .value("Serie", p.series.rawValue))
            .interpolationMethod(.monotone)
        }
        if let selectedDay, let date = utcDay.date(from: selectedDay.day) {
          RuleMark(x: .value("Día", date, unit: .day))
            .foregroundStyle(.secondary.opacity(0.6))
            .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
            .annotation(position: .top, overflowResolution: .init(x: .fit(to: .chart), y: .fit(to: .chart))) {
              VStack(alignment: .leading, spacing: 3) {
                Text(date.formatted(shortUTCDate) + " · UTC").font(.caption.weight(.semibold))
                ForEach(shown) { s in
                  HStack(spacing: 6) {
                    Circle().fill(s.color).frame(width: 7, height: 7)
                    Text(s.rawValue).foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    Text(s.value(selectedDay).formatted()).monospacedDigit()
                  }
                  .font(.caption)
                }
              }
              .padding(8)
              .frame(minWidth: 130)
              .background(.regularMaterial, in: .rect(cornerRadius: 10))
            }
        }
      }
      .chartForegroundStyleScale(domain: Series.allCases.map(\.rawValue), range: Series.allCases.map(\.color))
      .chartLegend(.hidden)
      .chartXSelection(value: $selected)
      .chartXAxis {
        AxisMarks(values: .automatic(desiredCount: 5)) { value in
          AxisGridLine()
          AxisValueLabel { if let d = value.as(Date.self) { Text(d.formatted(shortUTCDate)) } }
        }
      }
      .chartYAxis { AxisMarks(values: .automatic(desiredCount: 4)) }
      .frame(height: 220)
      .animation(.snappy, value: only)
    }
    .padding(.vertical, 6)
  }
}

// MARK: - Usuarios

struct AdminUserRow: View {
  let user: AdminUser
  var showCounts = false

  var body: some View {
    HStack(spacing: 12) {
      Text(user.username.prefix(2).uppercased())
        .font(.caption.weight(.semibold))
        .frame(width: 36, height: 36)
        .background(.fill.tertiary, in: .circle)
      VStack(alignment: .leading, spacing: 2) {
        HStack(spacing: 6) {
          Text(user.username).font(.body.weight(.medium)).lineLimit(1)
          if user.superAdmin {
            Text("Admin").font(.caption2.weight(.semibold)).padding(.horizontal, 6).padding(.vertical, 2)
              .background(Color.accentColor.opacity(0.15), in: .capsule).foregroundStyle(Color.accentColor)
          }
        }
        Text(subtitle).font(.caption).foregroundStyle(.secondary).lineLimit(1)
        if showCounts {
          Text("\(user.projectCount) proyectos · \(user.taskCount) tareas · \(user.noteCount) notas")
            .font(.caption).foregroundStyle(.secondary).monospacedDigit()
        }
      }
      Spacer(minLength: 0)
      HStack(spacing: 5) {
        Circle().fill(status.color).frame(width: 7, height: 7)
        Text(status.label).font(.caption).foregroundStyle(.secondary)
      }
    }
    .padding(.vertical, 2)
    .accessibilityElement(children: .combine)
  }

  private var subtitle: String {
    let kind = user.isGuest ? "Invitado" : (user.email ?? "Sin email")
    let joined = Date(timeIntervalSince1970: user.createdAt / 1000).formatted(date: .abbreviated, time: .omitted)
    if let last = user.lastActiveAt {
      return "\(kind) · activo \(Date(timeIntervalSince1970: last / 1000).formatted(.relative(presentation: .named)))"
    }
    return "\(kind) · alta \(joined)"
  }

  private var status: (label: String, color: Color) {
    if user.suspended { return ("Suspendida", .red) }
    if user.orphan { return ("Huérfana", .orange) }
    return ("Activa", .green)
  }
}

private extension AdminAction {
  var label: String {
    switch self {
    case .promote: "Dar permiso de admin"
    case .demote: "Quitar permiso de admin"
    case .suspend: "Suspender cuenta"
    case .reactivate: "Reactivar cuenta"
    case .revoke: "Cerrar sesiones"
    case .deleteOrphan: "Eliminar invitado"
    }
  }
  var systemImage: String {
    switch self {
    case .promote: "checkmark.shield"
    case .demote: "xmark.shield"
    case .suspend: "nosign"
    case .reactivate: "checkmark.circle"
    case .revoke: "rectangle.portrait.and.arrow.right"
    case .deleteOrphan: "trash"
    }
  }
  var destructive: Bool { self == .suspend || self == .deleteOrphan || self == .demote || self == .revoke }
  func explanation(_ username: String) -> String {
    switch self {
    case .promote: "@\(username) podrá abrir Administración y gestionar cuentas."
    case .demote: "@\(username) dejará de ver Administración."
    case .suspend: "@\(username) no podrá entrar ni usar integraciones. Sus datos se conservan."
    case .reactivate: "@\(username) podrá volver a entrar."
    case .revoke: "@\(username) tendrá que volver a iniciar sesión en todos sus dispositivos."
    case .deleteOrphan: "Se eliminan @\(username) y su contenido privado. Los proyectos compartidos siguen para sus miembros."
    }
  }
}

private extension AdminUserFilter {
  var label: String {
    switch self {
    case .all: "Todas"
    case .registered: "Registradas"
    case .guests: "Invitadas"
    case .orphans: "Huérfanas"
    case .suspended: "Suspendidas"
    case .admins: "Admins"
    }
  }
}

struct AdminUsersView: View {
  @Environment(AppStore.self) private var store
  @State private var search = ""
  @Binding var filter: AdminUserFilter
  @State private var users: [AdminUser] = []
  @State private var total = 0
  @State private var more = false
  @State private var page = 0
  @State private var loading = true
  @State private var error: String?
  @State private var pending: (user: AdminUser, action: AdminAction)?
  @State private var busy = false

  var body: some View {
    List {
      if let error {
        Section { Text(error).foregroundStyle(.red) }
      }
      Section {
        ForEach(users) { user in
          AdminUserRow(user: user, showCounts: true)
            .contextMenu { actionButtons(user) }
            .swipeActions(edge: .trailing) {
              if let first = user.availableActions.last {
                Button(role: first.destructive ? .destructive : nil) { pending = (user, first) } label: {
                  Label(first.label, systemImage: first.systemImage)
                }
              }
            }
        }
        if more {
          Button("Cargar más") { Task { await load(page: page + 1) } }
            .disabled(loading)
        }
      } footer: {
        if !loading || !users.isEmpty {
          Text(users.isEmpty ? "Ninguna cuenta coincide." : "\(users.count.formatted()) de \(total.formatted()) cuentas. Mantené presionada una cuenta para ver sus acciones.")
        }
      }
    }
    .a1ListStyle()
    .overlay { if loading && users.isEmpty { ProgressView() } }
    .navigationTitle("Usuarios")
    .a1Searchable(text: $search, prompt: "Usuario o email")
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Menu {
          Picker("Tipo de cuenta", selection: $filter) {
            ForEach(AdminUserFilter.allCases, id: \.self) { Text($0.label).tag($0) }
          }
        } label: {
          Label("Filtrar", systemImage: filter == .all ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
        }
      }
    }
    .refreshable { await load(page: 0) }
    .task(id: "\(filter.rawValue)|\(search)") {
      if !search.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
      guard !Task.isCancelled else { return }
      await load(page: 0)
    }
    .confirmationDialog(pending?.action.label ?? "", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
                        titleVisibility: .visible, presenting: pending) { p in
      Button(p.action.label, role: p.action.destructive ? .destructive : nil) { Task { await apply(p.action, to: p.user) } }
      Button("Cancelar", role: .cancel) {}
    } message: { p in
      Text(p.action.explanation(p.user.username))
    }
  }

  @ViewBuilder private func actionButtons(_ user: AdminUser) -> some View {
    let actions = user.availableActions
    if actions.isEmpty {
      Text("Las cuentas invitadas activas no admiten acciones")
    }
    ForEach(actions, id: \.self) { action in
      Button(role: action.destructive ? .destructive : nil) { pending = (user, action) } label: {
        Label(action.label, systemImage: action.systemImage)
      }
      .disabled(busy || user.id == store.me?.id && action != .revoke)
    }
  }

  private func load(page: Int) async {
    loading = true
    defer { loading = false }
    do {
      let result = try await store.api.adminUsers(search: search.trimmingCharacters(in: .whitespaces), filter: filter, page: page)
      users = page == 0 ? result.users : users + result.users.filter { u in !users.contains { $0.id == u.id } }
      total = result.total
      more = result.more
      self.page = page
      error = nil
    } catch is CancellationError {
    } catch {
      self.error = describe(error)
    }
  }

  private func apply(_ action: AdminAction, to user: AdminUser) async {
    busy = true
    defer { busy = false }
    do {
      try await store.api.adminAction(action, userId: user.id)
      await load(page: 0)
    } catch {
      self.error = describe(error)
    }
  }
}

// MARK: - Actividad

struct AdminActivityView: View {
  @Environment(AppStore.self) private var store
  @State private var entries: [AdminAuditEntry] = []
  @State private var more = false
  @State private var page = 0
  @State private var loading = true
  @State private var error: String?

  var body: some View {
    List {
      if let error {
        Section { Text(error).foregroundStyle(.red) }
      }
      Section {
        ForEach(entries) { entry in
          VStack(alignment: .leading, spacing: 3) {
            Text(sentence(entry))
            Text(Date(timeIntervalSince1970: entry.createdAt / 1000).formatted(date: .abbreviated, time: .shortened))
              .font(.caption).foregroundStyle(.secondary)
          }
          .padding(.vertical, 2)
        }
        if more {
          Button("Cargar más") { Task { await load(page: page + 1) } }.disabled(loading)
        }
      } footer: {
        if !loading && entries.isEmpty { Text("Todavía no hay cambios registrados.") }
      }
    }
    .a1ListStyle()
    .overlay { if loading && entries.isEmpty { ProgressView() } }
    .navigationTitle("Actividad")
    .refreshable { await load(page: 0) }
    .task { await load(page: 0) }
  }

  private func sentence(_ e: AdminAuditEntry) -> AttributedString {
    let verb = switch e.adminAction {
    case .promote: "dio permiso de admin a"
    case .demote: "quitó el permiso de admin a"
    case .suspend: "suspendió a"
    case .reactivate: "reactivó a"
    case .revoke: "cerró las sesiones de"
    case .deleteOrphan: "eliminó al invitado"
    case nil: e.action
    }
    var actor = AttributedString("@" + (e.actorName ?? "cuenta eliminada"))
    actor.font = .body.weight(.semibold)
    var target = AttributedString(e.targetName.map { "@" + $0 } ?? "#\(e.targetId)")
    target.font = .body.weight(.semibold)
    var line = actor + AttributedString(" \(verb) ") + target
    if e.targetDeleted != 0 && e.adminAction != .deleteOrphan { line += AttributedString(" (cuenta eliminada)") }
    return line
  }

  private func load(page: Int) async {
    loading = true
    defer { loading = false }
    do {
      let result = try await store.api.adminAudit(page: page)
      entries = page == 0 ? result.entries : entries + result.entries
      more = result.more
      self.page = page
      error = nil
    } catch is CancellationError {
    } catch {
      self.error = describe(error)
    }
  }
}
