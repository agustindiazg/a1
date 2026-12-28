import A1Kit
import SwiftUI
#if os(iOS)
import UIKit
typealias PlatformFont = UIFont
typealias PlatformColor = UIColor
typealias TextStorageEditActions = NSTextStorage.EditActions
#else
import AppKit
typealias PlatformFont = NSFont
typealias PlatformColor = NSColor
typealias TextStorageEditActions = NSTextStorageEditActions
#endif

/// The note editor's text and line ids, reachable from the note screen (to save, load what
/// someone else wrote, or focus). Task, link and comment ids never appear in the text: `tracker` keeps
/// them attached to their lines through every edit and `body()` puts them back (web: note-editor.ts).
@MainActor @Observable final class NoteEditorModel {
  #if os(iOS)
  @ObservationIgnored fileprivate weak var textView: NoteTextView?
  #else
  @ObservationIgnored fileprivate weak var textView: NoteNSTextView?
  #endif
  @ObservationIgnored fileprivate var tracker = LineIdTracker()
  /// Set while loading someone else's text, so it isn't reported as a local edit.
  @ObservationIgnored fileprivate var loading = false
  /// The line the cursor is on, for the comments panel (nil before the editor exists).
  private(set) var target: NoteCommentTarget?
  /// The comments that exist: only their lines show a 💬 (a deleted one keeps its id, for undo).
  @ObservationIgnored var knownComments: Set<NoteCommentID> = [] {
    didSet { if knownComments != oldValue { badgesChanged() } }
  }
  /// A comment was anchored or taken off its line: the body changed, save it like typing.
  @ObservationIgnored var onAnchorsChanged: () -> Void = {}
  /// The 💬 at the end of a commented line was tapped.
  @ObservationIgnored var onOpenComment: (NoteCommentID) -> Void = { _ in }

  /// The body as stored (with task ids), or nil before the editor exists.
  func body() -> String? {
    guard let storage = storage else { return nil }
    return tracker.serialize(storage.string)
  }

  /// Puts `body` in the editor, changing only what differs so the cursor stays put.
  func load(_ body: String) {
    guard let storage else { return }
    let (text, next) = LineIdTracker.load(body)
    let current = storage.string as NSString
    let target = text as NSString
    var start = 0
    while start < current.length, start < target.length, current.character(at: start) == target.character(at: start) { start += 1 }
    var endCur = current.length
    var endNew = target.length
    while endCur > start, endNew > start, current.character(at: endCur - 1) == target.character(at: endNew - 1) {
      endCur -= 1
      endNew -= 1
    }
    loading = true
    if endCur > start || endNew > start {
      storage.replaceCharacters(in: NSRange(location: start, length: endCur - start), with: target.substring(with: NSRange(location: start, length: endNew - start)))
    }
    // The comment being written keeps its line (the edit above already moved it).
    let pending = tracker.pendingAnchor
    tracker = next
    tracker.pendingAnchor = pending
    loading = false
    refreshTarget()
    badgesChanged()
  }

  // MARK: comments

  private var text: String { storage?.string ?? "" }

  private var cursor: Int {
    #if os(iOS)
    textView?.selectedRange.location ?? 0
    #else
    textView?.selectedRange().location ?? 0
    #endif
  }

  /// Recomputes `target` after the cursor moved or the text changed.
  func refreshTarget() {
    guard storage != nil else { return }
    let next = tracker.commentTarget(at: min(cursor, (text as NSString).length), in: text)
    if next != target { target = next }
  }

  /// Remembers the cursor's line for the comment about to be written. False when it can't take one.
  func startCompose() -> Bool {
    refreshTarget()
    guard let target, target.canComment else { return false }
    tracker.pendingAnchor = LineIdTracker.lineStarts(text)[target.line]
    return true
  }

  func cancelCompose() { tracker.pendingAnchor = nil }

