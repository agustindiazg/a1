import XCTest

/// End-to-end: drives the real app in the simulator against the dev server (Debug → http://localhost:3000).
/// Screenshots go to $SHOTS when set (pass TEST_RUNNER_SHOTS=/some/dir to xcodebuild).
@MainActor
final class A1UITests: XCTestCase {
  /// The app's server (Debug: :3000). Override with TEST_RUNNER_A1_TEST_SERVER when the app is built with another A1_SERVER_URL.
  let server = URL(string: ProcessInfo.processInfo.environment["A1_TEST_SERVER"] ?? "http://localhost:3000")!
  var app: XCUIApplication!

  override func setUp() async throws {
    continueAfterFailure = false
    app = XCUIApplication()
    app.launchArguments = ["-uiTestReset"]
    app.launch()
  }

  // MARK: helpers

  func shot(_ name: String) {
    let png = XCUIScreen.main.screenshot().pngRepresentation
    let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
    attachment.name = name
    attachment.lifetime = .keepAlways
    add(attachment)
    if let dir = ProcessInfo.processInfo.environment["SHOTS"] {
      try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }
  }

  func waitFor(_ element: XCUIElement, _ timeout: TimeInterval = 10, file: StaticString = #filePath, line: UInt = #line) {
    let found = element.waitForExistence(timeout: timeout)
    if !found { shot("FAIL-\(name)-line\(line)") }
    XCTAssertTrue(found, "Missing: \(element)", file: file, line: line)
  }

  /// Task rows combine their texts into one accessibility element ("Title, Hoy, …").
  func row(_ title: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
  }

  /// Signs in to a new account whose "My tasks" holds three tasks, in this order.
  func signInWithStarterTasks() async throws {
    // New tasks go on top, so the last one added comes first.
    try await signInWithTasks([["title": "Share a project"], ["title": "Right-click (or long-press)"], ["title": "Check me off ✓"]], prefix: "start")
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    if let notNow = [app.buttons["Not Now"], springboard.buttons["Not Now"]].first(where: \.exists) { notNow.tap() }
    waitFor(row("My tasks"))
  }

  /// Signs in as a new guest, skips the welcome (covered by testGuestOnboardingSkip) and creates "My tasks". Saving the
  /// account from the welcome isn't tested here: in the simulator, iOS's "strong password" AutoFill
  /// takes over the new-password field (see testLiveSyncFromAnotherDevice).
  func signInAsGuest() {
    app.buttons["Probar como invitado"].tap()
    waitFor(app.buttons["onboarding.continue"])
    app.buttons["onboarding.continue"].tap()
    waitFor(app.buttons["onboarding.skip"])
    app.buttons["onboarding.skip"].tap()
    waitFor(row("Nuevo proyecto"))
    row("Nuevo proyecto").tap()
    let name = app.textFields["Nombre del proyecto"]
    waitFor(name)
    name.tap()
    name.typeText("My tasks")
    app.buttons["Crear proyecto"].tap()
    XCTAssertTrue(name.waitForNonExistence(timeout: 5))
    // Creating a project can open it: go back to Inicio on iPhone.
    if UIDevice.current.userInterfaceIdiom != .pad, !row("Nuevo proyecto").waitForExistence(timeout: 2) {
      app.navigationBars.buttons.element(boundBy: 0).tap()
    }
    waitFor(row("My tasks"))
    Thread.sleep(forTimeInterval: 1) // let the sign-in transition settle before tapping rows
  }

  /// Swipes a row left until its "Eliminar" action shows (a synthesized swipe sometimes doesn't open it).
  func swipeToDelete(_ title: String) {
    for _ in 0..<3 {
      row(title).swipeLeft()
      if app.buttons["Eliminar"].waitForExistence(timeout: 2) { return }
    }
    waitFor(app.buttons["Eliminar"])
  }

  // MARK: tests

  /// iPhone layout (bottom dock). iPad has its own test below.
  func skipOnPad() throws {
    if UIDevice.current.userInterfaceIdiom == .pad { throw XCTSkip("iPhone layout") }
  }

  /// Bottom tab bar button by accessibility label ("Inicio", "Hoy", "Notas", "Perfil", "Nueva tarea", "Nueva nota").
  func tabBarButton(_ label: String) -> XCUIElement {
    let inBar = app.tabBars.buttons[label].firstMatch
    return inBar.exists ? inBar : app.buttons[label].firstMatch
  }

  /// Notas: write a note whose checkbox line becomes a real task in "My tasks", then check it off from the note.
  func testNotesWithTasks() throws {
    try skipOnPad()
    signInAsGuest()

    app.tabBars.buttons["Notas"].tap()
    waitFor(app.tabBars.buttons["Nueva nota"])
    app.tabBars.buttons["Nueva nota"].tap()

    let title = app.textViews["note.title"].exists ? app.textViews["note.title"] : app.textFields["note.title"]
    waitFor(title)
    let editor = app.textViews["note.editor"]
    waitFor(editor)
    // A new note starts with the cursor in the body.
    editor.typeText("Plan del finde\n- [ ] Comprar pan")
    shot("20-note-typed")
    // Saved as you type: the line becomes a task (its id stays out of sight).
    Thread.sleep(forTimeInterval: 2)
    XCTAssertFalse((editor.value as? String ?? "").contains("^t"), "task ids never show in the editor")

    // The task shows up in the private note owner's first project (the editor hides the tab bar).
    app.navigationBars.buttons.element(boundBy: 0).tap() // back to Notas (closes the keyboard)
    waitFor(app.navigationBars["Notas"])
    shot("21-notes-list")
    app.tabBars.buttons["Inicio"].tap()
    row("My tasks").tap()
    waitFor(row("Comprar pan"))
    shot("22-task-from-note")
  }

  /// A note's links: the 🔗 button lists the addresses in its text, and a pasted one is saved with the note
  /// (a sheet on iPhone, the trailing inspector on iPad).
  func testNoteLinksPanel() throws {
    signInAsGuest()
    if UIDevice.current.userInterfaceIdiom == .pad {
      XCUIDevice.shared.orientation = .landscapeLeft
      app.descendants(matching: .any)["sidebar.notes"].firstMatch.tap()
      waitFor(app.buttons["Nueva nota"].firstMatch)
      app.buttons["Nueva nota"].firstMatch.tap()
    } else {
      app.tabBars.buttons["Notas"].tap()
      waitFor(app.tabBars.buttons["Nueva nota"])
      app.tabBars.buttons["Nueva nota"].tap()
    }
    let editor = app.textViews["note.editor"]
    waitFor(editor)
    editor.typeText("Leer [el mapa](https://maps.example.com/tokyo) antes de salir")
    Thread.sleep(forTimeInterval: 1)

    app.buttons["note.links"].tap()
    let panel = app.descendants(matching: .any)["noteLinks.panel"]
    waitFor(panel)
    waitFor(app.staticTexts["En el texto"])
    waitFor(app.staticTexts["el mapa"])

    let field = app.textFields["noteLinks.field"]
    field.tap()
    field.typeText("hotel.example.com/booking\n")
    waitFor(app.staticTexts["Guardados"])
    waitFor(app.staticTexts["hotel.example.com/booking"])
    shot("35-note-links-panel")
    // Saved with the note, not written into its text.
    XCTAssertFalse((editor.value as? String ?? "").contains("hotel.example.com"))

    // Taken out with a swipe; "Deshacer" shows over the panel (on iPhone, inside its sheet) and brings it back.
    let saved = app.staticTexts["hotel.example.com/booking"]
    for _ in 0..<3 {
      saved.swipeLeft()
      if app.buttons["Quitar"].waitForExistence(timeout: 2) { break }
    }
    app.buttons["Quitar"].tap()
    // The app's own toast is there too, under the sheet on an iPhone: one of them must be reachable.
    let undos = app.buttons.matching(NSPredicate(format: "label == %@", "Deshacer"))
    waitFor(undos.firstMatch)
    shot("36-note-links-removed")
    let undo = (0..<undos.count).map { undos.element(boundBy: $0) }.first { $0.isHittable }
    XCTAssertNotNil(undo, "Deshacer can be tapped over the panel")
    undo?.tap()
    waitFor(app.staticTexts["hotel.example.com/booking"])

    // On an iPhone it's a sheet titled like the task sheet, closed with its ✕.
    if UIDevice.current.userInterfaceIdiom != .pad {
      waitFor(app.navigationBars["Links"])
      app.buttons["noteLinks.close"].tap()
      XCTAssertTrue(panel.waitForNonExistence(timeout: 5))
    }
  }

