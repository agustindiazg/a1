import Foundation

public typealias NoteID = Int

/// A note's metadata, as the snapshot and live events carry it (NoteMeta in shared/types.ts).
public struct NoteMeta: Codable, Hashable, Sendable, Identifiable {
  public var id: NoteID
  /// The project it lives in, or nil for a private note.
  public var projectId: ProjectID?
  /// For a private note, the only person who sees it.
  public var ownerId: UserID?
  public var parentId: NoteID?
  public var title: String
  public var icon: String?
  public var revision: Int
  public var position: Double
  public var excerpt: String
  /// Optional labels (see `Tags`); nil when the note has none (the server leaves the key out).
  public var tags: [String]? = nil
  public var createdBy: UserID?
  public var updatedBy: UserID?
  /// The app or agent behind the last change (an API token's name), or nil if made in A1.
  public var updatedVia: String?
  public var createdAt: Double
  public var updatedAt: Double
}

/// A note with its Markdown body (GET /api/notes/:id).
public struct Note: Codable, Hashable, Sendable, Identifiable {
  public var meta: NoteMeta
  public var body: String

  public var id: NoteID { meta.id }

  public init(meta: NoteMeta, body: String) {
    self.meta = meta
    self.body = body
  }

  enum BodyKey: String, CodingKey { case body }

  public init(from decoder: Decoder) throws {
    meta = try NoteMeta(from: decoder)
    body = try decoder.container(keyedBy: BodyKey.self).decode(String.self, forKey: .body)
  }

  public func encode(to encoder: Encoder) throws {
    try meta.encode(to: encoder)
    var c = encoder.container(keyedBy: BodyKey.self)
    try c.encode(body, forKey: .body)
  }
}

public struct NoteSearchResult: Codable, Sendable {
  public var note: NoteMeta
  public var snippet: String
}

/// The note changed since `baseRevision`: the server's current version.
public struct NoteConflict: Error, Sendable {
  public var current: Note
}

// MARK: - checkbox and link lines (shared/note-lines.ts)

/// A checkbox line in a note: "- [ ] Title 📅 2026-12-05 ^t123". The `^t123` id ties it to its task.
public struct TaskLine: Equatable, Sendable {
  public var index: Int
  public var done: Bool
  public var title: String
  public var dueDate: String?
  public var id: TaskID?
}

/// A link line in a note: "- 🔗 [Title](https://…) ^l45". The `^l45` id ties it to its saved link.
/// Also "- 🔗 <https://…>" and "- 🔗 https://…" (title nil).
public struct LinkLine: Equatable, Sendable {
  public var index: Int
  public var title: String?
  public var url: String
  public var id: LinkID?
}

/// A commented line: "## Deploy ^c12" (shared/note-lines.ts CommentAnchor). The `^c12` ties the line to a
/// comment kept beside the note; on a heading it stands for the section.
public struct CommentAnchor: Equatable, Sendable {
  public var index: Int
  public var id: NoteCommentID
  /// The line without its id.
  public var text: String
}

/// A web address written in a note's text (not on a 🔗 line), with the words it was linked from, if any.
public struct TextURL: Equatable, Sendable {
  public var url: String
  public var title: String?

  public init(url: String, title: String?) {
    self.url = url
    self.title = title
  }
}