  /// Anchors a comment just saved where writing started. False when that line went away or took another.
  func finishCompose(_ id: NoteCommentID) -> Bool {
    defer { tracker.pendingAnchor = nil }
    guard let at = tracker.pendingAnchor, tracker.anchorComment(id, at: at, in: text) else { return false }
    anchorsChanged()
    return true
  }

  /// Puts a loose comment on the cursor's line, if it can take one.
  func attachComment(_ id: NoteCommentID) {
    guard tracker.anchorComment(id, at: cursor, in: text) else { return }
    anchorsChanged()
  }

  func detachComment(_ id: NoteCommentID) {
    tracker.detachComment(id)
    anchorsChanged()
  }

  /// Moves the cursor to the comment's line and shows it.
  func reveal(_ id: NoteCommentID) {
    guard let line = tracker.commentLine(id, in: text) else { return }
    let range = NSRange(location: LineIdTracker.lineStarts(text)[line], length: 0)
    #if os(iOS)
    textView?.selectedRange = range
    textView?.scrollRangeToVisible(range)
    #else
    textView?.setSelectedRange(range)
    textView?.scrollRangeToVisible(range)
    #endif
    focus()
  }

  /// The commented lines that show a 💬: the comment and the offset where its line's text ends.
  fileprivate func commentBadges() -> [(id: NoteCommentID, end: Int)] {
    let ns = text as NSString
    return tracker.markers.compactMap { marker in
      guard marker.id.hasPrefix("c"), let id = Int(marker.id.dropFirst()), knownComments.contains(id), marker.position <= ns.length else { return nil }
      var start = 0
      var end = 0
      ns.getLineStart(&start, end: nil, contentsEnd: &end, for: NSRange(location: marker.position, length: 0))
      return end > start ? (id, end) : nil
    }
  }

  private func anchorsChanged() {
    refreshTarget()
    badgesChanged()
    onAnchorsChanged()
  }

  fileprivate func badgesChanged() {
    #if os(iOS)
    textView?.setNeedsLayout()
    #else
    textView?.needsDisplay = true
    #endif
  }

  func focus() {
    #if os(iOS)
    textView?.isEditable = true
    textView?.becomeFirstResponder()
    #else
    textView?.window?.makeFirstResponder(textView)
    #endif
  }

  private var storage: NSTextStorage? {
    #if os(iOS)
    textView?.textStorage
    #else
    textView?.textStorage
    #endif
  }
}

// MARK: - styling (shared)

private enum NoteStyle {
  static var bodyFont: PlatformFont {
    #if os(iOS)
    UIFont.preferredFont(forTextStyle: .body)
    #else
    NSFont.systemFont(ofSize: 14)
    #endif
  }

  static var label: PlatformColor {
    #if os(iOS)
    .label
    #else
    .labelColor
    #endif
  }

  static var secondary: PlatformColor {
    #if os(iOS)
    .secondaryLabel
    #else
    .secondaryLabelColor
    #endif
  }

  static var tertiary: PlatformColor {
    #if os(iOS)
    .tertiaryLabel
    #else
    .tertiaryLabelColor
    #endif
  }

  static var fill: PlatformColor {
    #if os(iOS)
    .tertiarySystemFill
    #else
    .quaternaryLabelColor
    #endif
  }

  static var tint: PlatformColor {
    #if os(iOS)
    .tintColor
    #else
    .controlAccentColor
    #endif
  }

  static func font(_ base: PlatformFont, size: CGFloat? = nil, bold: Bool = false, italic: Bool = false, mono: Bool = false) -> PlatformFont {
    let pointSize = size ?? base.pointSize
    if mono { return PlatformFont.monospacedSystemFont(ofSize: pointSize * 0.92, weight: bold ? .semibold : .regular) }
    #if os(iOS)
    var traits = base.fontDescriptor.symbolicTraits
    if bold { traits.insert(.traitBold) }
    if italic { traits.insert(.traitItalic) }
    let descriptor = base.fontDescriptor.withSymbolicTraits(traits) ?? base.fontDescriptor
    return UIFont(descriptor: descriptor, size: pointSize)
    #else
    var traits = base.fontDescriptor.symbolicTraits
    if bold { traits.insert(.bold) }
    if italic { traits.insert(.italic) }
    return NSFont(descriptor: base.fontDescriptor.withSymbolicTraits(traits), size: pointSize) ?? base
    #endif
  }

