import { test } from "node:test";
import assert from "node:assert/strict";
import { history, redo, undo } from "@codemirror/commands";
import type { EditorState, Transaction, TransactionSpec } from "@codemirror/state";
import { createNoteState } from "../web/src/lib/note-editor.ts";
import { anchorCommentSpec, commentLineOf, commentTargetAt, detachCommentSpec, knownCommentsSpec, pendingAnchor, pendingAnchorSpec } from "../web/src/lib/note-editor-comments.ts";
import { PinWidget, pinDecorations, unfoldRunSpec, type CommentPin, type PinEvents } from "../web/src/lib/note-editor-comment-pins.ts";
import { serializeNote } from "../web/src/lib/note-line-markers.ts";
import { anchorLabel, commentRuns, copyableComment, noteCommentGroups } from "../web/src/lib/note-comments.ts";
import type { NoteComment } from "../shared/types.ts";

const comment = (id: number, body = `comment ${id}`): NoteComment => ({
  id, noteId: 1, body, createdBy: 1, updatedBy: 1, updatedVia: null, createdAt: 0, updatedAt: 0,
});

const lineStart = (state: EditorState, line: number) => state.doc.line(line).from;

function apply(state: EditorState, spec: TransactionSpec | null): EditorState {
  assert.ok(spec, "the line takes the comment");
  return state.update(spec).state;
}

test("the panel lists anchored comments in the order of the text, then the loose ones", () => {
  const body = "## Rollback ^c2\nIntro\n## Deploy ^c1\n- [ ] Ship ^t9";
  const groups = noteCommentGroups([comment(1), comment(2), comment(3)], body);
  assert.deepEqual(groups.anchored.map((a) => [a.comment.id, a.line, a.label]), [[2, 1, "Rollback"], [1, 3, "Deploy"]]);
  assert.deepEqual(groups.loose.map((c) => c.id), [3]);
  assert.equal(groups.count, 3);
  assert.equal(anchorLabel("- **Step** one"), "Step one");
  assert.equal(copyableComment("```json\n{ \"a\": 1 }\n```"), "{ \"a\": 1 }");
  assert.equal(copyableComment("text\n```\ncode\n```"), "text\n```\ncode\n```");
});

test("a line takes a comment when it has text and no other id; anchoring and detaching are saved with the note", () => {
  let state = createNoteState("## Deploy\nRun it ^c4\n- [ ] Ship ^t9\n\n```\ncode\n```");
  assert.deepEqual(commentTargetAt(state, lineStart(state, 1)), { line: 1, text: "## Deploy", commentId: null, canComment: true });
  assert.deepEqual(commentTargetAt(state, lineStart(state, 2)), { line: 2, text: "Run it", commentId: 4, canComment: false });
  for (const line of [3, 4, 6]) assert.equal(commentTargetAt(state, lineStart(state, line)).canComment, false, `line ${line}`);
  assert.equal(anchorCommentSpec(state, 7, lineStart(state, 3)), null, "not on a checkbox line");

  // Moving comment 4 to the heading takes it off its old line.
  state = apply(state, anchorCommentSpec(state, 4, lineStart(state, 1)));
  assert.equal(serializeNote(state), "## Deploy ^c4\nRun it\n- [ ] Ship ^t9\n\n```\ncode\n```");
  assert.equal(commentLineOf(state, 4), 1);
  state = state.update(detachCommentSpec(state, 4)).state;
  assert.equal(serializeNote(state), "## Deploy\nRun it\n- [ ] Ship ^t9\n\n```\ncode\n```");
  assert.equal(commentLineOf(state, 4), null);
});

test("a deleted comment's line takes a new one: its id gives way, and counts again only before comments load", () => {
  const pin: CommentPin = { initials: "AL", color: "#000", ink: "#fff", photo: null, label: "Ada" };
  let state = createNoteState("Run it ^c4\nKeep ^c5");
  assert.equal(commentTargetAt(state, lineStart(state, 1)).canComment, false, "unknown until comments load");
  // Comment 4 was deleted (its id stays for undo); 5 still exists.
  state = state.update(knownCommentsSpec(new Map([[5, pin]]))).state;
  assert.deepEqual(commentTargetAt(state, lineStart(state, 1)), { line: 1, text: "Run it", commentId: null, canComment: true });
  assert.equal(commentTargetAt(state, lineStart(state, 2)).canComment, false);
  state = apply(state, anchorCommentSpec(state, 9, lineStart(state, 1)));
  assert.equal(serializeNote(state), "Run it ^c9\nKeep ^c5");
});

