import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { ApiToken, Note, NoteRevisionInfo, Project, Snapshot, Task, TokenScope } from "../shared/types.ts";
import { parseTaskLines, renderTaskLine, rewriteLines } from "../server/notes.ts";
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
  return { c, id: body.user.id, username, projectId: body.projects[0]!.id };
}

async function shared(prefix: string) {
  const owner = await signup(`${prefix}_owner`);
  const member = await signup(`${prefix}_member`);
  const project = (await owner.c<Project>("POST", "/api/projects", { name: "Trip" })).body;
  assert.equal((await owner.c("POST", `/api/projects/${project.id}/members`, { userId: member.id })).status, 200);
  return { owner, member, projectId: project.id };
}

async function tasksOf(c: Client, noteId: number): Promise<Task[]> {
  const snap = (await c<Snapshot>("GET", "/api/state")).body;
  return snap.tasks.filter((t) => t.noteId === noteId).sort((a, b) => b.position - a.position);
}

async function body(c: Client, noteId: number): Promise<string> {
  return (await c<Note>("GET", `/api/notes/${noteId}`)).body.body;
}

/** The note body with task ids replaced by their titles' order, for readable assertions. */
function withoutIds(text: string): string {
  return text.replace(/ \^t\d+/g, "");
}

// ---------- pure ----------

test("parseTaskLines: checkboxes with id, date and assignee; code blocks and empty boxes aren't tasks", () => {
  const lines = parseTaskLines(
    [
      "# Trip",
      "- [ ] Book hotel 📅 2026-12-05 ^t12",
      "  * [x] Buy JR Pass @ana",
      "+ [X] Pack ^t3 📅 2026-12-01",
      "- [ ] Bad date 📅 2026-02-30",
      "- [ ] ",
      "```",
      "- [ ] not a task",
      "```",
      "- plain item",
    ].join("\n"),
  );
  assert.deepEqual(
    lines.map(({ index, indent, bullet, done, title, dueDate, assignee, id }) => ({ index, indent, bullet, done, title, dueDate, assignee, id })),
    [
      { index: 1, indent: "", bullet: "-", done: false, title: "Book hotel", dueDate: "2026-12-05", assignee: null, id: 12 },
      { index: 2, indent: "  ", bullet: "*", done: true, title: "Buy JR Pass", dueDate: null, assignee: "ana", id: null },
      { index: 3, indent: "", bullet: "+", done: true, title: "Pack", dueDate: "2026-12-01", assignee: null, id: 3 },
      { index: 4, indent: "", bullet: "-", done: false, title: "Bad date 📅 2026-02-30", dueDate: null, assignee: null, id: null },
    ],
  );
  assert.equal(renderTaskLine({ indent: "  ", bullet: "*", done: true, title: "Pack", dueDate: "2026-12-01", id: 3 }), "  * [x] Pack 📅 2026-12-01 ^t3");
  assert.equal(rewriteLines("a\nb\nc", new Map([[1, null], [2, "C"]]), new Map([[-1, ["start"]], [0, ["after a"]]])), "start\na\nafter a\nC");
  assert.equal(rewriteLines("Intro", new Map(), new Map(), ["- [ ] x ^t1"]), "Intro\n\n- [ ] x ^t1\n");
});

// ---------- note → tasks ----------