  /// Restyles the whole note from its Markdown (notes are small; this keeps it simple and correct).
  ///
  /// `live` (Mac) formats every line except the one being edited (`active`): headings, emphasis, code and link
  /// markup are hidden, and list bullets and checkboxes are left blank for the view to draw a dot or a circle
  /// over (the returned markers). The text itself never changes: on the active line the Markdown shows as typed.
  @discardableResult
  static func apply(to storage: NSTextStorage, live: Bool = false, active: NSRange? = nil) -> [NoteMarker] {
    let base = bodyFont
    let all = NSRange(location: 0, length: storage.length)
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineSpacing = 3
    paragraph.paragraphSpacing = 4
    storage.setAttributes([.font: base, .foregroundColor: label, .paragraphStyle: paragraph], range: all)
    let spans = MarkdownStyle.spans(storage.string)
    // Block styles first, then inline ones on top, then the dimmed syntax.
    for span in spans {
      switch span.kind {
      case let .heading(level):
        let scale: CGFloat = level == 1 ? 1.6 : level == 2 ? 1.35 : level == 3 ? 1.15 : 1.05
        storage.addAttribute(.font, value: font(base, size: base.pointSize * scale, bold: true), range: span.range)
      case .quote:
        storage.addAttribute(.foregroundColor, value: secondary, range: span.range)
      case .codeBlock:
        storage.addAttributes([.font: font(base, mono: true), .backgroundColor: fill], range: span.range)
      case .doneTask:
        storage.addAttributes([.foregroundColor: secondary, .strikethroughStyle: NSUnderlineStyle.single.rawValue], range: span.range)
      default: break
      }
    }
    for span in spans {
      switch span.kind {
      case .bold, .italic:
        storage.enumerateAttribute(.font, in: span.range) { value, range, _ in
          let current = (value as? PlatformFont) ?? base
          storage.addAttribute(.font, value: font(current, bold: span.kind == .bold, italic: span.kind == .italic), range: range)
        }
      case .strike:
        storage.addAttribute(.strikethroughStyle, value: NSUnderlineStyle.single.rawValue, range: span.range)
      case .code:
        storage.addAttributes([.font: font(base, mono: true), .backgroundColor: fill], range: span.range)
      case .link:
        storage.addAttributes([.foregroundColor: tint, .underlineStyle: NSUnderlineStyle.single.rawValue], range: span.range)
      case let .checkbox(checked):
        storage.addAttributes([.foregroundColor: tint, .font: font(base, bold: true, mono: true)], range: span.range)
        if checked { storage.addAttribute(.strikethroughStyle, value: 0, range: span.range) }
      default: break
      }
    }
    for span in spans where span.kind == .syntax {
      storage.addAttribute(.foregroundColor, value: tertiary, range: span.range)
    }
    guard live else { return [] }

    let ns = storage.string as NSString
    let hidden: [NSAttributedString.Key: Any] = [.font: PlatformFont.systemFont(ofSize: 0.01), .foregroundColor: PlatformColor.clear]
    var markers: [NoteMarker] = []
    func isActive(_ r: NSRange) -> Bool {
      guard let active else { return false }
      return NSIntersectionRange(active, r).length > 0 || NSLocationInRange(r.location, active)
    }
    func char(_ i: Int) -> unichar? { i >= 0 && i < ns.length ? ns.character(at: i) : nil }
    for span in spans where !isActive(span.range) {
      switch span.kind {
      case let .checkbox(checked):
        storage.addAttribute(.foregroundColor, value: PlatformColor.clear, range: span.range)
        markers.append(NoteMarker(kind: .checkbox(checked: checked), range: span.range))
      case .syntax:
        let text = ns.substring(with: span.range)
        let line = ns.lineRange(for: NSRange(location: span.range.location, length: 0))
        let lead = ns.substring(with: NSRange(location: line.location, length: span.range.location - line.location))
        let atLineStart = lead.allSatisfy { $0 == " " || $0 == "\t" }
        if atLineStart && span.range.length == 1 && "-*+".contains(text) && char(NSMaxRange(span.range)) == 0x20 {
          if char(NSMaxRange(span.range) + 1) == 0x5B /* [ */ {
            // A task's "-": the checkbox stands in for it.
            storage.addAttributes(hidden, range: NSRange(location: span.range.location, length: span.range.length + 1))
          } else {
            storage.addAttribute(.foregroundColor, value: PlatformColor.clear, range: span.range)
            markers.append(NoteMarker(kind: .bullet, range: span.range))
          }
        } else {
          // Numbers, quotes, code fences and rules stay as dimmed text; heading marks and inline ones
          // (** _ ~~ ` and a link's brackets and URL) are hidden.
          let trimmed = text.trimmingCharacters(in: .whitespaces)
          let keep = atLineStart && (
            trimmed.first?.isNumber == true || trimmed.hasPrefix(">") || trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~")
              || (trimmed.count >= 3 && trimmed.allSatisfy { "-*_ ".contains($0) })
          )
          if !keep { storage.addAttributes(hidden, range: span.range) }
        }
      default: break
      }
    }
    return markers
  }
}

