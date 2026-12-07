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
      #if os(iOS)
      Tab(value: DockTab.backToApp, role: exitRole) {
        Color.clear
      } label: {
        Label("Volver a A1", systemImage: "house")
          .labelStyle(.iconOnly)
          .accessibilityIdentifier("admin-back")
      }
      #endif
    }
    .tabViewStyle(.sidebarAdaptable)
    #if os(macOS)
    .tabViewSidebarBottomBar { AdminBackButton { nav.admin = false } }
    #endif
  }
}

#if os(macOS)
/// "Volver a A1" pinned at the bottom of the Mac sidebar, where the app keeps the profile button.
private struct AdminBackButton: View {
  let action: () -> Void
  @State private var hovering = false

  var body: some View {
    VStack(spacing: 0) {
      Divider().padding(.horizontal, 12).padding(.bottom, 6)
      Button(action: action) {
        Label("Volver a A1", systemImage: "chevron.backward")
          .labelStyle(.titleAndIcon)
          .font(.body.weight(.medium))
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 10)
          .padding(.vertical, 8)
          .background(hovering ? Color.primary.opacity(0.06) : .clear, in: RoundedRectangle(cornerRadius: 10))
          .contentShape(RoundedRectangle(cornerRadius: 10))
      }
      .buttonStyle(.plain)
      .onHover { hovering = $0 }
      .padding(.horizontal, 10)
      .padding(.bottom, 8)
      .accessibilityIdentifier("admin-back")
    }
  }
}
#endif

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
  @State private var chartSeries = Series.users
  @State private var openedRecent: AdminUser?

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
          ActivityChart(history: summary.history, days: days, series: $chartSeries)
        } header: {
          Text("Actividad del producto")
        } footer: {
          let partial = (utcDay.date(from: summary.history.first?.day ?? "")?.timeIntervalSince1970 ?? .infinity) * 1000 < summary.metricsStarted
          Text("Creaciones por día (UTC), incluidas las que después se eliminaron. Deslizá sobre el gráfico para ver cada día."
            + (partial ? " Antes del \(Date(timeIntervalSince1970: summary.metricsStarted / 1000).formatted(shortUTCDate)) el histórico es parcial." : ""))
        }
        Section {
          ForEach(recent.prefix(5)) { user in
            Button { openedRecent = user } label: { AdminUserRow(user: user).contentShape(.rect) }
              .buttonStyle(.plain)
          }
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
    .sheet(item: $openedRecent) { user in
      AdminUserSheet(user: user) { Task { await load() } }
    }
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
  var unit: String {
    switch self {
    case .users: "cuentas nuevas"
    case .tasks: "tareas creadas"
    case .notes: "notas creadas"
    }
  }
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

/// Days parsed at local midnight, so Swift Charts' day bins (local calendar) put each bar on its own date.
private let chartDay: DateFormatter = {
  let f = DateFormatter()
  f.calendar = Calendar(identifier: .gregorian)
  f.locale = Locale(identifier: "en_US_POSIX")
  f.timeZone = .current
  f.dateFormat = "yyyy-MM-dd"
  return f
}()

/// One series at a time as daily bars, like Salud: the big number is the period total, or the touched
/// day's value while scrubbing; a dashed line marks the daily average.
private struct ActivityChart: View {
  let history: [AdminSummary.Day]
  let days: Int
  @Binding var series: Series
  @State private var selected: Date?

  private struct Bar: Identifiable {
    var date: Date
    var value: Int
    var id: Date { date }
  }

  var body: some View {
    let bars = history.compactMap { d in chartDay.date(from: d.day).map { Bar(date: $0, value: series.value(d)) } }
    let total = bars.reduce(0) { $0 + $1.value }
    let average = bars.isEmpty ? 0 : Double(total) / Double(bars.count)
    let focus = selected.flatMap { s in bars.first { Calendar.current.isDate($0.date, inSameDayAs: s) } }

    VStack(alignment: .leading, spacing: 16) {
      Picker("Serie", selection: $series) {
        ForEach(Series.allCases) { Text($0.rawValue).tag($0) }
      }
      .pickerStyle(.segmented)

      VStack(alignment: .leading, spacing: 2) {
        Text(focus == nil ? "TOTAL" : "EN EL DÍA")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.secondary)
        HStack(alignment: .firstTextBaseline, spacing: 5) {
          Text((focus?.value ?? total).formatted())
            .font(.system(.largeTitle, design: .rounded, weight: .semibold))
            .monospacedDigit()
            .contentTransition(.numericText())
          Text(series.unit)
            .font(.headline)
            .foregroundStyle(.secondary)
        }
        Text(focus.map { $0.date.formatted(.dateTime.weekday(.wide).day().month(.wide)) }
          ?? "Últimos \(days) días · \(average.formatted(.number.precision(.fractionLength(0...1)))) por día en promedio")
          .font(.subheadline)
          .foregroundStyle(.secondary)
      }
      .accessibilityElement(children: .combine)

      Chart {
        ForEach(bars) { bar in
          BarMark(x: .value("Día", bar.date, unit: .day), y: .value(series.rawValue, bar.value))
            .foregroundStyle(series.color.gradient)
            .cornerRadius(days == 7 ? 6 : 3)
            .opacity(focus == nil || focus?.id == bar.id ? 1 : 0.3)
        }
        if focus == nil, total > 0 {
          RuleMark(y: .value("Promedio", average))
            .foregroundStyle(Color.secondary)
            .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
            .annotation(position: .top, alignment: .leading, spacing: 2) {
              Text("Promedio").font(.caption2.weight(.medium)).foregroundStyle(.secondary)
            }
        }
      }
      .chartXSelection(value: $selected)
      .chartXAxis {
        AxisMarks(values: .stride(by: .day, count: days == 7 ? 1 : 7)) { value in
          AxisGridLine()
          AxisValueLabel {
            if let date = value.as(Date.self) {
              Text(days == 7 ? date.formatted(.dateTime.weekday(.narrow)) : date.formatted(.dateTime.day().month(.abbreviated)))
            }
          }
        }
      }
      .chartYAxis { AxisMarks(position: .trailing, values: .automatic(desiredCount: 4)) }
      .frame(height: 200)
      .animation(.snappy, value: series)
      .sensoryFeedback(.selection, trigger: focus?.id)
    }
    .padding(.vertical, 8)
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
  @State private var opened: AdminUser?

  var body: some View {
    List {
      if let error {
        Section { Text(error).foregroundStyle(.red) }
      }
      Section {
        ForEach(users) { user in
          Button { opened = user } label: {
            AdminUserRow(user: user, showCounts: true).contentShape(.rect)
          }
          .buttonStyle(.plain)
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
          Text(users.isEmpty ? "Ninguna cuenta coincide." : "\(users.count.formatted()) de \(total.formatted()) cuentas. Tocá una cuenta para ver sus datos y acciones.")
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
    .sheet(item: $opened) { user in
      AdminUserSheet(user: user) { Task { await load(page: 0) } }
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

/// The drawer for one account (tap a row): who it is, usage, and the same actions as the web's ⋯ menu.
/// Each action asks first; on success the drawer closes and `onChange` refreshes the list behind it.
struct AdminUserSheet: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let user: AdminUser
  let onChange: () -> Void
  @State private var pending: AdminAction?
  @State private var busy = false
  @State private var error: String?

  var body: some View {
    NavigationStack {
      container
        .navigationTitle("Cuenta")
        .inlineNavigationTitle()
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button { dismiss() } label: { SheetButtonLabel("Cerrar", systemImage: "xmark") }
              .accessibilityLabel("Cerrar")
          }
        }
        .overlay { if busy { ProgressView() } }
        .confirmationDialog(pending?.label ?? "", isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
                            titleVisibility: .visible, presenting: pending) { action in
          Button(action.label, role: action.destructive ? .destructive : nil) { Task { await apply(action) } }
          Button("Cancelar", role: .cancel) {}
        } message: { action in
          Text(action.explanation(user.username))
        }
        .alert("No se pudo aplicar", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
          Button("OK", role: .cancel) {}
        } message: {
          Text(error ?? "")
        }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
    .a1SheetFrame(minWidth: 460, minHeight: 660)
  }

  /// iPhone/iPad: an inset list. Mac: a grouped Form — a bare List in a Mac sheet has no ideal height, so the
  /// sheet collapsed to just its toolbar.
  @ViewBuilder private var container: some View {
    #if os(macOS)
    Form { sections }
    #else
    List { sections }.a1ListStyle()
    #endif
  }

  @ViewBuilder private var sections: some View {
    #if os(macOS)
    Section {} header: { identity.padding(.bottom, 4) }
    #else
    Section { identity.listRowBackground(Color.clear) }
    #endif

    Section {
      HStack(spacing: 0) {
        stat(user.projectCount, "Proyectos")
        Divider()
        stat(user.taskCount, "Tareas")
        Divider()
        stat(user.noteCount, "Notas")
      }
      .padding(.vertical, 4)
    } footer: {
      Text("Incluye lo que la cuenta ve: sus proyectos, los compartidos y sus notas privadas. Sin papelera.")
    }

    Section {
      LabeledContent("Email", value: user.email ?? "Sin email")
      LabeledContent("Alta", value: Date(timeIntervalSince1970: user.createdAt / 1000).formatted(date: .long, time: .omitted))
      LabeledContent("Última actividad", value: user.lastActiveAt.map {
        Date(timeIntervalSince1970: $0 / 1000).formatted(.relative(presentation: .named))
      } ?? "Sin sesiones")
    }

    Section {
      let actions = user.availableActions
      if actions.isEmpty {
        Text("Una cuenta invitada activa no admite acciones hasta que se registre o quede huérfana.")
          .foregroundStyle(.secondary)
      }
      ForEach(actions, id: \.self) { action in
        Button(role: action.destructive ? .destructive : nil) { pending = action } label: {
          #if os(macOS)
          Label(action.label, systemImage: action.systemImage)
            .foregroundStyle(action.destructive ? Color.red : Color.primary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
          #else
          Label(action.label, systemImage: action.systemImage)
          #endif
        }
        #if os(macOS)
        .buttonStyle(.plain)
        #endif
        .disabled(busy || isMe && action != .revoke)
      }
    } header: {
      Text("Acciones")
    } footer: {
      if isMe { Text("Es tu cuenta: solo podés cerrar tus otras sesiones desde acá.") }
    }
  }

  private var identity: some View {
    VStack(spacing: 8) {
      Text(user.username.prefix(2).uppercased())
        .font(.title3.weight(.semibold))
        .foregroundStyle(.primary)
        .frame(width: 64, height: 64)
        .background(.fill.tertiary, in: .circle)
      Text(user.username).font(.title3.weight(.semibold)).foregroundStyle(.primary)
      HStack(spacing: 8) {
        Text(role)
          .font(.caption.weight(.semibold))
          .padding(.horizontal, 8).padding(.vertical, 3)
          .background((user.superAdmin ? Color.accentColor : Color.secondary).opacity(0.15), in: .capsule)
          .foregroundStyle(user.superAdmin ? Color.accentColor : Color.secondary)
        HStack(spacing: 5) {
          Circle().fill(status.color).frame(width: 7, height: 7)
          Text(status.label).font(.caption).foregroundStyle(.secondary)
        }
      }
    }
    .textCase(nil)
    .frame(maxWidth: .infinity)
  }

  private var isMe: Bool { user.id == store.me?.id }
  private var role: String { user.superAdmin ? "Super admin" : user.isGuest ? "Invitado" : "Usuario" }
  private var status: (label: String, color: Color) {
    if user.suspended { return ("Suspendida", .red) }
    if user.orphan { return ("Huérfana", .orange) }
    return ("Activa", .green)
  }

  private func stat(_ value: Int, _ label: String) -> some View {
    VStack(spacing: 2) {
      Text(value.formatted()).font(.title3.weight(.semibold)).monospacedDigit()
      Text(label).font(.caption).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity)
  }

  private func apply(_ action: AdminAction) async {
    busy = true
    defer { busy = false }
    do {
      try await store.api.adminAction(action, userId: user.id)
      onChange()
      dismiss()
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