test("saving a note turns its checkbox lines into tasks, in order, and writes their ids back", async () => {
  const { owner, member, projectId } = await shared("nt_create");
  const events = await subscribe(BASE, member.c.cookie);
  try {
    const created = await owner.c<Note>("POST", "/api/notes", {
      projectId,
      title: "Itinerary",
      body: `## Day 1\n- [ ] Book hotel 📅 2026-12-05\n- [ ] Buy JR Pass @${member.username}\n- [x] Pack\n- [ ] Ask @nobody_here\n\nSome text.\n`,
    });
    assert.equal(created.status, 201);
    const tasks = await tasksOf(owner.c, created.body.id);
    assert.deepEqual(tasks.map((t) => [t.title, t.done, t.dueDate, t.assignedTo, t.projectId]), [
      ["Book hotel", false, "2026-12-05", null, projectId],
      ["Buy JR Pass", false, null, member.id, projectId],
      ["Pack", true, null, null, projectId],
      ["Ask @nobody_here", false, null, null, projectId],
    ]);
    const [hotel, pass, pack, ask] = tasks;
    // The assignee is consumed; unknown people stay in the title.
    assert.equal(
      created.body.body,
      `## Day 1\n- [ ] Book hotel 📅 2026-12-05 ^t${hotel!.id}\n- [ ] Buy JR Pass ^t${pass!.id}\n- [x] Pack ^t${pack!.id}\n- [ ] Ask @nobody_here ^t${ask!.id}\n\nSome text.\n`,
    );
    assert.equal(created.body.revision, 1);
    // Members see the tasks live, tagged with their note.
    const batch = await events.next("tasks-batch", (d) => d.tasks.some((t) => t.id === hotel!.id));
    assert.ok(batch.tasks.every((t) => t.noteId === created.body.id));
  } finally {
    events.close();
  }
});

test("editing lines edits tasks; removing a line trashes its task; a retyped line keeps its task", async () => {
  const alice = await signup("nt_edit");
  const note = (await alice.c<Note>("POST", "/api/notes", { projectId: alice.projectId, title: "List", body: "- [ ] Milk\n- [ ] Eggs\n- [ ] Bread\n" })).body;
  const [milk, eggs, bread] = await tasksOf(alice.c, note.id);

  // Check one, rename one, date one, all in a text edit.
  let res = await alice.c<Note>("PATCH", `/api/notes/${note.id}`, {
    edits: [
      { oldText: `- [ ] Milk ^t${milk!.id}`, newText: `- [x] Milk ^t${milk!.id}` },
      { oldText: "Eggs", newText: "Free-range eggs 📅 2026-12-24" },
    ],
  });
  assert.equal(res.status, 200);
  let tasks = await tasksOf(alice.c, note.id);
  assert.deepEqual(tasks.map((t) => [t.id, t.title, t.done, t.dueDate]), [
    [milk!.id, "Milk", true, null],
    [eggs!.id, "Free-range eggs", false, "2026-12-24"],
    [bread!.id, "Bread", false, null],
  ]);

  // An agent rewrites the list without ids: matching titles keep their tasks, the dropped one is trashed.
  res = await alice.c<Note>("PATCH", `/api/notes/${note.id}`, { body: "- [x] Milk\n- [ ] Butter\n", baseRevision: res.body.revision });
  tasks = await tasksOf(alice.c, note.id);
  assert.deepEqual(tasks.map((t) => t.title).sort(), ["Butter", "Milk"]);
  const butter = tasks.find((t) => t.title === "Butter")!;
  assert.equal(tasks.find((t) => t.title === "Milk")!.id, milk!.id);
  assert.equal(res.body.body, `- [x] Milk ^t${milk!.id}\n- [ ] Butter ^t${butter.id}\n`);
  const snap = (await alice.c<Snapshot>("GET", "/api/state")).body;
  assert.equal(snap.tasks.some((t) => t.id === eggs!.id || t.id === bread!.id), false, "removed lines' tasks are in the trash");
  // ...and can come back (Undo): its line is added back to the note.
  assert.equal((await alice.c("POST", `/api/tasks/${eggs!.id}/restore`)).status, 200);
  assert.equal(withoutIds(await body(alice.c, note.id)), "- [x] Milk\n- [ ] Butter\n- [ ] Free-range eggs 📅 2026-12-24\n");
});

// ---------- tasks → note ----------

