import XCTest

/// End-to-end: drives the real app in the simulator against the dev server (Debug → http://localhost:3000).
/// Screenshots go to $SHOTS when set (pass TEST_RUNNER_SHOTS=/some/dir to xcodebuild).
@MainActor
final class A1UITests: XCTestCase {
  let server = URL(string: "http://localhost:3000")!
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

  func signInAsGuest() {
    app.buttons["Probar como invitado"].tap()
    waitFor(row("My tasks"))
    Thread.sleep(forTimeInterval: 1) // let the sign-in transition settle before tapping rows
  }

  // MARK: tests

  func testGuestFlow() throws {
    signInAsGuest()
    shot("01-lists-home")

    row("My tasks").tap()
    waitFor(row("Check me off ✓"))
    shot("02-list")

    // New task from the floating "+", due today.
    app.buttons["action.newTask"].tap()
    waitFor(app.navigationBars["Nueva tarea"])
    app.typeText("Comprar leche")
    app.buttons["chip.today"].tap()
    shot("03-capture")
    app.buttons["Agregar"].tap()
    waitFor(row("Comprar leche"))

    // Tapping a task checks it off (like the web on touch screens).
    row("Check me off ✓").tap()
    waitFor(app.staticTexts["Completadas · 1"])
    shot("04-completed")

    // Long-press: the task menu.
    row("Comprar leche").press(forDuration: 1.0)
    waitFor(app.buttons["Fecha límite"])
    shot("05-task-menu")
    app.buttons["Eliminar"].tap()
    waitFor(app.buttons["Deshacer"])
    shot("06-undo")
    app.buttons["Deshacer"].tap()
    waitFor(row("Comprar leche"))

    // The list's ⋯ menu.
    app.buttons["Opciones de la lista"].tap()
    waitFor(app.buttons["Ajustes de la lista…"])
    shot("07-list-menu")
    app.buttons["Ajustes de la lista…"].tap()
    waitFor(app.navigationBars["Ajustes de la lista"])
    shot("08-list-settings")
    app.buttons["Cancelar"].tap()

    // Share sheet.
    app.buttons["Compartir"].tap()
    waitFor(app.buttons["Crear link de invitación"])
    app.buttons["Crear link de invitación"].tap()
    waitFor(app.buttons["Copiar link"])
    shot("09-share")
    app.buttons["Listo"].tap()

    // "Hoy" tab.
    app.tabBars.buttons["Hoy"].tap()
    waitFor(row("Comprar leche"))
    shot("10-today")

    // "Buscar" tab.
    app.tabBars.buttons["Buscar"].tap()
    let field = app.searchFields.firstMatch
    waitFor(field)
    field.tap()
    field.typeText("leche")
    waitFor(row("Comprar leche"))
    shot("11-search")
  }

  func testProfileTab() throws {
    signInAsGuest()
    app.tabBars.buttons["Perfil"].tap()
    waitFor(app.buttons["Guardar cuenta"])
    shot("12-profile")
    app.buttons["Configuración"].tap()
    waitFor(app.navigationBars["Configuración"])
    shot("13-settings")
    app.navigationBars.buttons.firstMatch.tap() // back to Perfil
    app.buttons["Editar perfil"].tap()
    waitFor(app.navigationBars["Editar perfil"])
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
    for _ in 0..<12 {
      if let notNow = [app.buttons["Not Now"], springboard.buttons["Not Now"]].first(where: \.exists) {
        notNow.tap()
        break
      }
      try await Task.sleep(for: .milliseconds(500))
    }
    row("My tasks").tap()
    if !app.buttons["Opciones de la lista"].waitForExistence(timeout: 3) { row("My tasks").tap() }
    waitFor(app.buttons["Opciones de la lista"])
    try await Task.sleep(for: .seconds(1)) // let the event stream connect

    // "Laptop": the test runner's own session (cookie jar) for the same user.
    let (stateData, _) = try await laptop.data(from: server.appending(path: "/api/state"))
    let state = try JSONSerialization.jsonObject(with: stateData) as! [String: Any]
    let listId = ((state["lists"] as! [[String: Any]]).first!["id"] as! Int)

    let status = try await post(laptop, "/api/lists/\(listId)/tasks", ["title": "Desde la laptop"])
    XCTAssertEqual(status, 201)

    waitFor(row("Desde la laptop"), 5)
    shot("14-live-from-laptop")
  }

  @discardableResult
  func post(_ session: URLSession, _ path: String, _ body: [String: String]) async throws -> Int {
    var req = URLRequest(url: server.appending(path: path))
    req.httpMethod = "POST"
    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
    req.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (_, response) = try await session.data(for: req)
    return (response as? HTTPURLResponse)?.statusCode ?? 0
  }
}
