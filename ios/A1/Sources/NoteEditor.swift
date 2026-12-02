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

/// The note editor's text and task ids, reachable from the note screen (to save, load what
/// someone else wrote, or focus). Task ids never appear in the text: `tracker` keeps them attached
/// to their lines through every edit and `body()` puts them back (web: note-editor.ts).
@MainActor final class NoteEditorModel {
  #if os(iOS)
  fileprivate weak var textView: NoteTextView?
  #else
  fileprivate weak var textView: NoteNSTextView?
  #endif
  fileprivate var tracker = TaskIdTracker()
  /// Set while loading someone else's text, so it isn't reported as a local edit.
  fileprivate var loading = false

  /// The body as stored (with task ids), or nil before the editor exists.
  func body() -> String? {
    guard let storage = storage else { return nil }
    return tracker.serialize(storage.string)
  }

  /// Puts `body` in the editor, changing only what differs so the cursor stays put.
  func load(_ body: String) {
    guard let storage else { return }
    let (text, next) = TaskIdTracker.load(body)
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
    tracker = next
    loading = false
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
  static func apply(to storage: NSTextStorage) {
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
  }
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
      NoteStyle.apply(to: storage)
      if !model.loading { onChange() }
    }
  }
}

#if os(iOS)
/// Editable only once you tap into the text: tapping a checkbox just toggles it, without the keyboard.
final class NoteTextView: UITextView {}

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
    let (text, tracker) = TaskIdTracker.load(initialBody)
    model.tracker = tracker
    model.textView = view
    view.textStorage.delegate = context.coordinator.storageDelegate
    model.loading = true
    view.textStorage.replaceCharacters(in: NSRange(location: 0, length: 0), with: text)
    model.loading = false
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
/// macOS: a click on a checkbox toggles it instead of moving the cursor.
final class NoteNSTextView: NSTextView {
  override func mouseDown(with event: NSEvent) {
    let point = convert(event.locationInWindow, from: nil)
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
    let (text, tracker) = TaskIdTracker.load(initialBody)
    model.tracker = tracker
    model.textView = view
    view.textStorage?.delegate = context.coordinator.delegate
    model.loading = true
    view.textStorage?.replaceCharacters(in: NSRange(location: 0, length: 0), with: text)
    model.loading = false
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
