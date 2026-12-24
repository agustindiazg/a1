import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTextUrls } from "../shared/note-lines.ts";
import { noteLinkGroups } from "../web/src/lib/note-links.ts";
import type { SavedLink } from "../shared/types.ts";

test("a note's text yields each web address once, without 🔗 lines, code or images", () => {
  const body = [
    "See https://a.dev/x. And (https://b.dev/wiki/Foo_(bar)) too.",
    'Read [the spec](https://c.dev/spec "Spec") and <https://d.dev>',
    "- 🔗 [Saved](https://e.dev) ^l4",
    "`https://code.dev` and ![chart](https://img.dev/p.png)",
    "```",
    "https://fenced.dev",
    "```",
    "again https://a.dev/x, [named](https://a.dev/x) and http:// alone",
  ].join("\n");
  assert.deepEqual(parseTextUrls(body), [
    { url: "https://a.dev/x", title: "named" },
    { url: "https://b.dev/wiki/Foo_(bar)", title: null },
    { url: "https://c.dev/spec", title: "the spec" },
    { url: "https://d.dev", title: null },
  ]);
});

function link(id: number, url: string, place: Partial<SavedLink>): SavedLink {
  return {
    id,
    url,
    title: url,
    projectId: null,
    ownerId: 1,
    noteId: null,
    pinnedNoteId: null,
    createdAt: 0,
    tags: [],
    ...place,
  };
}

test("the links panel lists the note's saved links, then the addresses only in its text", () => {
  const saved = [
    link(1, "https://pinned.dev", { pinnedNoteId: 7 }),
    link(2, "https://line.dev", { noteId: 7 }),
    link(3, "https://other-note.dev", { pinnedNoteId: 8 }),
    link(4, "https://loose.dev", {}),
  ];
  const groups = noteLinkGroups(
    7,
    saved,
    "https://line.dev and https://pinned.dev, https://loose.dev, https://fresh.dev",
  );
  assert.deepEqual(
    groups.saved.map((l) => l.id),
    [1, 2],
  );
  // The loose saved link is still only "in the text" for this note: it isn't the note's.
  assert.deepEqual(
    groups.inText.map((l) => l.url),
    ["https://loose.dev", "https://fresh.dev"],
  );
  assert.equal(groups.count, 4);
});
