import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  NOTE_COMMENT_MAX_BYTES, type AccountExport, type ApiToken, type Note, type NoteComment, type Project, type Snapshot,
} from "../shared/types.ts";
import { keepCommentIds, parseCommentAnchors, withLineIds, withoutLineIds } from "../shared/note-lines.ts";
import { appendMarkdown, excerptOf } from "../server/notes.ts";
import { asToken, type Client, newAccount, startServer, subscribe, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => { srv = await startServer(); });
after(() => srv.stop());

const signup = (username: string) => newAccount(srv.base, username);

async function shared(prefix: string) {
  const owner = await signup(`${prefix}_owner`);
  const member = await signup(`${prefix}_member`);
  const project = (await owner.c<Project>("POST", "/api/projects", { name: "Ops" })).body;
  assert.equal((await owner.c("POST", `/api/projects/${project.id}/members`, { userId: member.id })).status, 200);
  return { owner, member, projectId: project.id };
}

const getNote = async (c: Client, id: number) => (await c<Note>("GET", `/api/notes/${id}`)).body;
const comments = async (c: Client, noteId: number) => (await c<NoteComment[]>("GET", `/api/notes/${noteId}/comments`)).body;
const addComment = async (c: Client, noteId: number, body: string, clientOpId?: string) =>
  c<NoteComment>("POST", `/api/notes/${noteId}/comments`, { body, ...(clientOpId ? { clientOpId } : {}) });
const noteTasks = async (c: Client, noteId: number) => (await c<Snapshot>("GET", "/api/state")).body.tasks.filter((t) => t.noteId === noteId);
const saveBody = async (c: Client, note: Note, body: string) =>
  (await c<Note>("PATCH", `/api/notes/${note.id}`, { body, baseRevision: note.revision })).body;

test("comment ids: any line with text takes one, except checkbox and 🔗 lines and code; editors hide them", () => {
  const body = [
    "## Deploy ^c3",
    "Run the script ^c4",
    "- [ ] Ship it ^t9",
    "- 🔗 [Docs](https://example.test/docs) ^l2",
    "```",
    "echo ^c5",
    "```",
    "   ^c6",
  ].join("\n");
  assert.deepEqual(parseCommentAnchors(body).map((a) => [a.index, a.id, a.text]), [[0, 3, "## Deploy"], [1, 4, "Run the script"]]);

  const { text, ids } = withoutLineIds(body);
  assert.deepEqual(text.split("\n").slice(0, 4), ["## Deploy", "Run the script", "- [ ] Ship it", "- 🔗 [Docs](https://example.test/docs)"]);
  assert.deepEqual(ids.slice(0, 4), ["c3", "c4", "t9", "l2"]);
  assert.equal(withLineIds(text, ids), body);
  // An id whose line lost its text, or became a checkbox line, is dropped.
  assert.equal(withLineIds("\n- [ ] Run the script", ["c3", "c4"]), "\n- [ ] Run the script");

  // Saving keeps this note's ids once each; foreign ids, duplicates and ids on task lines go.
  const saved = keepCommentIds("A ^c1\nB ^c1\nC ^c99\n- [ ] Task ^t4 ^c1\n```\nD ^c99\n```", (id) => id === 1);
  assert.equal(saved, "A ^c1\nB\nC\n- [ ] Task ^t4\n```\nD ^c99\n```");

  // Headings with a comment still work as afterHeading; excerpts never show the ids.
  assert.equal(appendMarkdown("## Deploy ^c3\nold", "new", "Deploy"), "## Deploy ^c3\nold\n\nnew\n");
  assert.equal(excerptOf("## Deploy ^c3\nRun it ^c4"), "Deploy Run it");
});

