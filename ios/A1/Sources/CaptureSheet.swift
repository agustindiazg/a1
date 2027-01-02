import A1Kit
import SwiftUI
import UserNotifications

/// "Nueva tarea" (web: MobileCapture): × | Tarea · Nota · Link · Imagen | ✓, title, then List, Date chips,
/// "Asignar a" for shared projects, and Tags. "Link" saves a URL (the same fields as "Nuevo link"). Starts on the project on screen, and with today's date from "Hoy".
/// With a picture copied, a row on top pastes it into "Nueva imagen" (iPhone and iPad).
/// "Nota" turns the same sheet into a quick note: title, text and project (or none: private).
/// "Imagen" shows the "Nueva imagen" form in its place.
struct CaptureSheet: View {
  enum Kind: Hashable { case task, note, link, image }

  @Environment(AppStore.self) private var store
  @Environment(Nav.self) private var nav
  @Environment(\.dismiss) private var dismiss

  /// Always starts on "Tarea", so the "+" works as it always has.
  @State private var kind = Kind.task
  @State private var noteBody = ""
  /// The note's project: the one on screen, else none (a private note).
  @State private var noteProjectId: ProjectID?
  @State private var noteTags: [String] = []
  @FocusState private var bodyFocused: Bool
  @State private var title = ""
  @State private var projectId: ProjectID?
  @State private var date: String?
  @State private var customDate = false
  @State private var moreExpanded = false
  @State private var priority: TaskPriority = .none
  @State private var hasTime = false
  @State private var pickedTime = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: .now) ?? .now
  @State private var reminderOffset: Int? = nil
  @State private var repeatChoice = "none"
  @State private var assignee: UserID?
  @State private var tags: [String] = []
  @State private var imageDraft = ImageDraft()
  @State private var linkURL = ""
  @State private var linkProjectId: ProjectID?
  @State private var linkTags: [String] = []
  @State private var linkError: String?
  @State private var linkBusy = false
  @FocusState private var linkURLFocused: Bool
  @State private var ready = false
  /// Shared by the four kinds, so switching keeps the sheet's height.
  @State private var detent = PresentationDetent.medium
  #if os(iOS)
  @State private var keyboardUp = false
  @Environment(\.scenePhase) private var scenePhase
  @State private var imageCopied = false
  @State private var pasting = false
  @State private var pasteFailed = false
  #endif
  @FocusState private var titleFocused: Bool

  private var draftKey: String { "a1.capture.\(store.me?.id ?? 0)" }
  private var noteDraftKey: String { "a1.capture.note.\(store.me?.id ?? 0)" }
  private var canSubmitNote: Bool {
    !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      || !noteBody.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    Group {
      if kind == .image {
        NewImageSheet(initialProjectId: here, kind: kindSelection, shared: imageDraft)
      } else {
        form
      }
    }
    .presentationDetents([.medium, .large], selection: $detent)
    #if os(iOS)
    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardUp = true }
    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardUp = false }
    #endif
    .onChange(of: nav.capturePrefill) { _, prefill in
      guard let prefill else { return }
      nav.capturePrefill = nil
      projectId = prefill.projectId ?? store.inboxProjectId ?? projectId
      applyKind(prefill)
      if let t = prefill.title { title = t }
      if let d = prefill.dueDate { date = d }
      titleFocused = true
    }
    .onChange(of: kind) { _, next in
      // Coming from "Imagen", the fields aren't on screen until after this update.
      Task { if next == .link { linkURLFocused = true } else if next != .image { titleFocused = true } }
    }
  }

  /// The kind picker's selection. The keyboard lifts the half-height sheet to full height, and a new kind can take the
  /// keyboard away ("Imagen" has nothing to type in first; "Link" moves to its URL field): the sheet stays where it
  /// is instead of dropping with it. "Link" takes the focus in the same update, so the keyboard doesn't go and come back.
  private var kindSelection: Binding<Kind> {
    Binding(get: { kind }, set: { next in
      #if os(iOS)
      if keyboardUp { detent = .large }
      #endif
      if next == .link, kind != .image { linkURLFocused = true }
      kind = next
    })
  }

  private var form: some View {
    let available = store.orderedProjects
    let selected = projectId.flatMap { store.projects[$0] } ?? available.first
    let shared = (selected?.members.count ?? 0) > 1
    let today = DueDates.today(), tomorrow = DueDates.addingDays(1)
    let isCustom = date != nil && date != today && date != tomorrow

    return NavigationStack {
      Form {
        CaptureKindSection(kind: kindSelection)

        #if os(iOS)
        if imageCopied { copiedImageSection }
        #endif

        if kind == .link {
          LinkFormSections(
            url: $linkURL, title: $title, projectId: $linkProjectId, tags: $linkTags,
            error: linkError, urlFocused: $linkURLFocused, onSubmit: submitLink
          )
        } else {
          titleSection
        }

        if kind == .note {
          noteProjectSection
        } else if kind == .task {
          Section {
            if let selected {
              NavigationLink {
                ProjectPicker(selection: Binding<ProjectID?>(
                  get: { selected.id },
                  set: { if let id = $0 { projectId = id; assignee = nil } }
                ))
              } label: {
                LabeledContent("Proyecto") {
                  HStack(spacing: 8) {
                    ProjectBadge(project: selected, size: 22)
                    Text(selected.name).foregroundStyle(.primary)
                  }
                }
              }
              .disabled(available.count <= 1)
            }

            VStack(alignment: .leading, spacing: 10) {
              HStack {
                HStack(spacing: 6) {
                  Image(systemName: "calendar")
                  Text("Fecha límite")
                }
                .foregroundStyle(.secondary)
                Spacer()
                if date != nil {
                  Button("Limpiar") { date = nil; customDate = false }.font(.footnote.weight(.medium))
                }
              }
              ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                  Chip("Hoy", active: date == today) { customDate = false; date = date == today ? nil : today }
                    .accessibilityIdentifier("chip.today")
                  Chip("Mañana", active: date == tomorrow) { customDate = false; date = date == tomorrow ? nil : tomorrow }
                  Chip(isCustom ? date.map(shortDate) ?? "" : "Elegir fecha…", active: customDate || isCustom) {
                    customDate.toggle()
                    if customDate && date == nil { date = today }
                  }
                }
              }
              if customDate {
                DatePicker("Fecha", selection: Binding(
                  get: { date.flatMap(DueDates.date) ?? .now },
                  set: { date = DueDates.iso($0) }
                ), displayedComponents: .date)
                .datePickerStyle(.graphical)
              }
            }
            .buttonStyle(.borderless)

            if shared, let selected {
              NavigationLink {
                AssigneePicker(members: selected.members, selection: $assignee)
              } label: {
                LabeledContent {
                  if let a = assignee.flatMap({ id in selected.members.first { $0.id == id } }) {
                    HStack(spacing: 6) { Avatar(profile: a, size: 20); Text(a.name).foregroundStyle(.primary) }
                  } else {
                    Text("Sin asignar")
                  }
                } label: {
                  Label("Asignar a", systemImage: "person.crop.circle.badge.checkmark")
                }
              }
            }

            TagsRow(draft: $tags, projectId: selected?.id)
          }

          #if os(macOS)
          // A DisclosureGroup in a Mac form squeezes its rows under the header. Here the header is a row of its
          // own and the options are ordinary form rows below it; the sheet grows to fit them.
          Section {
            Button {
              withAnimation(.easeInOut(duration: 0.18)) { moreExpanded.toggle() }
            } label: {
              HStack(spacing: 8) {
                Image(systemName: "chevron.right")
                  .font(.caption.weight(.bold))
                  .rotationEffect(.degrees(moreExpanded ? 90 : 0))
                  .foregroundStyle(.secondary)
                  .frame(width: 12)
                moreOptionsLabel
              }
              .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if moreExpanded { moreOptionsRows(today: today) }
          }
          #else
          Section {
            DisclosureGroup(isExpanded: $moreExpanded) {
              moreOptionsRows(today: today)
            } label: {
              moreOptionsLabel
            }
          }
          #endif
        }
      }
      .captureFormSpacing()
      .a1SheetFrame(minWidth: 460, minHeight: kind == .task && moreExpanded ? 600 : 420)
      .navigationTitle(kind == .task ? "Nueva tarea" : kind == .note ? "Nueva nota" : "Nuevo link")
      .inlineNavigationTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button(role: .cancel) { dismiss() } label: { SheetButtonLabel("Cancelar", systemImage: "xmark") }
            .accessibilityLabel("Cancelar")
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(role: .confirm) {
            switch kind {
            case .task: submit()
            case .note: submitNote()
            case .link: submitLink()
            case .image: break // has its own form
            }
          } label: {
            SheetButtonLabel("Agregar", systemImage: "checkmark", busy: linkBusy)
          }
            .disabled(confirmDisabled(selected: selected))
            .accessibilityLabel("Agregar")
        }
      }
      #if os(iOS)
      // Asking whether there is a picture doesn't read it, so iOS doesn't ask for permission.
      .onChange(of: scenePhase, initial: true) { _, phase in
        if phase == .active { imageCopied = UIPasteboard.general.hasImages }
      }
      #endif
      .onAppear {
        guard !ready else { return }
        ready = true
        let here = here
        noteProjectId = here
        linkProjectId = here
        noteBody = UserDefaults.standard.string(forKey: noteDraftKey) ?? ""
        if let prefill = nav.capturePrefill {
          nav.capturePrefill = nil
          projectId = prefill.projectId ?? store.inboxProjectId ?? nav.currentProjectId
          applyKind(prefill)
          if prefill.hasContent {
            title = prefill.title ?? ""
            date = prefill.dueDate
          } else {
            date = nil
            title = UserDefaults.standard.string(forKey: draftKey) ?? ""
          }
        } else {
          projectId = here ?? store.inboxProjectId
          let initialTags = nav.creationTags(in: here)
          tags = initialTags
          noteTags = initialTags
          linkTags = initialTags
          date = nav.onToday ? today : nil
          title = UserDefaults.standard.string(forKey: draftKey) ?? ""
        }
        titleFocused = true
      }
      .onChange(of: projectId) { old, _ in nav.removeInheritedTag(from: old, tags: &tags) }
      .onChange(of: noteProjectId) { old, _ in nav.removeInheritedTag(from: old, tags: &noteTags) }
      .onChange(of: linkProjectId) { old, _ in nav.removeInheritedTag(from: old, tags: &linkTags) }
      .onChange(of: title) { _, t in if kind != .link { UserDefaults.standard.set(t, forKey: draftKey) } }
      .onChange(of: noteBody) { _, t in UserDefaults.standard.set(t, forKey: noteDraftKey) }
    }
  }

  /// The project on screen: "+" inside a project starts there, for a task, a note, a link or a picture.
  /// In a view, its first project.
  private var here: ProjectID? {
    let viewProject = nav.viewOnScreen.flatMap { store.customView($0) }.flatMap { store.projects(in: $0).first?.id }
    return nav.projectOnScreen ?? viewProject ?? nav.currentProjectId
  }

  /// The Nota and Link controls open the sheet on theirs; Link starts with the URL you copied.
  private func applyKind(_ prefill: QuickCaptureDraft) {
    kind = prefill.kind
    if let id = prefill.projectId {
      noteProjectId = id
      linkProjectId = id
    }
    #if os(iOS)
    if prefill.kind == .link, linkURL.isEmpty {
      Task {
        if let url = await Self.copiedURL(), linkURL.isEmpty { linkURL = url }
      }
    }
    #endif
  }

  #if os(iOS)
  /// "Imagen copiada [Pegar]". What you had typed stays as a draft for the next "+".
  private var copiedImageSection: some View {
    Section {
      HStack {
        Label("Imagen copiada", systemImage: "photo")
        Spacer()
        if pasting { ProgressView() }
        PasteButton(supportedContentTypes: [.image]) { providers in
          guard let provider = providers.first, !pasting else { return }
          pasting = true
          PreparedImage.load(from: provider) { image in
            pasting = false
            guard case .capture = nav.sheet else { return } // closed meanwhile
            pasteFailed = image == nil
            guard let image else { return }
            nav.pastedImage = image
            nav.sheet = .newImage(kind == .task ? here : kind == .note ? noteProjectId : linkProjectId)
          }
        }
        .buttonBorderShape(.capsule)
      }
    } footer: {
      if pasteFailed { Text("No se pudo abrir esa imagen.").foregroundStyle(.red) }
    }
  }

  /// The web link you copied: a URL, or one inside copied text ("Mirá esto https://…", which is how most apps
  /// copy). Text is only read (and iOS only asks to paste) when it looks like it has a link.
  private static func copiedURL() async -> String? {
    // Opened from a control, the app may still be coming up: read once it is on screen.
    for _ in 0..<30 where await UIApplication.shared.applicationState != .active {
      try? await Task.sleep(for: .milliseconds(100))
    }
    let board = UIPasteboard.general
    if board.hasURLs, let url = board.url, SharedURL.isWeb(url) { return url.absoluteString }
    guard board.hasStrings,
          let found = try? await board.detectedPatterns(for: [\.probableWebURL]), !found.isEmpty,
          let text = board.string
    else { return nil }
    return SharedURL.find(in: text)?.absoluteString
  }
  #endif

  private var moreOptionsLabel: some View {
    HStack {
      Label("Más opciones", systemImage: "slider.horizontal.3")
        .foregroundStyle(Color.accentColor)
      Spacer()
      if !moreExpanded {
        Text("Prioridad · Hora · Repetir")
          .font(.caption)
          .foregroundStyle(.secondary)
      }
    }
  }

  /// Prioridad, Hora, Recordatorio and Repetir.
  @ViewBuilder private func moreOptionsRows(today: String) -> some View {
    Picker("Prioridad", selection: $priority) {
      ForEach([TaskPriority.none, .low, .medium, .high], id: \.rawValue) { p in
        Text(p == .none ? "Ninguna" : p.label).tag(p)
      }
    }
    Toggle("Hora", isOn: Binding(
      get: { hasTime },
      set: { on in
        hasTime = on
        if on {
          if date == nil { date = today }
          if reminderOffset == nil { reminderOffset = 0 }
        }
      }
    ))
    if hasTime {
      DatePicker("Horario", selection: $pickedTime, displayedComponents: .hourAndMinute)
    }
    Picker("Recordatorio", selection: Binding(
      get: { reminderOffset ?? -1 },
      set: { val in
        reminderOffset = val < 0 ? nil : val
        if reminderOffset != nil && date == nil { date = today }
      }
    )) {
      Text("Ninguno").tag(-1)
      Text("A la hora").tag(0)
      Text("15 min antes").tag(15)
      Text("1 hora antes").tag(60)
    }
    Picker("Repetir", selection: Binding(
      get: { repeatChoice },
      set: { val in
        repeatChoice = val
        if val != "none" && date == nil { date = today }
      }
    )) {
      Text("No repetir").tag("none")
      Text("Todos los días").tag("daily")
      Text("Días hábiles (L–V)").tag("weekdays")
      Text("Cada semana").tag("weekly")
      Text("Cada mes").tag("monthly")
    }
  }

  /// The task's title, or the note's title and text.
  private var titleSection: some View {
    Section {
      TextField(kind == .task ? "¿Qué querés hacer?" : "Título", text: $title,
                prompt: Text(kind == .task ? "¿Qué querés hacer?" : "Título"))
        .font(.body.weight(.medium))
        .a1PlaceholderField()
        .focused($titleFocused)
        .submitLabel(kind == .task ? .done : .next)
        .onSubmit { if kind == .task { submit() } else { bodyFocused = true } }
      if kind == .note {
        TextField("Nota", text: $noteBody, prompt: Text("Escribí tu nota…"), axis: .vertical)
          .lineLimit(5...12)
          .a1PlaceholderField()
          .focused($bodyFocused)
          .accessibilityIdentifier("capture.noteBody")
      }
    }
  }

  /// The note's project, or "Privada" (no project).
  private var noteProjectSection: some View {
    Section {
      NavigationLink {
        ProjectPicker(selection: $noteProjectId, noneLabel: "Sin proyecto (privada)")
      } label: {
        // One HStack in both cases, like the task's project row, so the row keeps one line's height.
        LabeledContent("Proyecto") {
          HStack(spacing: 8) {
            if let project = noteProjectId.flatMap({ store.projects[$0] }) {
              ProjectBadge(project: project, size: 22)
              Text(project.name).foregroundStyle(.primary)
            } else {
              Image(systemName: "lock")
                .frame(width: 22)
              Text("Privada").foregroundStyle(.primary)
            }
          }
        }
      }
      .accessibilityIdentifier("capture.noteProject")
      TagsRow(draft: $noteTags, projectId: noteProjectId)
    }
  }

  private func confirmDisabled(selected: TaskProject?) -> Bool {
    switch kind {
    case .task: title.trimmingCharacters(in: .whitespaces).isEmpty || selected == nil
    case .note: !canSubmitNote
    case .link: linkBusy || normalizedLinkURL(linkURL).isEmpty
    case .image: true
    }
  }

  /// Saves the link and closes the sheet; an invalid URL keeps it open with the reason.
  private func submitLink() {
    let url = normalizedLinkURL(linkURL)
    guard !linkBusy, !url.isEmpty else { return }
    linkBusy = true
    linkError = nil
    let linkTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    let projectId = linkProjectId.flatMap { store.projects[$0] }?.id
    Task {
      do {
        try await store.createLink(url: url, title: linkTitle.isEmpty ? nil : linkTitle, projectId: projectId, tags: linkTags)
        nav.show("Link guardado")
        title = ""
        dismiss()
      } catch {
        linkError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        linkBusy = false
      }
    }
  }

  /// Creates the note in the background and closes the sheet; "Abrir" in the toast opens it.
  private func submitNote() {
    let noteTitle = String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
    let body = noteBody.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !noteTitle.isEmpty || !body.isEmpty else { return }
    let projectId = noteProjectId.flatMap { store.projects[$0] }?.id
    let tags = noteTags
    let store = store, nav = nav
    Task {
      guard let note = await store.createNote(in: projectId, title: noteTitle.isEmpty ? "Sin título" : noteTitle, body: body, tags: tags)
      else { return }
      nav.show("Nota creada", actionTitle: "Abrir") { nav.openNote(note.id) }
    }
    UserDefaults.standard.removeObject(forKey: draftKey)
    UserDefaults.standard.removeObject(forKey: noteDraftKey)
    title = ""
    noteBody = ""
    dismiss()
  }

  private func submit() {
    let selected = projectId.flatMap { store.projects[$0] } ?? store.orderedProjects.first
    guard let selected, !title.trimmingCharacters(in: .whitespaces).isEmpty else { return }
    let shared = selected.members.count > 1
    let timeStr: String? = (date != nil && hasTime) ? {
      let c = Calendar.current.dateComponents([.hour, .minute], from: pickedTime)
      return String(format: "%02d:%02d", c.hour ?? 9, c.minute ?? 0)
    }() : nil
    let rule: RecurrenceRule? = {
      switch repeatChoice {
      case "daily": RecurrenceRule(freq: .daily)
      case "weekdays": RecurrenceRule(freq: .weekly, byWeekday: [1, 2, 3, 4, 5])
      case "weekly": RecurrenceRule(freq: .weekly)
      case "monthly": RecurrenceRule(freq: .monthly)
      default: nil
      }
    }()
    let reminders: [ReminderInput]? = (date != nil && reminderOffset != nil) ? [ReminderInput(offsetMinutes: reminderOffset)] : nil
    if reminders != nil {
      Task { _ = try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) }
    }
    store.addTask(
      title: title,
      to: selected.id,
      dueDate: date,
      dueTime: timeStr,
      priority: priority,
      recurrence: rule,
      reminders: reminders,
      assignedTo: shared ? assignee : nil,
      tags: tags
    )
    UserDefaults.standard.removeObject(forKey: draftKey)
    title = ""
    dismiss()
  }

  private func shortDate(_ iso: String) -> String {
    DueDates.date(iso)?.formatted(.dateTime.day().month(.abbreviated).locale(.app)) ?? iso
  }
}

