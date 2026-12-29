import Foundation
import Testing
@testable import A1Kit

@Suite struct NoteCommentsTests {
  private func comment(_ id: NoteCommentID, _ body: String = "payload") -> NoteComment {
    NoteComment(id: id, noteId: 1, body: body, createdBy: 1, updatedBy: 1, updatedVia: nil, createdAt: 0, updatedAt: 0)
  }

  @Test func commentIdsAreHiddenWhileEditingAndPutBackOnlyWhereTheyFit() {
    let body = "## Deploy ^c12\n- [ ] Ship ^t3\nStaging failed ^c7\n```\nraw ^c9\n```"
    let (text, ids) = NoteLines.withoutLineIds(body)
    #expect(text == "## Deploy\n- [ ] Ship\nStaging failed\n```\nraw ^c9\n```")
    #expect(ids == ["c12", "t3", "c7", nil, nil, nil])
    #expect(NoteLines.withLineIds(text, ids: ids) == body)
    // A comment id never lands on a checkbox or 🔗 line, on an empty line, or twice.
    #expect(NoteLines.withLineIds("- [ ] Ship\n- 🔗 https://example.test\n\nA\nB", ids: ["c1", "c2", "c3", "c4", "c4"]) == "- [ ] Ship\n- 🔗 https://example.test\n\nA ^c4\nB")
  }

