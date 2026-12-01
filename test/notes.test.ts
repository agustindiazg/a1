import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { ApiToken, Note, NoteRevision, NoteRevisionInfo, NoteSearchResult, Project, Snapshot, TokenScope } from "../shared/types.ts";
import { NoteOpError, appendMarkdown, applyEdits, excerptOf, ftsQuery } from "../server/notes.ts";
import { client, startServer, subscribe, type Client, type TestServer } from "./helpers.ts";

let srv: TestServer;
let BASE = "";
before(async () => {
  srv = await startServer();
  BASE = srv.base;
});
after(() => srv.stop());

const PW = "password123";

async function signup(username: string) {
  const c = client(BASE);
  assert.equal((await c("POST", "/api/signup", { username, password: PW })).status, 200);
  const { body } = await c<Snapshot>("GET", "/api/state");
  return { c, id: body.user.id, projectId: body.projects[0]!.id };
}

/** An owner with a fresh project shared with one member. */
async function shared(prefix: string) {
  const owner = await signup(`${prefix}_owner`);
  const member = await signup(`${prefix}_member`);
  const project = (await owner.c<Project>("POST", "/api/projects", { name: "Shared" })).body;
  assert.equal((await owner.c("POST", `/api/projects/${project.id}/members`, { userId: member.id })).status, 200);
  return { owner, member, projectId: project.id };
}

