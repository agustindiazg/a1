import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeText } from "../shared/text-merge.ts";
import { parseLinkLines, renderLinkLine, withLineIds, withoutLineIds } from "../shared/note-lines.ts";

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

test("mergeText: a task line only they added survives a conflict", () => {
  // The server adds the next occurrence of a recurring task while I type on the line below.
  const base = "Intro\n- [x] Water ^t7\nnotes";
  const merged = mergeText(base, "Intro\n- [x] Water ^t7\nnotes, longer", "Intro\n- [x] Water ^t7\n- [ ] Water ^t8\nnotes");
  assert.deepEqual(merged, { text: "Intro\n- [x] Water ^t7\n- [ ] Water ^t8\nnotes, longer", conflicts: 1 });
  // Both append at the end: theirs already has an id, mine doesn't yet.
  assert.deepEqual(mergeText("a", "a\n- [ ] Paint", "a\n- [ ] Electrician ^t80"), { text: "a\n- [ ] Electrician ^t80\n- [ ] Paint", conflicts: 1 });
  // So do their new link lines: dropping one would trash that saved link.
  assert.deepEqual(mergeText("a", "a\n- [ ] Paint", "a\n- 🔗 [Docs](https://example.test) ^l5"), { text: "a\n- 🔗 [Docs](https://example.test) ^l5\n- [ ] Paint", conflicts: 1 });
  // I wrap a line in a code block while they add a task right above it: theirs stays out of the fence.
  assert.deepEqual(mergeText("a\ncmd\nb", "a\n```\ncmd\n```\nb", "a\n- [ ] Fix ^t5\ncmd\nb"), { text: "a\n- [ ] Fix ^t5\n```\ncmd\n```\nb", conflicts: 1 });
  // The server only stamped an id on a line I kept typing on: no duplicate line.
  assert.deepEqual(mergeText("- [ ] Bu", "- [ ] Buy bread", "- [ ] Bu ^t9"), { text: "- [ ] Buy bread", conflicts: 1 });
  // ...even when the server tidied it (trailing space, the @assignee it used).
  assert.deepEqual(mergeText("- [ ] Buy ", "- [ ] Buy bread", "- [ ] Buy ^t9"), { text: "- [ ] Buy bread", conflicts: 1 });
  assert.deepEqual(mergeText("- [ ] Call @ana", "- [ ] Call the plumber @ana", "- [ ] Call ^t9"), { text: "- [ ] Call the plumber @ana", conflicts: 1 });
  // A task line I deleted stays deleted even if they checked it.
  assert.deepEqual(mergeText("a\n- [ ] Milk ^t1\nb", "a\nb, edited", "a\n- [x] Milk ^t1\nb"), { text: "a\nb, edited", conflicts: 1 });
});

test("task and link ids: hidden while editing, put back on the lines that are still tasks or links", () => {
  const body = "Intro\n- [ ] Milk 📅 2026-12-01 ^t7\n- [x] Pack ^t3 📅 2026-12-02\n- 🔗 [Docs](https://example.test/docs) ^l4\n```\n- [ ] code ^t9\n```";
  const { text, ids } = withoutLineIds(body);
  assert.equal(text, "Intro\n- [ ] Milk 📅 2026-12-01\n- [x] Pack 📅 2026-12-02\n- 🔗 [Docs](https://example.test/docs)\n```\n- [ ] code ^t9\n```");
  assert.deepEqual(ids, [null, "t7", "t3", "l4", null, null, null]);
  assert.equal(withLineIds(text, ids), "Intro\n- [ ] Milk 📅 2026-12-01 ^t7\n- [x] Pack 📅 2026-12-02 ^t3\n- 🔗 [Docs](https://example.test/docs) ^l4\n```\n- [ ] code ^t9\n```");
  // A line that stopped being a task (or link) loses its id; an id is never used twice, nor put on the other kind of line.
  assert.equal(withLineIds("Milk\n- [ ] Pack\n- [ ] Pack copy", [null, "t3", "t3"]), "Milk\n- [ ] Pack ^t3\n- [ ] Pack copy");
  assert.equal(withLineIds("- [ ] Pack\n- 🔗 https://example.test", ["l1", "t2"]), "- [ ] Pack\n- 🔗 https://example.test");
});

test("link lines: the three spellings, escaped titles, and what isn't one", () => {
  const body = [
    "- 🔗 [Docs [beta]](https://example.test/a) ^l1",
    "  * 🔗 <https://example.test/b>",
    "+ 🔗️ https://example.test/c ^l3",
    "- 🔗 [Wiki](<https://en.wikipedia.org/wiki/Foo_(bar)>)",
    "- 🔗 [Docs](https://example.test/a) plus a comment",
    "- 🔗 mailto:someone@example.test",
    "- [Not a link line](https://example.test)",
    "```",
    "- 🔗 https://example.test/fenced",
    "```",
  ].join("\n");
  assert.deepEqual(parseLinkLines(body), [
    { index: 0, indent: "", bullet: "-", title: "Docs [beta]", url: "https://example.test/a", id: 1 },
    { index: 1, indent: "  ", bullet: "*", title: null, url: "https://example.test/b", id: null },
    { index: 2, indent: "", bullet: "+", title: null, url: "https://example.test/c", id: 3 },
    { index: 3, indent: "", bullet: "-", title: "Wiki", url: "https://en.wikipedia.org/wiki/Foo_(bar)", id: null },
  ]);
  const line = renderLinkLine({ indent: "", bullet: "-", title: "Docs [beta]", url: "https://en.wikipedia.org/wiki/Foo_(bar)", id: 9 });
  assert.equal(line, "- 🔗 [Docs \\[beta\\]](<https://en.wikipedia.org/wiki/Foo_(bar)>) ^l9");
  assert.deepEqual(parseLinkLines(line), [{ index: 0, indent: "", bullet: "-", title: "Docs [beta]", url: "https://en.wikipedia.org/wiki/Foo_(bar)", id: 9 }]);
});
