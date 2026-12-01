import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeText } from "../shared/text-merge.ts";
import { withTaskIds, withoutTaskIds } from "../shared/note-lines.ts";

test("mergeText: edits to different lines combine", () => {
  const base = "# Plan\n\nIntro\n- [ ] Milk ^t1\n- [ ] Eggs ^t2\nEnd";
  // I type in the intro while someone checks Eggs from their phone.
  const mine = "# Plan\n\nIntro, now longer\n- [ ] Milk ^t1\n- [ ] Eggs ^t2\nEnd";
  const theirs = "# Plan\n\nIntro\n- [ ] Milk ^t1\n- [x] Eggs ^t2\nEnd";
  assert.deepEqual(mergeText(base, mine, theirs), { text: "# Plan\n\nIntro, now longer\n- [ ] Milk ^t1\n- [x] Eggs ^t2\nEnd", conflicts: 0 });
  // Lines added on both sides, in different places.
  assert.deepEqual(mergeText("a\nb\nc", "top\na\nb\nc", "a\nb\nc\nbottom"), { text: "top\na\nb\nc\nbottom", conflicts: 0 });
  // A deletion on one side and an edit elsewhere on the other.
  assert.deepEqual(mergeText("a\nb\nc\nd", "a\nc\nd", "a\nb\nc\nD"), { text: "a\nc\nD", conflicts: 0 });
});

test("mergeText: the same lines changed differently keep mine and count a conflict", () => {
  assert.deepEqual(mergeText("a\nb\nc", "a\nmine\nc", "a\ntheirs\nc"), { text: "a\nmine\nc", conflicts: 1 });
  assert.deepEqual(mergeText("a\nb\nc", "a\nsame\nc", "a\nsame\nc"), { text: "a\nsame\nc", conflicts: 0 });
  assert.deepEqual(mergeText("x", "x", "y"), { text: "y", conflicts: 0 });
  assert.deepEqual(mergeText("x", "y", "x"), { text: "y", conflicts: 0 });
});

test("task ids: hidden while editing, put back on the lines that are still tasks", () => {
  const body = "Intro\n- [ ] Milk 📅 2026-12-01 ^t7\n- [x] Pack ^t3 📅 2026-12-02\n```\n- [ ] code ^t9\n```";
  const { text, ids } = withoutTaskIds(body);
  assert.equal(text, "Intro\n- [ ] Milk 📅 2026-12-01\n- [x] Pack 📅 2026-12-02\n```\n- [ ] code ^t9\n```");
  assert.deepEqual(ids, [null, 7, 3, null, null, null]);
  assert.equal(withTaskIds(text, ids), "Intro\n- [ ] Milk 📅 2026-12-01 ^t7\n- [x] Pack 📅 2026-12-02 ^t3\n```\n- [ ] code ^t9\n```");
  // A line that stopped being a task loses its id; an id is never used twice.
  assert.equal(withTaskIds("Milk\n- [ ] Pack\n- [ ] Pack copy", [7, 3, 3]), "Milk\n- [ ] Pack ^t3\n- [ ] Pack copy");
});
