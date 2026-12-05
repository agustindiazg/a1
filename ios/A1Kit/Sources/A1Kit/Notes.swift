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

// MARK: - checkbox lines (shared/note-lines.ts)

/// A checkbox line in a note: "- [ ] Title 📅 2026-12-05 ^t123". The `^t123` id ties it to its task.
public struct TaskLine: Equatable, Sendable {
  public var index: Int
  public var done: Bool
  public var title: String
  public var dueDate: String?
  public var id: TaskID?
}

public enum NoteLines {
  nonisolated(unsafe) static let taskLine = try! NSRegularExpression(pattern: #"^(\s*)([-*+])[ \t]+\[([ xX])\][ \t]+(.*)$"#)
  nonisolated(unsafe) static let trailingId = try! NSRegularExpression(pattern: #"[ \t]*\^t(\d+)[ \t]*$"#)
  nonisolated(unsafe) static let trailingDue = try! NSRegularExpression(pattern: #"[ \t]+📅[ \t]*(\d{4}-\d{2}-\d{2})[ \t]*$"#)
  nonisolated(unsafe) static let trailingWho = try! NSRegularExpression(pattern: #"[ \t]+@([A-Za-z0-9_.-]+)[ \t]*$"#)
  nonisolated(unsafe) static let fence = try! NSRegularExpression(pattern: #"^\s{0,3}(`{3,}|~{3,})"#)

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

  static func isCalendarDate(_ s: String) -> Bool {
    let f = DateFormatter()
    f.calendar = Calendar(identifier: .gregorian)
    f.timeZone = TimeZone(identifier: "UTC")
    f.dateFormat = "yyyy-MM-dd"
    guard let d = f.date(from: s) else { return false }
    return f.string(from: d) == s
  }

  /// The text people edit (ids removed) and the task id of each line.
  public static func withoutTaskIds(_ body: String) -> (text: String, ids: [TaskID?]) {
    var lines = body.components(separatedBy: "\n")
    var ids = [TaskID?](repeating: nil, count: lines.count)
    for line in parse(body) {
      guard let id = line.id else { continue }
      ids[line.index] = id
      let text = lines[line.index] as NSString
      let token = "^t\(id)"
      let at = text.range(of: token, options: .backwards)
      guard at.location != NSNotFound else { continue }
      var from = at.location
      while from > 0, [" ", "\t"].contains(text.substring(with: NSRange(location: from - 1, length: 1))) { from -= 1 }
      lines[line.index] = text.substring(to: from) + text.substring(from: at.location + at.length)
    }
    return (lines.joined(separator: "\n"), ids)
  }

  /// Puts ids back at the end of the checkbox lines they belong to (lines that aren't tasks drop them).
  public static func withTaskIds(_ text: String, ids: [TaskID?]) -> String {
    let lines = text.components(separatedBy: "\n")
    let taskLines = Set(parse(text).map(\.index))
    var used = Set<TaskID>()
    return lines.enumerated().map { i, line in
      guard i < ids.count, let id = ids[i], taskLines.contains(i), !used.contains(id) else { return line }
      used.insert(id)
      var trimmed = line
      while trimmed.hasSuffix(" ") || trimmed.hasSuffix("\t") { trimmed.removeLast() }
      return "\(trimmed) ^t\(id)"
    }.joined(separator: "\n")
  }
}

// MARK: - task ids kept out of the editor's text

/// Task ids attached to positions (UTF-16 offsets at the start of their lines), moved along with
/// edits the way the web editor's markers are: typing at the very start of a line keeps the id on
/// it, deleting the line drops it.
public struct TaskIdTracker: Sendable {
  public private(set) var markers: [(position: Int, id: TaskID)]

  public init(markers: [(position: Int, id: TaskID)] = []) {
    self.markers = markers
  }

  /// Loads a stored body: the text to show, and the ids at the start of their lines.
  public static func load(_ body: String) -> (text: String, tracker: TaskIdTracker) {
    let (text, ids) = NoteLines.withoutTaskIds(body)
    var markers: [(Int, TaskID)] = []
    var offset = 0
    for (i, line) in text.components(separatedBy: "\n").enumerated() {
      if i < ids.count, let id = ids[i] { markers.append((offset, id)) }
      offset += (line as NSString).length + 1
    }
    return (text, TaskIdTracker(markers: markers))
  }

  /// An edit replaced `oldLength` UTF-16 units at `location` with `newLength` units.
  public mutating func edit(location: Int, oldLength: Int, newLength: Int) {
    let delta = newLength - oldLength
    markers = markers.compactMap { marker in
      if marker.position >= location + oldLength { return (marker.position + delta, marker.id) }
      if marker.position >= location && oldLength > 0 { return nil } // the line's first character went away
      return marker
    }
  }

  /// The body to store: `text` with each id put back on the line its marker is on.
  public func serialize(_ text: String) -> String {
    let lines = text.components(separatedBy: "\n")
    var starts: [Int] = []
    var offset = 0
    for line in lines {
      starts.append(offset)
      offset += (line as NSString).length + 1
    }
    var ids = [TaskID?](repeating: nil, count: lines.count)
    for marker in markers.sorted(by: { $0.position < $1.position }) {
      var lo = 0
      var hi = starts.count - 1
      while lo < hi {
        let mid = (lo + hi + 1) / 2
        if starts[mid] <= marker.position { lo = mid } else { hi = mid - 1 }
      }
      if ids[lo] == nil { ids[lo] = marker.id }
    }
    return NoteLines.withTaskIds(text, ids: ids)
  }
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
  /// and it counts as a conflict (the other version stays in the note's history). Task lines only
  /// `theirs` has (`^t123` new since `base`) are kept even then, above mine: dropping one would trash that task.
  public static func merge(base: String, mine: String, theirs: String) -> (text: String, conflicts: Int) {
    if mine == theirs || theirs == base { return (mine, 0) }
    if mine == base { return (theirs, 0) }
    let known = Set((NoteLines.parse(base) + NoteLines.parse(mine)).compactMap(\.id))
    /// A task title as the server keeps it: trimmed, single spaces, no trailing @assignee, any case.
    func sameTitle(_ title: String) -> String {
      title.replacingOccurrences(of: #"\s+@[A-Za-z0-9_.-]+$"#, with: "", options: .regularExpression)
        .split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
    }
    /// Their new task lines in a conflicting region, unless the line is just one of ours given its id.
    func theirNewTasks(_ part: [String], _ original: [String]) -> [String] {
      let stamped = Set(NoteLines.parse(original.joined(separator: "\n")).filter { $0.id == nil }.map { sameTitle($0.title) })
      return NoteLines.parse(part.joined(separator: "\n")).compactMap { l in
        guard let id = l.id, !known.contains(id), !stamped.contains(sameTitle(l.title)) else { return nil }
        return part[l.index]
      }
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
        out += theirNewTasks(theirsPart, original) + ours // above ours: never inside a fence we opened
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