/// Something the Mac editor draws over blanked-out Markdown (see `NoteStyle.apply(to:live:active:)`).
struct NoteMarker: Equatable {
  enum Kind: Equatable { case bullet, checkbox(checked: Bool) }
  let kind: Kind
  let range: NSRange
}

/// Shared text-storage bookkeeping: every character edit moves the task ids, restyles and reports.
@MainActor private final class NoteStorageDelegate: NSObject, NSTextStorageDelegate {
  let model: NoteEditorModel
  var onChange: () -> Void
  var onResize: () -> Void = {}

  init(model: NoteEditorModel, onChange: @escaping () -> Void) {
    self.model = model
    self.onChange = onChange
  }

  nonisolated func textStorage(_ textStorage: NSTextStorage, didProcessEditing editedMask: TextStorageEditActions, range editedRange: NSRange, changeInLength delta: Int) {
    guard editedMask.contains(.editedCharacters) else { return }
    // Text views edit their storage on the main thread only.
    nonisolated(unsafe) let storage = textStorage
    MainActor.assumeIsolated {
      model.tracker.edit(location: editedRange.location, oldLength: editedRange.length - delta, newLength: editedRange.length)
      #if os(macOS)
      if let view = model.textView { view.restyle(storage) } else { NoteStyle.apply(to: storage) }
      #else
      NoteStyle.apply(to: storage)
      #endif
      if !model.loading {
        model.refreshTarget()
        model.badgesChanged()
        onChange()
      }
    }
  }
}

#if os(iOS)
/// Editable only once you tap into the text: tapping a checkbox just toggles it, without the keyboard.
/// A commented line shows a 💬 button after its text.
final class NoteTextView: UITextView {
  weak var model: NoteEditorModel?
  private var badges: [NoteCommentID: UIButton] = [:]

  override func layoutSubviews() {
    super.layoutSubviews()
    layoutBadges()
  }

  private func layoutBadges() {
    let wanted = model?.commentBadges() ?? []
    let ids = Set(wanted.map(\.id))
    for (id, badge) in badges where !ids.contains(id) {
      badge.removeFromSuperview()
      badges[id] = nil
    }
    for (id, end) in wanted {
      guard let position = position(from: beginningOfDocument, offset: end) else { continue }
      let caret = caretRect(for: position)
      guard !caret.isNull, !caret.isInfinite else { continue }
      let badge = badges[id] ?? makeBadge(id)
      badge.frame = CGRect(x: min(caret.maxX + 2, bounds.width - 26), y: caret.midY - 13, width: 26, height: 26)
    }
  }