test("where a comment being written goes follows the text typed meanwhile", () => {
  let state = createNoteState("Intro\nTarget line");
  state = state.update(pendingAnchorSpec(lineStart(state, 2) + 3)).state;
  state = state.update({ changes: { from: 0, insert: "New first line\n" } }).state;
  const at = pendingAnchor(state);
  assert.ok(at !== null);
  assert.equal(state.doc.lineAt(at).text, "Target line");
  state = apply(state, anchorCommentSpec(state, 8, at));
  assert.equal(serializeNote(state), "New first line\nIntro\nTarget line ^c8");
  state = state.update(pendingAnchorSpec(null)).state;
  assert.equal(pendingAnchor(state), null);
});

/** Runs an undo or redo command on `state`, as the editor's keys would. */
function run(state: EditorState, command: typeof undo): EditorState {
  let next = state;
  assert.ok(command({ state, dispatch: (tr: Transaction) => (next = tr.state) }));
  return next;
}

test("joining a commented line into the one above leaves its comment loose, and undo puts it back", () => {
  let state = createNoteState("Intro\nPayload here ^c5\nOutro", [history()]);
  // Backspace at the start of the commented line.
  const joined = state.update({ changes: { from: lineStart(state, 2) - 1, to: lineStart(state, 2) }, userEvent: "delete.backward" }).state;
  assert.equal(serializeNote(joined), "IntroPayload here\nOutro", "not moved to the line above");
  assert.equal(commentLineOf(joined, 5), null);

  state = run(joined, undo);
  assert.equal(serializeNote(state), "Intro\nPayload here ^c5\nOutro");
  state = run(state, redo);
  assert.equal(serializeNote(state), "IntroPayload here\nOutro");

  // Deleting the whole line, or the lines above it, keeps the comment on its own line.
  state = createNoteState("Intro\nPayload here ^c5\nOutro", [history()]);
  const above = state.update({ changes: { from: 0, to: lineStart(state, 2) } }).state;
  assert.equal(serializeNote(above), "Payload here ^c5\nOutro");
  const whole = state.update({ changes: { from: lineStart(state, 2) - 1, to: lineStart(state, 3) - 1 } }).state;
  assert.equal(serializeNote(whole), "Intro\nOutro");
  assert.equal(serializeNote(run(whole, undo)), "Intro\nPayload here ^c5\nOutro");
  // Deleting it from its start through its line break doesn't hand the comment to the next line;
  // editing its first characters keeps it.
  const fromStart = state.update({ changes: { from: lineStart(state, 2), to: lineStart(state, 3) } }).state;
  assert.equal(serializeNote(fromStart), "Intro\nOutro");
  const typo = state.update({ changes: { from: lineStart(state, 2), to: lineStart(state, 2) + 1, insert: "p" } }).state;
  assert.equal(serializeNote(typo), "Intro\npayload here ^c5\nOutro");
});

test("pins on consecutive lines zigzag, and from three on fold into one that opens while pointed at or while one is open", () => {
  assert.deepEqual(commentRuns([1, 2, 3, 5, 7, 8].map((line) => ({ line }))).map((r) => r.map((p) => p.line)), [[1, 2, 3], [5], [7, 8]]);

  const pin: CommentPin = { initials: "AL", color: "#000", ink: "#fff", photo: null, label: "Ada" };
  const events: PinEvents = { onOpenComment: () => {}, onPinHover: () => {}, onRunHover: () => {}, runLabel: (n) => `${n}` };
  let state = createNoteState("a ^c1\nb ^c2\nc ^c3\n\nd ^c4\ne ^c5");
  const placed = [1, 2, 3, 5, 6].map((line, i) => ({ id: i + 1, pin, from: lineStart(state, line), line }));
  const shown = (openId: number | null) =>
    pinDecorations(state, placed, openId, events).map((d) => {
      const widget: unknown = d.value.spec.widget;
      if (widget instanceof PinWidget) return widget.look.step ? "pin→" : "pin";
      return widget === undefined ? "rail" : "run";
    });
  // Folded: one capsule and its rail; the pair zigzags.
  assert.deepEqual(shown(null), ["run", "rail", "rail", "rail", "pin", "pin→"]);
  // Open (pointed at, or one of its comments open): its pins zigzag, over its capsule.
  assert.deepEqual(shown(2), ["run", "pin", "pin→", "pin", "pin", "pin→"]);
  state = state.update(unfoldRunSpec(1)).state;
  assert.deepEqual(shown(null), ["run", "pin", "pin→", "pin", "pin", "pin→"]);
});
