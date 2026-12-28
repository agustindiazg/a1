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