  private func makeBadge(_ id: NoteCommentID) -> UIButton {
    let badge = UIButton(type: .system)
    badge.setImage(UIImage(systemName: "text.bubble", withConfiguration: UIImage.SymbolConfiguration(textStyle: .footnote)), for: .normal)
    badge.accessibilityLabel = "Abrir comentario"
    badge.accessibilityIdentifier = "note.commentBadge"
    badge.addAction(UIAction { [weak self] _ in self?.model?.onOpenComment(id) }, for: .touchUpInside)
    addSubview(badge)
    badges[id] = badge
    return badge
  }
}

struct NoteEditor: UIViewRepresentable {
  let model: NoteEditorModel
  let initialBody: String
  var placeholder = "Escribí algo… “- [ ] ” empieza una tarea"
  let onChange: () -> Void

  func makeCoordinator() -> Coordinator { Coordinator(model: model, onChange: onChange) }

  func makeUIView(context: Context) -> NoteTextView {
    let view = NoteTextView()
    view.backgroundColor = .clear
    view.accessibilityIdentifier = "note.editor"
    view.isEditable = false
    view.isSelectable = true
    view.keyboardDismissMode = .interactive
    view.alwaysBounceVertical = true
    view.textContainerInset = UIEdgeInsets(top: 8, left: 0, bottom: 120, right: 0)
    view.textContainer.lineFragmentPadding = 0
    view.adjustsFontForContentSizeCategory = true
    view.autocapitalizationType = .sentences
    view.smartDashesType = .no // "- [ ]" must stay a hyphen
    view.smartQuotesType = .no
    view.delegate = context.coordinator
    let (text, tracker) = LineIdTracker.load(initialBody)
    model.tracker = tracker
    model.textView = view
    view.model = model
    view.textStorage.delegate = context.coordinator.storageDelegate
    model.loading = true
    view.textStorage.replaceCharacters(in: NSRange(location: 0, length: 0), with: text)
    model.loading = false
    model.refreshTarget()
    context.coordinator.placeholder.text = placeholder
    context.coordinator.updatePlaceholder(view)
    view.addSubview(context.coordinator.placeholder)
    let tap = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.tapped(_:)))
    tap.delegate = context.coordinator
    view.addGestureRecognizer(tap)
    if initialBody.isEmpty { DispatchQueue.main.async { view.isEditable = true; view.becomeFirstResponder() } }
    return view
  }

  func updateUIView(_ view: NoteTextView, context: Context) {
    context.coordinator.storageDelegate.onChange = onChange
  }

  @MainActor final class Coordinator: NSObject, UITextViewDelegate, UIGestureRecognizerDelegate {
    fileprivate let storageDelegate: NoteStorageDelegate
    let placeholder = UILabel()

    init(model: NoteEditorModel, onChange: @escaping () -> Void) {
      storageDelegate = NoteStorageDelegate(model: model, onChange: onChange)
      placeholder.textColor = .placeholderText
      placeholder.font = UIFont.preferredFont(forTextStyle: .body)
      placeholder.numberOfLines = 0
    }

    func updatePlaceholder(_ view: UITextView) {
      placeholder.isHidden = !view.text.isEmpty
      placeholder.frame = CGRect(x: 0, y: view.textContainerInset.top, width: max(view.bounds.width, 300), height: 24)
    }

    func textViewDidChange(_ textView: UITextView) { updatePlaceholder(textView) }

    func textViewDidChangeSelection(_ textView: UITextView) { storageDelegate.model.refreshTarget() }

    /// A tap on a 💬 is the button's, not a tap into the text.
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { !(touch.view is UIButton) }

    func textViewDidEndEditing(_ textView: UITextView) { textView.isEditable = false }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    @objc func tapped(_ g: UITapGestureRecognizer) {
      guard let view = g.view as? UITextView else { return }
      let point = g.location(in: view)
      guard let position = view.closestPosition(to: point) else { return }
      let offset = view.offset(from: view.beginningOfDocument, to: position)
      if let box = MarkdownStyle.checkbox(at: offset, in: view.text), let toggle = MarkdownStyle.toggled(box, in: view.text) {
        view.textStorage.replaceCharacters(in: toggle.range, with: toggle.replacement)
        UISelectionFeedbackGenerator().selectionChanged()
        return
      }
      if !view.isEditable {
        view.isEditable = true
        view.becomeFirstResponder()
        if let start = view.position(from: view.beginningOfDocument, offset: offset) {
          view.selectedTextRange = view.textRange(from: start, to: start)
        }
      }
    }
  }
}
#else
/// macOS: a click on a checkbox toggles it instead of moving the cursor. Lines read formatted, and the line
/// with the cursor shows its Markdown so it can be edited (like Bear or Obsidian's live preview).
final class NoteNSTextView: NSTextView {
  weak var model: NoteEditorModel?
  private var markers: [NoteMarker] = []
  /// Where each 💬 was drawn, for clicks.
  private var badgeRects: [(id: NoteCommentID, rect: NSRect)] = []
  /// The paragraph shown as raw Markdown: the one with the cursor, while editing.
  private var activeLine: NSRange?