async function token(c: Client, scopes: TokenScope[], allowedProjectIds?: number[]) {
  const res = await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", {
    name: `Agent ${randomBytes(2).toString("hex")}`,
    scopes,
    ...(allowedProjectIds ? { allowedProjectIds } : {}),
  });
  assert.equal(res.status, 201);
  const { secret } = res.body;
  return async <T = unknown>(method: string, path: string, body?: unknown) => {
    const r = await fetch(BASE + path, {
      method,
      headers: { Authorization: `Bearer ${secret}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, body: (text ? JSON.parse(text) : null) as T };
  };
}

// ---------- pure body operations ----------

test("applyEdits: each oldText must match exactly once, and edits apply all or nothing", () => {
  const body = "# Trip\n\nDay 1: Tokyo\nDay 2: Kyoto\n";
  assert.equal(applyEdits(body, [{ oldText: "Kyoto", newText: "Osaka" }]), "# Trip\n\nDay 1: Tokyo\nDay 2: Osaka\n");
  // Later edits see earlier ones.
  assert.equal(
    applyEdits(body, [{ oldText: "Tokyo", newText: "Nara" }, { oldText: "Day 1: Nara", newText: "Day 1: Nara (train)" }]),
    "# Trip\n\nDay 1: Nara (train)\nDay 2: Kyoto\n",
  );
  assert.throws(() => applyEdits(body, [{ oldText: "Paris", newText: "x" }]), /not found/);
  assert.throws(() => applyEdits(body, [{ oldText: "Day", newText: "x" }]), /appears 2 times/);
  assert.throws(() => applyEdits(body, [{ oldText: "", newText: "x" }]), NoteOpError);
  assert.throws(() => applyEdits(body, [{ oldText: "Tokyo", newText: "Nara" }, { oldText: "missing", newText: "x" }]), /Edit 2/);
});

test("appendMarkdown: at the end, or at the end of a heading's section", () => {
  assert.equal(appendMarkdown("", "First"), "First\n");
  assert.equal(appendMarkdown("Intro\n\n\n", "- [ ] Buy milk"), "Intro\n\n- [ ] Buy milk\n");
  const body = "# Plan\n\n## Monday\n- gym\n\n## Tuesday\n- work\n";
  assert.equal(appendMarkdown(body, "- dentist", "Monday"), "# Plan\n\n## Monday\n- gym\n\n- dentist\n\n## Tuesday\n- work\n");
  // A deeper heading belongs to the section; the section ends at the same or a higher level.
  assert.equal(appendMarkdown("## A\nx\n### A.1\ny\n## B\nz", "new", "## a"), "## A\nx\n### A.1\ny\n\nnew\n\n## B\nz");
  assert.equal(appendMarkdown(body, "- read", "Tuesday"), "# Plan\n\n## Monday\n- gym\n\n## Tuesday\n- work\n\n- read\n");
  assert.throws(() => appendMarkdown(body, "x", "Friday"), /not found/);
  assert.throws(() => appendMarkdown("## A\n## A\n", "x", "A"), /appears 2 times/);
  // A "# heading" inside a code block is code, not a heading.
  assert.throws(() => appendMarkdown("```\n# Monday\n```\n", "x", "Monday"), /not found/);
  assert.throws(() => appendMarkdown(body, "  \n"), /Nothing to append/);
});

test("excerptOf and ftsQuery", () => {
  assert.equal(excerptOf("# Trip\n\n- [ ] Book **hotel** ^t12\n- [x] [JR Pass](https://jr.example)"), "Trip Book hotel JR Pass");
  assert.ok(excerptOf("word ".repeat(100)).endsWith("…"));
  assert.equal(ftsQuery("  café  tok"), '"café" "tok"*');
  assert.equal(ftsQuery(`"); DROP TABLE notes; --`), '"DROP" "TABLE" "notes"*');
  assert.equal(ftsQuery(" -* "), null);
});

// ---------- REST ----------

test("private notes: only the owner sees them; the snapshot has metadata, GET has the body", async () => {
  const alice = await signup("n_priv_alice");
  const bob = await signup("n_priv_bob");
  const created = await alice.c<Note>("POST", "/api/notes", { title: "  Diary ", body: "# Today\r\nFelt **great**.", icon: "📓" });
  assert.equal(created.status, 201);
  const note = created.body;
  assert.equal(note.title, "Diary");
  assert.equal(note.body, "# Today\nFelt **great**.");
  assert.equal(note.projectId, null);
  assert.equal(note.ownerId, alice.id);
  assert.equal(note.revision, 1);
  assert.equal(note.icon, "📓");
  assert.equal(note.excerpt, "Today Felt great.");
  assert.equal(note.createdBy, alice.id);
  assert.equal(note.updatedVia, null);

  const snap = (await alice.c<Snapshot>("GET", "/api/state")).body;
  const meta = snap.notes.find((n) => n.id === note.id)!;
  assert.ok(meta);
  assert.equal("body" in meta, false);

  assert.equal((await alice.c<Note>("GET", `/api/notes/${note.id}`)).body.body, note.body);
  assert.equal((await bob.c("GET", `/api/notes/${note.id}`)).status, 404);
  assert.equal((await bob.c("PATCH", `/api/notes/${note.id}`, { title: "Mine" })).status, 404);
  assert.equal((await bob.c<Snapshot>("GET", "/api/state")).body.notes.some((n) => n.id === note.id), false);

  // Validation.
  assert.equal((await alice.c("POST", "/api/notes", { title: "  " })).status, 400);
  assert.equal((await alice.c("POST", "/api/notes", { title: "x".repeat(201) })).status, 400);
  assert.equal((await alice.c("POST", "/api/notes", { title: "Bad icon", icon: "ab" })).status, 400);
  assert.equal((await alice.c("POST", "/api/notes", { title: "Not mine", projectId: bob.projectId })).status, 404);
});

test("project notes: every member reads and edits them, live; others can't", async () => {
  const { owner, member, projectId } = await shared("n_proj");
  const outsider = await signup("n_proj_out");
  const memberEvents = await subscribe(BASE, member.c.cookie);
  const outsiderEvents = await subscribe(BASE, outsider.c.cookie);
  try {
    const note = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Itinerary", body: "## Day 1\n- Tokyo\n" })).body;
    assert.equal(note.ownerId, null);
    const ev = await memberEvents.next("note", (d) => d.note.id === note.id);
    assert.equal(ev.note.title, "Itinerary");
    assert.equal("body" in ev.note, false);
    await outsiderEvents.none("note");

    // The member appends under a heading; the owner sees the new revision live.
    const appended = await member.c<Note>("PATCH", `/api/notes/${note.id}`, { append: "- Shinjuku hotel", afterHeading: "Day 1" });
    assert.equal(appended.status, 200);
    assert.equal(appended.body.body, "## Day 1\n- Tokyo\n\n- Shinjuku hotel\n");
    assert.equal(appended.body.revision, 2);
    assert.equal(appended.body.updatedBy, member.id);

    assert.equal((await outsider.c("GET", `/api/notes/${note.id}`)).status, 404);
    assert.equal((await outsider.c("PATCH", `/api/notes/${note.id}`, { append: "hi" })).status, 404);

    // A member who leaves loses the note.
    assert.equal((await member.c("DELETE", `/api/projects/${projectId}/members/${member.id}`)).status, 204);
    assert.equal((await member.c("GET", `/api/notes/${note.id}`)).status, 404);
  } finally {
    memberEvents.close();
    outsiderEvents.close();
  }
});

test("writes: a whole-body replace needs the current revision; edits and append apply to the latest", async () => {
  const alice = await signup("n_conc_alice");
  const note = (await alice.c<Note>("POST", "/api/notes", { title: "Plan", body: "one\ntwo\n" })).body;

  assert.equal((await alice.c("PATCH", `/api/notes/${note.id}`, { body: "no base" })).status, 400);
  const replaced = await alice.c<Note>("PATCH", `/api/notes/${note.id}`, { body: "uno\ndos\n", baseRevision: 1 });
  assert.equal(replaced.status, 200);
  assert.equal(replaced.body.revision, 2);

  // Someone (an agent) wrote meanwhile: the stale replace fails and hands back the current note.
  const stale = await alice.c<{ error: string; note: Note }>("PATCH", `/api/notes/${note.id}`, { body: "lost", baseRevision: 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.note.body, "uno\ndos\n");
  assert.equal(stale.body.note.revision, 2);

  const edited = await alice.c<Note>("PATCH", `/api/notes/${note.id}`, { edits: [{ oldText: "dos", newText: "tres" }] });
  assert.equal(edited.body.body, "uno\ntres\n");
  const ambiguous = await alice.c<{ error: string }>("PATCH", `/api/notes/${note.id}`, { edits: [{ oldText: "\n", newText: "" }] });
  assert.equal(ambiguous.status, 422);
  assert.match(ambiguous.body.error, /appears 2 times/);
  assert.equal((await alice.c("PATCH", `/api/notes/${note.id}`, { body: "x", append: "y", baseRevision: 3 })).status, 400);

  // A no-op doesn't bump the revision.
  assert.equal((await alice.c<Note>("PATCH", `/api/notes/${note.id}`, { title: "Plan" })).body.revision, 3);

  // Size limit (256 KB of UTF-8).
  const big = "ñ".repeat(140 * 1024); // 280 KB
  assert.equal((await alice.c("PATCH", `/api/notes/${note.id}`, { body: big, baseRevision: 3 })).status, 413);
  const fits = "a".repeat(250 * 1024);
  assert.equal((await alice.c("PATCH", `/api/notes/${note.id}`, { body: fits, baseRevision: 3 })).status, 200);
});

test("history: one entry per editing session and author; revert puts an old version back", async () => {
  const { owner, member, projectId } = await shared("n_hist");
  const agent = await token(owner.c, ["read", "notes:write"]);
  const note = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Minutes", body: "Draft" })).body;
  // Same author within minutes: merged into the first entry.
  await owner.c("PATCH", `/api/notes/${note.id}`, { append: "more" });
  await owner.c("PATCH", `/api/notes/${note.id}`, { append: "even more" });
  // An agent (token) and another member each get their own entry.
  const byAgent = await agent<Note>("PATCH", `/api/notes/${note.id}`, { append: "Summary by agent" });
  assert.equal(byAgent.status, 200);
  assert.match(byAgent.body.updatedVia ?? "", /^Agent /);
  await member.c("PATCH", `/api/notes/${note.id}`, { edits: [{ oldText: "Draft", newText: "Final" }] });

  const history = (await owner.c<NoteRevisionInfo[]>("GET", `/api/notes/${note.id}/revisions`)).body;
  assert.deepEqual(history.map((h) => h.revision), [5, 4, 3]);
  assert.deepEqual(history.map((h) => h.authorId), [member.id, owner.id, owner.id]);
  assert.equal(history[1]!.via, byAgent.body.updatedVia);
  assert.equal(history[2]!.via, null);

  const old = (await owner.c<NoteRevision>("GET", `/api/notes/${note.id}/revisions/3`)).body;
  assert.equal(old.body, "Draft\n\nmore\n\neven more\n");
  assert.equal((await owner.c("GET", `/api/notes/${note.id}/revisions/99`)).status, 404);

  // Undo what the agent and the member did.
  const reverted = await owner.c<Note>("POST", `/api/notes/${note.id}/revert`, { revision: 3 });
  assert.equal(reverted.status, 200);
  assert.equal(reverted.body.body, old.body);
  assert.equal(reverted.body.revision, 6);
  const after = (await owner.c<NoteRevisionInfo[]>("GET", `/api/notes/${note.id}/revisions`)).body;
  assert.deepEqual(after.map((h) => h.revision), [6, 5, 4, 3], "the revert is its own entry, so it can be undone too");
});

test("delete and restore: soft delete for 24 hours, live for members", async () => {
  const { owner, member, projectId } = await shared("n_del");
  const events = await subscribe(BASE, member.c.cookie);
  try {
    const note = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Temp" })).body;
    assert.equal((await member.c("DELETE", `/api/notes/${note.id}`)).status, 204);
    assert.deepEqual(await events.next("note-removed"), { noteId: note.id, projectId });
    assert.equal((await owner.c("GET", `/api/notes/${note.id}`)).status, 404);
    assert.equal((await owner.c<Snapshot>("GET", "/api/state")).body.notes.some((n) => n.id === note.id), false);

    const restored = await owner.c<Note>("POST", `/api/notes/${note.id}/restore`);
    assert.equal(restored.status, 200);
    await events.next("note", (d) => d.note.id === note.id);
    assert.equal((await owner.c("POST", `/api/notes/${note.id}/restore`)).status, 409);
  } finally {
    events.close();
  }
});

test("moving: into a project shares it, back to private hides it from the others", async () => {
  const { owner, member, projectId } = await shared("n_move");
  const events = await subscribe(BASE, member.c.cookie);
  try {
    const note = (await owner.c<Note>("POST", "/api/notes", { title: "Idea" })).body;
    assert.equal((await member.c("GET", `/api/notes/${note.id}`)).status, 404);

    const moved = await owner.c<Note>("PATCH", `/api/notes/${note.id}`, { projectId });
    assert.equal(moved.body.projectId, projectId);
    assert.equal(moved.body.ownerId, null);
    await events.next("note", (d) => d.note.id === note.id);
    assert.equal((await member.c("GET", `/api/notes/${note.id}`)).status, 200);

    // The member takes it private: now it's theirs alone.
    const taken = await member.c<Note>("PATCH", `/api/notes/${note.id}`, { projectId: null });
    assert.equal(taken.body.ownerId, member.id);
    assert.equal((await owner.c("GET", `/api/notes/${note.id}`)).status, 404);

    const outsider = await signup("n_move_out");
    assert.equal((await member.c("PATCH", `/api/notes/${note.id}`, { projectId: outsider.projectId })).status, 404);
  } finally {
    events.close();
  }
});

test("subpages: a parent must be in the same place, and a note can't be inside itself", async () => {
  const alice = await signup("n_tree_alice");
  const parent = (await alice.c<Note>("POST", "/api/notes", { title: "Parent" })).body;
  const child = (await alice.c<Note>("POST", "/api/notes", { title: "Child", parentId: parent.id })).body;
  assert.equal(child.parentId, parent.id);
  assert.equal((await alice.c("POST", "/api/notes", { title: "Elsewhere", projectId: alice.projectId, parentId: parent.id })).status, 400);
  assert.equal((await alice.c("PATCH", `/api/notes/${parent.id}`, { parentId: child.id })).status, 400);
  // Moving the parent to a project leaves the child behind at the top level.
  await alice.c("PATCH", `/api/notes/${parent.id}`, { projectId: alice.projectId });
  assert.equal((await alice.c<Note>("GET", `/api/notes/${child.id}`)).body.parentId, null);
});

test("search: words in any order, accents ignored, only notes you can see", async () => {
  const { owner, member, projectId } = await shared("n_search");
  const outsider = await signup("n_search_out");
  await owner.c("POST", "/api/notes", { projectId, title: "Café list", body: "Try the matcha latte in Kyoto ^t5" });
  await owner.c("POST", "/api/notes", { title: "Private café", body: "secret" });
  await outsider.c("POST", "/api/notes", { title: "Outsider cafe", body: "nope" });

  const found = (await member.c<NoteSearchResult[]>("GET", `/api/notes/search?q=${encodeURIComponent("kyoto cafe")}`)).body;
  assert.deepEqual(found.map((r) => r.note.title), ["Café list"]);
  assert.match(found[0]!.snippet, /Kyoto/);
  assert.doesNotMatch(found[0]!.snippet, /\^t5/);
  // Prefix match on the last word, while typing.
  assert.equal((await member.c<NoteSearchResult[]>("GET", "/api/notes/search?q=matc")).body.length, 1);
  assert.deepEqual((await owner.c<NoteSearchResult[]>("GET", "/api/notes/search?q=cafe")).body.map((r) => r.note.title).sort(), ["Café list", "Private café"]);
  assert.deepEqual((await member.c<NoteSearchResult[]>("GET", "/api/notes/search?q=%22)%20OR%20*")).body, []);
  // Edits are searchable right away; deleted notes are not.
  const n = (await owner.c<Note>("POST", "/api/notes", { title: "Later", body: "zebra" })).body;
  await owner.c("PATCH", `/api/notes/${n.id}`, { edits: [{ oldText: "zebra", newText: "giraffe" }] });
  assert.equal((await owner.c<NoteSearchResult[]>("GET", "/api/notes/search?q=zebra")).body.length, 0);
  assert.equal((await owner.c<NoteSearchResult[]>("GET", "/api/notes/search?q=giraffe")).body.length, 1);
  await owner.c("DELETE", `/api/notes/${n.id}`);
  assert.equal((await owner.c<NoteSearchResult[]>("GET", "/api/notes/search?q=giraffe")).body.length, 0);
});

test("tokens: notes:write to write, attribution on the note, restricted tokens never see private notes", async () => {
  const alice = await signup("n_tok_alice");
  const other = (await alice.c<Project>("POST", "/api/projects", { name: "Other" })).body;
  const privateNote = (await alice.c<Note>("POST", "/api/notes", { title: "Private" })).body;
  const otherNote = (await alice.c<Note>("POST", "/api/notes", { projectId: other.id, title: "Other project" })).body;

  const readOnly = await token(alice.c, ["read"]);
  assert.equal((await readOnly("GET", `/api/notes/${privateNote.id}`)).status, 200);
  assert.equal((await readOnly("POST", "/api/notes", { title: "x" })).status, 403);

  const writer = await token(alice.c, ["read", "notes:write"]);
  const byAgent = await writer<Note>("POST", "/api/notes", { projectId: alice.projectId, title: "Meeting", body: "Notes" });
  assert.equal(byAgent.status, 201);
  assert.match(byAgent.body.updatedVia ?? "", /^Agent /);

  const restricted = await token(alice.c, ["read", "notes:write"], [alice.projectId]);
  assert.equal((await restricted("GET", `/api/notes/${privateNote.id}`)).status, 404);
  assert.equal((await restricted("GET", `/api/notes/${otherNote.id}`)).status, 404);
  assert.equal((await restricted("POST", "/api/notes", { title: "Private via restricted" })).status, 403);
  assert.equal((await restricted("PATCH", `/api/notes/${byAgent.body.id}`, { projectId: null })).status, 403);
  const snap = (await restricted<Snapshot>("GET", "/api/state")).body;
  assert.deepEqual(snap.notes.map((n) => n.id), [byAgent.body.id]);
  const hits = (await restricted<NoteSearchResult[]>("GET", "/api/notes/search?q=private")).body;
  assert.deepEqual(hits, []);
});

test("deleting a project or an account takes its notes along", async () => {
  const { owner, member, projectId } = await shared("n_gone");
  const projectNote = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Shared doc", body: "unicorn" })).body;
  assert.equal((await owner.c("DELETE", `/api/projects/${projectId}`)).status, 204);
  assert.equal((await member.c("GET", `/api/notes/${projectNote.id}`)).status, 404);
  assert.equal((await owner.c<NoteSearchResult[]>("GET", "/api/notes/search?q=unicorn")).body.length, 0);

  // A private note goes with its owner; a note they wrote in a project that stays, stays.
  const { owner: o2, member: m2, projectId: p2 } = await shared("n_gone2");
  const kept = (await m2.c<Note>("POST", "/api/notes", { projectId: p2, title: "Kept" })).body;
  const mine = (await m2.c<Note>("POST", "/api/notes", { title: "Mine" })).body;
  assert.equal((await m2.c("DELETE", "/api/me", { password: PW })).status, 204);
  const keptNow = await o2.c<Note>("GET", `/api/notes/${kept.id}`);
  assert.equal(keptNow.status, 200);
  assert.equal(keptNow.body.createdBy, null);
  assert.equal((await o2.c("GET", `/api/notes/${mine.id}`)).status, 404);
});
