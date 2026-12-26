import Foundation

public enum APIError: Error, Equatable, LocalizedError {
  /// 401: no session (or it was revoked). The app goes back to the sign-in screen.
  case unauthorized
  /// Any other non-2xx answer, with the server's `{ error }` message.
  case http(status: Int, message: String)
  case invalidResponse

  public var errorDescription: String? {
    switch self {
    case .unauthorized: "Not signed in"
    case let .http(_, message): message
    case .invalidResponse: "Unexpected response from the server"
    }
  }
}

/// Fields to change on a task. `nil` leaves a field alone; `.some(nil)` clears a nullable one.
public struct TaskPatch: Encodable, Sendable {
  public var title: String?
  public var done: Bool?
  public var position: Double?
  public var projectId: ProjectID?
  public var dueDate: String??
  public var dueTime: String??
  public var dueTz: String??
  public var priority: TaskPriority?
  public var recurrence: RecurrenceRule??
  public var reminders: [ReminderInput]?
  public var assignedTo: UserID??

  public init(
    title: String? = nil, done: Bool? = nil, position: Double? = nil, projectId: ProjectID? = nil,
    dueDate: String?? = nil, dueTime: String?? = nil, dueTz: String?? = nil,
    priority: TaskPriority? = nil, recurrence: RecurrenceRule?? = nil, reminders: [ReminderInput]? = nil,
    assignedTo: UserID?? = nil
  ) {
    self.title = title
    self.done = done
    self.position = position
    self.projectId = projectId
    self.dueDate = dueDate
    self.dueTime = dueTime
    self.dueTz = dueTz
    self.priority = priority
    self.recurrence = recurrence
    self.reminders = reminders
    self.assignedTo = assignedTo
  }

  enum CodingKeys: String, CodingKey {
    case title, done, position, projectId, dueDate, dueTime, dueTz, priority, recurrence, reminders, assignedTo
  }

  public func encode(to encoder: Encoder) throws {
    var c = encoder.container(keyedBy: CodingKeys.self)
    try c.encodeIfPresent(title, forKey: .title)
    try c.encodeIfPresent(done, forKey: .done)
    try c.encodeIfPresent(position, forKey: .position)
    try c.encodeIfPresent(projectId, forKey: .projectId)
    // Double optionals: present-but-nil must go out as an explicit JSON null.
    if let dueDate { try c.encode(dueDate, forKey: .dueDate) }
    if let dueTime { try c.encode(dueTime, forKey: .dueTime) }
    if let dueTz { try c.encode(dueTz, forKey: .dueTz) }
    try c.encodeIfPresent(priority, forKey: .priority)
    if let recurrence { try c.encode(recurrence, forKey: .recurrence) }
    try c.encodeIfPresent(reminders, forKey: .reminders)
    if let assignedTo { try c.encode(assignedTo, forKey: .assignedTo) }
  }
}

/// HTTP client for the A1 server. Auth is the same `sid` session cookie the web app uses:
/// URLSession stores it (HttpOnly included) in the configuration's cookie storage and sends it back.
public final class APIClient: Sendable {
  public let baseURL: URL
  let session: URLSession

  /// `configuration` defaults to `.default`, whose cookies persist across launches.
  /// Tests pass `.ephemeral` so every client is a separate, in-memory "device".
  public init(baseURL: URL, configuration: URLSessionConfiguration = .default) {
    self.baseURL = baseURL
    let config = configuration
    config.httpCookieAcceptPolicy = .always
    config.httpShouldSetCookies = true
    session = URLSession(configuration: config)
  }

  // MARK: auth

  public func login(username: String, password: String) async throws {
    try await sendIgnoringBody("POST", "/api/login", body: ["username": username, "password": password])
  }

  public func signup(username: String, password: String) async throws {
    try await sendIgnoringBody("POST", "/api/signup", body: ["username": username, "password": password])
  }