extension View {
  /// Less air above and between the sections on iPhone and iPad, so the selector's row doesn't push the fields
  /// under the keyboard.
  @ViewBuilder func captureFormSpacing() -> some View {
    #if os(iOS)
    contentMargins(.top, 8, for: .scrollContent).listSectionSpacing(16)
    #else
    self
    #endif
  }
}

/// "Tarea | Nota | Link | Imagen", first in the form. On iPhone and iPad it takes the whole width: between the
/// top bar's two buttons there isn't room for four labels.
struct CaptureKindSection: View {
  @Binding var kind: CaptureSheet.Kind

  var body: some View {
    Section {
      #if os(macOS)
      // In a stack so the form doesn't keep an empty label column to its left.
      HStack {
        Spacer(minLength: 0)
        picker.frame(width: 250) // roomy segments, not hugging the labels
        Spacer(minLength: 0)
      }
      #else
      picker
        .controlSize(.large)
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
      #endif
    }
  }

  private var picker: some View {
    Picker("Crear", selection: $kind) {
      Text("Tarea").tag(CaptureSheet.Kind.task)
      Text("Nota").tag(CaptureSheet.Kind.note)
      Text("Link").tag(CaptureSheet.Kind.link)
      Text("Imagen").tag(CaptureSheet.Kind.image)
    }
    .pickerStyle(.segmented)
    .labelsHidden()
    .accessibilityIdentifier("capture.kind")
  }
}