  private var isEditing: Bool { window?.firstResponder === self }

  private func currentActiveLine(in storage: NSTextStorage) -> NSRange? {
    guard isEditing else { return nil }
    let ns = storage.string as NSString
    let sel = selectedRange()
    let clamped = NSRange(location: min(sel.location, ns.length), length: min(sel.length, ns.length - min(sel.location, ns.length)))
    return ns.paragraphRange(for: clamped)
  }

  /// Restyles the whole note for the current cursor line.
  func restyle(_ storage: NSTextStorage) {
    activeLine = currentActiveLine(in: storage)
    markers = NoteStyle.apply(to: storage, live: true, active: activeLine)
    needsDisplay = true
  }

  /// The cursor moved to another line (or editing started/ended): reveal that line, format the rest.
  private func refreshLive() {
    guard let storage = textStorage, currentActiveLine(in: storage) != activeLine else { return }
    storage.beginEditing()
    restyle(storage)
    storage.endEditing()
  }

  override func setSelectedRanges(_ ranges: [NSValue], affinity: NSSelectionAffinity, stillSelecting: Bool) {
    super.setSelectedRanges(ranges, affinity: affinity, stillSelecting: stillSelecting)
    if !stillSelecting {
      refreshLive()
      model?.refreshTarget()
    }
  }

  override func becomeFirstResponder() -> Bool {
    let ok = super.becomeFirstResponder()
    DispatchQueue.main.async { [weak self] in self?.refreshLive() }
    return ok
  }

  override func resignFirstResponder() -> Bool {
    let ok = super.resignFirstResponder()
    DispatchQueue.main.async { [weak self] in self?.refreshLive() }
    return ok
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    drawBadges()
    guard let window, !markers.isEmpty else { return }
    let size = font?.pointSize ?? 14
    for marker in markers {
      var actual = NSRange()
      let screen = firstRect(forCharacterRange: marker.range, actualRange: &actual)
      guard screen.width > 0 || screen.height > 0 else { continue }
      let rect = convert(window.convertFromScreen(screen), from: nil)
      guard rect.insetBy(dx: -24, dy: -24).intersects(dirtyRect) else { continue }
      switch marker.kind {
      case .bullet:
        let d: CGFloat = 5
        NSColor.secondaryLabelColor.setFill()
        NSBezierPath(ovalIn: NSRect(x: rect.midX - d / 2, y: rect.midY - d / 2, width: d, height: d)).fill()
      case let .checkbox(checked):
        let color: NSColor = checked ? .controlAccentColor : .tertiaryLabelColor
        let config = NSImage.SymbolConfiguration(pointSize: size + 2, weight: checked ? .semibold : .regular)
          .applying(NSImage.SymbolConfiguration(paletteColors: [checked ? .white : color, color]))
        guard let image = NSImage(systemSymbolName: checked ? "checkmark.circle.fill" : "circle", accessibilityDescription: nil)?
          .withSymbolConfiguration(config) else { continue }
        let s = image.size
        image.draw(in: NSRect(x: rect.midX - s.width / 2, y: rect.midY - s.height / 2, width: s.width, height: s.height))
      }
    }
  }