test("changing a task anywhere rewrites its line, credited to who did it", async () => {
  const { owner, member, projectId } = await shared("nt_sync");
  const note = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Plan", body: "Intro\n\n- [ ] Call the bank\n  - [ ] Nested one\n" })).body;
  const [bank, nested] = await tasksOf(owner.c, note.id);
  const events = await subscribe(BASE, owner.c.cookie);
  try {
    // The member completes it from Today.
    assert.equal((await member.c("PATCH", `/api/tasks/${bank!.id}`, { done: true, title: "Call the bank (done)" })).status, 200);
    const ev = await events.next("note", (d) => d.note.id === note.id);
    assert.equal(ev.note.updatedBy, member.id);
    assert.equal(ev.note.revision, 2);
    await member.c("PATCH", `/api/tasks/${nested!.id}`, { dueDate: "2026-12-31" });
    assert.equal(
      await body(owner.c, note.id),
      `Intro\n\n- [x] Call the bank (done) ^t${bank!.id}\n  - [ ] Nested one 📅 2026-12-31 ^t${nested!.id}\n`,
    );
    const history = (await owner.c<NoteRevisionInfo[]>("GET", `/api/notes/${note.id}/revisions`)).body;
    assert.equal(history[0]!.authorId, member.id);

    // Deleting the task removes the line; Undo puts it back in place.
    assert.equal((await member.c("DELETE", `/api/tasks/${nested!.id}`)).status, 204);
    assert.equal(withoutIds(await body(owner.c, note.id)), "Intro\n\n- [x] Call the bank (done)\n");
    await member.c("POST", `/api/tasks/${nested!.id}/restore`);
    assert.equal(withoutIds(await body(owner.c, note.id)), "Intro\n\n- [x] Call the bank (done)\n- [ ] Nested one 📅 2026-12-31\n");

    // Moving the task to another project takes it out of the note.
    const other = (await owner.c<Project>("POST", "/api/projects", { name: "Elsewhere" })).body;
    assert.equal((await owner.c("PATCH", `/api/tasks/${bank!.id}`, { projectId: other.id })).status, 200);
    assert.equal(withoutIds(await body(owner.c, note.id)), "Intro\n\n- [ ] Nested one 📅 2026-12-31\n");
    const movedTask = (await owner.c<Snapshot>("GET", "/api/state")).body.tasks.find((t) => t.id === bank!.id)!;
    assert.equal(movedTask.noteId, null);

    // A stale editor can't overwrite that: its baseRevision is old.
    const stale = await owner.c("PATCH", `/api/notes/${note.id}`, { body: "overwrite", baseRevision: 1 });
    assert.equal(stale.status, 409);
  } finally {
    events.close();
  }
});

test("completing a recurring task in a note puts the next one right under it", async () => {
  const alice = await signup("nt_recur");
  const note = (await alice.c<Note>("POST", "/api/notes", { projectId: alice.projectId, title: "Home", body: "- [ ] Water plants 📅 2026-12-01\n- [ ] Other\n" })).body;
  const [water] = await tasksOf(alice.c, note.id);
  await alice.c("PATCH", `/api/tasks/${water!.id}`, { recurrence: { freq: "weekly", interval: 1, mode: "schedule" } });
  // Checked in the note itself.
  const res = await alice.c<Note>("PATCH", `/api/notes/${note.id}`, { edits: [{ oldText: "- [ ] Water", newText: "- [x] Water" }] });
  assert.equal(res.status, 200);
  const tasks = await tasksOf(alice.c, note.id);
  const next = tasks.find((t) => t.title === "Water plants" && !t.done)!;
  assert.equal(next.dueDate, "2026-12-08");
  assert.equal(
    await body(alice.c, note.id),
    `- [x] Water plants 📅 2026-12-01 ^t${water!.id}\n- [ ] Water plants 📅 2026-12-08 ^t${next.id}\n- [ ] Other ^t${tasks.find((t) => t.title === "Other")!.id}\n`,
  );
});

