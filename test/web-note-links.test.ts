import { test } from "node:test";
import assert from "node:assert/strict";
import { canonicalUrl, parseTextUrls } from "../shared/note-lines.ts";
import { normalizeLinkInput, noteLinkGroups } from "../web/src/lib/note-links.ts";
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
    { url: "https://d.dev/", title: null },
  ]);
});

test("addresses come as saved links store them, in the order they're written, parentheses and all", () => {
  const body = [
    "<https://z.dev/1> then [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) then https://a.dev/2",
    "HTTPS://Example.COM/Path and https://example.com/Path, https://github.com and https://es.wikipedia.org/wiki/España",
    "localhost https://a.dev:443/3",
  ].join("\n");
  assert.deepEqual(
    parseTextUrls(body).map((u) => u.url),
    [
      "https://z.dev/1",
      "https://en.wikipedia.org/wiki/Foo_(bar)",
      "https://a.dev/2",
      "https://example.com/Path",
      "https://github.com/",
      "https://es.wikipedia.org/wiki/Espa%C3%B1a",
      "https://a.dev/3",
    ],
  );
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
    link(1, "https://pinned.dev/", { pinnedNoteId: 7 }),
    link(2, "https://line.dev/", { noteId: 7 }),
    link(3, "https://other-note.dev/", { pinnedNoteId: 8 }),
    link(4, "https://loose.dev/", {}),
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
    ["https://loose.dev/", "https://fresh.dev/"],
  );
  assert.equal(groups.count, 4);
});

test("a link saved in its stored form isn't listed again for the same address written differently", () => {
  const saved = [link(1, "https://github.com/", { pinnedNoteId: 7 })];
  const groups = noteLinkGroups(7, saved, "See https://GitHub.com and https://github.com");
  assert.deepEqual(groups.inText, []);
  assert.equal(groups.count, 1);
});

test("a pasted address without a scheme is meant as https, ports included", () => {
  assert.equal(normalizeLinkInput(" hotel.example.com/booking "), "https://hotel.example.com/booking");
  assert.equal(normalizeLinkInput("localhost:3000/x"), "https://localhost:3000/x");
  assert.equal(normalizeLinkInput("http://a.dev"), "http://a.dev");
  assert.equal(normalizeLinkInput("a.dev/?next=https://b.dev"), "https://a.dev/?next=https://b.dev");
});

// The same cases are in ios/A1Kit/Tests/A1KitTests/TagsLinksTests.swift: the Apple apps must store addresses the same way.
const CANONICAL: [string, string | null][] = [
  ["https://example.com/?filter[a]=1", "https://example.com/?filter[a]=1"],
  ["https://example.com/mi%20año", "https://example.com/mi%20a%C3%B1o"],
  ["https://example.com/a?q=x|y", "https://example.com/a?q=x|y"],
  ["https://example.com/a/../b", "https://example.com/b"],
  ["https://example.com/a^b", "https://example.com/a^b"],
  ["https://example.com/a{b}`c", "https://example.com/a%7Bb%7D%60c"],
  ["https://example.com/a?q=it's<b>", "https://example.com/a?q=it%27s%3Cb%3E"],
  ["https://example.com/a#fr ag`x", "https://example.com/a#fr%20ag%60x"],
  ["HTTPS://Example.COM:443/./x/./y/..", "https://example.com/x/"],
  ["https://example.com:0443", "https://example.com/"],
  ["https://example.com/%7e/~x", "https://example.com/%7e/~x"],
  ["https://example.com/a/%2e%2E/b", "https://example.com/b"],
  ["https://example.com/x?", "https://example.com/x?"],
  ["https://example.com/x#", "https://example.com/x#"],
  ["http://a.dev:80/p", "http://a.dev/p"],
  ["https://[::1]:8080/x", "https://[::1]:8080/x"],
  ["https://a.dev/O'Reilly", "https://a.dev/O'Reilly"],
  ["https://a.dev/a\\b", "https://a.dev/a/b"],
  ["https://a.dev\\x", "https://a.dev/x"],
  ["https://user:pw@a.dev/", null],
  ["ftp://a.dev/", null],
];

test("addresses are stored the way the URL standard writes them", () => {
  for (const [input, stored] of CANONICAL) assert.equal(canonicalUrl(input), stored, input);
});

test("an apostrophe stays in a bare address, and a badge's image isn't listed as a link", () => {
  assert.deepEqual(
    parseTextUrls("Read https://a.dev/O'Reilly' and [![build](https://img.dev/b.svg)](https://ci.dev/run)").map(
      (u) => u.url,
    ),
    ["https://a.dev/O'Reilly", "https://ci.dev/run"],
  );
});

test("quotes and emphasis around a bare address inside parentheses stay out of it, and long runs of ) parse fast", () => {
  const body = "fetch('https://a.dev/x') and ('https://b.dev') and (**https://c.dev/x**)";
  assert.deepEqual(
    parseTextUrls(body).map((u) => u.url),
    ["https://a.dev/x", "https://b.dev/", "https://c.dev/x"],
  );
  const started = Date.now();
  assert.deepEqual(
    parseTextUrls(`https://d.dev/${")".repeat(100_000)}`).map((u) => u.url),
    ["https://d.dev/"],
  );
  assert.deepEqual(
    parseTextUrls("<https://a".repeat(20_000)).map((u) => u.url),
    ["https://a/"],
  );
  assert.ok(Date.now() - started < 1000, "parsing is linear");
});