test("a comment starts loose, anchors when a line carries its id, and every member reads it", async (t) => {
  const { owner, member, projectId } = await shared("nc_anchor");
  const note = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Runbook", body: "## Deploy\nRun the script\n" })).body;
  const stream = await subscribe(srv.base, member.c.cookie);
  t.after(() => stream.close());

  const payload = "```json\n{ \"secret-ish\": \"payload\" }\n```";
  const created = await addComment(owner.c, note.id, payload);
  assert.equal(created.status, 201);
  assert.equal(created.body.noteId, note.id);
  assert.equal(created.body.body, payload);
  assert.equal(created.body.createdBy, owner.id);
  assert.deepEqual(await stream.next("note-comments-changed"), { noteId: note.id, projectId });
  assert.equal(stream.raw().includes("payload"), false, "events never carry the comment's text");
  assert.equal((await getNote(owner.c, note.id)).revision, note.revision, "adding a comment isn't a write to the note");

  const anchored = await saveBody(owner.c, note, `## Deploy ^c${created.body.id}\nRun the script\n`);
  assert.equal(anchored.body, `## Deploy ^c${created.body.id}\nRun the script\n`);
  assert.equal(anchored.excerpt.includes("^c"), false);
  assert.deepEqual(await comments(member.c, note.id), [created.body]);

  const edited = await member.c<NoteComment>("PATCH", `/api/notes/${note.id}/comments/${created.body.id}`, { body: "v2" });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.body, "v2");
  assert.equal(edited.body.updatedBy, member.id);
});

test("saving a note drops ids that aren't its comments, and never turns a commented task line into a new task", async () => {
  const { owner, projectId } = await shared("nc_strip");
  const a = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "A", body: "x" })).body;
  const b = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "B", body: "- [ ] Pack" })).body;
  const ofA = (await addComment(owner.c, a.id, "about A")).body;
  const ofB = (await addComment(owner.c, b.id, "about B")).body;

  // Pasted from A: the id isn't B's, so it goes; B's own id stays on its first line only.
  const bNow = await getNote(owner.c, b.id);
  const [pack] = await noteTasks(owner.c, b.id);
  assert.ok(pack);
  const saved = await saveBody(owner.c, bNow, `Copied ^c${ofA.id}\nMine ^c${ofB.id}\nAgain ^c${ofB.id}\n- [ ] Pack ^t${pack.id} ^c${ofB.id}`);
  assert.equal(saved.body, `Copied\nMine ^c${ofB.id}\nAgain\n- [ ] Pack ^t${pack.id}`);
  const tasks = await noteTasks(owner.c, b.id);
  assert.deepEqual(tasks.map((t) => [t.id, t.title]), [[pack.id, "Pack"]]);

  // A new note can't hold anyone's comments yet.
  const c = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "C", body: `Hi ^c${ofA.id}` })).body;
  assert.equal(c.body, "Hi");
});

test("removing a commented line leaves the comment loose; reverting brings its anchor back", async () => {
  const { owner, member, projectId } = await shared("nc_loose");
  const note = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Log", body: "Intro" })).body;
  const comment = (await addComment(owner.c, note.id, "big log")).body;
  const anchored = await saveBody(owner.c, note, `Intro\nStep one ^c${comment.id}`);
  // Someone else's edit, so it's a separate entry in the note's history.
  const cut = await saveBody(member.c, anchored, "Intro");
  assert.equal(cut.body, "Intro");
  assert.deepEqual((await comments(owner.c, note.id)).map((c) => c.id), [comment.id], "still there, now loose");

  const reverted = await owner.c<Note>("POST", `/api/notes/${note.id}/revert`, { revision: anchored.revision });
  assert.equal(reverted.status, 200);
  assert.equal(reverted.body.body, `Intro\nStep one ^c${comment.id}`);
});

