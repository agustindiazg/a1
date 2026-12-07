import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { NoteSync, type NoteSyncStatus } from "../web/src/lib/note-sync.ts";
import type { Note } from "../shared/types.ts";

/** A one-note server: PATCH with baseRevision (409 + current note when stale), GET. */
let server: Note;
let requests: string[];

function note(body: string, revision: number): Note {
  return {
    id: 1, projectId: null, ownerId: 1, parentId: null, title: "N", icon: null, revision, position: 0, excerpt: "",
    createdBy: 1, updatedBy: 1, updatedVia: null, createdAt: 0, updatedAt: 0, body,
  };
}

beforeEach(() => {
  server = note("a\nb\nc", 1);
  requests = [];
  globalThis.fetch = (async (_input: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    requests.push(method);
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
    if (method === "GET") return json(200, server);
    const patch = JSON.parse(String(init!.body)) as { body: string; baseRevision: number };
    if (patch.baseRevision !== server.revision) return json(409, { error: "changed", note: server });
    server = note(patch.body, server.revision + 1);
    return json(200, server);
  }) as typeof fetch;
});

function editor(initial: Note) {
  let text = initial.body;
  const statuses: NoteSyncStatus[] = [];
  let conflicts = 0;
  const sync = new NoteSync(initial, {
    read: () => text,
    load: (body) => (text = body),
    saved: () => {},
    status: (s) => statuses.push(s),
    conflict: () => conflicts++,
  });
  return {
    sync,
    type(next: string) {
      text = next;
      sync.edited();
    },
    get text() {
      return text;
    },
    statuses,
    get conflicts() {
      return conflicts;
    },
  };
}

test("typing saves the body from the revision it started at", async () => {
  const e = editor(server);
  e.type("a\nB\nc");
  await e.sync.flush();
  assert.equal(server.body, "a\nB\nc");
  assert.equal(server.revision, 2);
  assert.equal(e.statuses.at(-1), "saved");
  // Nothing new to save: no request.
  await e.sync.flush();
  assert.deepEqual(requests, ["PATCH"]);
});

test("someone else's change shows up when you haven't typed", async () => {
  const e = editor(server);
  server = note("a\nb\nc\nd", 2);
  await e.sync.remoteChanged(2);
  assert.equal(e.text, "a\nb\nc\nd");
  assert.deepEqual(requests, ["GET"]);
});

test("their change and yours merge, and the result is saved", async () => {
  const e = editor(server);
  e.type("A\nb\nc"); // typed, not saved yet
  server = note("a\nb\n- [x] c", 2); // a task got checked elsewhere
  await e.sync.remoteChanged(2);
  assert.equal(e.text, "A\nb\n- [x] c");
  await e.sync.flush();
  assert.equal(server.body, "A\nb\n- [x] c");
  assert.equal(server.revision, 3);
  assert.equal(e.conflicts, 0);
});

test("a save that lost the race merges with what's there and saves again", async () => {
  const e = editor(server);
  server = note("a\nb\nc\nfrom agent", 2); // no event yet
  e.type("mine\nb\nc");
  await e.sync.flush();
  assert.equal(server.body, "mine\nb\nc\nfrom agent");
  assert.deepEqual(requests, ["PATCH", "PATCH"]);
});

test("the same line changed on both sides keeps yours and tells you", async () => {
  const e = editor(server);
  e.type("a\nmine\nc");
  server = note("a\ntheirs\nc", 2);
  await e.sync.remoteChanged(2);
  await e.sync.flush();
  assert.equal(server.body, "a\nmine\nc");
  assert.equal(e.conflicts, 1);
});