  /// A note's comments: "Comentar “línea”" keeps a payload beside the cursor's line (its id stays out of the
  /// text), the line shows a 💬 that opens it, and taking it off the line leaves it in "Sin línea".
  func testNoteCommentsPanel() throws {
    signInAsGuest()
    let pad = UIDevice.current.userInterfaceIdiom == .pad
    if pad {
      XCUIDevice.shared.orientation = .landscapeLeft
      app.descendants(matching: .any)["sidebar.notes"].firstMatch.tap()
      waitFor(app.buttons["Nueva nota"].firstMatch)
      app.buttons["Nueva nota"].firstMatch.tap()
    } else {
      app.tabBars.buttons["Notas"].tap()
      waitFor(app.tabBars.buttons["Nueva nota"])
      app.tabBars.buttons["Nueva nota"].tap()
    }
    let editor = app.textViews["note.editor"]
    waitFor(editor)
    editor.typeText("Deploy falló")
    Thread.sleep(forTimeInterval: 1)

    // Nothing to comment with until comment mode: then each line that can take one shows a 💬 in its margin.
    let add = app.buttons["note.commentAdd"]
    XCTAssertFalse(add.exists, "writing, the margin stays empty")
    if pad {
      app.buttons["note.commentMode"].tap()
    } else {
      app.buttons["Más acciones"].tap()
      app.buttons["Comentar una línea"].tap()
    }
    let bar = app.descendants(matching: .any)["note.commentModeBar"]
    waitFor(bar)
    waitFor(add)
    shot("36-note-comment-mode")
    add.tap()
    let field = app.textViews["noteComments.field"]
    waitFor(field)
    field.typeText("{\"error\": \"timeout\"}")
    // With text in it, a tap outside doesn't close it: only Cancelar or saving does.
    app.staticTexts["Privada"].tap() // above the keyboard
    XCTAssertTrue(field.waitForExistence(timeout: 2), "a tap outside keeps what's written")
    shot("37-note-comment-writing")
    app.buttons["noteComments.save"].tap()
    waitFor(app.staticTexts["Comentario agregado · Elegí otra línea"]) // for 2.5 s
    XCTAssertFalse(field.exists)
    let badge = app.buttons["note.commentBadge"]
    waitFor(badge)
    shot("38-note-comment-badge")
    // "Listo" goes back to editing: the 💬 stays on its line, the 💬+ go.
    app.buttons["note.commentModeDone"].tap()
    XCTAssertTrue(bar.waitForNonExistence(timeout: 5))
    XCTAssertFalse(add.exists)
    Thread.sleep(forTimeInterval: 2) // saved with the note
    XCTAssertFalse((editor.value as? String ?? "").contains("^c"), "comment ids never show in the editor")

    // The line's 💬 opens its comment in the panel. The comment's text is the label of the button that edits it.
    badge.tap()
    let panel = app.descendants(matching: .any)["noteComments.panel"]
    waitFor(panel)
    let payload = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "{\"error\": \"timeout\"}")).firstMatch
    waitFor(payload)

    // The panel enters comment mode too, or writes one: the cursor's line already has one, so this one has no line.
    XCTAssertTrue(app.buttons["noteComments.mode"].exists)
    app.buttons["noteComments.new"].tap()
    waitFor(field)
    field.typeText("Preguntar a ops")
    app.buttons["noteComments.save"].tap()
    waitFor(app.staticTexts["Sin línea"])
    waitFor(app.staticTexts["En el texto"])
    shot("39-note-comments-panel")

    // On an iPad, links and comments can be open together.
    if pad {
      app.buttons["note.links"].tap()
      waitFor(app.descendants(matching: .any)["noteLinks.panel"])
      XCTAssertTrue(panel.exists, "the comments stay open beside the links")
      shot("40-note-links-and-comments")
      app.buttons["note.links"].tap()
    }

    // Taken off its line, it stays with the note.
    payload.press(forDuration: 1)
    app.buttons["Quitar de la línea"].tap()
    XCTAssertTrue(app.staticTexts["En el texto"].waitForNonExistence(timeout: 5))
    XCTAssertFalse(badge.exists)
  }

  /// "+" → "Nota": a quick note in the project on screen, then "Privada" when there's no project on screen.
  func testNoteFromPlus() async throws {
    try skipOnPad()
    try await signInWithStarterTasks()

    row("My tasks").tap()
    waitFor(row("Check me off ✓"))
    tabBarButton("Nueva tarea").tap()
    waitFor(app.navigationBars["Nueva tarea"])
    app.buttons["Nota"].tap()
    waitFor(app.navigationBars["Nueva nota"])
    app.typeText("Itinerario")
    app.descendants(matching: .any)["capture.noteBody"].firstMatch.tap()
    app.typeText("Día 1: llegada")
    shot("30-capture-note")
    app.buttons["Agregar"].tap()
    waitFor(app.buttons["Abrir"]) // the "Nota creada" toast
    waitFor(row("Itinerario")) // in the project's Notas section
    shot("31-note-in-project")

    // Back on Inicio no project is on screen: the note starts private.
    app.navigationBars.buttons.element(boundBy: 0).tap()
    waitFor(row("My tasks"))
    tabBarButton("Nueva tarea").tap()
    waitFor(app.navigationBars["Nueva tarea"])
    app.buttons["Nota"].tap()
    waitFor(app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Privada")).firstMatch)
    shot("32-capture-note-private")
  }

  func testGuestFlow() async throws {
    try skipOnPad()
    try await signInWithStarterTasks()
    shot("01-projects-home")

    row("My tasks").tap()
    waitFor(row("Check me off ✓"))
    shot("02-project")

    // New task from the floating "+", due today.
    tabBarButton("Nueva tarea").tap()
    waitFor(app.navigationBars["Nueva tarea"])
    app.typeText("Comprar leche")
    app.buttons["chip.today"].tap()
    shot("03-capture")
    app.buttons["Agregar"].tap()
    // The first tap sometimes lands while the sheet is still settling and does nothing.
    if !row("Comprar leche").waitForExistence(timeout: 3), app.buttons["Agregar"].exists { app.buttons["Agregar"].tap() }
    waitFor(row("Comprar leche"))

    // Tapping a task opens its detail; only the checkbox (a wide target) checks it off.
    row("Check me off ✓").tap()
    waitFor(app.buttons["detail.close"])
    shot("04a-detail")
    // Less frequent actions live in ⋯ next to ✓.
    app.buttons["detail.more"].tap()
    waitFor(app.buttons["Eliminar tarea"])
    shot("04a-detail-menu")
    app.buttons["Agregar subtarea"].tap()
    waitFor(app.textFields["Nueva subtarea…"])
    // Add with the button, then keep going with return: the field stays focused for the next one.
    app.typeText("Pan")
    app.buttons["subtask.add"].tap()
    waitFor(app.staticTexts["Pan"])
    app.typeText("Queso\n")
    waitFor(app.staticTexts["Queso"])
    XCTAssertTrue(app.textFields["Nueva subtarea…"].value(forKey: "hasKeyboardFocus") as? Bool ?? false)
    shot("04a-detail-subtask")
    // With subtasks, the row's leading control opens them instead of checking it off: complete it from the detail.
    // The subtask field still has the keyboard up: the first tap can go to dismissing it.
    app.buttons["Completar"].firstMatch.tap()
    if app.buttons["Completar"].firstMatch.waitForExistence(timeout: 1) { app.buttons["Completar"].firstMatch.tap() }
    if app.buttons["detail.close"].waitForExistence(timeout: 1) { app.buttons["detail.close"].tap() }
    waitFor(app.staticTexts["Completadas · 1"])
    shot("04-completed")

    // Swiping left only deletes (with undo).
    row("Comprar leche").swipeLeft()
    waitFor(app.buttons["Eliminar"])
    shot("04b-swipe-delete")
    app.buttons["Eliminar"].tap()
    waitFor(app.buttons["Deshacer"])
    app.buttons["Deshacer"].tap()
    waitFor(row("Comprar leche"))

    // Long-press: the task menu.
    row("Comprar leche").press(forDuration: 1.0)
    waitFor(app.buttons["Fecha límite"])
    shot("05-task-menu")
    app.buttons["Eliminar"].tap()
    waitFor(app.buttons["Deshacer"])
    shot("06-undo")
    app.buttons["Deshacer"].tap()
    waitFor(row("Comprar leche"))

    // The project's ⋯ menu: on iPhone it holds the agent (share and settings stay in the bar), so Lista /
    // Calendario fits in the bar too.
    XCTAssertTrue(app.buttons["action.viewMode"].isHittable)
    XCTAssertTrue(app.buttons["project.settings"].isHittable)
    app.buttons["Opciones del proyecto"].tap()
    waitFor(app.buttons["Agregar portada"])
    XCTAssertTrue(app.buttons["Abrir con agente…"].exists)
    shot("07-project-menu")

    // Notion-style header: pick a cover from the ⋯ menu.
    app.buttons["Agregar portada"].tap()
    waitFor(app.buttons["Océano"])
    app.buttons["Océano"].tap()
    waitFor(app.buttons["Portada: Océano. Cambiar portada"])
    shot("07b-cover")
    // Settings: the gear in the top bar.
    app.buttons["project.settings"].tap()
    waitFor(app.navigationBars["Ajustes del proyecto"])
    shot("08-project-settings")
    app.buttons["Cancelar"].tap()

    // Share sheet.
    app.buttons["Compartir"].tap()
    waitFor(app.buttons["Crear link de invitación"])
    app.buttons["Crear link de invitación"].tap()
    waitFor(app.buttons["Copiar link"])
    shot("09-share")
    app.buttons["Listo"].tap()

    // Hoy: its tile on Inicio (the dock has no Hoy tab). Tapping Inicio twice pops My tasks to the root.
    tabBarButton("Inicio").tap()
    tabBarButton("Inicio").tap()
    let todayTile = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Hoy,")).firstMatch
    waitFor(todayTile)
    todayTile.tap()
    waitFor(row("Comprar leche"))
    shot("10-today")

    // Search: switch back to Inicio, tap Inicio again to pop My tasks to root, then tap Search.
    app.tabBars.buttons["Inicio"].tap()
    app.tabBars.buttons["Inicio"].tap()
    waitFor(app.buttons["action.search"])
    app.buttons["action.search"].tap()
    let field = app.searchFields.firstMatch
    waitFor(field)
    field.typeText("leche")
    waitFor(row("Comprar leche"))
    shot("11-search")
  }

  /// Home: swiping a project left offers Eliminar, which asks before deleting.
  /// Share extension: share a saved link from its detail, pick "A1" in the share sheet, save it to
  /// "My tasks" without opening the app, and see it arrive back in the app.
  func testShareExtensionSavesLink() throws {
    try skipOnPad()
    signInAsGuest()

    tabBarButton("Links").tap()
    app.buttons["Nuevo link"].firstMatch.tap()
    waitFor(app.textFields["link.url"])
    app.textFields["link.url"].typeText("https://example.com/compartido")
    app.buttons["Guardar link"].tap()
    let saved = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "example.com")).firstMatch
    waitFor(saved)
    saved.tap()
    waitFor(app.buttons["Compartir"])
    app.buttons["Compartir"].tap()

    // The share sheet's app row: "A1" is our extension.
    let a1 = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "A1")).firstMatch
    waitFor(a1, 15)
    shot("share-01-sheet")
    a1.tap()

    waitFor(app.navigationBars["Guardar link"], 15)
    waitFor(app.staticTexts["example.com"])
    waitFor(app.buttons["My tasks"].firstMatch)
    app.buttons["My tasks"].firstMatch.tap()
    shot("share-02-extension")
    app.buttons["Guardar"].tap()

    // The sheet closes by itself; back in the app the link is in "My tasks" (live, over the event stream).
    XCTAssertTrue(app.navigationBars["Guardar link"].waitForNonExistence(timeout: 10))
    let inProject = NSPredicate(format: "label CONTAINS %@ AND label CONTAINS %@", "example.com", "My tasks")
    waitFor(app.descendants(matching: .any).matching(inProject).firstMatch)
    shot("share-03-saved")
  }

  func image(_ caption: String) -> XCUIElement {
    app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'image.' AND label == %@", caption)).firstMatch
  }

  /// Types into the first field with this placeholder.
  func type(_ text: String, into placeholder: String) {
    let field = app.descendants(matching: .any).matching(NSPredicate(format: "placeholderValue == %@", placeholder)).firstMatch
    waitFor(field)
    field.tap()
    field.typeText(text)
  }

  /// Imágenes from empty: add one of the simulator's photos, then share it to "A1" from its detail, save it with a
  /// note, and see it arrive in the grid. Needs a server with image storage (`npm run dev:images`); skipped without it.
  func testShareExtensionSavesImage() throws {
    try skipOnPad()
    signInAsGuest()

    app.buttons["action.search"].tap()
    waitFor(row("Imágenes"))
    row("Imágenes").tap()
    waitFor(app.staticTexts["Todavía no hay imágenes"])
    Thread.sleep(forTimeInterval: 1) // the push
    XCTAssertGreaterThan(app.staticTexts["Todavía no hay imágenes"].frame.width, 100, "the empty state is readable")
    shot("images-01-empty")

    app.buttons["Nueva imagen"].firstMatch.tap()
    waitFor(app.buttons["image.choose"])
    app.buttons["image.choose"].tap()
    waitFor(app.buttons["Archivos"])
    Thread.sleep(forTimeInterval: 1)
    shot("images-02-menu")
    app.buttons["Fotos"].tap()
    let photo = app.images.matching(NSPredicate(format: "identifier == 'PXGGridLayout-Info'")).firstMatch
    waitFor(photo, 20)
    photo.tap()
    let save = app.buttons["Guardar imagen"]
    waitFor(app.buttons["image.change"], 15)
    expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: save)
    waitForExpectations(timeout: 15)
    type("Cascada", into: "Nota (opcional)")
    shot("images-02-new")
    save.tap()
    if app.staticTexts["Este servidor todavía no guarda imágenes."].waitForExistence(timeout: 3) {
      throw XCTSkip("The server has no image storage")
    }
    waitFor(image("Cascada"))

    image("Cascada").tap()
    waitFor(app.buttons["image.details"])
    waitFor(app.staticTexts["1 de 1"])
    Thread.sleep(forTimeInterval: 1)
    shot("images-03-viewer")
    app.buttons["Compartir"].tap()

    let a1 = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", "A1")).firstMatch
    waitFor(a1, 15)
    a1.tap()
    waitFor(app.navigationBars["Guardar imagen"], 15)
    waitFor(app.descendants(matching: .any)["share.image"])
    waitFor(app.buttons["My tasks"].firstMatch)
    app.buttons["My tasks"].firstMatch.tap()
    type("Desde compartir", into: "Nota (opcional)")
    shot("images-04-extension")
    app.buttons["Guardar"].tap()
    XCTAssertTrue(app.navigationBars["Guardar imagen"].waitForNonExistence(timeout: 15))

    app.buttons["Cerrar"].firstMatch.tap()
    waitFor(image("Desde compartir"))
    Thread.sleep(forTimeInterval: 1)
    shot("images-05-grid")
    goThroughImages()

    // Deleting from the long-press menu, and undoing it.
    image("Desde compartir").press(forDuration: 1)
    waitFor(app.buttons["Eliminar imagen"])
    shot("images-06-menu")
    app.buttons["Eliminar imagen"].tap()
    XCTAssertTrue(image("Desde compartir").waitForNonExistence(timeout: 5))
    app.buttons["Deshacer"].tap()
    waitFor(image("Desde compartir"))

    // Inicio shows the latest ones.
    tabBarButton("Inicio").tap()
    waitFor(app.buttons["Ver todas las imágenes (2)"])
    shot("images-07-home")

    // The one saved in "My tasks" is on the project's page; the private one isn't.
    for _ in 0..<4 where !row("My tasks").isHittable { app.swipeUp() }
    row("My tasks").tap()
    waitFor(app.buttons["Opciones del proyecto"])
    waitFor(image("Desde compartir"))
    XCTAssertFalse(image("Cascada azul").exists)
    shot("images-08-project")
  }

  /// From the grid with "Desde compartir" and "Cascada": swipe, zoom, change the note, delete, undo and close.
  func goThroughImages() {
    let picture = { (caption: String) in self.app.images.matching(NSPredicate(format: "identifier == 'image.full' AND label == %@", caption)).firstMatch }
    image("Desde compartir").tap()
    waitFor(app.staticTexts["1 de 2"])
    Thread.sleep(forTimeInterval: 1)
    app.swipeLeft()
    waitFor(app.staticTexts["2 de 2"])
    waitFor(picture("Cascada"))
    Thread.sleep(forTimeInterval: 1)
    picture("Cascada").doubleTap()
    Thread.sleep(forTimeInterval: 1)
    shot("viewer-01-zoomed")
    app.swipeRight(velocity: .slow) // zoomed in, this moves the picture
    XCTAssertTrue(app.staticTexts["2 de 2"].exists)
    picture("Cascada").doubleTap()
    Thread.sleep(forTimeInterval: 1)

    app.buttons["image.details"].tap()
    waitFor(app.navigationBars["Detalles"])
    let note = app.descendants(matching: .any)["image.caption"].firstMatch
    // Selects the word: with one tap, iOS puts the cursor before it or offers corrections.
    note.doubleTap()
    note.typeText("Cascada azul")
    shot("viewer-02-details")
    app.buttons["Listo"].firstMatch.tap()
    waitFor(picture("Cascada azul"))

    app.buttons["image.details"].tap()
    waitFor(app.buttons["Eliminar imagen"])
    app.buttons["Eliminar imagen"].tap()
    waitFor(app.staticTexts["1 de 1"])
    waitFor(picture("Desde compartir"))
    Thread.sleep(forTimeInterval: 1)
    shot("viewer-03-deleted")
    app.buttons["Deshacer"].firstMatch.tap()
    waitFor(app.staticTexts["2 de 2"])
    waitFor(picture("Cascada azul"))
    Thread.sleep(forTimeInterval: 1)
    shot("viewer-04-undone")

    // Pulling down closes it.
    app.swipeDown(velocity: .fast)
    XCTAssertTrue(app.staticTexts["2 de 2"].waitForNonExistence(timeout: 5))
    waitFor(image("Cascada azul"))
  }

  /// iPhone and iPad: a project's pictures have a view of their own, and the viewer goes through them.
  func testProjectImages() async throws {
    try await signInWithTasks([["title": "Pintar"]], images: ["Uno", "Dos", "Tres", "Cuatro", "Cinco"], prefix: "gal")
    try await openMyTasks()
    let layout = UIDevice.current.userInterfaceIdiom == .pad ? "pad" : "phone"
    waitFor(app.buttons["projectView.images"])
    app.buttons["projectView.images"].tap()
    waitFor(image("Uno"))
    try await Task.sleep(for: .seconds(1))
    shot("gallery-\(layout)-02-grid")
    image("Tres").tap()
    waitFor(app.staticTexts["3 de 5"])
    try await Task.sleep(for: .seconds(1))
    shot("gallery-\(layout)-03-viewer")
    app.swipeLeft()
    waitFor(app.staticTexts["4 de 5"])
    if app.buttons["Imagen anterior"].exists {
      app.buttons["Imagen anterior"].tap()
      waitFor(app.staticTexts["3 de 5"])
      try await Task.sleep(for: .seconds(1))
      for (key, position) in [(XCUIKeyboardKey.rightArrow, 4), (.leftArrow, 3), (.rightArrow, 4)] {
        app.typeKey(key, modifierFlags: [])
        waitFor(app.staticTexts["\(position) de 5"])
      }
    }
    try await Task.sleep(for: .seconds(1))
    app.buttons["image.details"].tap()
    waitFor(app.buttons["Eliminar imagen"])
    try await Task.sleep(for: .seconds(1))
    shot("gallery-\(layout)-04-details")
    app.buttons["Listo"].firstMatch.tap()
    XCTAssertTrue(app.buttons["Eliminar imagen"].waitForNonExistence(timeout: 5))
    if layout == "pad" {
      try await Task.sleep(for: .seconds(1))
      app.typeKey(.leftArrow, modifierFlags: []) // the keys work again after the details
      waitFor(app.staticTexts["3 de 5"])
    }
    app.buttons["Cerrar"].firstMatch.tap() // Escape closes it too, but the simulator doesn't pass it on from a test
    XCTAssertTrue(app.buttons["image.details"].waitForNonExistence(timeout: 5))
    waitFor(image("Tres"))
    try await Task.sleep(for: .seconds(1))
    shot("gallery-\(layout)-05-closed")
  }

  /// iPhone and iPad: a project's Canvas takes the whole screen, keeps images where a finger leaves them, and shows what others move.
  func testProjectCanvas() async throws {
    var laptop: URLSession?
    var projectId = 0
    try await signInWithTasks([["title": "Pintar"]], images: ["Uno", "Dos", "Tres", "Cuatro", "Cinco", "Seis"], prefix: "canvas") {
      (laptop, projectId) = ($0, $1)
    }
    func places() async throws -> [String: CGPoint] {
      let (data, _) = try await laptop!.data(from: server.appending(path: "/api/images"))
      let images = try JSONSerialization.jsonObject(with: data) as! [[String: Any]]
      return Dictionary(uniqueKeysWithValues: images.map {
        let board = $0["board"] as! [String: Double]
        return ($0["caption"] as! String, CGPoint(x: board["x"]!, y: board["y"]!))
      })
    }
    func eventually(_ what: String, _ done: ([String: CGPoint]) -> Bool) async throws {
      for _ in 0..<20 {
        if done(try await places()) { return }
        try await Task.sleep(for: .milliseconds(250))
      }
      shot("FAIL-canvas-\(what)")
      XCTFail(what)
    }
    let tile = { (caption: String) in
      self.app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'canvas.image.' AND label == %@", caption)).firstMatch
    }
    let layout = UIDevice.current.userInterfaceIdiom == .pad ? "pad" : "phone"
    try await openMyTasks()
    waitFor(app.buttons["projectView.images"])
    app.buttons["projectView.images"].tap()
    waitFor(image("Uno"))
    try await Task.sleep(for: .seconds(1))
    shot("canvas-\(layout)-01-page")
    let floating = app.buttons["images.canvas"].frame
    app.swipeUp()
    XCTAssertEqual(app.buttons["images.canvas"].frame, floating, "it floats over the images")
    try await Task.sleep(for: .seconds(1))
    shot("canvas-\(layout)-01-page-end")
    app.buttons["images.canvas"].tap()
    waitFor(tile("Seis"))
    XCTAssertFalse(app.buttons["projectView.images"].isHittable, "the app is behind it")
    try await Task.sleep(for: .seconds(1))
    shot("canvas-\(layout)-02-open")
    let before = try await places()

    // A finger that doesn't wait moves the board, not the images. To the right too: that isn't "back".
    let start = tile("Seis").frame
    let from = tile("Seis").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    from.press(forDuration: 0, thenDragTo: from.withOffset(CGVector(dx: 60, dy: 90)), withVelocity: .slow, thenHoldForDuration: 0.3)
    try await Task.sleep(for: .seconds(1))
    XCTAssertGreaterThan(tile("Seis").frame.minX, start.minX + 30)
    XCTAssertGreaterThan(tile("Seis").frame.minY, start.minY + 60)
    let unmoved = try await places()
    XCTAssertEqual(unmoved, before)

    // Holding it picks it up, and it stays where it's dropped.
    let held = tile("Seis").frame
    let grip = tile("Seis").coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
    grip.press(forDuration: 0.6, thenDragTo: grip.withOffset(CGVector(dx: 50, dy: 200)), withVelocity: .slow, thenHoldForDuration: 0.3)
    try await eventually("moved") { $0["Seis"] != before["Seis"] }
    XCTAssertEqual(tile("Seis").frame.minX, held.minX + 50, accuracy: 8)
    XCTAssertEqual(tile("Seis").frame.minY, held.minY + 200, accuracy: 8)
    let moved = try await places()
    XCTAssertEqual(moved["Uno"], before["Uno"])
    shot("canvas-\(layout)-03-moved")

    app.buttons["Deshacer"].firstMatch.tap()
    try await eventually("undone") { $0 == before }
    app.buttons["Rehacer"].firstMatch.tap()
    try await eventually("redone") { $0 == moved }

    app.pinch(withScale: 1.6, velocity: 1)
    try await Task.sleep(for: .seconds(1))
    shot("canvas-\(layout)-04-zoomed")
    app.buttons["Ver todo"].firstMatch.tap()
    try await Task.sleep(for: .seconds(1))

    // Someone else tidies up.
    let there = tile("Seis").frame
    try await post(laptop!, "/api/image-board/arrange", ["projectId": projectId])
    for _ in 0..<20 where tile("Seis").frame == there { try await Task.sleep(for: .milliseconds(200)) }
    XCTAssertNotEqual(tile("Seis").frame, there)
    try await Task.sleep(for: .seconds(1))
    shot("canvas-\(layout)-05-tidy")

    tile("Dos").tap()
    waitFor(app.buttons["image.details"])
    try await Task.sleep(for: .seconds(1))
    shot("canvas-\(layout)-06-viewer")
    app.buttons["image.close"].tap()
    XCTAssertTrue(app.buttons["image.details"].waitForNonExistence(timeout: 5))
    waitFor(tile("Dos"))
    app.buttons["Grilla"].firstMatch.tap()
    XCTAssertTrue(tile("Dos").waitForNonExistence(timeout: 5))
    try await Task.sleep(for: .seconds(1))
    shot("canvas-\(layout)-07-grid")
    app.swipeUp()
    shot("canvas-\(layout)-08-grid-scrolled")
    app.swipeDown()
    image("Uno").tap()
    waitFor(app.buttons["image.details"])
    app.buttons["image.close"].tap()
    XCTAssertTrue(app.buttons["image.details"].waitForNonExistence(timeout: 5))

    // Closing it goes back to the project, and it opens on the board, though it was left as a grid.
    app.buttons["canvas.close"].tap()
    XCTAssertTrue(app.buttons["canvas.close"].waitForNonExistence(timeout: 5))
    app.buttons["images.canvas"].tap()
    waitFor(tile("Dos"))
    app.buttons["canvas.close"].tap()
    XCTAssertTrue(app.buttons["canvas.close"].waitForNonExistence(timeout: 5))
    app.buttons["projectView.tasks"].tap()
    waitFor(row("Pintar"))
  }

  /// A new image is saved from the Canvas, in its project, and the board goes to it.
  func testAddImageOnCanvas() async throws {
    try await signInWithTasks([], images: ["Uno", "Dos"], prefix: "addimg")
    try await openMyTasks()
    waitFor(app.buttons["images.canvas"])
    app.buttons["images.canvas"].tap()
    let tiles = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'canvas.image.'"))
    waitFor(tiles.firstMatch)
    app.swipeLeft(velocity: .fast)
    app.buttons["canvas.add"].tap()
    waitFor(app.buttons["image.choose"])
    XCTAssertTrue(app.staticTexts["Visible para todos los miembros del proyecto."].exists, "it starts in the project")
    try await Task.sleep(for: .seconds(1))
    let layout = UIDevice.current.userInterfaceIdiom == .pad ? "pad" : "phone"
    shot("add-\(layout)-01-form")
    app.buttons["image.choose"].tap()
    waitFor(app.buttons["Fotos"])
    app.buttons["Fotos"].tap()
    let photo = app.images.matching(NSPredicate(format: "identifier == 'PXGGridLayout-Info'")).firstMatch
    waitFor(photo, 20)
    photo.tap()
    waitFor(app.buttons["image.change"], 15)
    await fulfillment(of: [expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: app.buttons["Guardar imagen"])], timeout: 15)
    type("Tres", into: "Nota (opcional)")
    app.buttons["Guardar imagen"].tap()
    let new = tiles.matching(NSPredicate(format: "label == 'Tres'")).firstMatch
    waitFor(new, 15)
    try await Task.sleep(for: .seconds(2))
    shot("add-\(layout)-02-added")
    XCTAssertTrue(app.windows.firstMatch.frame.contains(new.frame), "the board goes to it")
  }

  /// A project with nothing but images shows them without choosing a view: it has the Canvas too.
  func testCanvasOfOnlyImages() async throws {
    try await signInWithTasks([], images: ["Uno", "Dos"], prefix: "onlyimg") { _, _ in }
    try await openMyTasks()
    waitFor(app.buttons["images.canvas"])
    app.buttons["images.canvas"].tap()
    waitFor(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'canvas.image.'")).firstMatch)
    app.buttons["canvas.close"].tap()
    waitFor(image("Dos"))
  }

  /// All the images open the Canvas you choose: a project's, or your private images'.
  func testCanvasFromAllImages() async throws {
    try await signInWithTasks([], images: ["Uno", "Dos"], prefix: "allimg") { laptop, _ in
      try await post(laptop, "/api/projects", ["name": "Jardín"])
      let (data, _) = try await laptop.data(from: server.appending(path: "/api/state"))
      let state = try JSONSerialization.jsonObject(with: data) as! [String: Any]
      let garden = (state["projects"] as! [[String: Any]]).first { $0["name"] as? String == "Jardín" }!
      try await saveImage(laptop, "Helecho", number: 0, in: garden["id"] as! Int)
      try await saveImage(laptop, "Secreta", number: 1, in: nil)
    }
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    if let notNow = [app.buttons["Not Now"], springboard.buttons["Not Now"]].first(where: \.exists) { notNow.tap() }
    try await Task.sleep(for: .seconds(1))
    let all = app.buttons["Ver todas las imágenes (4)"]
    if UIDevice.current.userInterfaceIdiom == .pad {
      row("Imágenes").tap()
    } else {
      for _ in 0..<4 where !all.isHittable { app.swipeUp() }
      all.tap()
    }
    waitFor(image("Helecho"))
    try await Task.sleep(for: .seconds(1))
    let layout = UIDevice.current.userInterfaceIdiom == .pad ? "pad" : "phone"
    shot("allimg-\(layout)-01")
    app.buttons["images.canvas"].tap()
    waitFor(app.buttons["Jardín"].firstMatch)
    try await Task.sleep(for: .seconds(1))
    shot("allimg-\(layout)-02-menu")
    app.buttons["Jardín"].firstMatch.tap()
    let tiles = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'canvas.image.'"))
    waitFor(tiles.firstMatch)
    XCTAssertEqual(tiles.count, 1)
    XCTAssertEqual(tiles.firstMatch.label, "Helecho")
    app.buttons["canvas.close"].tap()
    waitFor(image("Uno"))
    app.buttons["images.canvas"].tap()
    waitFor(app.buttons["Privadas"].firstMatch)
    app.buttons["Privadas"].firstMatch.tap()
    waitFor(tiles.firstMatch)
    XCTAssertEqual(tiles.count, 1)
    XCTAssertEqual(tiles.firstMatch.label, "Secreta")
    app.buttons["canvas.close"].tap()
    waitFor(image("Uno"))
  }

  /// Opens "My tasks" from Inicio (or the sidebar) right after signing in.
  func openMyTasks() async throws {
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    if let notNow = [app.buttons["Not Now"], springboard.buttons["Not Now"]].first(where: \.exists) { notNow.tap() }
    waitFor(row("My tasks"))
    try await Task.sleep(for: .seconds(1)) // signing in is still settling on iPad
    row("My tasks").tap()
  }

  /// iPhone and iPad: a project with more than tasks opens as a mural, and each project reopens in the view it was left in.
  func testProjectMural() async throws {
    let pad = UIDevice.current.userInterfaceIdiom == .pad
    let layout = pad ? "pad" : "phone"
    if pad { XCUIDevice.shared.orientation = .landscapeLeft }
    let tasks = [["title": "Elegir la lámpara del living"], ["title": "Comprar pintura", "dueDate": "1"], ["title": "Medir la pared", "dueDate": "0"], ["title": "Llamar al electricista"]]
    try await signInWithTasks(tasks, images: ["Living", "Rincón"], prefix: "mural") { laptop, id in
      try await post(laptop, "/api/projects/\(id)", ["icon": "🛋️", "cover": "peach"], method: "PATCH")
      try await post(laptop, "/api/notes", ["title": "Ideas para el living", "projectId": id, "body": "Colores tierra, mucha luz indirecta y una biblioteca que llegue hasta el techo.", "tags": ["deco"]])
      try await post(laptop, "/api/links", ["url": "https://www.ikea.com/lamparas", "title": "Lámparas de pie", "projectId": id])
      try await post(laptop, "/api/links", ["url": "https://example.com/paleta", "projectId": id, "tags": ["deco"]])
      try await post(laptop, "/api/notes", ["title": "Medidas", "icon": "📐", "projectId": id, "body": "- [x] Pared norte\n- [ ] Ventana"])
    }
    try await openMyTasks()
    waitFor(app.buttons["projectView.all"])
    XCTAssertTrue(app.buttons["projectView.all"].isSelected)
    waitFor(row("Ideas para el living"))
    waitFor(row("Medir la pared"))
    XCTAssertTrue(row("Lámparas de pie").exists)
    try await Task.sleep(for: .seconds(1))
    shot("mural-\(layout)-01-all")
    app.swipeUp()
    waitFor(image("Living"))
    try await Task.sleep(for: .seconds(1))
    shot("mural-\(layout)-02-below")
    app.swipeDown(velocity: .fast)

    // Checking a task off here leaves it crossed out for a moment, then the next one comes up.
    let all = app.buttons["mural.allTasks"]
    XCTAssertEqual(all.label, "Ver todas (5)")
    app.buttons["Completar Medir la pared"].tap()
    XCTAssertTrue(app.buttons["Reabrir Medir la pared"].waitForNonExistence(timeout: 5))
    XCTAssertEqual(all.label, "Ver todas (4)")

    // One kind of thing, and a tag, which images don't have.
    app.buttons["projectView.notes"].tap()
    waitFor(row("Medidas"))
    XCTAssertFalse(all.exists)
    XCTAssertFalse(row("Lámparas de pie").exists)
    app.buttons["projectView.links"].tap()
    row("Lámparas de pie").press(forDuration: 1)
    waitFor(app.buttons["Detalles"])
    app.buttons["Detalles"].tap()
    waitFor(app.navigationBars["Detalle del link"])
    app.navigationBars["Detalle del link"].buttons.firstMatch.tap()
    XCTAssertTrue(app.navigationBars["Detalle del link"].waitForNonExistence(timeout: 5))
    app.buttons["projectView.all"].tap()
    app.buttons["tags.filter"].tap()
    app.buttons["deco"].tap()
    waitFor(app.buttons["Quitar"])
    XCTAssertFalse(row("Medidas").exists)
    XCTAssertFalse(image("Living").exists)
    shot("mural-\(layout)-03-tag")
    app.buttons["Quitar"].tap()

    // The list of tasks, as a calendar too, keeps the way back.
    all.tap()
    waitFor(app.buttons["action.viewMode"])
    XCTAssertTrue(app.buttons["projectView.tasks"].isSelected)
    waitFor(row("Llamar al electricista"))
    try await Task.sleep(for: .seconds(1))
    shot("mural-\(layout)-04-tasks")
    app.buttons["action.viewMode"].tap()
    app.buttons["Calendario"].tap()
    waitFor(app.descendants(matching: .any)["calendar.header"])
    try await Task.sleep(for: .seconds(1))
    shot("mural-\(layout)-05-calendar")
    app.buttons["projectView.all"].tap()
    waitFor(all)
    XCTAssertFalse(app.buttons["action.viewMode"].exists)

    // It opens where it was left, also after closing the app.
    app.buttons["projectView.notes"].tap()
    app.terminate()
    app.launchArguments = ["-a1.theme", "dark"]
    app.launch()
    // The iPhone opens the last project by itself.
    if !app.buttons["projectView.notes"].waitForExistence(timeout: 5) { row("My tasks").tap() }
    waitFor(app.buttons["projectView.notes"])
    XCTAssertTrue(app.buttons["projectView.notes"].isSelected)
    app.buttons["projectView.all"].tap()
    try await Task.sleep(for: .seconds(1))
    shot("mural-\(layout)-06-dark")
  }

  /// iPhone and iPad: an empty project offers all it can hold, and so does "+", which on Inicio is beside the titles.
  func testAddToEmptyProject() throws {
    signInAsGuest()
    let pad = UIDevice.current.userInterfaceIdiom == .pad
    let layout = pad ? "pad" : "phone"
    if !pad {
      shot("add-phone-01-home")
      app.buttons["Nuevo proyecto"].firstMatch.tap()
      waitFor(app.textFields["Nombre del proyecto"])
      app.buttons["Cancelar"].firstMatch.tap()
      XCTAssertTrue(app.textFields["Nombre del proyecto"].waitForNonExistence(timeout: 5))
      Thread.sleep(forTimeInterval: 1)
    }
    row("My tasks").tap()
    for title in ["Tarea", "Nota", "Link", "Imagen"] { waitFor(app.buttons["empty.\(title)"]) }
    Thread.sleep(forTimeInterval: 1)
    shot("add-\(layout)-02-empty")

    app.buttons["empty.Link"].tap()
    waitFor(app.navigationBars["Nuevo link"])
    app.buttons["Cancelar"].firstMatch.tap()
    XCTAssertTrue(app.navigationBars["Nuevo link"].waitForNonExistence(timeout: 5))
    app.buttons["empty.Imagen"].tap()
    waitFor(app.buttons["image.choose"])
    app.buttons["Cancelar"].firstMatch.tap()
    XCTAssertTrue(app.buttons["image.choose"].waitForNonExistence(timeout: 5))

    // The task's form becomes the image's and back, with what was typed.
    app.buttons["empty.Tarea"].tap()
    let kinds = app.descendants(matching: .any)["capture.kind"].firstMatch
    waitFor(kinds)
    // The selector has a row of its own: squeezed between the top bar's buttons, "Imagen" touched the edge.
    XCTAssertGreaterThanOrEqual(kinds.buttons["Imagen"].frame.width, 80)
    app.typeText("Comprar pintura")
    // Within "+", the four kinds share one sheet height: "Imagen" doesn't drop to half.
    let sheetTop = kinds.frame.minY
    kinds.buttons["Imagen"].tap()
    waitFor(app.buttons["image.choose"])
    Thread.sleep(forTimeInterval: 0.6)
    XCTAssertEqual(kinds.frame.minY, sheetTop, accuracy: 1)
    XCTAssertTrue(row("Guardar en").label.contains("My tasks"))
    Thread.sleep(forTimeInterval: 1)
    shot("add-\(layout)-03-image")
    kinds.buttons["Tarea"].tap()
    waitFor(app.textFields["Título"].exists ? app.textFields["Título"] : app.textFields["¿Qué querés hacer?"])
    app.typeText(" azul")
    shot("add-\(layout)-04-task")
    app.buttons["Agregar"].tap()
    waitFor(row("Comprar pintura azul"))
    XCTAssertFalse(app.buttons["empty.Tarea"].exists)

    // With only tasks it's the list, which stays when it gets a note; the note brings the other views.
    XCTAssertFalse(app.buttons["projectView.all"].exists)
    Thread.sleep(forTimeInterval: 1)
    shot("add-\(layout)-05-only-tasks")
    app.buttons["addMore.Nota"].tap()
    waitFor(app.textViews["note.editor"])
    app.navigationBars.buttons.element(boundBy: pad ? 1 : 0).tap()
    waitFor(app.buttons["projectView.tasks"])
    XCTAssertTrue(app.buttons["projectView.tasks"].isSelected)
    XCTAssertFalse(app.buttons["addMore.Nota"].exists)
    shot("add-\(layout)-06-with-note")
  }

  /// A picture copied in another app (with its page's address, as Safari does) is pasted into "Nueva imagen".
  /// Needs a server with image storage, like the test above.
  func testPasteImage() throws {
    try skipOnPad()
    let picture = UIGraphicsImageRenderer(size: CGSize(width: 300, height: 200)).pngData { context in
      UIColor.systemTeal.setFill()
      context.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
    }
    UIPasteboard.general.items = [["public.png": picture, "public.url": URL(string: "https://example.com/foto")!]]
    signInAsGuest()

    app.buttons["action.search"].tap()
    waitFor(row("Imágenes"))
    row("Imágenes").tap()
    waitFor(app.staticTexts["Todavía no hay imágenes"])
    Thread.sleep(forTimeInterval: 1) // the push
    app.buttons["Nueva imagen"].firstMatch.tap()

    let paste = app.buttons.matching(NSPredicate(format: "label IN {'Pegar', 'Paste'}")).firstMatch
    waitFor(paste)
    Thread.sleep(forTimeInterval: 1) // iOS ignores a paste button that is still moving
    shot("paste-01-sheet")
    paste.tap()
    let save = app.buttons["Guardar imagen"]
    expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: save)
    waitForExpectations(timeout: 15)
    type("Pegada", into: "Nota (opcional)")
    shot("paste-02-ready")
    save.tap()
    if app.staticTexts["Este servidor todavía no guarda imágenes."].waitForExistence(timeout: 3) {
      throw XCTSkip("The server has no image storage")
    }
    waitFor(image("Pegada"))
    shot("paste-03-grid")

    // The same from the "+" of a project: one tap on "Pegar", and it's saved in that project.
    tabBarButton("Inicio").tap()
    for _ in 0..<4 where !row("My tasks").isHittable { app.swipeUp() }
    row("My tasks").tap()
    waitFor(app.buttons["Opciones del proyecto"])
    Thread.sleep(forTimeInterval: 1)
    tabBarButton("Nueva tarea").tap()
    waitFor(app.staticTexts["Imagen copiada"])
    Thread.sleep(forTimeInterval: 1)
    shot("paste-04-plus")
    paste.tap()
    waitFor(app.navigationBars["Nueva imagen"])
    expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: save)
    waitForExpectations(timeout: 15)
    type("Desde el más", into: "Nota (opcional)")
    shot("paste-05-from-plus")
    save.tap()
    waitFor(image("Desde el más"))
    shot("paste-06-project")

    // From "Imagen" in "+": becoming a task and back keeps the picture and its note, and it can be taken out.
    Thread.sleep(forTimeInterval: 1)
    tabBarButton("Nueva tarea").tap()
    let kinds = app.descendants(matching: .any)["capture.kind"].firstMatch
    waitFor(kinds)
    kinds.buttons["Imagen"].tap()
    waitFor(app.buttons["image.choose"])
    waitFor(paste)
    Thread.sleep(forTimeInterval: 1)
    shot("paste-07-empty")
    paste.tap()
    waitFor(app.buttons["image.change"], 15)
    type("Sigue acá", into: "Nota (opcional)")
    kinds.buttons["Tarea"].tap()
    XCTAssertTrue(app.buttons["image.change"].waitForNonExistence(timeout: 5))
    kinds.buttons["Imagen"].tap()
    waitFor(app.buttons["image.change"])
    XCTAssertTrue(app.descendants(matching: .any).matching(NSPredicate(format: "value == 'Sigue acá'")).firstMatch.exists)
    Thread.sleep(forTimeInterval: 1)
    shot("paste-08-kept")
    app.buttons["image.change"].tap()
    waitFor(app.buttons["Quitar imagen"])
    Thread.sleep(forTimeInterval: 1)
    shot("paste-09-change")
    app.buttons["Quitar imagen"].tap()
    waitFor(app.buttons["image.choose"])
    app.buttons["Cancelar"].firstMatch.tap()
    XCTAssertTrue(app.buttons["image.choose"].waitForNonExistence(timeout: 5))

    // Without a picture copied, "+" is as always.
    UIPasteboard.general.items = []
    tabBarButton("Nueva tarea").tap()
    waitFor(app.descendants(matching: .any)["capture.kind"])
    XCTAssertFalse(app.staticTexts["Imagen copiada"].exists)
  }

  /// "Abrir con agente" from the ✨ on the project's top bar: the agents to open, and copying the prompt instead.
  /// Opening an agent leaves the app, so the test stops at the sheet.
  func testOpenWithAgent() async throws {
    try skipOnPad()
    try await signInWithStarterTasks()
    row("My tasks").tap()
    waitFor(row("Check me off ✓"))
    waitFor(app.buttons["action.agent"])
    shot("agent-toolbar")
    app.buttons["action.agent"].tap()
    waitFor(app.navigationBars["Abrir con agente"])
    waitFor(app.buttons["agent.claude"])
    XCTAssertTrue(app.buttons["agent.chatgpt"].exists)
    XCTAssertFalse(app.buttons["agent.codex"].exists) // Mac only
    // A guest has no agents connected.
    waitFor(app.staticTexts["Sin conectar"].firstMatch)
    app.descendants(matching: .any)["agent.request"].firstMatch.tap()
    app.typeText("Ordená las tareas por prioridad")
    shot("agent-sheet")
    app.buttons["agent.copy"].tap()
    waitFor(app.staticTexts["Prompt copiado"])
  }

  /// Manual order: long-press a task and drag it to another place in the project.
  func testReorderTasks() async throws {
    try skipOnPad()
    try await signInWithStarterTasks()
    row("My tasks").tap()
    let titles = ["Check me off ✓", "Right-click (or long-press)", "Share a project"]
    for t in titles { waitFor(row(t)) }
    func order() -> [String] { titles.sorted { row($0).frame.minY < row($1).frame.minY } }
    let before = order()
    shot("reorder-01-before")

    // The last one to the top.
    let last = row(before[2]), first = row(before[0])
    last.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      .press(forDuration: 0.8, thenDragTo: first.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)))
    try await Task.sleep(for: .seconds(1))
    shot("reorder-02-after")
    let after = order()
    XCTAssertEqual(after, [before[2], before[0], before[1]])

    // Still in that order after reopening the project (it was saved).
    app.navigationBars.buttons.element(boundBy: 0).tap()
    waitFor(row("My tasks"))
    row("My tasks").tap()
    for t in titles { waitFor(row(t)) }
    try await Task.sleep(for: .seconds(1))
    XCTAssertEqual(order(), after)
  }

  /// Selection mode: pick two tasks, drag one of them and the other comes along; then the bar's Orden.
  func testReorderSeveralTasks() async throws {
    try skipOnPad()
    try await signInWithStarterTasks()
    row("My tasks").tap()
    let titles = ["Check me off ✓", "Right-click (or long-press)", "Share a project"]
    for t in titles { waitFor(row(t)) }
    func order() -> [String] { titles.sorted { row($0).frame.minY < row($1).frame.minY } }
    let before = order()

    app.buttons["Opciones del proyecto"].tap()
    app.buttons["Seleccionar tareas"].tap()
    waitFor(app.buttons["selection.done"])
    row(before[1]).tap()
    row(before[2]).tap()
    waitFor(app.staticTexts["2 seleccionadas"])
    shot("multi-01-picked")

    // Drag the last picked one onto the top of the list: both picked ones end up there, in their order.
    // By its ≡ handle at the trailing edge (in selection mode `row` finds the circle, whose label is the title).
    let origin = app.coordinate(withNormalizedOffset: .zero)
    func handle(_ title: String, dy: CGFloat = 0) -> XCUICoordinate {
      origin.withOffset(CGVector(dx: app.frame.maxX - 28, dy: row(title).frame.midY + dy))
    }
    shot("multi-01b-handles")
    handle(before[2]).press(
      forDuration: 0.5, thenDragTo: handle(before[0], dy: -row(before[0]).frame.height * 0.3),
      withVelocity: .slow, thenHoldForDuration: 0.5
    )
    try await Task.sleep(for: .seconds(1.5))
    shot("multi-02-dragged")
    XCTAssertEqual(order(), [before[1], before[2], before[0]])

    // Orden ▸ Al final puts them back at the bottom, still picked.
    app.buttons["Orden"].tap()
    app.buttons["Al final"].tap()
    try await Task.sleep(for: .seconds(1))
    XCTAssertEqual(order(), before)
    XCTAssertTrue(app.staticTexts["2 seleccionadas"].exists)

    app.buttons["selection.done"].tap()
    XCTAssertTrue(tabBarButton("Inicio").waitForExistence(timeout: 5))
  }

  /// Selection mode's Tags: a new tag lands on every picked task; one only some have is offered to the rest.
  func testTagSeveralTasks() async throws {
    try skipOnPad()
    try await signInWithStarterTasks()
    row("My tasks").tap()
    let titles = ["Check me off ✓", "Right-click (or long-press)", "Share a project"]
    for t in titles { waitFor(row(t)) }

    app.buttons["Opciones del proyecto"].tap()
    app.buttons["Seleccionar tareas"].tap()
    waitFor(app.buttons["selection.done"])
    row(titles[0]).tap()
    row(titles[1]).tap()
    let tags = app.buttons["selection.tags"]
    tags.tap()
    app.buttons["Nuevo tag…"].tap()
    waitFor(app.navigationBars["Nuevo tag"])
    app.typeText("Casa")
    app.buttons["Crear"].tap()
    waitFor(app.staticTexts["2 seleccionadas"])
    tags.tap()
    waitFor(app.buttons["Quitar tag Casa"])
    shot("multitag-01-all")
    app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()

    // With a third task picked the tag is only on some: tapping it adds it there too.
    row(titles[2]).tap()
    waitFor(app.staticTexts["3 seleccionadas"])
    tags.tap()
    waitFor(app.buttons["Agregar tag Casa a todas"])
    shot("multitag-02-some")
    app.buttons["Agregar tag Casa a todas"].tap()
    tags.tap()
    waitFor(app.buttons["Quitar tag Casa"])
    app.buttons["Quitar tag Casa"].tap()
    XCTAssertTrue(app.staticTexts["3 seleccionadas"].exists)
    tags.tap()
    waitFor(app.buttons["Nuevo tag…"])
    XCTAssertFalse(app.buttons["Quitar tag Casa"].exists)
    XCTAssertFalse(app.buttons["Agregar tag Casa a todas"].exists)
    shot("multitag-03-removed")
  }

  func testSwipeDeleteProjectFromHome() throws {
    try skipOnPad()
    signInAsGuest()
    swipeToDelete("My tasks")
    shot("home-swipe-delete")
    app.buttons["Eliminar"].tap()
    waitFor(app.buttons["Eliminar proyecto"])
    shot("home-swipe-confirm")
    app.buttons["Eliminar proyecto"].tap()
    XCTAssertTrue(row("My tasks").waitForNonExistence(timeout: 5))
  }

  /// The welcome after "Probar como invitado": features, then "Ahora no" lands in the app, still a guest.
  func testGuestOnboardingSkip() throws {
    app.buttons["Probar como invitado"].tap()
    waitFor(app.staticTexts["Tu cuenta está lista."])
    waitFor(app.staticTexts["Compartí y asigná"])
    shot("onboarding-1-features")
    // iPhone and iPad get Siri where the Mac gets keyboard shortcuts.
    app.swipeUp()
    waitFor(app.staticTexts["Anotá con Siri"])
    XCTAssertFalse(app.staticTexts["Pensado para el teclado"].exists)
    shot("onboarding-1b-siri")
    app.buttons["onboarding.continue"].tap()
    waitFor(app.staticTexts["Reclamá tu usuario."])
    XCTAssertFalse(app.buttons["onboarding.save"].isEnabled, "nothing typed yet")
    shot("onboarding-2-claim")
    app.buttons["onboarding.skip"].tap()
    waitFor(row("Nuevo proyecto"))
  }

  func testProfileTab() throws {
    try skipOnPad()
    signInAsGuest()
    app.tabBars.buttons["Perfil"].tap()
    waitFor(app.buttons["Guardar cuenta"])
    XCTAssertFalse(app.tabBars.buttons["Nueva tarea"].exists, "Perfil swaps + for Settings shortcut")
    waitFor(app.tabBars.buttons["Configuración"])
    shot("12-profile")
    app.tabBars.buttons["Configuración"].tap()
    waitFor(app.navigationBars["Configuración"])
    shot("13-settings")
    app.navigationBars.buttons.firstMatch.tap() // back to Perfil
    app.buttons["Editar perfil"].tap()
    waitFor(app.navigationBars["Editar perfil"])
  }

  /// iPad: sidebar with the views and projects, the selected one beside it; sheets as centered forms.
  func testIPadSidebar() throws {
    guard UIDevice.current.userInterfaceIdiom == .pad else { throw XCTSkip("iPad layout") }
    XCUIDevice.shared.orientation = .landscapeLeft
    signInAsGuest()
    shot("p-01-sidebar-today")

    row("My tasks").tap()
    waitFor(app.buttons["action.newTask"])
    shot("p-02-project")

    app.buttons["action.newTask"].tap()
    waitFor(app.navigationBars["Nueva tarea"])
    app.typeText("Comprar leche")
    app.buttons["chip.today"].tap()
    shot("p-03-capture")
    app.buttons["Agregar"].tap()
    waitFor(row("Comprar leche"))

    row("Comprar leche").press(forDuration: 1.0)
    waitFor(app.buttons["Fecha límite"])
    shot("p-04-task-menu")
    app.buttons["Editar"].tap()
    waitFor(app.buttons["detail.close"])
    shot("p-05-detail-inspector")
    app.buttons["detail.close"].tap()

    app.descendants(matching: .any)["sidebar.today"].firstMatch.tap()
    waitFor(row("Comprar leche"))
    shot("p-06-today")

    app.descendants(matching: .any)["sidebar.search"].firstMatch.tap()
    let field = app.searchFields.firstMatch
    waitFor(field)
    field.tap()
    field.typeText("leche")
    waitFor(row("Comprar leche"))
    shot("p-07-search")

    app.buttons["sidebar.profile"].tap()
    waitFor(app.buttons["Guardar cuenta"])
    shot("p-08-profile")

    XCUIDevice.shared.orientation = .portrait
    row("My tasks").waitForExistence(timeout: 2) ? row("My tasks").tap() : ()
    Thread.sleep(forTimeInterval: 1)
    shot("p-09-portrait")
  }

  /// Signs in through the app, then writes as the same user from "another device" (this test runner, over
  /// HTTP) and checks the change shows up in the app live, with no refresh.
  func testLiveSyncFromAnotherDevice() async throws {
    let username = "ui_\(UUID().uuidString.prefix(8).lowercased())"
    let password = "correct horse"

    // The account is created over HTTP: in the simulator, iOS's "strong password" AutoFill takes
    // over a new-password field and typing into it doesn't reach the app. Sign-in is through the UI.
    let laptop = URLSession(configuration: .ephemeral)
    try await post(laptop, "/api/signup", ["username": username, "password": password])

    waitFor(app.textFields["Usuario"])
    app.textFields["Usuario"].tap()
    app.textFields["Usuario"].typeText(username)
    app.secureTextFields["Contraseña"].tap()
    app.secureTextFields["Contraseña"].typeText(password)
    app.buttons["Iniciar sesión"].tap()

    // iOS offers to save the password; dismiss it.
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    waitFor(row("My tasks"))
    // The prompt can take several seconds to show up, and it can come after a first tap.
    func dismissSavePassword(within seconds: Int) async throws {
      for _ in 0..<(seconds * 2) {
        if let notNow = [app.buttons["Not Now"], springboard.buttons["Not Now"]].first(where: \.exists) {
          notNow.tap()
          return
        }
        try await Task.sleep(for: .milliseconds(500))
      }
    }
    try await dismissSavePassword(within: 10)
    row("My tasks").tap()
    if !app.buttons["Opciones del proyecto"].waitForExistence(timeout: 3) {
      try await dismissSavePassword(within: 5)
      row("My tasks").tap()
    }
    waitFor(app.buttons["Opciones del proyecto"])
    try await Task.sleep(for: .seconds(1)) // let the event stream connect

    // "Laptop": the test runner's own session (cookie jar) for the same user.
    let (stateData, _) = try await laptop.data(from: server.appending(path: "/api/state"))
    let state = try JSONSerialization.jsonObject(with: stateData) as! [String: Any]
    let projectId = ((state["projects"] as! [[String: Any]]).first!["id"] as! Int)

    let status = try await post(laptop, "/api/projects/\(projectId)/tasks", ["title": "Desde la laptop"])
    XCTAssertEqual(status, 201)

    waitFor(row("Desde la laptop"), 5)
    shot("14-live-from-laptop")
  }

  /// Signs up a new user over HTTP with `seed` tasks in their first project (`dueDate` as a day offset from
  /// today, e.g. "+0"), then signs in to the app as them.
  func signInWithTasks(
    _ seed: [[String: String]], images: [String] = [], prefix: String,
    more: (_ laptop: URLSession, _ projectId: Int) async throws -> Void = { _, _ in }
  ) async throws {
    let username = "\(prefix)_\(UUID().uuidString.prefix(8).lowercased())"
    let password = "correct horse"
    let laptop = URLSession(configuration: .ephemeral)
    try await post(laptop, "/api/signup", ["username": username, "password": password])
    let (stateData, _) = try await laptop.data(from: server.appending(path: "/api/state"))
    let state = try JSONSerialization.jsonObject(with: stateData) as! [String: Any]
    let projectId = ((state["projects"] as! [[String: Any]]).first!["id"] as! Int)
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyy-MM-dd"
    for var body in seed {
      if let offset = body["dueDate"].flatMap({ Int($0) }) {
        body["dueDate"] = f.string(from: Calendar.current.date(byAdding: .day, value: offset, to: .now)!)
      }
      try await post(laptop, "/api/projects/\(projectId)/tasks", body)
    }
    for (i, caption) in images.enumerated() { try await saveImage(laptop, caption, number: i, in: projectId) }
    try await more(laptop, projectId)

    waitFor(app.textFields["Usuario"])
    app.textFields["Usuario"].tap()
    app.textFields["Usuario"].typeText(username)
    app.secureTextFields["Contraseña"].tap()
    app.secureTextFields["Contraseña"].typeText(password)
    app.buttons["Iniciar sesión"].tap()
    waitFor(row("Próximos"))
    try await Task.sleep(for: .seconds(4))
  }

  /// Saves a drawn picture from another device. Skips the test if the server has no image storage.
  func saveImage(_ device: URLSession, _ caption: String, number: Int, in projectId: Int?) async throws {
    let size = number % 2 == 0 ? CGSize(width: 900, height: 600) : CGSize(width: 500, height: 1000)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let bytes = UIGraphicsImageRenderer(size: size, format: format).jpegData(withCompressionQuality: 0.8) { context in
      UIColor(hue: CGFloat(number) / 8, saturation: 0.6, brightness: 0.8, alpha: 1).setFill()
      context.fill(CGRect(origin: .zero, size: size))
      UIColor.white.setFill()
      context.fill(CGRect(x: 40, y: 40, width: 120, height: 120))
    }
    func json(_ path: String, _ body: [String: Any]) async throws -> (Int, [String: Any]) {
      var request = URLRequest(url: server.appending(path: path))
      request.httpMethod = "POST"
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
      let (data, response) = try await device.data(for: request)
      return ((response as! HTTPURLResponse).statusCode, try JSONSerialization.jsonObject(with: data) as! [String: Any])
    }
    let (status, reserved) = try await json("/api/images", [
      "contentType": "image/jpeg", "bytes": bytes.count, "width": Int(size.width), "height": Int(size.height),
      "caption": caption, "projectId": projectId.map { $0 as Any } ?? NSNull(),
    ])
    if status == 503 { throw XCTSkip("The server has no image storage") }
    XCTAssertEqual(status, 201)
    let upload = reserved["upload"] as! [String: Any]
    var put = URLRequest(url: URL(string: upload["url"] as! String)!)
    put.httpMethod = "PUT"
    for (name, value) in upload["headers"] as! [String: String] { put.setValue(value, forHTTPHeaderField: name) }
    _ = try await URLSession.shared.upload(for: put, from: bytes)
    let done = try await json("/api/images/\((reserved["image"] as! [String: Any])["id"] as! Int)/complete", [:])
    XCTAssertEqual(done.0, 200)
  }

  /// Opens Próximos from Inicio (dismissing iOS's "Not Now" prompts on the way).
  func openUpcoming() {
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    if let notNow = [app.buttons["Not Now"], springboard.buttons["Not Now"]].first(where: \.exists) { notNow.tap() }
    for _ in 0..<3 where !app.buttons["action.viewMode"].exists {
      if let notNow = [app.buttons["Not Now"], springboard.buttons["Not Now"]].first(where: \.exists) { notNow.tap() }
      app.staticTexts["Próximos"].firstMatch.tap()
      _ = app.buttons["action.viewMode"].waitForExistence(timeout: 3)
    }
    waitFor(app.buttons["action.viewMode"])
  }

  /// Switches the open view to its calendar (the choice is saved on the device: only when it's still the list).
  func showAsCalendar() {
    if app.buttons["action.viewMode"].value as? String == "Lista" {
      app.buttons["action.viewMode"].tap()
      waitFor(app.buttons["Calendario"])
      app.buttons["Calendario"].tap()
    }
    waitFor(app.buttons["calendar.month"])
  }

  /// The first element on screen whose label starts with `title` (the calendar keeps neighbouring days loaded).
  func visibleRow(_ title: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", title))
      .allElementsBoundByIndex.first(where: { $0.isHittable })
      ?? app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", title)).firstMatch
  }

  /// Próximos as a calendar: the week strip, the month, scheduling an undated task with a swipe, and
  /// adding a task to another day.
  func testPlanCalendar() async throws {
    try skipOnPad()
    try await signInWithTasks([
      ["title": "Revisar propuesta", "dueDate": "0", "dueTime": "10:00"],
      ["title": "Llamar al contador", "dueDate": "0"],
      ["title": "Pagar alquiler", "dueDate": "-2"],
      ["title": "Reunión de equipo", "dueDate": "1", "dueTime": "09:30"],
      ["title": "Preparar demo", "dueDate": "2"],
      ["title": "Enviar factura", "dueDate": "4"],
      ["title": "Comprar regalo"],
      ["title": "Leer informe Q4"],
      ["title": "Ordenar escritorio"],
    ], prefix: "cal")
    openUpcoming()
    shot("cal-01-list")
    showAsCalendar()
    shot("cal-02-week-today")

    // Each day is a page and its neighbours are loaded too, so look only at what's on screen.
    func visible(_ query: XCUIElementQuery) -> XCUIElement {
      query.allElementsBoundByIndex.first(where: { $0.isHittable }) ?? query.firstMatch
    }
    // Swipes the day sideways just under the week strip, on the day's title rather than a task.
    func swipeDay(toNext: Bool) {
      let header = app.otherElements["calendar.header"]
      let start = header.coordinate(withNormalizedOffset: CGVector(dx: toNext ? 0.85 : 0.15, dy: 1))
        .withOffset(CGVector(dx: 0, dy: 24))
      start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: toNext ? -250 : 250, dy: 0)),
                  withVelocity: .fast, thenHoldForDuration: 0)
    }

    // Swipe an undated task right: it goes to the selected day (the row's swipe wins over the day pager).
    visibleRow("Ordenar escritorio").swipeRight()
    waitFor(app.buttons["calendar.schedule"])
    visible(app.buttons.matching(identifier: "calendar.schedule")).tap() // a synthesized swipe reveals the action but doesn't full-swipe
    try await Task.sleep(for: .seconds(1))
    shot("cal-03-scheduled")
    waitFor(row("Sin fecha · 2"), 3)

    // Pull the week strip down to open the month, push it up to close it.
    app.otherElements["calendar.header"].swipeDown()
    waitFor(app.buttons["Mes siguiente"], 3)
    shot("cal-04-month")
    app.otherElements["calendar.header"].swipeUp()
    try await Task.sleep(for: .seconds(1))
    XCTAssertFalse(app.buttons["Mes siguiente"].exists)

    // Pick tomorrow in the strip and add a task to it inline. (Dragging a task onto a day isn't covered:
    // XCUITest's synthesized press-and-drag doesn't start a drag session on a List row with a context menu.)
    app.otherElements["calendar.header"].descendants(matching: .any)
      .matching(NSPredicate(format: "label == %@", "Mañana")).firstMatch.tap()
    try await Task.sleep(for: .seconds(1))
    XCTAssertTrue(visibleRow("Reunión de equipo").isHittable)
    visible(app.textFields.matching(identifier: "calendar.add")).tap()
    app.typeText("Comprar pasajes\n")
    waitFor(row("Comprar pasajes"))
    XCTAssertTrue(visibleRow("Comprar pasajes").isHittable)
    shot("cal-05-tomorrow")

    // Swipe the day sideways: the day after, then back.
    swipeDay(toNext: true)
    try await Task.sleep(for: .seconds(1))
    XCTAssertTrue(visibleRow("Preparar demo").isHittable)
    XCTAssertFalse(visibleRow("Comprar pasajes").isHittable)
    shot("cal-06-swiped-next")
    // A swipe on a task still opens its own actions instead of turning the page.
    visibleRow("Leer informe Q4").swipeLeft()
    waitFor(app.buttons["Eliminar"], 3)
    XCTAssertTrue(visibleRow("Preparar demo").isHittable)
    shot("cal-07-swipe-on-row")
    // A tap closes the actions; then back to tomorrow.
    app.otherElements["calendar.header"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1))
      .withOffset(CGVector(dx: 0, dy: 24)).tap()
    try await Task.sleep(for: .seconds(0.5))
    swipeDay(toNext: false)
    try await Task.sleep(for: .seconds(1))
    XCTAssertTrue(visibleRow("Reunión de equipo").isHittable)
    XCTAssertFalse(visibleRow("Preparar demo").isHittable)
    shot("cal-08-swiped-back")
  }

  /// The device's calendar events in Próximos (made-up ones with `-uiTestAgenda`, so no permission prompt):
  /// merged with the timed tasks by hour, then as their own section, a calendar hidden and the agenda turned off,
  /// all from Ajustes › Calendario.
  func testAgenda() async throws {
    try skipOnPad()
    app.terminate()
    app.launchArguments = ["-uiTestReset", "-uiTestAgenda"]
    app.launch()
    try await signInWithTasks([
      ["title": "Pagar luz", "dueDate": "0", "dueTime": "09:00"],
      ["title": "Revisar propuesta", "dueDate": "0", "dueTime": "11:00"],
      ["title": "Llamar al contador", "dueDate": "0"],
      ["title": "Ordenar escritorio"],
    ], prefix: "agenda")

    // Hoy (sorted Manual): the events in a section of their own, above the tasks.
    XCUIDevice.shared.system.open(URL(string: "a1://today")!)
    if springboard.buttons["Open"].waitForExistence(timeout: 2) { springboard.buttons["Open"].tap() }
    waitFor(app.staticTexts["Agenda"])
    if springboard.buttons["Not Now"].waitForExistence(timeout: 2) { dismissSystemAlerts() }
    XCTAssertLessThan(visibleRow("Revisión con cliente").frame.minY, visibleRow("Pagar luz").frame.minY)
    shot("agenda-01-today")

    // Hoy sorted by Hora: mixed by hour like a day in Próximos.
    // The menu can miss a tap while the password alert is still fading out.
    for _ in 0..<3 where !app.buttons["Hora"].exists {
      app.buttons["action.sort"].tap()
      _ = app.buttons["Hora"].waitForExistence(timeout: 2)
    }
    app.buttons["Hora"].tap()
    waitFor(app.staticTexts["Sin hora"])
    XCTAssertFalse(app.staticTexts["Agenda"].exists)
    let todayByHour = ["Cumpleaños de Sofi", "Pagar luz", "Daily del estudio", "Revisar propuesta", "Revisión con cliente", "Llamar al contador"]
    let todayYs = todayByHour.map { visibleRow($0).frame.minY }
    XCTAssertEqual(todayYs, todayYs.sorted(), "order: \(zip(todayByHour, todayYs).map { "\($0) \($1)" })")
    shot("agenda-02-today-by-hour")

    tabBarButton("Inicio").tap()
    openUpcoming()
    showAsCalendar()

    // Por hora (the default): the all-day event, then events and timed tasks by time, then the rest.
    waitFor(app.staticTexts["Sin hora"])
    let byHour = ["Cumpleaños de Sofi", "Pagar luz", "Daily del estudio", "Revisar propuesta", "Revisión con cliente", "Llamar al contador"]
    let ys = byHour.map { visibleRow($0).frame.minY }
    XCTAssertEqual(ys, ys.sorted(), "order: \(zip(byHour, ys).map { "\($0) \($1)" })")
    shot("agenda-03-by-hour")

    // Ajustes › Calendario: events in their own section, and without the Trabajo calendar.
    tabBarButton("Perfil").tap()
    waitFor(app.tabBars.buttons["Configuración"])
    app.tabBars.buttons["Configuración"].tap()
    waitFor(app.buttons["settings.calendar"])
    app.buttons["settings.calendar"].tap()
    waitFor(app.switches["agenda.toggle"])
    row("Agenda aparte").tap()
    row("Trabajo").tap()
    shot("agenda-04-settings")

    tabBarButton("Inicio").tap()
    openUpcoming()
    waitFor(app.staticTexts["Agenda"])
    XCTAssertTrue(visibleRow("Cumpleaños de Sofi").exists)
    XCTAssertFalse(visibleRow("Daily del estudio").exists)
    XCTAssertFalse(app.staticTexts["Sin hora"].exists)
    XCTAssertLessThan(visibleRow("Cumpleaños de Sofi").frame.minY, visibleRow("Pagar luz").frame.minY)
    shot("agenda-05-separate")

    // Turned off: Plan is back to tasks only.
    tabBarButton("Perfil").tap()
    waitFor(app.switches["agenda.toggle"])
    app.switches["agenda.toggle"].switches.firstMatch.tap()
    tabBarButton("Inicio").tap()
    openUpcoming()
    waitFor(visibleRow("Pagar luz"))
    XCTAssertFalse(visibleRow("Cumpleaños de Sofi").exists)
    shot("agenda-06-off")
  }

  /// The title offers tags once there are any. A task added with "+" stays in the filtered list.
  func testProjectTagFilter() async throws {
    let pad = UIDevice.current.userInterfaceIdiom == .pad
    if pad { XCUIDevice.shared.orientation = .landscapeLeft }
    try await signInWithStarterTasks()
    row("My tasks").tap()
    waitFor(row("Check me off ✓"))
    let filter = app.buttons["tags.filter"]
    XCTAssertFalse(filter.exists)

    row("Check me off ✓").tap()
    waitFor(app.buttons["detail.close"])
    app.buttons["tags.menu"].tap()
    app.buttons["Nuevo tag…"].tap()
    waitFor(app.navigationBars["Nuevo tag"])
    app.typeText("Supermercado")
    app.buttons["Crear"].tap()
    waitFor(app.buttons["detail.close"])
    app.buttons["detail.close"].tap()

    waitFor(filter)
    let title = app.descendants(matching: .any)["project.title"].firstMatch
    XCTAssertEqual(filter.frame.midY, title.frame.midY, accuracy: 6)
    XCTAssertGreaterThan(filter.frame.midX, title.frame.midX)
    shot("tags-title")
    filter.tap()
    app.buttons["Supermercado"].tap()
    waitFor(app.buttons["Quitar"])
    let add = pad ? app.buttons["action.newTask"] : tabBarButton("Nueva tarea")
    add.tap()
    waitFor(app.navigationBars["Nueva tarea"])
    let tags = app.buttons["tags.menu"]
    XCTAssertEqual(tags.label, "Tags: Supermercado")

    // Moving the note out of the project drops its default and leaves the task draft alone.
    app.buttons["Nota"].tap()
    waitFor(app.navigationBars["Nueva nota"])
    XCTAssertEqual(tags.label, "Tags: Supermercado")
    app.buttons["capture.noteProject"].tap()
    app.buttons["Sin proyecto (privada)"].tap()
    waitFor(app.navigationBars["Nueva nota"])
    XCTAssertEqual(tags.label, "Tags")
    app.buttons["Tarea"].tap()
    waitFor(app.navigationBars["Nueva tarea"])
    app.typeText("Sardinas")
    app.buttons["Agregar"].tap()
    waitFor(row("Sardinas"))
    waitFor(app.buttons["Quitar"])
    shot("tags-filtered")

    showAsCalendar()
    waitFor(filter)
    app.textFields["calendar.add"].tap()
    app.typeText("Atún\n")
    waitFor(row("Atún"))
    XCTAssertFalse(row("Share a project").exists)
    app.buttons["action.viewMode"].tap()
    app.buttons["Lista"].tap()
    waitFor(app.buttons["Quitar"])
    waitFor(row("Atún"))
    app.buttons["Quitar"].tap()
    waitFor(row("Share a project"))
    add.tap()
    waitFor(app.navigationBars["Nueva tarea"])
    XCTAssertEqual(app.buttons["tags.menu"].label, "Tags")
  }

  /// "Nuevo tag…" from a task's sheet opens once and applies the tag. It used to drop and come back when
  /// the on-screen keyboard pushed the Tags row out of the task's form (its sheet hung from that row).
  /// The simulator here types with the Mac's keyboard, so this guards the flow rather than that exact case.
  func testNewTagOpensOnce() async throws {
    try skipOnPad()
    try await signInWithStarterTasks()
    row("My tasks").tap()
    waitFor(row("Check me off ✓"))
    row("Check me off ✓").tap()
    waitFor(app.buttons["detail.close"])
    app.buttons["tags.menu"].tap()
    waitFor(app.buttons["Nuevo tag…"])
    app.buttons["Nuevo tag…"].tap()
    // Watch it settle: the task sheet stays under it and it never leaves the screen.
    var missing: [Int] = []
    for i in 0..<20 {
      shot("newtag-\(String(format: "%02d", i))")
      if !app.navigationBars["Nuevo tag"].exists { missing.append(i) }
      try await Task.sleep(for: .seconds(0.1))
    }
    let firstSeen = (0..<20).first { !missing.contains($0) } ?? 20
    XCTAssertTrue(missing.allSatisfy { $0 < firstSeen }, "Nuevo tag left the screen after opening: \(missing)")
    app.typeText("Papelera")
    app.buttons["Crear"].tap()
    waitFor(app.buttons["detail.close"])
    XCTAssertFalse(app.navigationBars["Nuevo tag"].waitForExistence(timeout: 2))
    shot("newtag-created")
  }

  /// "YYYY-MM-DD", `offset` days from today.
  static func day(_ offset: Int) -> String {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyy-MM-dd"
    return f.string(from: Calendar.current.date(byAdding: .day, value: offset, to: .now)!)
  }

  /// Signs up a new account with these tasks (title, due date) in its first project and signs in to it on the
  /// app. Returns the "laptop" session, signed in to the same account.
  func signIn(with tasks: [(String, String?)]) async throws -> URLSession {
    let username = "ses_\(UUID().uuidString.prefix(8).lowercased())"
    let password = "correct horse"
    let laptop = URLSession(configuration: .ephemeral)
    try await post(laptop, "/api/signup", ["username": username, "password": password])
    let (stateData, _) = try await laptop.data(from: server.appending(path: "/api/state"))
    let state = try JSONSerialization.jsonObject(with: stateData) as! [String: Any]
    let projectId = ((state["projects"] as! [[String: Any]]).first!["id"] as! Int)
    for (title, due) in tasks {
      var body = ["title": title]
      body["dueDate"] = due
      try await post(laptop, "/api/projects/\(projectId)/tasks", body)
    }

    waitFor(app.textFields["Usuario"])
    app.textFields["Usuario"].tap()
    app.textFields["Usuario"].typeText(username)
    app.secureTextFields["Contraseña"].tap()
    // Return submits; a tap on "Iniciar sesión" right after typing is sometimes dropped while the keyboard settles.
    app.secureTextFields["Contraseña"].typeText(password + "\n")
    waitFor(row("Hoy"))
    try await Task.sleep(for: .seconds(3))
    dismissSystemAlerts()
    return laptop
  }

  /// Session: pick three of Hoy's tasks in order, plan them, then skip one, complete the rest and decide
  /// on the skipped one when it comes back. Completing in the session completes the real tasks.
  /// Signs up a new account with three tasks due today, signs in on the app and starts a session with
  /// `picked` (in that order) from Hoy. Returns the "laptop" session, signed in to the same account.
  func startSession(picking picked: [String], shots prefix: String) async throws -> URLSession {
    let today = Self.day(0)
    let laptop = try await signIn(with: [("Escribir propuesta", today), ("Llamar al contador", today), ("Pagar alquiler", today)])

    // Hoy, wherever Inicio puts it. Through the system: `app.open` relaunches (and resets) the app.
    XCUIDevice.shared.system.open(URL(string: "a1://today")!)
    if springboard.buttons["Open"].waitForExistence(timeout: 2) { springboard.buttons["Open"].tap() }
    waitFor(app.buttons["action.sort"])
    waitFor(row("Pagar alquiler"))
    app.buttons["action.sort"].tap()
    waitFor(app.buttons["Empezar sesión…"])
    app.buttons["Empezar sesión…"].tap()
    waitFor(app.navigationBars["Nueva sesión"])

    // From Hoy everything starts in, in Hoy's order. Take them out and add them back in the order wanted.
    let all = ["Escribir propuesta", "Llamar al contador", "Pagar alquiler"]
    XCTAssertFalse(all.contains { app.buttons["session.add.\($0)"].exists }, "all of Hoy starts in the session")
    shot("\(prefix)-01-setup")
    app.buttons["session.removeAll"].tap()
    XCTAssertTrue(all.allSatisfy { app.buttons["session.add.\($0)"].waitForExistence(timeout: 2) })
    for title in picked {
      app.buttons["session.add.\(title)"].tap()
    }
    try await Task.sleep(for: .seconds(1))
    shot("\(prefix)-02-picked")
    app.buttons["session.start"].tap()
    try await Task.sleep(for: .seconds(2))
    dismissSystemAlerts()
    return laptop
  }

  var springboard: XCUIApplication { XCUIApplication(bundleIdentifier: "com.apple.springboard") }

  func dismissSystemAlerts() {
    for button in [springboard.buttons["Allow"], springboard.buttons["Not Now"], app.buttons["Not Now"]] where button.exists {
      button.tap()
    }
  }

  /// Titles of the account's tasks that are done.
  func doneTitles(_ laptop: URLSession) async throws -> Set<String> {
    let (data, _) = try await laptop.data(from: server.appending(path: "/api/state"))
    let tasks = (try JSONSerialization.jsonObject(with: data) as! [String: Any])["tasks"] as! [[String: Any]]
    return Set(tasks.filter { $0["done"] as? Bool == true }.compactMap { $0["title"] as? String })
  }

  func testSession() async throws {
    try skipOnPad()
    let laptop = try await startSession(picking: ["Pagar alquiler", "Escribir propuesta", "Llamar al contador"], shots: "session")

    let current = app.staticTexts["session.current"]
    waitFor(current)
    XCTAssertEqual(current.label, "Pagar alquiler")
    shot("session-03-running")

    app.buttons["session.skip"].tap()
    XCTAssertTrue(app.staticTexts["Escribir propuesta"].waitForExistence(timeout: 5))
    app.buttons["session.complete"].tap()
    XCTAssertTrue(app.staticTexts["Llamar al contador"].waitForExistence(timeout: 5))
    app.buttons["session.complete"].tap()

    // The skipped one comes back and asks.
    waitFor(app.buttons["session.doItNow"])
    XCTAssertEqual(current.label, "Pagar alquiler")
    shot("session-04-deciding")
    app.buttons["session.doItNow"].tap()
    waitFor(app.buttons["session.complete"])
    app.buttons["session.complete"].tap()
    waitFor(app.staticTexts["Sesión terminada"])
    shot("session-05-finished")

    // The line above the tab bar opens it again; "Listo" closes it.
    app.buttons["Cerrar"].firstMatch.tap()
    waitFor(app.buttons["session.pill"])
    shot("session-06-pill")
    app.buttons["session.pill"].tap()
    waitFor(app.buttons["Listo"])
    app.buttons["Listo"].tap()
    XCTAssertFalse(app.buttons["session.pill"].waitForExistence(timeout: 2))

    // All three were completed for real.
    let done = try await doneTitles(laptop)
    XCTAssertTrue(done.isSuperset(of: ["Escribir propuesta", "Llamar al contador", "Pagar alquiler"]))
  }

  /// The session's Live Activity: in the Dynamic Island with the app in the background, and on the lock
  /// screen list, where "Completar" completes the task with the app still in the background.
  func testSessionLiveActivity() async throws {
    try skipOnPad()
    let laptop = try await startSession(picking: ["Pagar alquiler", "Escribir propuesta"], shots: "live")
    waitFor(app.staticTexts["session.current"])

    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(2))
    shot("live-03-island")
    // Holding the island expands it.
    springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.025)).press(forDuration: 1.2)
    try await Task.sleep(for: .seconds(1))
    shot("live-04-island-expanded")
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))

    // The lock screen's list (pulled down from the top), where the activity shows with its buttons.
    let top = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.0))
    top.press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.7)))
    try await Task.sleep(for: .seconds(1))
    dismissSystemAlerts()
    let complete = springboard.buttons["Completar"]
    waitFor(complete)
    shot("live-05-lockscreen")
    complete.tap()

    // The app, woken in the background, completed it and moved the session on.
    var done: Set<String> = []
    for _ in 0..<15 where !done.contains("Pagar alquiler") {
      try await Task.sleep(for: .seconds(1))
      done = try await doneTitles(laptop)
    }
    shot("live-06-next")
    XCTAssertTrue(done.contains("Pagar alquiler"))
    let next = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Escribir propuesta")).firstMatch
    XCTAssertTrue(next.waitForExistence(timeout: 5))
  }

  /// The list widget on the home screen: Hoy with what's overdue and due today; its circle completes a task
  /// on the server with the app closed.
  func testListWidget() async throws {
    try skipOnPad()
    let laptop = try await signIn(with: [
      ("Llamar al contador", Self.day(-1)), ("Pagar expensas", Self.day(0)), ("Revisar propuesta", Self.day(0)),
      ("Para mañana", Self.day(1)),
    ])
    // Both sizes, through the home screen's Edit → Add Widget → A1.
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
    try await removeA1Widgets()
    try await addA1Widget(page: 0, shot: "widget-01-gallery")
    try await addA1Widget(page: 1, shot: "widget-02-gallery")
    let complete = springboard.buttons["Completar Pagar expensas"].firstMatch
    waitFor(complete, 15)
    shot("widget-03-home")

    // The circle completes it on the server, with the app in the background.
    complete.tap()
    var done: Set<String> = []
    for _ in 0..<15 where !done.contains("Pagar expensas") {
      try await Task.sleep(for: .seconds(1))
      done = try await doneTitles(laptop)
    }
    XCTAssertTrue(done.contains("Pagar expensas"))
    waitFor(springboard.buttons["Desmarcar Pagar expensas"].firstMatch)
    shot("widget-04-completed")

    // The title opens the task in the app.
    springboard.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Revisar propuesta,")).firstMatch.tap()
    // The task's sheet, its title in a text field.
    waitFor(app.textFields.matching(NSPredicate(format: "value == %@", "Revisar propuesta")).firstMatch)
    try await Task.sleep(for: .seconds(1))
    shot("widget-05-task")

    // "+" opens Nueva tarea for today.
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
    springboard.buttons["Nueva tarea"].firstMatch.tap()
    waitFor(app.navigationBars["Nueva tarea"].firstMatch)
    shot("widget-06-new")
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))

    // Editar widget → Lista: a project. (Through the jiggling home screen: a widget's own menu never goes
    // idle, and every query on it waits a minute.)
    editHomeScreen()
    let medium = springboard.icons.matching(Self.a1Widget).allElementsBoundByIndex.first { $0.frame.width > 300 }
    try XCTUnwrap(medium).tap()
    let lista = springboard.cells.containing(.staticText, identifier: "Lista").buttons["Hoy"].firstMatch
    waitFor(lista)
    lista.tap()
    try await Task.sleep(for: .seconds(2))
    shot("widget-07-pick")
    springboard.descendants(matching: .any)["My tasks"].firstMatch.tap()
    try await Task.sleep(for: .seconds(1))
    shot("widget-08-picked")
    XCUIDevice.shared.press(.home)
    if springboard.buttons["Done"].waitForExistence(timeout: 2) { springboard.buttons["Done"].tap() }
    // Its "+" now adds to the project.
    waitFor(springboard.buttons["Nueva tarea en My tasks"].firstMatch, 15)
    shot("widget-09-project")
    try await removeA1Widgets()
  }

  /// Controls: A1's "Link" in Centro de control opens Nuevo link. (Added once; it stays in this simulator's
  /// Centro de control.) Filling in the copied URL isn't checked: the simulator's pasteboard answers nil.
  func testControls() async throws {
    try skipOnPad()
    _ = try await signIn(with: [])
    XCUIDevice.shared.press(.home)
    // Centro de control: pulled down from the top right.
    let topRight = springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.0))
    func openControlCenter() {
      topRight.press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.6)))
    }
    openControlCenter()
    let link = springboard.buttons["a1.control.link"].firstMatch
    if !link.waitForExistence(timeout: 2) {
      springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)).press(forDuration: 1.5)
      waitFor(springboard.buttons["Add a Control"])
      springboard.buttons["Add a Control"].tap()
      waitFor(link)
      shot("control-01-gallery")
      link.tap()
      try await Task.sleep(for: .seconds(1))
      XCUIDevice.shared.press(.home)
      try await Task.sleep(for: .seconds(1))
      openControlCenter()
    }
    waitFor(link)
    shot("control-02-center")
    link.tap()
    // A1 opens on Nuevo link (with the copied URL, if there is one: allowing the paste prompt).
    let allow = [springboard.buttons["Allow Paste"], app.buttons["Allow Paste"]]
    for _ in 0..<6 {
      if let button = allow.first(where: \.exists) { button.tap(); break }
      try await Task.sleep(for: .milliseconds(500))
    }
    waitFor(app.navigationBars["Nuevo link"].firstMatch)
    try await Task.sleep(for: .seconds(1))
    shot("control-03-link")
  }

  /// The date widget (small): today in Fredoka. Needs no account. For dark mode, run it after
  /// `xcrun simctl ui <device> appearance dark` (switching from the test doesn't reach the home screen).
  func testDateWidget() async throws {
    try skipOnPad()
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
    try await removeA1Widgets()
    try await addA1Widget(page: 4, shot: "date-01-gallery")

    let spoken = Date.now.formatted(.dateTime.weekday(.wide).day().month(.wide).locale(Locale(identifier: "es_AR")))
    waitFor(springboard.icons.matching(Self.a1Widget).firstMatch, 15)
    try await Task.sleep(for: .seconds(2))
    shot("date-02-home")
    XCTAssertTrue(springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", spoken)).firstMatch.exists, spoken)
    try await removeA1Widgets()
  }

  /// The Session widget: "Empezar sesión" with Hoy's count opens Nueva sesión; once one runs, it shows the
  /// task on now with its clock. Also the large list widget.
  func testSessionWidget() async throws {
    try skipOnPad()
    // More than the large list widget fits.
    _ = try await signIn(with: (1...13).map { ("Tarea \($0)", Self.day(0)) })
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
    try await removeA1Widgets()
    try await addA1Widget(page: 3, shot: "sw-01-gallery")
    try await addA1Widget(page: 2, shot: "sw-02-gallery-large")

    let label = { (text: String) in
      self.springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }
    waitFor(label("13 tareas para hoy"), 15)
    shot("sw-03-idle")

    label("Empezar sesión").tap()
    waitFor(app.navigationBars["Nueva sesión"])
    app.buttons["session.start"].tap()
    try await Task.sleep(for: .seconds(2))
    dismissSystemAlerts()

    XCUIDevice.shared.press(.home)
    waitFor(label("1 de 13"), 15)
    try await Task.sleep(for: .seconds(2))
    shot("sw-04-running")
    try await removeA1Widgets()
  }

  /// Lista on the lock screen (circular, rectangular, inline) and the "+": what they show, and "+" opens
  /// Nueva tarea. Adds them to the lock screen when they aren't there yet (a simulator keeps them).
  func testLockScreenWidgets() async throws {
    try skipOnPad()
    let today = Self.day(0)
    let laptop = try await signIn(with: [
      ("Llamar al contador", Self.day(-1)), ("Revisar propuesta de Lucía", today), ("Pagar expensas", today),
      ("Comprar regalo", today), ("Mandar presupuesto", today), ("Hecha 1", today), ("Hecha 2", today), ("Hecha 3", today),
    ])
    let (data, _) = try await laptop.data(from: server.appending(path: "/api/state"))
    let tasks = (try JSONSerialization.jsonObject(with: data) as! [String: Any])["tasks"] as! [[String: Any]]
    for task in tasks where (task["title"] as! String).hasPrefix("Hecha") {
      var req = URLRequest(url: server.appending(path: "/api/tasks/\(task["id"] as! Int)"))
      req.httpMethod = "PATCH"
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = try JSONSerialization.data(withJSONObject: ["done": true])
      _ = try await laptop.data(for: req)
    }

    try await showLockScreen()
    let plus = springboard.buttons["com.cientocincostudio.a1.widgets:a1.new"].firstMatch
    let inline = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'para hoy'")).firstMatch
    if !plus.waitForExistence(timeout: 3) || !inline.exists {
      try await addLockScreenWidgets()
      try await showLockScreen()
    }
    // 5 open for today (one from yesterday), 3 done: the ring, the next two, and the count above the time.
    waitFor(springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '5 para hoy, 3 hechas'")).firstMatch, 20)
    waitFor(springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Hoy · 5'")).firstMatch)
    waitFor(springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS '5 para hoy · Llamar al contador'")).firstMatch)
    shot("lock-01-widgets")

    // "+" opens Nueva tarea.
    plus.tap()
    if springboard.buttons["Open"].waitForExistence(timeout: 2) { springboard.buttons["Open"].tap() }
    waitFor(app.navigationBars["Nueva tarea"].firstMatch, 15)
    shot("lock-02-new")
  }

  /// The lock screen, awake.
  func showLockScreen() async throws {
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
    XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton"))
    try await Task.sleep(for: .seconds(2))
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(2))
  }

  /// Customize → Lista circular and rectangular and "+" under the time, Lista inline above it.
  func addLockScreenWidgets() async throws {
    springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 1.5)
    waitFor(springboard.buttons["posterboard-customize-button"])
    springboard.buttons["posterboard-customize-button"].tap()
    let slot = springboard.buttons["grouped-widgets-reticle-view"].firstMatch
    waitFor(slot)
    if !springboard.buttons["com.cientocincostudio.a1.widgets:a1.new"].firstMatch.exists {
      slot.tap()
      waitFor(springboard.cells["A1"].firstMatch)
      springboard.cells["A1"].firstMatch.tap()
      try await Task.sleep(for: .seconds(2))
      springboard.buttons.matching(NSPredicate(format: "label == 'A1, Lista' AND value CONTAINS 'Circular'")).firstMatch.tap()
      try await Task.sleep(for: .seconds(1))
      springboard.buttons.matching(NSPredicate(format: "label == 'A1, Lista' AND value CONTAINS 'Rectangular'")).firstMatch.tap()
      try await Task.sleep(for: .seconds(1))
      // The gallery's second page.
      springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.706))
        .press(forDuration: 0.05, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.706)))
      try await Task.sleep(for: .seconds(1))
      springboard.buttons.matching(NSPredicate(format: "label == 'A1, Nueva tarea'")).firstMatch.tap()
      try await Task.sleep(for: .seconds(1))
      closeGalleryAndSave()
      // Done leaves the poster switcher up.
      waitFor(springboard.buttons["posterboard-customize-button"])
      springboard.buttons["posterboard-customize-button"].tap()
    }
    let inlineSlot = springboard.buttons["inline-widget-reticle-view"].firstMatch
    waitFor(inlineSlot)
    inlineSlot.tap()
    let inline = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'para hoy'")).firstMatch
    waitFor(inline)
    inline.tap()
    try await Task.sleep(for: .seconds(1))
    closeGalleryAndSave()
    try await Task.sleep(for: .seconds(2))
  }

  func closeGalleryAndSave() {
    let done = springboard.buttons["editing-done"].firstMatch
    for _ in 0..<3 where !done.waitForExistence(timeout: 2) {
      // Outside the sheet and the reticles.
      springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.40)).tap()
    }
    done.tap()
  }

  static let a1Widget = NSPredicate(format: "identifier == 'A1' AND value == 'Widget'")

  /// Adds one of A1's widgets through Edit → Add Widget → A1. The gallery's pages: Lista small, medium and
  /// large, then Sesión.
  func addA1Widget(page: Int, shot name: String) async throws {
    editHomeScreen()
    springboard.buttons["Edit"].tap()
    waitFor(springboard.buttons["Add Widget"].firstMatch)
    springboard.buttons["Add Widget"].firstMatch.tap()
    waitFor(springboard.cells["A1"].firstMatch)
    springboard.cells["A1"].firstMatch.tap()
    try await Task.sleep(for: .seconds(1))
    for _ in 0..<page {
      springboard.swipeLeft()
      try await Task.sleep(for: .seconds(1))
    }
    shot(name)
    // The sheet's button has a leading glyph in its label (" Add Widget").
    springboard.buttons.matching(NSPredicate(format: "label ENDSWITH %@ AND label != %@", "Add Widget", "Add Widget")).firstMatch.tap()
    try await Task.sleep(for: .seconds(1))
    XCUIDevice.shared.press(.home)
    try await Task.sleep(for: .seconds(1))
  }

  /// The jiggling home screen, from Safari's menu in the dock (wherever the icons are).
  func editHomeScreen() {
    springboard.icons["Safari"].firstMatch.press(forDuration: 1.2)
    waitFor(springboard.buttons["Edit Home Screen"])
    springboard.buttons["Edit Home Screen"].tap()
    waitFor(springboard.buttons["Edit"])
  }

  /// Leaves the home screen as it was: removes the A1 widgets (from this test or an earlier, failed run).
  func removeA1Widgets() async throws {
    XCUIDevice.shared.press(.home)
    let widgets = springboard.icons.matching(Self.a1Widget)
    guard widgets.firstMatch.waitForExistence(timeout: 3) else { return }
    editHomeScreen()
    for _ in 0..<6 {
      let widget = widgets.firstMatch
      guard widget.exists, widget.isHittable else { break }
      widget.buttons["DeleteButton"].tap()
      let confirm = springboard.buttons["Remove"].firstMatch
      if confirm.waitForExistence(timeout: 2) { confirm.tap() }
      try await Task.sleep(for: .seconds(1))
    }
    XCUIDevice.shared.press(.home)
  }

  func dump(_ name: String) {
    if let dir = ProcessInfo.processInfo.environment["SHOTS"] {
      try? springboard.debugDescription.write(toFile: dir + "/springboard-\(name).txt", atomically: true, encoding: .utf8)
    }
  }

  @discardableResult
  func post(_ session: URLSession, _ path: String, _ body: [String: Any], method: String = "POST") async throws -> Int {
    var req = URLRequest(url: server.appending(path: path))
    req.httpMethod = method
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (_, response) = try await session.data(for: req)
    return (response as? HTTPURLResponse)?.statusCode ?? 0
  }
}