  /// One-tap guest account (random `guest_xxxxxxxx`, a few starter tasks), signed in right away.
  public func guest() async throws {
    try await sendIgnoringBody("POST", "/api/guest", body: [String: String]())
  }

  /// Whether the server can email password reset links; false if it can't say (older server, offline).
  public func passwordResetEnabled() async -> Bool {
    struct Answer: Decodable { let enabled: Bool }
    let answer: Answer? = try? await send("GET", "/api/password-reset")
    return answer?.enabled ?? false
  }

  public func logout() async throws {
    try await sendIgnoringBody("POST", "/api/logout", body: [String: String]())
  }

  // MARK: data

  public func state() async throws -> Snapshot {
    try await send("GET", "/api/state")
  }

  public func createProject(name: String) async throws -> TaskProject {
    try await send("POST", "/api/projects", body: ["name": name])
  }

  public func createTask(projectId: ProjectID, title: String, dueDate: String? = nil, clientOpId: String) async throws -> TaskItem {
    struct Body: Encodable { var title: String; var dueDate: String?; var clientOpId: String }
    return try await send("POST", "/api/projects/\(projectId)/tasks", body: Body(title: title, dueDate: dueDate, clientOpId: clientOpId))
  }

  public func updateTask(id: TaskID, _ patch: TaskPatch) async throws -> TaskItem {
    try await updateTaskWithResult(id: id, patch).task
  }

  public func updateTaskWithResult(id: TaskID, _ patch: TaskPatch) async throws -> TaskPatchResponse {
    try await send("PATCH", "/api/tasks/\(id)", body: patch)
  }

  public func deleteTask(id: TaskID) async throws {
    try await sendIgnoringBody("DELETE", "/api/tasks/\(id)")
  }

  public func restoreTask(id: TaskID) async throws -> TaskItem {
    try await send("POST", "/api/tasks/\(id)/restore")
  }

  /// Clears this project's unread dot on all of the user's devices.
  public func markSeen(projectId: ProjectID) async throws {
    try await sendIgnoringBody("POST", "/api/projects/\(projectId)/seen")
  }

  // MARK: plumbing

  func request(_ method: String, _ path: String, body: (any Encodable)? = nil) throws -> URLRequest {
    // `appending(path:)` would percent-encode a "?", so the query (already encoded) is set apart.
    let parts = path.split(separator: "?", maxSplits: 1)
    var components = URLComponents(url: baseURL.appending(path: String(parts[0])), resolvingAgainstBaseURL: false)!
    if parts.count == 2 { components.percentEncodedQuery = String(parts[1]) }
    var req = URLRequest(url: components.url!)
    req.httpMethod = method
    req.setValue("application/json", forHTTPHeaderField: "Accept")
    if let body {
      req.setValue("application/json", forHTTPHeaderField: "Content-Type")
      req.httpBody = try JSONEncoder().encode(body)
    }
    return req
  }

  func send<T: Decodable>(_ method: String, _ path: String, body: (any Encodable)? = nil) async throws -> T {
    let data = try await perform(try request(method, path, body: body))
    return try JSONDecoder().decode(T.self, from: data)
  }

  func sendIgnoringBody(_ method: String, _ path: String, body: (any Encodable)? = nil) async throws {
    _ = try await perform(try request(method, path, body: body))
  }

  func perform(_ req: URLRequest) async throws -> Data {
    let (data, response) = try await session.data(for: req)
    guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
    try Self.check(http, data: data)
    return data
  }

  static func check(_ http: HTTPURLResponse, data: Data) throws {
    if (200..<300).contains(http.statusCode) { return }
    if http.statusCode == 401 { throw APIError.unauthorized }
    let message = (try? JSONDecoder().decode(APIErrorBody.self, from: data))?.error
      ?? HTTPURLResponse.localizedString(forStatusCode: http.statusCode)
    throw APIError.http(status: http.statusCode, message: message)
  }
}
