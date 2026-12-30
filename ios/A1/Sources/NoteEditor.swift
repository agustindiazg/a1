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
    didSet {
      tracker.existingComments = knownComments
      if knownComments != oldValue { badgesChanged() }
    }
  }
  /// A comment was anchored or taken off its line: the body changed, save it like typing.
  @ObservationIgnored var onAnchorsChanged: () -> Void = {}
  /// The 💬 in the margin of a commented line was tapped.
  @ObservationIgnored var onOpenComment: (NoteCommentID) -> Void = { _ in }
  /// The 💬 in the margin of a line without a comment was tapped: write one for the line starting at that offset.
  @ObservationIgnored var onComposeAt: (Int) -> Void = { _ in }
  /// An edit took a commented line away (joined it into another, or deleted it): its comment is loose
  /// now. Undoing the edit puts it back.
  @ObservationIgnored var onCommentsLoosened: () -> Void = {}
  /// The text as of the last edit, to tell what an edit deleted (the storage only has the result).
  @ObservationIgnored fileprivate var shownText: NSString = ""
  /// Comment mode (web: commentModeField): the text is read-only and a tap (click) on a line, or
  /// Return on the cursor's on the Mac, comments it. Off, the margin shows only the comments there are.
  @ObservationIgnored var commentMode = false {
    didSet { if commentMode != oldValue { commentModeChanged() } }
  }
  /// A key that would edit the text was pressed in comment mode (Mac).
  @ObservationIgnored var onTypeInMode: () -> Void = {}
  /// Esc in comment mode (Mac): back to editing.
  @ObservationIgnored var onLeaveMode: () -> Void = {}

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
    let existing = tracker.existingComments
    tracker = next
    tracker.pendingAnchor = pending
    tracker.existingComments = existing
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

  /// What the line at `offset` (the cursor's by default) holds: its comment, or whether it can take one.
  func lineTarget(at offset: Int? = nil) -> NoteCommentTarget? {
    guard storage != nil else { return nil }
    return tracker.commentTarget(at: min(offset ?? cursor, (text as NSString).length), in: text)
  }

  /// Remembers the line at `offset` (the cursor's by default) for the comment about to be written,
  /// and returns it; nil when it can't take one.
  func startCompose(at offset: Int? = nil) -> NoteCommentTarget? {
    guard let here = lineTarget(at: offset), here.canComment else { return nil }
    tracker.pendingAnchor = LineIdTracker.lineStarts(text)[here.line]
    badgesChanged()
    return here
  }

  /// Forgets the line of the comment being written (it's dropped, or will be saved without one).
  func cancelCompose() {
    tracker.pendingAnchor = nil
    badgesChanged()
  }

  /// Anchors a comment just saved where writing started. False when that line went away or took another.
  func finishCompose(_ id: NoteCommentID) -> Bool {
    defer { cancelCompose() }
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

  /// The 💬s in the margin: each commented line's and the line being commented's; in comment mode, a
  /// 💬+ on `extra` (the hovered line and the cursor's on the Mac) or, with `everyLine` (iOS, no hover),
  /// on each line that can take a comment.
  fileprivate func marginItems(extra: [Int] = [], everyLine: Bool = false) -> [MarginItem] {
    let ns = text as NSString
    func line(_ offset: Int) -> NSRange? {
      guard offset <= ns.length else { return nil }
      var start = 0
      var end = 0
      ns.getLineStart(&start, end: nil, contentsEnd: &end, for: NSRange(location: offset, length: 0))
      return end > start ? NSRange(location: start, length: end - start) : nil
    }
    var items: [MarginItem] = tracker.markers.compactMap { marker in
      guard marker.id.hasPrefix("c"), let id = Int(marker.id.dropFirst()), knownComments.contains(id), let range = line(marker.position) else { return nil }
      return MarginItem(kind: .comment(id), line: range)
    }
    if let pending = tracker.pendingAnchor, let range = line(pending) { items.append(MarginItem(kind: .pending, line: range)) }
    // Writing a comment, nothing else offers to take one.
    guard commentMode, tracker.pendingAnchor == nil else { return items }
    let offers = Set(tracker.commentableLineStarts(in: text))
    let shown = everyLine ? offers.sorted() : extra.compactMap { line($0)?.location }.filter(offers.contains)
    for start in Set(shown).sorted() {
      guard let range = line(start), !items.contains(where: { $0.line.location == range.location }) else { continue }
      items.append(MarginItem(kind: .add, line: range))
    }
    return items
  }

  /// Whether a comment is being written under a line.
  var composing: Bool { tracker.pendingAnchor != nil }

  private func commentModeChanged() {
    #if os(iOS)
    // A tap picks a line rather than bringing up the keyboard.
    if commentMode, let view = textView {
      view.resignFirstResponder()
      view.isEditable = false
    }
    textView?.setNeedsLayout()
    #else
    guard let view = textView else { return }
    view.isEditable = !commentMode
    if let storage = view.textStorage { view.restyle(storage) }
    // The keyboard goes to the text: arrows pick a line, Return comments it.
    if commentMode { view.window?.makeFirstResponder(view) }
    view.window?.invalidateCursorRects(for: view)
    view.needsDisplay = true
    #endif
  }

  /// Where the 💬 of the line being commented shows (the margin beside it), to put a popover there.
  func pendingMarginRect() -> CGRect? {
    guard let pending = tracker.pendingAnchor, let line = lineRect(at: pending) else { return nil }
    #if os(iOS)
    let margin = NoteTextView.margin
    #else
    let margin = NoteNSTextView.margin
    #endif
    return CGRect(x: 0, y: line.minY, width: margin, height: line.height)
  }

  /// Where the line holding `offset` shows, in the editor view's own coordinates (top-left origin, as
  /// SwiftUI places a popover); nil before the editor exists.
  func lineRect(at offset: Int) -> CGRect? {
    #if os(iOS)
    guard let view = textView, let rect = view.lineRect(at: offset) else { return nil }
    return rect.offsetBy(dx: -view.contentOffset.x, dy: -view.contentOffset.y)
    #else
    guard let view = textView, let scroll = view.enclosingScrollView, let rect = view.lineRect(at: offset) else { return nil }
    let inScroll = scroll.convert(rect, from: view)
    return scroll.isFlipped ? inScroll : CGRect(x: inScroll.minX, y: scroll.bounds.height - inScroll.maxY, width: inScroll.width, height: inScroll.height)
    #endif
  }

  /// Undoes the last edit in the text, as ⌘Z would.
  func undo() {
    textView?.undoManager?.undo()
  }

  /// Reports comments an edit took off their lines, unless it was an undo or redo.
  fileprivate func loosened(_ ids: [String]) {
    let manager = textView?.undoManager
    guard manager?.isUndoing != true, manager?.isRedoing != true else { return }
    if ids.contains(where: { $0.hasPrefix("c") && Int($0.dropFirst()).map(knownComments.contains) == true }) { onCommentsLoosened() }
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

/// A 💬 in the editor's left margin: a line's comment (opens it), where one can be added, or the line
/// whose comment is being written.
struct MarginItem {
  enum Kind: Equatable {
    case comment(NoteCommentID)
    case add
    case pending
  }

  let kind: Kind
  /// The line's text, without its line break.
  let line: NSRange

  var symbol: String {
    if case .comment = kind { return "text.bubble" }
    return "plus.bubble"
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
      let text = NSString(string: storage.string)
      let dropped = model.tracker.edit(location: editedRange.location, oldLength: editedRange.length - delta, newLength: editedRange.length, old: model.shownText, new: text)
      model.shownText = text
      #if os(macOS)
      if let view = model.textView { view.restyle(storage) } else { NoteStyle.apply(to: storage) }
      #else
      NoteStyle.apply(to: storage)
      #endif
      if !model.loading {
        model.refreshTarget()
        model.badgesChanged()
        model.loosened(dropped)
        onChange()
      }
    }
  }
}

#if os(iOS)
/// Editable only once you tap into the text: tapping a checkbox just toggles it, without the keyboard.
/// The left margin holds a 💬 for each commented line, and one for the cursor's line while editing (a
/// touch screen has no hover) to write a comment for it.
final class NoteTextView: UITextView {
  /// The width of the margin, left of the text.
  static let margin: CGFloat = 20
  weak var model: NoteEditorModel?
  private var marks: [UIButton] = []

  override func layoutSubviews() {
    super.layoutSubviews()
    layoutMargin()
  }

  /// The rect of the first line of the text in `offset`'s line, in the view's content coordinates.
  func lineRect(at offset: Int) -> CGRect? {
    let ns = text as NSString
    guard offset <= ns.length else { return nil }
    var start = 0
    var end = 0
    ns.getLineStart(&start, end: nil, contentsEnd: &end, for: NSRange(location: offset, length: 0))
    guard let from = position(from: beginningOfDocument, offset: start),
          let to = position(from: beginningOfDocument, offset: max(end, start)),
          let range = textRange(from: from, to: to) else { return nil }
    let rect = end > start ? firstRect(for: range) : caretRect(for: from)
    return rect.isNull || rect.isInfinite ? nil : rect
  }

  private func layoutMargin() {
    // No hover on a touch screen: in comment mode every line that can take a comment shows a 💬+.
    let items = model?.marginItems(everyLine: true) ?? []
    while marks.count > items.count { marks.removeLast().removeFromSuperview() }
    while marks.count < items.count {
      let button = UIButton(type: .system)
      addSubview(button)
      marks.append(button)
    }
    for (item, button) in zip(items, marks) {
      guard let line = lineRect(at: item.line.location) else { button.isHidden = true; continue }
      button.isHidden = false
      configure(button, for: item)
      button.frame = CGRect(x: 0, y: line.midY - 15, width: Self.margin, height: 30)
    }
  }

  private func configure(_ button: UIButton, for item: MarginItem) {
    let config = UIImage.SymbolConfiguration(textStyle: .footnote)
    button.setImage(UIImage(systemName: item.symbol, withConfiguration: config), for: .normal)
    // nil inherits the view's tint, which dims and comes back with a popover or sheet over it.
    button.tintColor = item.kind == .add ? .secondaryLabel : nil
    button.removeAction(identifiedBy: .init("margin"), for: .touchUpInside)
    if case let .comment(id) = item.kind {
      button.accessibilityLabel = "Abrir comentario"
      button.accessibilityIdentifier = "note.commentBadge"
      button.addAction(UIAction(identifier: .init("margin")) { [weak self] _ in self?.model?.onOpenComment(id) }, for: .touchUpInside)
    } else {
      let start = item.line.location
      button.accessibilityLabel = "Comentar esta línea"
      button.accessibilityIdentifier = "note.commentAdd"
      button.addAction(UIAction(identifier: .init("margin")) { [weak self] _ in self?.model?.onComposeAt(start) }, for: .touchUpInside)
    }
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
    view.textContainerInset = UIEdgeInsets(top: 8, left: NoteTextView.margin, bottom: 120, right: 0)
    view.textContainer.lineFragmentPadding = 0
    view.adjustsFontForContentSizeCategory = true
    view.autocapitalizationType = .sentences
    view.smartDashesType = .no // "- [ ]" must stay a hyphen
    view.smartQuotesType = .no
    view.delegate = context.coordinator
    let (text, tracker) = LineIdTracker.load(initialBody)
    model.textView = view
    view.model = model
    view.textStorage.delegate = context.coordinator.storageDelegate
    model.loading = true
    view.textStorage.replaceCharacters(in: NSRange(location: 0, length: 0), with: text)
    // The ids go in after the text: set before, inserting it would read as typing at the start of the
    // first line and push that line's id to the last one.
    model.tracker = tracker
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
      placeholder.frame = CGRect(x: view.textContainerInset.left, y: view.textContainerInset.top, width: max(view.bounds.width, 300), height: 24)
    }

    func textViewDidChange(_ textView: UITextView) { updatePlaceholder(textView) }

    func textViewDidChangeSelection(_ textView: UITextView) {
      storageDelegate.model.refreshTarget()
      textView.setNeedsLayout() // the cursor's line shows its 💬
    }

    func textViewDidBeginEditing(_ textView: UITextView) { textView.setNeedsLayout() }

    /// A tap on a 💬 is the button's, not a tap into the text.
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool { !(touch.view is UIButton) }

    func textViewDidEndEditing(_ textView: UITextView) {
      textView.isEditable = false
      textView.setNeedsLayout()
    }

    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    @objc func tapped(_ g: UITapGestureRecognizer) {
      guard let view = g.view as? UITextView else { return }
      let point = g.location(in: view)
      guard let position = view.closestPosition(to: point) else { return }
      let offset = view.offset(from: view.beginningOfDocument, to: position)
      // Comment mode: a tap on a line comments it (or opens its comment), whatever the line holds.
      let model = storageDelegate.model
      if model.commentMode {
        model.onComposeAt((view.text as NSString).lineRange(for: NSRange(location: min(offset, (view.text as NSString).length), length: 0)).location)
        return
      }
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
/// The left margin holds a 💬 for each commented line, and one for the hovered line to write a comment for it.
final class NoteNSTextView: NSTextView {
  /// The width of the margin, left of the text (the inset is the same on the right).
  static let margin: CGFloat = 26
  weak var model: NoteEditorModel?
  private var markers: [NoteMarker] = []
  /// Where each 💬 was drawn (the margin beside its line), for clicks.
  private var marginRects: [(item: MarginItem, rect: NSRect)] = []
  /// The start of the line under the pointer, which shows a 💬 to comment it.
  private var hoveredLine: Int?
  /// The paragraph shown as raw Markdown: the one with the cursor, while editing.
  private var activeLine: NSRange?

  // Comment mode leaves the text read-only: no line shows its raw Markdown then.
  private var isEditing: Bool { window?.firstResponder === self && isEditable }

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
      // In comment mode the cursor's line shows where Return comments.
      if model?.commentMode == true { needsDisplay = true }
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

  /// Behind the text: the line being commented, and in comment mode the hovered line that can take one.
  private func drawLineHighlights() {
    guard let model else { return }
    let hovered = model.commentMode && !model.composing ? hoveredLine.flatMap { model.lineTarget(at: $0)?.canComment == true ? $0 : nil } : nil
    for offset in [model.tracker.pendingAnchor, hovered].compactMap({ $0 }) {
      guard let line = lineRect(at: offset) else { continue }
      NSColor.controlAccentColor.withAlphaComponent(0.14).setFill()
      NSBezierPath(roundedRect: NSRect(x: Self.margin - 4, y: line.minY, width: bounds.width - 2 * Self.margin + 8, height: line.height), xRadius: 4, yRadius: 4).fill()
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    drawLineHighlights()
    super.draw(dirtyRect)
    drawMargin()
    guard let window, !markers.isEmpty else { return }
    let size = NoteStyle.bodyFont.pointSize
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

  /// The first visual line of the text in `offset`'s line, in this view's coordinates.
  func lineRect(at offset: Int) -> NSRect? {
    guard let window else { return nil }
    let ns = string as NSString
    guard offset <= ns.length else { return nil }
    var start = 0
    var end = 0
    ns.getLineStart(&start, end: nil, contentsEnd: &end, for: NSRange(location: offset, length: 0))
    var actual = NSRange()
    let screen = firstRect(forCharacterRange: NSRange(location: start, length: max(end - start, 0)), actualRange: &actual)
    guard screen.width > 0 || screen.height > 0 else { return nil }
    return convert(window.convertFromScreen(screen), from: nil)
  }

  /// The 💬s in the margin: tinted for a comment and the line being commented, faint for the hovered line.
  private func drawMargin() {
    marginRects = []
    guard let model else { return }
    // The text view clips drawing to its text container; the margin is outside it.
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSBezierPath(rect: bounds).setClip()
    // The body's size, not `font`'s: that's the first character's, which hidden Markdown (a heading's
    // "## ") makes tiny, and a symbol asked for at a size ≤ 0 aborts.
    let size = NoteStyle.bodyFont.pointSize - 1
    let cursorLine = window?.firstResponder === self ? selectedRange().location : nil
    for item in model.marginItems(extra: [hoveredLine, cursorLine].compactMap { $0 }) {
      guard let line = lineRect(at: item.line.location) else { continue }
      let color: NSColor = item.kind == .add ? .secondaryLabelColor : .controlAccentColor
      let config = NSImage.SymbolConfiguration(pointSize: size, weight: .regular).applying(NSImage.SymbolConfiguration(paletteColors: [color]))
      guard let image = NSImage(systemSymbolName: item.symbol, accessibilityDescription: nil)?.withSymbolConfiguration(config) else { continue }
      let s = image.size
      // Close to the text: the editor reaches past its column's padding, which a narrow window clips.
      image.draw(in: NSRect(x: Self.margin - s.width - 3, y: line.midY - s.height / 2, width: s.width, height: s.height))
      // The whole margin beside the line takes the click, not just the icon.
      marginRects.append((item, NSRect(x: 0, y: line.minY, width: Self.margin, height: line.height)))
    }
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self && area.userInfo?["margin"] != nil { removeTrackingArea(area) }
    addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self, userInfo: ["margin": true]))
  }

  /// The start of the line under `point`, if the pointer is over the text's lines (margin included).
  private func lineStart(at point: NSPoint) -> Int? {
    let index = characterIndexForInsertion(at: NSPoint(x: Self.margin + 2, y: point.y))
    let ns = string as NSString
    guard index <= ns.length, let rect = lineRect(at: index), point.y >= rect.minY - 2, point.y <= rect.maxY + 2 else { return nil }
    return ns.lineRange(for: NSRange(location: min(index, ns.length), length: 0)).location
  }

  override func mouseMoved(with event: NSEvent) {
    super.mouseMoved(with: event)
    let next = lineStart(at: convert(event.locationInWindow, from: nil))
    if next != hoveredLine {
      hoveredLine = next
      needsDisplay = true
    }
  }

  override func mouseExited(with event: NSEvent) {
    super.mouseExited(with: event)
    if hoveredLine != nil {
      hoveredLine = nil
      needsDisplay = true
    }
  }

  /// The pointer in comment mode: a 💬+ (web: the `.cm-comment-mode` cursor).
  private static let commentCursor: NSCursor = {
    let config = NSImage.SymbolConfiguration(pointSize: 15, weight: .semibold).applying(NSImage.SymbolConfiguration(paletteColors: [.white, .black]))
    guard let image = NSImage(systemSymbolName: "plus.bubble.fill", accessibilityDescription: nil)?.withSymbolConfiguration(config) else { return .pointingHand }
    return NSCursor(image: image, hotSpot: NSPoint(x: 3, y: 3))
  }()

  override func resetCursorRects() {
    if model?.commentMode == true {
      addCursorRect(visibleRect, cursor: Self.commentCursor)
      return
    }
    super.resetCursorRects()
    addCursorRect(NSRect(x: 0, y: 0, width: Self.margin, height: bounds.height), cursor: .arrow)
  }

  /// Comment mode on the keyboard: Return comments the cursor's line, Esc goes back to editing, and
  /// typing (the text is read-only) says so. Arrows move the cursor as usual.
  override func keyDown(with event: NSEvent) {
    guard let model, model.commentMode else { return super.keyDown(with: event) }
    let plain = event.modifierFlags.intersection([.command, .control, .option]).isEmpty
    // Arrows and other function keys carry .function; Delete (51) and Forward Delete (117) edit too.
    let printable = !event.modifierFlags.contains(.function) && (event.characters ?? "").unicodeScalars.contains { !CharacterSet.controlCharacters.contains($0) }
    if plain && (event.keyCode == 36 || event.keyCode == 76) { // Return, Enter
      model.onComposeAt(selectedRange().location)
    } else if event.keyCode == 53 { // Esc
      model.onLeaveMode()
    } else if plain && (printable || event.keyCode == 51 || event.keyCode == 117) {
      model.onTypeInMode()
    } else {
      super.keyDown(with: event)
    }
  }

  override func mouseDown(with event: NSEvent) {
    let point = convert(event.locationInWindow, from: nil)
    if let hit = marginRects.first(where: { $0.rect.contains(point) }) {
      if case let .comment(id) = hit.item.kind { model?.onOpenComment(id) } else { model?.onComposeAt(hit.item.line.location) }
      return
    }
    // Comment mode: a click on a line comments it (or opens its comment); the cursor goes there too,
    // so arrows and Return go on from that line.
    if let model, model.commentMode {
      let start = (string as NSString).lineRange(for: NSRange(location: min(characterIndexForInsertion(at: point), (string as NSString).length), length: 0)).location
      window?.makeFirstResponder(self)
      setSelectedRange(NSRange(location: start, length: 0))
      model.onComposeAt(start)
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
    view.textContainerInset = NSSize(width: NoteNSTextView.margin, height: 8)
    view.isVerticallyResizable = true
    view.autoresizingMask = [.width]
    view.textContainer?.widthTracksTextView = true
    view.setAccessibilityLabel(placeholder)
    scroll.documentView = view
    let (text, tracker) = LineIdTracker.load(initialBody)
    model.textView = view
    view.model = model
    view.textStorage?.delegate = context.coordinator.delegate
    model.loading = true
    view.textStorage?.replaceCharacters(in: NSRange(location: 0, length: 0), with: text)
    // The ids go in after the text (see the iOS editor).
    model.tracker = tracker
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
