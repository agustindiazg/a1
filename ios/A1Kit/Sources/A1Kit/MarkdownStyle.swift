import Foundation

/// What the note editor styles, as UTF-16 ranges over the Markdown text (platform-neutral: the app
/// turns these into fonts and colors). The Markdown stays exactly as typed: syntax is dimmed, not
/// hidden, and checkboxes are tappable ranges.
public enum MarkdownStyle {
  public enum Kind: Equatable, Sendable {
    case heading(Int)
    case bold, italic, strike, code, link
    /// Markup characters (#, **, -, >, backticks, link brackets and URLs): shown dimmed.
    case syntax
    case quote, codeBlock
    /// The "[ ]" / "[x]" of a checkbox line.
    case checkbox(checked: Bool)
    /// A checked checkbox line's text.
    case doneTask
  }

  public struct Span: Equatable, Sendable {
    public var kind: Kind
    public var range: NSRange
  }

  nonisolated(unsafe) static let heading = try! NSRegularExpression(pattern: #"^(#{1,6})[ \t]+"#)
  nonisolated(unsafe) static let quote = try! NSRegularExpression(pattern: #"^\s*>[ \t]?"#)
  nonisolated(unsafe) static let task = try! NSRegularExpression(pattern: #"^(\s*)([-*+])[ \t]+(\[[ xX]\])[ \t]+"#)
  nonisolated(unsafe) static let bullet = try! NSRegularExpression(pattern: #"^(\s*)([-*+]|\d+[.)])[ \t]+"#)
  nonisolated(unsafe) static let rule = try! NSRegularExpression(pattern: #"^\s{0,3}([-*_])([ \t]*\1){2,}[ \t]*$"#)
  nonisolated(unsafe) static let bold = try! NSRegularExpression(pattern: #"(\*\*|__)(?=\S)(.+?)(?<=\S)\1"#)
  nonisolated(unsafe) static let italic = try! NSRegularExpression(pattern: #"(?<![*_\w])([*_])(?=[^\s*_])(.+?)(?<=[^\s*_])\1(?![*_\w])"#)
  nonisolated(unsafe) static let strike = try! NSRegularExpression(pattern: #"(~~)(?=\S)(.+?)(?<=\S)~~"#)
  nonisolated(unsafe) static let code = try! NSRegularExpression(pattern: #"(`+)(.+?)\1"#)
  nonisolated(unsafe) static let link = try! NSRegularExpression(pattern: #"(\[)([^\]\n]+)(\]\()([^)\s]+)(\))"#)
  nonisolated(unsafe) static let url = try! NSRegularExpression(pattern: #"(?<![(\w])https?://[^\s)>\]]+"#)

  public static func spans(_ text: String) -> [Span] {
    var out: [Span] = []
    var offset = 0
    var fenceChar: Character?
    for line in text.components(separatedBy: "\n") {
      let ns = line as NSString
      let length = ns.length
      let whole = NSRange(location: 0, length: length)
      func add(_ kind: Kind, _ r: NSRange) {
        if r.location != NSNotFound, r.length > 0 { out.append(Span(kind: kind, range: NSRange(location: r.location + offset, length: r.length))) }
      }
      defer { offset += length + 1 }

      if let m = NoteLines.fence.firstMatch(in: line, range: whole) {
        let marker = ns.substring(with: m.range(at: 1)).first!
        if fenceChar == nil { fenceChar = marker } else if fenceChar == marker { fenceChar = nil }
        add(.codeBlock, whole)
        add(.syntax, whole)
        continue
      }
      if fenceChar != nil {
        add(.codeBlock, whole)
        continue
      }
      var inlineFrom = 0
      if let m = heading.firstMatch(in: line, range: whole) {
        add(.heading(m.range(at: 1).length), whole)
        add(.syntax, m.range)
        inlineFrom = m.range.length
      } else if let m = rule.firstMatch(in: line, range: whole) {
        add(.syntax, m.range)
        continue
      } else if let m = quote.firstMatch(in: line, range: whole) {
        add(.quote, whole)
        add(.syntax, m.range)
        inlineFrom = m.range.length
      }
      if let m = task.firstMatch(in: line, range: whole) {
        let box = m.range(at: 3)
        let checked = ns.substring(with: box).lowercased().contains("x")
        add(.syntax, m.range(at: 2))
        add(.checkbox(checked: checked), box)
        inlineFrom = m.range.length
        if checked { add(.doneTask, NSRange(location: m.range.length, length: length - m.range.length)) }
      } else if inlineFrom == 0, let m = bullet.firstMatch(in: line, range: whole) {
        add(.syntax, m.range(at: 2))
        inlineFrom = m.range.length
      }

      let inline = NSRange(location: inlineFrom, length: length - inlineFrom)
      var codeRanges: [NSRange] = []
      for m in code.matches(in: line, range: inline) {
        add(.code, m.range)
        add(.syntax, m.range(at: 1))
        add(.syntax, NSRange(location: NSMaxRange(m.range) - m.range(at: 1).length, length: m.range(at: 1).length))
        codeRanges.append(m.range)
      }
      func outsideCode(_ r: NSRange) -> Bool { !codeRanges.contains { NSIntersectionRange($0, r).length > 0 } }
      for m in link.matches(in: line, range: inline) where outsideCode(m.range) {
        add(.link, m.range(at: 2))
        add(.syntax, m.range(at: 1))
        add(.syntax, NSRange(location: m.range(at: 3).location, length: NSMaxRange(m.range(at: 5)) - m.range(at: 3).location))
      }
      for m in url.matches(in: line, range: inline) where outsideCode(m.range) {
        add(.link, m.range)
      }
      for (regex, kind) in [(bold, Kind.bold), (strike, .strike), (italic, .italic)] {
        for m in regex.matches(in: line, range: inline) where outsideCode(m.range) {
          add(kind, m.range)
          let mark = m.range(at: 1).length
          add(.syntax, NSRange(location: m.range.location, length: mark))
          add(.syntax, NSRange(location: NSMaxRange(m.range) - mark, length: mark))
        }
      }
    }
    return out
  }

  /// The range of the checkbox ("[ ]" / "[x]") at or around `position`, if that line is a task.
  public static func checkbox(at position: Int, in text: String) -> NSRange? {
    spans(text).first { span in
      if case .checkbox = span.kind { return NSLocationInRange(position, NSRange(location: span.range.location - 1, length: span.range.length + 2)) }
      return false
    }?.range
  }

  /// Toggles the checkbox whose range is `box`: "[ ]" ↔ "[x]".
  public static func toggled(_ box: NSRange, in text: String) -> (range: NSRange, replacement: String)? {
    let ns = text as NSString
    guard NSMaxRange(box) <= ns.length else { return nil }
    let inner = NSRange(location: box.location + 1, length: 1)
    let checked = ns.substring(with: inner).lowercased() == "x"
    return (inner, checked ? " " : "x")
  }
}