test("a line that stops being a task for a moment gets the same task back, repeat and all", async () => {
  const alice = await signup("nt_fence");
  const note = (await alice.c<Note>("POST", "/api/notes", { projectId: alice.projectId, title: "Home", body: "Intro\n- [ ] Water plants\n" })).body;
  const [water] = await tasksOf(alice.c, note.id);
  await alice.c("PATCH", `/api/tasks/${water!.id}`, { recurrence: { freq: "weekly", interval: 1, mode: "schedule" } });
  let rev = (await alice.c<Note>("GET", `/api/notes/${note.id}`)).body.revision;
  // A code fence opened above it (saved mid-typing) hides the line, and the editor drops its id.
  rev = (await alice.c<Note>("PATCH", `/api/notes/${note.id}`, { body: "```\nIntro\n- [ ] Water plants\n", baseRevision: rev })).body.revision;
  assert.equal((await tasksOf(alice.c, note.id)).length, 0);
  // Closed again: the same task, not a new one without its repeat.
  const res = await alice.c<Note>("PATCH", `/api/notes/${note.id}`, { body: "```\nIntro\n```\n- [ ] Water plants\n", baseRevision: rev });
  assert.equal(res.body.body, `\`\`\`\nIntro\n\`\`\`\n- [ ] Water plants ^t${water!.id}\n`);
  const back = await tasksOf(alice.c, note.id);
  assert.deepEqual(back.map((t) => [t.id, t.recurrence?.freq]), [[water!.id, "weekly"]]);
});

test("with two trashed tasks of the same title, the one just hidden comes back", async () => {
  const alice = await signup("nt_fence_latest");
  const note = (await alice.c<Note>("POST", "/api/notes", { projectId: alice.projectId, title: "Bills", body: "- [x] Rent\n- [ ] Rent\n" })).body;
  const [, open] = await tasksOf(alice.c, note.id);
  await alice.c("PATCH", `/api/tasks/${open!.id}`, { recurrence: { freq: "monthly", interval: 1, mode: "schedule" } });
  const current = await alice.c<Note>("GET", `/api/notes/${note.id}`);
  // The done one is tidied away, then the open one is hidden by a fence and shown again without its id.
  let rev = (await alice.c<Note>("PATCH", `/api/notes/${note.id}`, { body: `- [ ] Rent ^t${open!.id}\n`, baseRevision: current.body.revision })).body.revision;
  rev = (await alice.c<Note>("PATCH", `/api/notes/${note.id}`, { body: "```\n- [ ] Rent\n", baseRevision: rev })).body.revision;
  await alice.c<Note>("PATCH", `/api/notes/${note.id}`, { body: "```\n```\n- [ ] Rent\n", baseRevision: rev });
  const back = await tasksOf(alice.c, note.id);
  assert.deepEqual(back.map((t) => [t.id, t.recurrence?.freq]), [[open!.id, "monthly"]]);
});