public enum NoteLines {
  nonisolated(unsafe) static let linkLine = try! NSRegularExpression(pattern: #"^(\s*)([-*+])[ \t]+🔗\x{FE0F}?[ \t]*(.*)$"#)
  nonisolated(unsafe) static let trailingLinkId = try! NSRegularExpression(pattern: #"[ \t]*\^l(\d+)[ \t]*$"#)
  nonisolated(unsafe) static let markdownLink = try! NSRegularExpression(pattern: #"^\[(.*)\]\((.+)\)$"#)
  nonisolated(unsafe) static let httpURL = try! NSRegularExpression(pattern: #"^https?://\S+$"#, options: .caseInsensitive)
  nonisolated(unsafe) static let taskLine = try! NSRegularExpression(pattern: #"^(\s*)([-*+])[ \t]+\[([ xX])\][ \t]+(.*)$"#)
  nonisolated(unsafe) static let trailingId = try! NSRegularExpression(pattern: #"[ \t]*\^t(\d+)[ \t]*$"#)
  nonisolated(unsafe) static let trailingDue = try! NSRegularExpression(pattern: #"[ \t]+📅[ \t]*(\d{4}-\d{2}-\d{2})[ \t]*$"#)
  nonisolated(unsafe) static let trailingWho = try! NSRegularExpression(pattern: #"[ \t]+@([A-Za-z0-9_.-]+)[ \t]*$"#)
  nonisolated(unsafe) static let fence = try! NSRegularExpression(pattern: #"^\s{0,3}(`{3,}|~{3,})"#)
  nonisolated(unsafe) static let trailingCommentId = try! NSRegularExpression(pattern: #"[ \t]+\^c(\d+)[ \t]*$"#)

  /// Lines of `body`, each with whether it's inside a fenced code block.
  static func scan(_ body: String) -> [(line: String, inFence: Bool)] {
    var fenceChar: Character?
    return body.components(separatedBy: "\n").map { line in
      let ns = line as NSString
      if let m = fence.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)) {
        let marker = ns.substring(with: m.range(at: 1)).first!
        if fenceChar == nil { fenceChar = marker } else if fenceChar == marker { fenceChar = nil }
        return (line, true)
      }
      return (line, fenceChar != nil)
    }
  }

  public static func parse(_ body: String) -> [TaskLine] {
    var found: [TaskLine] = []
    for (index, entry) in scan(body).enumerated() where !entry.inFence {
      let ns = entry.line as NSString
      guard let m = taskLine.firstMatch(in: entry.line, range: NSRange(location: 0, length: ns.length)) else { continue }
      var rest = ns.substring(with: m.range(at: 4))
      var id: TaskID?
      var due: String?
      var who: String?
      for _ in 0..<3 {
        let r = NSRange(location: 0, length: (rest as NSString).length)
        if id == nil, let mm = trailingId.firstMatch(in: rest, range: r) {
          id = Int((rest as NSString).substring(with: mm.range(at: 1)))
          rest = (rest as NSString).substring(to: mm.range.location)
          continue
        }
        if due == nil, let mm = trailingDue.firstMatch(in: rest, range: r) {
          let date = (rest as NSString).substring(with: mm.range(at: 1))
          if isCalendarDate(date) {
            due = date
            rest = (rest as NSString).substring(to: mm.range.location)
            continue
          }
        }
        if who == nil, let mm = trailingWho.firstMatch(in: rest, range: r) {
          who = (rest as NSString).substring(with: mm.range(at: 1))
          rest = (rest as NSString).substring(to: mm.range.location)
          continue
        }
        break
      }
      var title = rest.trimmingCharacters(in: .whitespaces)
      if let who { title = title.isEmpty ? "" : "\(title) @\(who)" }
      guard !title.isEmpty else { continue }
      let done = ns.substring(with: m.range(at: 3)) != " "
      found.append(TaskLine(index: index, done: done, title: title, dueDate: due, id: id))
    }
    return found
  }

  public static func parseLinks(_ body: String) -> [LinkLine] {
    var found: [LinkLine] = []
    for (index, entry) in scan(body).enumerated() where !entry.inFence {
      let ns = entry.line as NSString
      guard let m = linkLine.firstMatch(in: entry.line, range: NSRange(location: 0, length: ns.length)) else { continue }
      var rest = ns.substring(with: m.range(at: 3))
      var id: LinkID?
      if let mm = trailingLinkId.firstMatch(in: rest, range: NSRange(location: 0, length: (rest as NSString).length)) {
        id = Int((rest as NSString).substring(with: mm.range(at: 1)))
        rest = (rest as NSString).substring(to: mm.range.location)
      }
      rest = rest.trimmingCharacters(in: .whitespaces)
      var title: String?
      var url = rest
      let r = rest as NSString
      if let md = markdownLink.firstMatch(in: rest, range: NSRange(location: 0, length: r.length)) {
        let raw = r.substring(with: md.range(at: 1))
          .replacingOccurrences(of: #"\\([\\\[\]])"#, with: "$1", options: .regularExpression)
          .trimmingCharacters(in: .whitespaces)
        title = raw.isEmpty ? nil : raw
        url = r.substring(with: md.range(at: 2)).trimmingCharacters(in: .whitespaces)
      }
      if url.hasPrefix("<"), url.hasSuffix(">") { url = String(url.dropFirst().dropLast()).trimmingCharacters(in: .whitespaces) }
      guard httpURL.firstMatch(in: url, range: NSRange(location: 0, length: (url as NSString).length)) != nil else { continue }
      found.append(LinkLine(index: index, title: title, url: url, id: id))
    }
    return found
  }

  // A link's address may hold one level of parentheses: [Foo](https://en.wikipedia.org/wiki/Foo_(bar)).
  nonisolated(unsafe) static let inlineLink = try! NSRegularExpression(
    pattern: #"(!?)\[([^\[\]\n]*)\]\((?:<(https?://[^\s<>]+)>|(https?://(?:[^\s()]|\([^\s()]*\))+))(?:[ \t]+"[^"\n]*")?\)"#, options: .caseInsensitive)
  nonisolated(unsafe) static let autolink = try! NSRegularExpression(pattern: #"<(https?://[^\s<>]+)>"#, options: .caseInsensitive)
  nonisolated(unsafe) static let bareURL = try! NSRegularExpression(pattern: #"https?://[^\s<>"`]+"#, options: .caseInsensitive)
  nonisolated(unsafe) static let codeSpan = try! NSRegularExpression(pattern: #"`[^`\n]*`"#)

  /// A URL as saved links store it (the server's `new URL(x).href`, shared/note-lines.ts canonicalUrl:
  /// "HTTPS://Example.com:443/a/../b" → "https://example.com/b"), or nil if it isn't an http(s) URL
  /// without credentials. Compare addresses by this. Written by hand after the URL standard, because
  /// Foundation re-encodes what it doesn't like ("%20" → "%2520", "[" → "%5B"). Not done: IDN hosts.
  public static func canonicalURL(_ value: String) -> String? {
    let raw = value.trimmingCharacters(in: .whitespaces)
    let ns = raw as NSString
    guard let m = urlParts.firstMatch(in: raw, range: NSRange(location: 0, length: ns.length)) else { return nil }
    func part(_ i: Int) -> String? { m.range(at: i).location == NSNotFound ? nil : ns.substring(with: m.range(at: i)) }
    let scheme = (part(1) ?? "").lowercased()
    let authority = part(2) ?? ""
    guard !authority.contains("@"),
          let hm = hostPort.firstMatch(in: authority, range: NSRange(location: 0, length: (authority as NSString).length)) else { return nil }
    let host = (authority as NSString).substring(with: hm.range(at: 1)).lowercased()
    guard !host.isEmpty, !host.contains(where: { " %/\\".contains($0) }) else { return nil }
    var port = ""
    if hm.range(at: 2).location != NSNotFound, hm.range(at: 2).length > 0 {
      guard let n = Int((authority as NSString).substring(with: hm.range(at: 2))), n <= 65535 else { return nil }
      if !(scheme == "https" && n == 443) && !(scheme == "http" && n == 80) { port = ":\(n)" }
    }
    let path = (part(3) ?? "").replacingOccurrences(of: "\\", with: "/") // http(s) URLs read "\" as "/"
    var out = "\(scheme)://\(host)\(port)\(percentEncoded(resolvingDots(path), pathSet))"
    if let query = part(4) { out += "?" + percentEncoded(String(query.dropFirst()), querySet) }
    if let fragment = part(5) { out += "#" + percentEncoded(String(fragment.dropFirst()), fragmentSet) }
    return out.count <= 4096 ? out : nil
  }

  /// A stored address (see canonicalURL) to open or share. Foundation's `URL(string:)` would re-encode
  /// the escapes already in it ("?q[a]=b%20c" → "q%5Ba%5D=b%2520c"); this escapes only what it can't take.
  public static func openableURL(_ stored: String) -> URL? {
    let ns = stored as NSString
    guard let m = urlParts.firstMatch(in: stored, range: NSRange(location: 0, length: ns.length)) else { return URL(string: stored) }
    let authority = "\(ns.substring(with: m.range(at: 1)))://\(ns.substring(with: m.range(at: 2)))"
    let rest = ns.substring(from: m.range(at: 2).location + m.range(at: 2).length)
    let fragmentAt = rest.firstIndex(of: "#")
    var out = authority + uriEscaped(String(rest[..<(fragmentAt ?? rest.endIndex)]))
    if let fragmentAt { out += "#" + uriEscaped(String(rest[rest.index(after: fragmentAt)...])) }
    return URL(string: out, encodingInvalidCharacters: false) ?? URL(string: stored)
  }

  static let uriAllowed = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~!$&'()*+,;=:@/?%".utf8)

  /// Keeps each "%XX" escape; a "%" without two hex digits after it is a plain percent sign ("50%" → "50%25").
  static func uriEscaped(_ s: String) -> String {
    let bytes = Array(s.utf8)
    func isHex(_ i: Int) -> Bool { i < bytes.count && (Character(Unicode.Scalar(bytes[i])).isHexDigit) }
    var out = ""
    for (i, byte) in bytes.enumerated() {
      let escape = byte == UInt8(ascii: "%") && isHex(i + 1) && isHex(i + 2)
      if uriAllowed.contains(byte), byte != UInt8(ascii: "%") || escape {
        out.unicodeScalars.append(Unicode.Scalar(byte))
      } else {
        out += String(format: "%%%02X", byte)
      }
    }
    return out
  }

  nonisolated(unsafe) static let urlParts = try! NSRegularExpression(pattern: #"^(https?)://([^/\\?#]*)([^?#]*)(\?[^#]*)?(#.*)?$"#, options: .caseInsensitive)
  nonisolated(unsafe) static let hostPort = try! NSRegularExpression(pattern: #"^(\[[^\]]*\]|[^:\[\]]*)(?::(\d*))?$"#)
  // What the URL standard percent-encodes (besides controls, space and non-ASCII) in each part.
  static let pathSet = Set("\"#<>?`{}".utf8)
  static let querySet = Set("\"#<>'".utf8)
  static let fragmentSet = Set("\"<>`".utf8)

  static func percentEncoded(_ s: String, _ set: Set<UInt8>) -> String {
    var out = ""
    for byte in s.utf8 {
      if byte <= 0x20 || byte >= 0x7F || set.contains(byte) {
        out += String(format: "%%%02X", byte)
      } else {
        out.unicodeScalars.append(Unicode.Scalar(byte))
      }
    }
    return out
  }

  /// "/a/./b/../c" → "/a/c" (also "%2e"), an empty path → "/".
  static func resolvingDots(_ path: String) -> String {
    let segments = path.split(separator: "/", omittingEmptySubsequences: false).dropFirst()
    var kept: [Substring] = []
    for (i, segment) in segments.enumerated() {
      let last = i == segments.count - 1
      switch segment.lowercased().replacingOccurrences(of: "%2e", with: ".") {
      case "..":
        if !kept.isEmpty { kept.removeLast() }
        if last { kept.append("") }
      case ".":
        if last { kept.append("") }
      default:
        kept.append(segment)
      }
    }
    return "/" + kept.joined(separator: "/")
  }

  /// A bare URL ends before the punctuation around it ("see https://a.dev/x." or "(https://a.dev)").
  static func trimBareURL(_ url: String) -> String {
    let chars = Array(url)
    var end = chars.count
    func trim() { while end > 0, ".,;:!?'\"*_~".contains(chars[end - 1]) { end -= 1 } }
    trim()
    let open = chars[..<end].filter { $0 == "(" }.count
    var close = chars[..<end].filter { $0 == ")" }.count
    // One pass from the end: an unmatched ")" closes the text around the URL.
    while end > 0, chars[end - 1] == ")", open < close {
      end -= 1
      close -= 1
      trim()
    }
    return String(chars[..<end])
  }

  /// Blanks out every match of `regex` in `line` (same length, so positions hold), handing each to `found` first.
  static func takeMatches(_ regex: NSRegularExpression, in line: String, _ found: (NSTextCheckingResult, NSString) -> Void) -> String {
    let ns = line as NSString
    let matches = regex.matches(in: line, range: NSRange(location: 0, length: ns.length))
    for m in matches { found(m, ns) }
    let out = NSMutableString(string: line)
    for m in matches.reversed() { out.replaceCharacters(in: m.range, with: String(repeating: " ", count: m.range.length)) }
    return out as String
  }

  /// The addresses in one line, by position (web: lineUrls).
  static func lineURLs(_ line: String) -> [(at: Int, url: String, title: String?)] {
    var found: [(at: Int, url: String, title: String?)] = []
    var rest = takeMatches(codeSpan, in: line) { _, _ in }
    rest = takeMatches(inlineLink, in: rest) { m, ns in
      guard m.range(at: 1).length == 0 else { return }
      let urlRange = m.range(at: 3).location != NSNotFound ? m.range(at: 3) : m.range(at: 4)
      let title = ns.substring(with: m.range(at: 2))
        .replacingOccurrences(of: #"\\([\\\[\]])"#, with: "$1", options: .regularExpression)
        .trimmingCharacters(in: .whitespaces)
      found.append((m.range.location, ns.substring(with: urlRange), title.isEmpty ? nil : title))
    }
    rest = takeMatches(autolink, in: rest) { m, ns in found.append((m.range.location, ns.substring(with: m.range(at: 1)), nil)) }
    _ = takeMatches(bareURL, in: rest) { m, ns in found.append((m.range.location, trimBareURL(ns.substring(with: m.range)), nil)) }
    return found.sorted { $0.at < $1.at }
  }

  /// The http(s) addresses in a note's text outside its 🔗 lines and code (shared/note-lines.ts
  /// parseTextUrls): Markdown links (not images), `<https://…>` and bare URLs. Each once (as `canonicalURL`
  /// gives it), first appearance first.
  public static func parseTextURLs(_ body: String) -> [TextURL] {
    let linkLines = Set(parseLinks(body).map(\.index))
    var found: [TextURL] = []
    for (index, entry) in scan(body).enumerated() where !entry.inFence && !linkLines.contains(index) {
      for (_, raw, title) in lineURLs(entry.line) {
        guard let url = canonicalURL(raw) else { continue }
        if let i = found.firstIndex(where: { $0.url == url }) {
          if found[i].title == nil, let title { found[i].title = title }
        } else {
          found.append(TextURL(url: url, title: title))
        }
      }
    }
    return found
  }

  // MARK: comment anchors (shared/note-lines.ts)

  /// Whether a line (without any comment id) may carry one: text, and neither a checkbox nor a 🔗 line.
  static func takesComment(_ line: String) -> Bool {
    let r = NSRange(location: 0, length: (line as NSString).length)
    return !line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && taskLine.firstMatch(in: line, range: r) == nil
      && linkLine.firstMatch(in: line, range: r) == nil
  }

  /// The line without a trailing comment id, and that id (nil when it has none).
  public static func splitCommentId(_ line: String) -> (text: String, id: NoteCommentID?) {
    let ns = line as NSString
    guard let m = trailingCommentId.firstMatch(in: line, range: NSRange(location: 0, length: ns.length)),
          let id = Int(ns.substring(with: m.range(at: 1))) else { return (line, nil) }
    return (ns.substring(to: m.range.location), id)
  }

  /// The lines that carry a comment id, in order. Ids on lines that can't take one are left out.
  public static func parseCommentAnchors(_ body: String) -> [CommentAnchor] {
    scan(body).enumerated().compactMap { index, entry in
      guard !entry.inFence else { return nil }
      let (text, id) = splitCommentId(entry.line)
      guard let id, takesComment(text) else { return nil }
      return CommentAnchor(index: index, id: id, text: text)
    }
  }

  /// The lines that can take a comment and have none yet, by line number.
  public static func commentableLines(_ body: String) -> [(index: Int, text: String)] {
    scan(body).enumerated().compactMap { index, entry in
      guard !entry.inFence else { return nil }
      let (text, id) = splitCommentId(entry.line)
      return id == nil && takesComment(text) ? (index, text) : nil
    }
  }

  static func isCalendarDate(_ s: String) -> Bool {
    let f = DateFormatter()
    f.calendar = Calendar(identifier: .gregorian)
    f.timeZone = TimeZone(identifier: "UTC")
    f.dateFormat = "yyyy-MM-dd"
    guard let d = f.date(from: s) else { return false }
    return f.string(from: d) == s
  }

  /// The text people edit (ids removed) and the id of each line: "t123" for a task, "l45" for a link,
  /// "c12" for a comment.
  public static func withoutLineIds(_ body: String) -> (text: String, ids: [String?]) {
    var lines = body.components(separatedBy: "\n")
    var ids = [String?](repeating: nil, count: lines.count)
    let found = parse(body).compactMap { l in l.id.map { (l.index, "t\($0)") } }
      + parseLinks(body).compactMap { l in l.id.map { (l.index, "l\($0)") } }
      + parseCommentAnchors(body).map { ($0.index, "c\($0.id)") }
    for (index, id) in found {
      ids[index] = id
      let text = lines[index] as NSString
      let at = text.range(of: "^\(id)", options: .backwards)
      guard at.location != NSNotFound else { continue }
      var from = at.location
      while from > 0, [" ", "\t"].contains(text.substring(with: NSRange(location: from - 1, length: 1))) { from -= 1 }
      lines[index] = text.substring(to: from) + text.substring(from: at.location + at.length)
    }
    return (lines.joined(separator: "\n"), ids)
  }

  /// Puts ids back at the end of the lines they belong to: task ids on checkbox lines, link ids on
  /// 🔗 lines, comment ids on any other line with text (others drop them, and no id is used twice).
  public static func withLineIds(_ text: String, ids: [String?]) -> String {
    let lines = text.components(separatedBy: "\n")
    let taskLines = Set(parse(text).map(\.index))
    let linkLines = Set(parseLinks(text).map(\.index))
    let commentLines = Set(commentableLines(text).map(\.index))
    func allowed(for id: String) -> Set<Int> {
      if id.hasPrefix("t") { return taskLines }
      return id.hasPrefix("l") ? linkLines : id.hasPrefix("c") ? commentLines : []
    }
    var used = Set<String>()
    return lines.enumerated().map { i, line in
      guard i < ids.count, let id = ids[i], !used.contains(id) else { return line }
      guard allowed(for: id).contains(i) else { return line }
      used.insert(id)
      var trimmed = line
      while trimmed.hasSuffix(" ") || trimmed.hasSuffix("\t") { trimmed.removeLast() }
      return "\(trimmed) ^\(id)"
    }.joined(separator: "\n")
  }
}

// MARK: - task and link ids kept out of the editor's text

/// Task, link and comment ids ("t123", "l45", "c12") attached to positions (UTF-16 offsets at the start of their
/// lines), moved along with edits the way the web editor's markers are: typing at the very start of
/// a line keeps the id on it, deleting the line drops it.
public struct LineIdTracker: Sendable {
  public private(set) var markers: [(position: Int, id: String)]
  /// Where a comment being written will be anchored: a position that follows edits made meanwhile,
  /// and goes away with its line's first character (web: pendingAnchorField).
  public var pendingAnchor: Int?
  /// The note's comments that exist; nil until they've loaded. A deleted comment's id stays on its line
  /// (so undoing the delete puts it back there), but the line is free for another (web: isDeletedComment).
  public var existingComments: Set<NoteCommentID>?

  public init(markers: [(position: Int, id: String)] = []) {
    self.markers = markers
  }

  /// Loads a stored body: the text to show, and the ids at the start of their lines.
  public static func load(_ body: String) -> (text: String, tracker: LineIdTracker) {
    let (text, ids) = NoteLines.withoutLineIds(body)
    var markers: [(Int, String)] = []
    var offset = 0
    for (i, line) in text.components(separatedBy: "\n").enumerated() {
      if i < ids.count, let id = ids[i] { markers.append((offset, id)) }
      offset += (line as NSString).length + 1
    }
    return (text, LineIdTracker(markers: markers))
  }

  /// An edit replaced `oldLength` UTF-16 units at `location` with `newLength` units. Given the text
  /// before (`old`) and after (`new`), a comment whose line the edit takes away (joined into the line
  /// above, or deleted from its start through its line break) goes loose rather than moving to
  /// another line, and comes back when the text does (undo). Returns the comment ids it took off.
  @discardableResult
  public mutating func edit(location: Int, oldLength: Int, newLength: Int, old: NSString? = nil, new: NSString? = nil) -> [String] {
    let end = location + oldLength
    let delta = newLength - oldLength
    // Texts that don't match the edit are no help.
    var old = old
    var new = new
    if let o = old, let n = new, end > o.length || o.length + delta != n.length {
      old = nil
      new = nil
    }
    var dropped: [(position: Int, id: String)] = []
    markers = markers.compactMap { marker in
      let pos = marker.position
      let isComment = marker.id.hasPrefix("c")
      if isComment, let old, let new, Self.losesLine(pos, location: location, end: end, newLength: newLength, old: old, new: new) {
        dropped.append(marker)
        return nil
      }
      if pos >= end { return (pos + delta, marker.id) }
      if pos > location { // the deletion went across it
        if isComment { dropped.append(marker) }
        return nil
      }
      return marker
    }
    if let at = pendingAnchor {
      if at >= location + oldLength { pendingAnchor = at + delta }
      else if at >= location && oldLength > 0 { pendingAnchor = nil }
    }
    trackDrops(dropped, location: location, oldLength: oldLength, newLength: newLength, old: old, new: new)
    return dropped.map(\.id)
  }

  /// Whether an edit replacing `location..<end` takes away the line starting at `pos`.
  static func losesLine(_ pos: Int, location: Int, end: Int, newLength: Int, old: NSString, new: NSString) -> Bool {
    guard end > location, pos >= location, pos <= end, pos <= old.length else { return false }
    if pos < end { return old.substring(with: NSRange(location: pos, length: end - pos)).contains("\n") }
    // Its line break went: it's on the line above unless the replacement ends in one.
    let at = location + newLength
    return pos > location && at > 0 && at <= new.length && new.character(at: at - 1) != 10
  }

  // MARK: comments put back by undo

  /// The comments the latest edits took off their lines: the text they replaced, where that text
  /// was, and where each comment was in it. When that text is back (undo, or typed again), so are they.
  struct Drop: Sendable {
    var at: Int
    /// The length of what's there now in place of `removed`.
    var inserted: Int
    var removed: String
    var offsets: [(offset: Int, id: String)]

    /// The record after another edit, and where in `removed` the text that edit deleted went (nil
    /// when it isn't part of it); no record when the edit cuts into it.
    func after(location: Int, oldLength: Int, newLength: Int, deleted: String) -> (drop: Drop, deletedAt: Int?)? {
      var next = self
      if oldLength > 0 && location + oldLength == at { // deleting further back (Backspace again)
        next.at = location
        next.removed = deleted + removed
        next.inserted += newLength
        next.offsets = offsets.map { ($0.offset + oldLength, $0.id) }
        return (next, 0)
      }
      if location >= at && location + oldLength <= at + inserted { // typing where the text went
        next.inserted += newLength - oldLength
        return (next, nil)
      }
      if oldLength > 0 && location == at + inserted { // deleting forward
        let deletedAt = (removed as NSString).length
        next.removed += deleted
        next.inserted += newLength
        return (next, deletedAt)
      }
      if location + oldLength <= at { next.at += newLength - oldLength } else if location < at + inserted { return nil }
      return (next, nil)
    }
  }

  private var lastDrop: Drop?

  private mutating func trackDrops(_ dropped: [(position: Int, id: String)], location: Int, oldLength: Int, newLength: Int, old: NSString?, new: NSString?) {
    guard let old, let new else { return lastDrop = nil }
    let deleted = old.substring(with: NSRange(location: location, length: min(oldLength, old.length - location)))
    let merged = lastDrop?.after(location: location, oldLength: oldLength, newLength: newLength, deleted: deleted)
    lastDrop = merged?.drop
    if !dropped.isEmpty {
      let offsets = dropped.map { (offset: $0.position - location, id: $0.id) }
      if var drop = merged?.drop, let base = merged?.deletedAt {
        drop.offsets += offsets.map { ($0.offset + base, $0.id) }
        lastDrop = drop
      } else {
        lastDrop = Drop(at: location, inserted: newLength, removed: deleted, offsets: offsets)
      }
    }
    guard let drop = lastDrop, drop.at + drop.inserted <= new.length,
      new.substring(with: NSRange(location: drop.at, length: drop.inserted)) == drop.removed else { return }
    let present = Set(markers.map(\.id))
    for (offset, id) in drop.offsets where !present.contains(id) { markers.append((drop.at + offset, id)) }
    lastDrop = nil
  }

  /// The body to store: `text` with each id put back on the line its marker is on.
  public func serialize(_ text: String) -> String {
    NoteLines.withLineIds(text, ids: lineIds(text))
  }

  /// UTF-16 offset where each line of `text` starts.
  public static func lineStarts(_ text: String) -> [Int] {
    var starts: [Int] = []
    var offset = 0
    for line in text.components(separatedBy: "\n") {
      starts.append(offset)
      offset += (line as NSString).length + 1
    }
    return starts
  }

  /// The line (0-based) that `position` falls on.
  static func line(of position: Int, starts: [Int]) -> Int {
    var lo = 0
    var hi = starts.count - 1
    while lo < hi {
      let mid = (lo + hi + 1) / 2
      if starts[mid] <= position { lo = mid } else { hi = mid - 1 }
    }
    return lo
  }

  /// Whether `id` is a comment's that was deleted (false while the comments haven't loaded).
  func isDeletedComment(_ id: String) -> Bool {
    guard let existingComments, id.hasPrefix("c"), let comment = Int(id.dropFirst()) else { return false }
    return !existingComments.contains(comment)
  }

  /// The id each line of `text` carries (the first marker on it); `live` leaves out deleted comments'.
  func lineIds(_ text: String, live: Bool = false) -> [String?] {
    let starts = Self.lineStarts(text)
    var ids = [String?](repeating: nil, count: starts.count)
    for marker in markers.sorted(by: { $0.position < $1.position }) where !(live && isDeletedComment(marker.id)) {
      let line = Self.line(of: marker.position, starts: starts)
      if ids[line] == nil { ids[line] = marker.id }
    }
    return ids
  }

  // MARK: comments

  /// What the line at `position` holds: the comment anchored to it, or whether it can take one.
  public func commentTarget(at position: Int, in text: String) -> NoteCommentTarget {
    let starts = Self.lineStarts(text)
    let line = Self.line(of: position, starts: starts)
    let lineText = text.components(separatedBy: "\n")[line]
    let id = lineIds(text, live: true)[line]
    let commentId = id.flatMap { $0.hasPrefix("c") ? Int($0.dropFirst()) : nil }
    let free = id == nil && NoteLines.commentableLines(text).contains { $0.index == line }
    return NoteCommentTarget(line: line, text: lineText, commentId: commentId, canComment: free)
  }

  /// Where each line of `text` that can take a comment starts (it has text, no id, and isn't a
  /// checkbox or 🔗 line): where comment mode offers one.
  public func commentableLineStarts(in text: String) -> [Int] {
    let starts = Self.lineStarts(text)
    let ids = lineIds(text, live: true)
    return NoteLines.commentableLines(text).compactMap { ids[$0.index] == nil ? starts[$0.index] : nil }
  }

  /// Puts comment `id` on the line at `position`, if that line can take it. False when it can't.
  @discardableResult
  public mutating func anchorComment(_ id: NoteCommentID, at position: Int, in text: String) -> Bool {
    let target = commentTarget(at: position, in: text)
    guard target.canComment else { return false }
    detachComment(id)
    let start = Self.lineStarts(text)[target.line]
    let deleted = Set(markers.filter { $0.position == start && isDeletedComment($0.id) }.map(\.id))
    markers.removeAll { deleted.contains($0.id) }
    markers.append((start, "c\(id)"))
    return true
  }

  /// Takes comment `id` off its line (the comment becomes loose).
  public mutating func detachComment(_ id: NoteCommentID) {
    markers.removeAll { $0.id == "c\(id)" }
  }

  /// The line (0-based) comment `id` is anchored to in `text`, or nil when it's loose.
  public func commentLine(_ id: NoteCommentID, in text: String) -> Int? {
    lineIds(text).firstIndex { $0 == "c\(id)" }
  }
}

/// The line the cursor is on, for the comments panel (web: CommentTarget).
public struct NoteCommentTarget: Equatable, Sendable {
  /// 0-based line number.
  public var line: Int
  public var text: String
  public var commentId: NoteCommentID?
  public var canComment: Bool
}

// MARK: - three-way merge (shared/text-merge.ts)

public enum TextMerge {
  static func matchLines(_ a: [String], _ b: [String]) -> [Int] {
    var match = [Int](repeating: -1, count: a.count)
    var start = 0
    while start < a.count, start < b.count, a[start] == b[start] {
      match[start] = start
      start += 1
    }
    var endA = a.count
    var endB = b.count
    while endA > start, endB > start, a[endA - 1] == b[endB - 1] {
      endA -= 1
      endB -= 1
      match[endA] = endB
    }
    let n = endA - start
    let m = endB - start
    if n == 0 || m == 0 || n * m > 4_000_000 { return match }
    let width = m + 1
    var lcs = [Int32](repeating: 0, count: (n + 1) * width)
    for i in stride(from: n - 1, through: 0, by: -1) {
      for j in stride(from: m - 1, through: 0, by: -1) {
        lcs[i * width + j] = a[start + i] == b[start + j]
          ? lcs[(i + 1) * width + j + 1] + 1
          : max(lcs[(i + 1) * width + j], lcs[i * width + j + 1])
      }
    }
    var i = 0
    var j = 0
    while i < n, j < m {
      if a[start + i] == b[start + j] {
        match[start + i] = start + j
        i += 1
        j += 1
      } else if lcs[(i + 1) * width + j] >= lcs[i * width + j + 1] {
        i += 1
      } else {
        j += 1
      }
    }
    return match
  }

  /// Merges `mine` and `theirs`, both edited from `base`. Same lines changed differently: mine wins
  /// and it counts as a conflict (the other version stays in the note's history). Task and link lines
  /// only `theirs` has (`^t123` / `^l45` new since `base`) are kept even then, above mine: dropping one
  /// would trash that task or link.
  public static func merge(base: String, mine: String, theirs: String) -> (text: String, conflicts: Int) {
    if mine == theirs || theirs == base { return (mine, 0) }
    if mine == base { return (theirs, 0) }
    let known = Set((NoteLines.parse(base) + NoteLines.parse(mine)).compactMap(\.id))
    let knownLinks = Set((NoteLines.parseLinks(base) + NoteLines.parseLinks(mine)).compactMap(\.id))
    /// A task title as the server keeps it: trimmed, single spaces, no trailing @assignee, any case.
    func sameTitle(_ title: String) -> String {
      title.replacingOccurrences(of: #"\s+@[A-Za-z0-9_.-]+$"#, with: "", options: .regularExpression)
        .split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    }
    /// Their new task and link lines in a conflicting region, unless the line is just one of ours given its id.
    func theirNewLines(_ part: [String], _ original: [String]) -> [String] {
      let was = original.joined(separator: "\n")
      let now = part.joined(separator: "\n")
      let stamped = Set(NoteLines.parse(was).filter { $0.id == nil }.map { sameTitle($0.title) })
      let stampedURLs = Set(NoteLines.parseLinks(was).filter { $0.id == nil }.map(\.url))
      let keep = Set(
        NoteLines.parse(now).filter { l in l.id.map { !known.contains($0) } == true && !stamped.contains(sameTitle(l.title)) }.map(\.index)
          + NoteLines.parseLinks(now).filter { l in l.id.map { !knownLinks.contains($0) } == true && !stampedURLs.contains(l.url) }.map(\.index)
      )
      return part.indices.filter { keep.contains($0) }.map { part[$0] }
    }
    let o = base.components(separatedBy: "\n")
    let a = mine.components(separatedBy: "\n")
    let b = theirs.components(separatedBy: "\n")
    let toA = matchLines(o, a)
    let toB = matchLines(o, b)
    var out: [String] = []
    var conflicts = 0
    var i = 0
    var j = 0
    var k = 0
    while true {
      var x = i
      while x < o.count, toA[x] < j || toB[x] < k { x += 1 }
      let stable = x < o.count
      let ja = stable ? toA[x] : a.count
      let kb = stable ? toB[x] : b.count
      let ours = Array(a[j..<ja])
      let theirsPart = Array(b[k..<kb])
      let original = Array(o[i..<x])
      if ours == original { out += theirsPart }
      else if theirsPart == original || ours == theirsPart { out += ours }
      else {
        out += theirNewLines(theirsPart, original) + ours // above ours: never inside a fence we opened
        conflicts += 1
      }
      if !stable { break }
      out.append(o[x])
      i = x + 1
      j = ja + 1
      k = kb + 1
    }
    return (out.joined(separator: "\n"), conflicts)
  }
}