test("deleted comments keep their place for 24 hours; deleting the note takes its comments along", async () => {
  const { owner, member, projectId } = await shared("nc_trash");
  const note = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Plan", body: "Step" })).body;
  const comment = (await addComment(owner.c, note.id, "aside")).body;
  const anchored = await saveBody(owner.c, note, `Step ^c${comment.id}`);
  const path = `/api/notes/${note.id}/comments/${comment.id}`;

  assert.equal((await member.c("DELETE", path)).status, 200);
  assert.deepEqual(await comments(owner.c, note.id), []);
  assert.equal((await member.c("PATCH", path, { body: "x" })).status, 404);
  const resaved = await saveBody(owner.c, anchored, `Step, edited ^c${comment.id}`);
  assert.equal(resaved.body, `Step, edited ^c${comment.id}`, "a trashed comment's id stays on its line");
  const restored = await member.c<NoteComment>("POST", `${path}/restore`);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.body, "aside");
  assert.equal((await member.c("POST", `${path}/restore`)).status, 409);

  assert.equal((await owner.c("DELETE", `/api/notes/${note.id}`)).status, 204);
  assert.equal((await owner.c("GET", `/api/notes/${note.id}/comments`)).status, 404);
  assert.equal((await owner.c("PATCH", path, { body: "x" })).status, 404);
  assert.equal((await owner.c("POST", `/api/notes/${note.id}/restore`)).status, 200);
  assert.deepEqual((await comments(owner.c, note.id)).map((c) => c.id), [comment.id]);

  const other = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Other", body: "" })).body;
  assert.equal((await owner.c("PATCH", `/api/notes/${other.id}/comments/${comment.id}`, { body: "x" })).status, 404, "addressed under its own note only");
});

test("who can read and write comments: the note's readers and editors; tokens by scope", async () => {
  const { owner, projectId } = await shared("nc_access");
  const outsider = await signup("nc_access_outsider");
  const note = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Shared", body: "" })).body;
  const secret = (await owner.c<Note>("POST", "/api/notes", { title: "Mine", body: "" })).body;
  const comment = (await addComment(owner.c, secret.id, "private aside")).body;

  assert.equal((await outsider.c("GET", `/api/notes/${note.id}/comments`)).status, 404);
  assert.equal((await outsider.c("POST", `/api/notes/${note.id}/comments`, { body: "hi" })).status, 404);
  assert.equal((await outsider.c("DELETE", `/api/notes/${secret.id}/comments/${comment.id}`)).status, 404);

  const token = async (scopes: string[], allowedProjectIds?: number[]) =>
    asToken(srv.base, (await owner.c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", { name: "T", scopes, ...(allowedProjectIds ? { allowedProjectIds } : {}) })).body.secret);
  const reader = await token(["read"]);
  assert.equal((await reader("GET", `/api/notes/${secret.id}/comments`)).status, 200);
  assert.equal((await reader("POST", `/api/notes/${secret.id}/comments`, { body: "hi" })).status, 403);
  const limited = await token(["read", "notes:write"], [projectId]);
  assert.equal((await limited("GET", `/api/notes/${secret.id}/comments`)).status, 404, "a token limited to projects never sees private notes");
  assert.equal((await limited("POST", `/api/notes/${note.id}/comments`, { body: "hi" })).status, 201);
});

test("comment limits: not empty, 256 KB each, 1 MB per note; a retried add with its clientOpId adds once", async () => {
  const { owner, projectId } = await shared("nc_limits");
  const note = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Data", body: "" })).body;
  assert.equal((await addComment(owner.c, note.id, "  \n")).status, 400);
  assert.equal((await owner.c("POST", `/api/notes/${note.id}/comments`, { body: 3 })).status, 400);
  assert.equal((await addComment(owner.c, note.id, "x".repeat(NOTE_COMMENT_MAX_BYTES + 1))).status, 413);
  for (let i = 0; i < 4; i++) assert.equal((await addComment(owner.c, note.id, "x".repeat(NOTE_COMMENT_MAX_BYTES))).status, 201);
  assert.equal((await addComment(owner.c, note.id, "one more")).status, 413);

  const other = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Retry", body: "" })).body;
  const first = await addComment(owner.c, other.id, "once", "op-1");
  const again = await addComment(owner.c, other.id, "once", "op-1");
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  assert.equal(again.body.id, first.body.id);
  assert.equal((await comments(owner.c, other.id)).length, 1);
});

test("the account export includes the comments of the notes you can see", async () => {
  const { owner, member, projectId } = await shared("nc_export");
  const note = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Kept", body: "" })).body;
  const comment = (await addComment(owner.c, note.id, "exported")).body;
  const exported = (await member.c<AccountExport>("GET", "/api/me/export")).body;
  assert.deepEqual(exported.noteComments, [comment]);
});