test("undoing a repeat's completion takes the next one's line out of the note", async () => {
  const alice = await signup("nt_undo_recur");
  const note = (await alice.c<Note>("POST", "/api/notes", { projectId: alice.projectId, title: "Home", body: "- [ ] Water plants 📅 2026-12-01\n" })).body;
  const [water] = await tasksOf(alice.c, note.id);
  const recurrence = { freq: "weekly", interval: 1, mode: "schedule" };
  await alice.c("PATCH", `/api/tasks/${water!.id}`, { recurrence });
  await alice.c<Note>("PATCH", `/api/notes/${note.id}`, { edits: [{ oldText: "- [ ] Water", newText: "- [x] Water" }] });
  const next = (await tasksOf(alice.c, note.id)).find((t) => !t.done)!;
  assert.equal((await alice.c("POST", `/api/tasks/${water!.id}/undo-recurrence`, { nextTaskId: next.id, recurrence })).status, 200);
  assert.equal(await body(alice.c, note.id), `- [ ] Water plants 📅 2026-12-01 ^t${water!.id}\n`);
  // The next task created doesn't get the removed one's id (and so its stale line).
  const other = (await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Unrelated" })).body;
  assert.notEqual(other.id, next.id);
});

// ---------- the note as a whole ----------

test("private notes put their tasks in the owner's first project; moving a note moves its tasks", async () => {
  const { owner, member, projectId } = await shared("nt_move");
  const note = (await owner.c<Note>("POST", "/api/notes", { title: "Ideas", body: "- [ ] Sketch logo\n" })).body;
  let [logo] = await tasksOf(owner.c, note.id);
  assert.equal(logo!.projectId, owner.projectId, "a private note's tasks go to the owner's first project");

  const events = await subscribe(BASE, member.c.cookie);
  try {
    assert.equal((await owner.c("PATCH", `/api/notes/${note.id}`, { projectId })).status, 200);
    [logo] = await tasksOf(owner.c, note.id);
    assert.equal(logo!.projectId, projectId);
    await events.next("tasks-batch", (d) => d.tasks.some((t) => t.id === logo!.id));
    assert.equal(withoutIds(await body(owner.c, note.id)), "- [ ] Sketch logo\n", "the line stays");
  } finally {
    events.close();
  }
});

test("deleting a note trashes its tasks; restoring it brings them back", async () => {
  const alice = await signup("nt_trash");
  const note = (await alice.c<Note>("POST", "/api/notes", { projectId: alice.projectId, title: "Temp", body: "- [ ] One\n- [x] Two\n" })).body;
  const loose = (await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Loose" })).body;
  assert.equal((await alice.c("DELETE", `/api/notes/${note.id}`)).status, 204);
  let snap = (await alice.c<Snapshot>("GET", "/api/state")).body;
  assert.deepEqual(snap.tasks.map((t) => t.title), ["Loose"]);
  assert.equal((await alice.c("POST", `/api/notes/${note.id}/restore`)).status, 200);
  snap = (await alice.c<Snapshot>("GET", "/api/state")).body;
  assert.deepEqual(snap.tasks.map((t) => t.title).sort(), ["Loose", "One", "Two"]);
  assert.equal(withoutIds(await body(alice.c, note.id)), "- [ ] One\n- [x] Two\n");
  assert.ok(loose);
});

test("clearing completed tasks leaves the ones inside notes alone", async () => {
  const alice = await signup("nt_clear");
  const note = (await alice.c<Note>("POST", "/api/notes", { projectId: alice.projectId, title: "Minutes", body: "- [x] Decided budget\n" })).body;
  const loose = (await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Loose done" })).body;
  await alice.c("PATCH", `/api/tasks/${loose.id}`, { done: true });
  assert.equal((await alice.c("DELETE", `/api/projects/${alice.projectId}/tasks?done=1`)).status, 200);
  const snap = (await alice.c<Snapshot>("GET", "/api/state")).body;
  assert.deepEqual(snap.tasks.map((t) => t.title), ["Decided budget"]);
  assert.equal(withoutIds(await body(alice.c, note.id)), "- [x] Decided budget\n");
});

test("tokens: checkbox lines need tasks:write too; plain text doesn't", async () => {
  const alice = await signup("nt_scope");
  const res = await alice.c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", {
    name: `Agent ${randomBytes(2).toString("hex")}`,
    scopes: ["read", "notes:write"] satisfies TokenScope[],
  });
  const secret = res.body.secret;
  const call = (method: string, path: string, payload?: unknown) =>
    fetch(BASE + path, {
      method,
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
  const plain = await call("POST", "/api/notes", { projectId: alice.projectId, title: "Summary", body: "Just text" });
  assert.equal(plain.status, 201);
  const withTasks = await call("POST", "/api/notes", { projectId: alice.projectId, title: "Todo", body: "- [ ] Follow up" });
  assert.equal(withTasks.status, 403);
  assert.equal(withTasks.headers.get("www-authenticate"), 'Bearer error="insufficient_scope", scope="tasks:write"');
  assert.equal((await alice.c<Snapshot>("GET", "/api/state")).body.tasks.some((t) => t.title === "Follow up"), false, "nothing was half-written");
});
