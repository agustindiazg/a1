import Foundation

public enum StreamMessage: Sendable {
  /// The stream is connected. Load a fresh snapshot now so nothing missed while offline is lost.
  case open
  case event(ServerEvent)
}

/// Incremental Server-Sent Events parser (only the parts the A1 server uses: id, event, data, comments).
/// Fed byte by byte because `AsyncBytes.lines` drops the blank lines that end each SSE message.
struct SSEParser {
  private var line: [UInt8] = []
  private var event = ""
  private var data: [String] = []
  private var lastWasCR = false
  private(set) var lastEventId: String?

  /// Returns a complete (name, data) message when this byte finishes one.
  mutating func feed(_ byte: UInt8) -> (name: String, data: String)? {
    // Line endings: \n, \r or \r\n.
    if byte == 0x0A, lastWasCR { lastWasCR = false; return nil }
    lastWasCR = byte == 0x0D
    guard byte == 0x0A || byte == 0x0D else { line.append(byte); return nil }
    defer { line.removeAll(keepingCapacity: true) }
    if line.isEmpty { return dispatch() }
    let text = String(decoding: line, as: UTF8.self)
    if text.hasPrefix(":") { return nil } // comment / keep-alive ping
    let field: Substring
    var value: Substring
    if let colon = text.firstIndex(of: ":") {
      field = text[..<colon]
      value = text[text.index(after: colon)...]
      if value.hasPrefix(" ") { value = value.dropFirst() }
    } else {
      field = Substring(text)
      value = ""
    }
    switch field {
    case "event": event = String(value)
    case "data": data.append(String(value))
    case "id": lastEventId = String(value)
    default: break // "retry" and unknown fields
    }
    return nil
  }

  private mutating func dispatch() -> (name: String, data: String)? {
    defer { event = ""; data = [] }
    guard !data.isEmpty else { return nil }
    return (event.isEmpty ? "message" : event, data.joined(separator: "\n"))
  }
}

extension APIClient {
  /// Opens GET /api/events. Yields `.open` once connected, then every event, and finishes (or throws)
  /// when the connection ends. Reconnecting is the caller's job (see AppStore).
  public func events() -> AsyncThrowingStream<StreamMessage, Error> {
    AsyncThrowingStream { continuation in
      let task = Task {
        do {
          var req = try request("GET", "/api/events")
          req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
          // The server pings every 25 s; anything quieter than this means the connection is dead.
          req.timeoutInterval = 60
          let (bytes, response) = try await session.bytes(for: req)
          guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
          if !(200..<300).contains(http.statusCode) {
            var body = Data()
            for try await b in bytes { body.append(b); if body.count > 4096 { break } }
            try APIClient.check(http, data: body)
          }
          continuation.yield(.open)
          var parser = SSEParser()
          for try await byte in bytes {
            guard let (name, data) = parser.feed(byte) else { continue }
            if let event = try? ServerEvent.decode(name: name, data: Data(data.utf8)) {
              continuation.yield(.event(event))
            }
          }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }
}