  /// A 💬 after each commented line's text.
  private func drawBadges() {
    badgeRects = []
    guard let window, let model else { return }
    let size = (font?.pointSize ?? 14) - 1
    let config = NSImage.SymbolConfiguration(pointSize: size, weight: .regular)
      .applying(NSImage.SymbolConfiguration(paletteColors: [.controlAccentColor]))
    guard let image = NSImage(systemSymbolName: "text.bubble", accessibilityDescription: "Abrir comentario")?.withSymbolConfiguration(config) else { return }
    for (id, end) in model.commentBadges() {
      var actual = NSRange()
      let screen = firstRect(forCharacterRange: NSRange(location: end - 1, length: 1), actualRange: &actual)
      guard screen.width > 0 || screen.height > 0 else { continue }
      let line = convert(window.convertFromScreen(screen), from: nil)
      let s = image.size
      let rect = NSRect(x: line.maxX + 6, y: line.midY - s.height / 2, width: s.width, height: s.height)
      image.draw(in: rect)
      badgeRects.append((id, rect.insetBy(dx: -4, dy: -4)))
    }
  }

  override func mouseDown(with event: NSEvent) {
    let point = convert(event.locationInWindow, from: nil)
    if let badge = badgeRects.first(where: { $0.rect.contains(point) }) {
      model?.onOpenComment(badge.id)
      return
    }
    let index = characterIndexForInsertion(at: point)
    if let box = MarkdownStyle.checkbox(at: index, in: string), let toggle = MarkdownStyle.toggled(box, in: string) {
      if shouldChangeText(in: toggle.range, replacementString: toggle.replacement) {
        textStorage?.replaceCharacters(in: toggle.range, with: toggle.replacement)
        didChangeText()
      }
      return
    }
    super.mouseDown(with: event)
  }
}

struct NoteEditor: NSViewRepresentable {
  let model: NoteEditorModel
  let initialBody: String
  var placeholder = "Escribí algo… “- [ ] ” empieza una tarea"
  let onChange: () -> Void

  func makeCoordinator() -> NoteStorageDelegateBox { NoteStorageDelegateBox(NoteStorageDelegate(model: model, onChange: onChange)) }

  func makeNSView(context: Context) -> NSScrollView {
    let scroll = NSScrollView()
    scroll.hasVerticalScroller = true
    scroll.drawsBackground = false
    let view = NoteNSTextView()
    view.isRichText = false
    view.allowsUndo = true
    view.drawsBackground = false
    view.isAutomaticQuoteSubstitutionEnabled = false
    view.isAutomaticDashSubstitutionEnabled = false
    view.textContainerInset = NSSize(width: 0, height: 8)
    view.isVerticallyResizable = true
    view.autoresizingMask = [.width]
    view.textContainer?.widthTracksTextView = true
    view.setAccessibilityLabel(placeholder)
    scroll.documentView = view
    let (text, tracker) = LineIdTracker.load(initialBody)
    model.tracker = tracker
    model.textView = view
    view.model = model
    view.textStorage?.delegate = context.coordinator.delegate
    model.loading = true
    view.textStorage?.replaceCharacters(in: NSRange(location: 0, length: 0), with: text)
    model.loading = false
    model.refreshTarget()
    return scroll
  }

  func updateNSView(_ scroll: NSScrollView, context: Context) {
    context.coordinator.delegate.onChange = onChange
  }
}

/// Holds the storage delegate for the view's lifetime (NSTextStorage keeps only a weak reference).
final class NoteStorageDelegateBox {
  fileprivate let delegate: NoteStorageDelegate
  fileprivate init(_ delegate: NoteStorageDelegate) { self.delegate = delegate }
}
#endif