struct Chip: View {
  let title: String
  let active: Bool
  let action: () -> Void

  init(_ title: String, active: Bool, action: @escaping () -> Void) {
    self.title = title
    self.active = active
    self.action = action
  }

  var body: some View {
    Button(action: action) {
      Text(title)
        .font(.subheadline.weight(.medium))
        .lineLimit(1)
        .fixedSize(horizontal: true, vertical: false)
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .foregroundStyle(active ? Color.white : Color.primary)
        .background(active ? Color.accentColor : Color.a1TertiaryFill, in: Capsule())
    }
    .accessibilityAddTraits(active ? .isSelected : [])
  }
}

struct ProjectPicker: View {
  @Environment(AppStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  @Binding var selection: ProjectID?
  /// When set, a first row that picks no project (a private note).
  var noneLabel: String? = nil

  var body: some View {
    List {
      if let noneLabel {
        Button {
          selection = nil
          dismiss()
        } label: {
          HStack(spacing: 12) {
            Image(systemName: "lock")
              .frame(width: 28)
              .foregroundStyle(.secondary)
            Text(noneLabel).fontWeight(selection == nil ? .semibold : .regular)
            Spacer()
            if selection == nil { Image(systemName: "checkmark").foregroundStyle(Color.accentColor).fontWeight(.semibold) }
          }
        }
        .tint(.primary)
      }
      ForEach(store.orderedProjects) { project in
        Button {
          selection = project.id
          dismiss()
        } label: {
          HStack(spacing: 12) {
            ProjectBadge(project: project)
            Text(project.name).fontWeight(project.id == selection ? .semibold : .regular)
            Spacer()
            if project.id == selection { Image(systemName: "checkmark").foregroundStyle(Color.accentColor).fontWeight(.semibold) }
          }
        }
        .tint(.primary)
      }
    }
    .a1PlainListButtons()
    .navigationTitle("Elegir proyecto")
    .inlineNavigationTitle()
  }
}

struct AssigneePicker: View {
  @Environment(\.dismiss) private var dismiss
  let members: [Profile]
  @Binding var selection: UserID?

  var body: some View {
    List {
      Button {
        selection = nil
        dismiss()
      } label: {
        HStack {
          Text("Sin asignar")
          Spacer()
          if selection == nil { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
        }
      }
      ForEach(members) { m in
        Button {
          selection = m.id
          dismiss()
        } label: {
          HStack(spacing: 12) {
            Avatar(profile: m, size: 28)
            VStack(alignment: .leading) {
              Text(m.name)
              Text("@\(m.username)").font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if selection == m.id { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
          }
        }
      }
    }
    .a1PlainListButtons()
    .tint(.primary)
    .navigationTitle("Asignar a")
    .inlineNavigationTitle()
  }
}