  @Test func parsesAnchorsAndCommentableLines() {
    let body = "# Trip ^c1\n- [ ] Pack ^c2\n\nNotes\n> quote ^c3"
    #expect(NoteLines.parseCommentAnchors(body) == [
      CommentAnchor(index: 0, id: 1, text: "# Trip"),
      CommentAnchor(index: 4, id: 3, text: "> quote"),
    ])
    #expect(NoteLines.commentableLines(body).map(\.index) == [3])
    #expect(NoteLines.splitCommentId("Deploy ^c12 ").text == "Deploy")
    #expect(NoteLines.splitCommentId("Deploy^c12").id == nil)
  }

  @Test func trackerAnchorsDetachesAndFindsComments() {
    var (text, tracker) = LineIdTracker.load("Intro\n## Deploy ^c5\n- [ ] Ship ^t3")
    #expect(tracker.commentTarget(at: 0, in: text) == NoteCommentTarget(line: 0, text: "Intro", commentId: nil, canComment: true))
    #expect(tracker.commentTarget(at: 8, in: text).commentId == 5)
    #expect(!tracker.commentTarget(at: (text as NSString).length, in: text).canComment) // a checkbox line
    #expect(tracker.commentLine(5, in: text) == 1)

    // Moving comment 5 to the first line takes it off its old one.
    let moved = tracker.anchorComment(5, at: 2, in: text)
    #expect(moved)
    #expect(tracker.serialize(text) == "Intro ^c5\n## Deploy\n- [ ] Ship ^t3")
    let taken = tracker.anchorComment(6, at: 0, in: text)
    #expect(!taken, "one comment per line")
    let onTask = tracker.anchorComment(6, at: (text as NSString).length, in: text)
    #expect(!onTask, "never on a checkbox line")

    tracker.detachComment(5)
    #expect(tracker.serialize(text) == "Intro\n## Deploy\n- [ ] Ship ^t3")
    #expect(tracker.commentLine(5, in: text) == nil)

    // An edit before the line keeps the comment with it.
    let onHeading = tracker.anchorComment(8, at: 7, in: text)
    #expect(onHeading)
    text = "New line\n" + text
    tracker.edit(location: 0, oldLength: 0, newLength: 9)
    #expect(tracker.serialize(text) == "New line\nIntro\n## Deploy ^c8\n- [ ] Ship ^t3")
  }

  @Test func deletedCommentsLineTakesANewOne() {
    let (text, loaded) = LineIdTracker.load("Run it ^c4\nKeep ^c5")
    var tracker = loaded
    #expect(!tracker.commentTarget(at: 0, in: text).canComment, "unknown until comments load")
    // Comment 4 was deleted (its id stays for undo); 5 still exists.
    tracker.existingComments = [5]
    #expect(tracker.commentTarget(at: 0, in: text) == NoteCommentTarget(line: 0, text: "Run it", commentId: nil, canComment: true))
    #expect(tracker.commentableLineStarts(in: text) == [0])
    let taken = tracker.anchorComment(9, at: 0, in: text)
    #expect(taken)
    #expect(tracker.serialize(text) == "Run it ^c9\nKeep ^c5")
  }

  /// Applies an edit to the text and the tracker, as the editor's storage does.
  private struct Editing {
    var text: String
    var tracker: LineIdTracker
    init(_ body: String) { (text, tracker) = LineIdTracker.load(body) }
    @discardableResult
    mutating func replace(_ location: Int, _ length: Int, with replacement: String) -> [String] {
      let old = text as NSString
      text = old.replacingCharacters(in: NSRange(location: location, length: length), with: replacement)
      return tracker.edit(location: location, oldLength: length, newLength: (replacement as NSString).length, old: old, new: text as NSString)
    }
    var body: String { tracker.serialize(text) }
  }

  @Test func joiningACommentedLineLeavesItsCommentLooseUntilTheTextIsBack() {
    var e = Editing("Intro\nPayload here ^c5\nOutro")
    // Backspace at the start of the commented line, twice: the comment doesn't move to "Intro".
    #expect(e.replace(5, 1, with: "") == ["c5"])
    #expect(e.body == "IntroPayload here\nOutro")
    e.replace(4, 1, with: "")
    #expect(e.body == "IntrPayload here\nOutro")
    // Undo puts back both characters at once, and the comment with them.
    e.replace(4, 0, with: "o\n")
    #expect(e.body == "Intro\nPayload here ^c5\nOutro")

    // One character at a time works as well (undo step by step, or typing it again).
    e.replace(5, 1, with: "")
    e.replace(5, 0, with: "\n")
    #expect(e.body == "Intro\nPayload here ^c5\nOutro")
  }

  @Test func deletingACommentedLineDoesNotHandItsCommentToAnotherLine() {
    var e = Editing("Intro\nPayload here ^c5\nOutro")
    // From its start through its line break (a selected line): not onto "Outro".
    #expect(e.replace(6, 13, with: "") == ["c5"])
    #expect(e.body == "Intro\nOutro")
    e.replace(6, 0, with: "Payload here\n")
    #expect(e.body == "Intro\nPayload here ^c5\nOutro")
    // The lines above it, or a typo in its first letter, leave it where it is.
    #expect(e.replace(0, 6, with: "").isEmpty)
    #expect(e.body == "Payload here ^c5\nOutro")
    e.replace(0, 1, with: "p")
    #expect(e.body == "payload here ^c5\nOutro")
  }

  @Test func commentModeOffersTheLinesThatCanTakeAComment() {
    let (text, tracker) = LineIdTracker.load("Intro\n## Deploy ^c5\n- [ ] Ship ^t3\n\nOutro")
    // Not the commented heading, the task or the empty line.
    #expect(tracker.commentableLineStarts(in: text) == [0, (text as NSString).range(of: "Outro").location])
  }

  @Test func thePendingAnchorFollowsEditsAndGoesWithItsLine() {
    var tracker = LineIdTracker()
    tracker.pendingAnchor = 6 // start of "Second" in "First\nSecond"
    tracker.edit(location: 0, oldLength: 0, newLength: 3) // "123First\nSecond"
    #expect(tracker.pendingAnchor == 9)
    tracker.edit(location: 9, oldLength: 0, newLength: 1) // typing at the line's start keeps it on the line
    #expect(tracker.pendingAnchor == 10)
    tracker.edit(location: 8, oldLength: 8, newLength: 0) // the line went away
    #expect(tracker.pendingAnchor == nil)
  }

  @Test func groupsCommentsByLineAndLabelsTheLines() {
    let body = "Intro\n- Step **one** ^c2\n## Deploy ^c1"
    let groups = NoteCommentGroups(comments: [comment(1), comment(2), comment(3)], body: body)
    #expect(groups.anchored.map(\.comment.id) == [2, 1])
    #expect(groups.anchored.map(\.label) == ["Step one", "Deploy"])
    #expect(groups.loose.map(\.id) == [3])
    #expect(groups.count == 3)
    #expect(NoteCommentGroups.copyable("```json\n{\"a\": 1}\n```") == "{\"a\": 1}")
    #expect(NoteCommentGroups.copyable("Text\n```\ncode\n```") == "Text\n```\ncode\n```")
  }

  @Test func decodesCommentsAndTheirEvent() throws {
    let json = #"{"id":4,"noteId":9,"body":"log","createdBy":1,"updatedBy":null,"updatedVia":"Claude","createdAt":1,"updatedAt":2}"#
    let decoded = try JSONDecoder().decode(NoteComment.self, from: Data(json.utf8))
    #expect(decoded.updatedVia == "Claude" && decoded.updatedBy == nil)
    let event = try ServerEvent.decode(name: "note-comments-changed", data: Data(#"{"noteId":9,"projectId":null}"#.utf8))
    guard case .noteCommentsChanged(9)? = event else { Issue.record("expected noteCommentsChanged"); return }
  }
}
