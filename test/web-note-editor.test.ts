import { test } from "node:test";
import assert from "node:assert/strict";
import { createNoteState } from "../web/src/lib/note-editor.ts";
import { serializeNote } from "../web/src/lib/note-line-markers.ts";

const body = "# Trip\n- [ ] Book hotel 📅 2026-12-05 ^t12\n- [x] Pack ^t3\nNotes";

test("the editor shows checkbox lines without their ids and saves them back", () => {
  const state = createNoteState(body);
  assert.equal(state.doc.toString(), "# Trip\n- [ ] Book hotel 📅 2026-12-05\n- [x] Pack\nNotes");
  assert.equal(serializeNote(state), body);
});

test("ids follow their lines through typing, new lines, joins and deletions", () => {
  let state = createNoteState(body);
  const at = (text: string) => state.doc.toString().indexOf(text);
  // Renaming a task and checking it keeps its id.
  state = state.update({ changes: { from: at("Book hotel"), to: at("Book hotel") + 10, insert: "Book the Shinjuku hotel" } }).state;
  state = state.update({ changes: { from: at("[ ] Book") + 1, to: at("[ ] Book") + 2, insert: "x" } }).state;
  // A new line typed above a task, at the very start of its line, doesn't steal the id.
  state = state.update({ changes: { from: at("- [x] Pack"), insert: "- [ ] Buy adapter\n" } }).state;
  assert.equal(serializeNote(state), "# Trip\n- [x] Book the Shinjuku hotel 📅 2026-12-05 ^t12\n- [ ] Buy adapter\n- [x] Pack ^t3\nNotes");
  // Deleting a whole line takes its id along.
  const pack = state.doc.lineAt(at("- [x] Pack"));
  state = state.update({ changes: { from: pack.from, to: pack.to + 1 } }).state;
  assert.equal(serializeNote(state), "# Trip\n- [x] Book the Shinjuku hotel 📅 2026-12-05 ^t12\n- [ ] Buy adapter\nNotes");
  // A line that stops being a checkbox loses its id.
  const hotel = state.doc.lineAt(at("Shinjuku"));
  state = state.update({ changes: { from: hotel.from, to: hotel.from + 6 } }).state;
  assert.equal(serializeNote(state), "# Trip\nBook the Shinjuku hotel 📅 2026-12-05\n- [ ] Buy adapter\nNotes");
});

test("link lines hide their ids too, and keep them through edits to the title", () => {
  let state = createNoteState("Sources\n- 🔗 [Docs](https://example.test/docs) ^l45\n- [ ] Read them ^t7");
  assert.equal(state.doc.toString(), "Sources\n- 🔗 [Docs](https://example.test/docs)\n- [ ] Read them");
  const at = state.doc.toString().indexOf("Docs");
  state = state.update({ changes: { from: at, to: at + 4, insert: "API docs" } }).state;
  assert.equal(serializeNote(state), "Sources\n- 🔗 [API docs](https://example.test/docs) ^l45\n- [ ] Read them ^t7");
});

test("commented lines hide their ids too, keep them while edited and drop them once emptied", () => {
  let state = createNoteState("## Deploy ^c12\nRun the script ^c13");
  assert.equal(state.doc.toString(), "## Deploy\nRun the script");
  const at = state.doc.toString().indexOf("Deploy");
  state = state.update({ changes: { from: at, to: at + 6, insert: "Deploy to prod" } }).state;
  assert.equal(serializeNote(state), "## Deploy to prod ^c12\nRun the script ^c13");
  const run = state.doc.line(2);
  state = state.update({ changes: { from: run.from, to: run.to } }).state;
  assert.equal(serializeNote(state), "## Deploy to prod ^c12\n");
});
