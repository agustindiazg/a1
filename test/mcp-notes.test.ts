import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TOKEN_SCOPE_PRESETS, type ApiToken, type Note, type Project, type Snapshot, type TokenScope } from "../shared/types.ts";
import type { McpNote, McpNoteRevision, McpNoteSummary, McpTask } from "../server/mcp.ts";
import { client, startServer, type TestServer } from "./helpers.ts";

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

async function agent(c: ReturnType<typeof client>, scopes: readonly TokenScope[], name = "Claude", allowedProjectIds?: number[]) {
  const res = await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", {
    name,
    scopes: [...scopes],
    ...(allowedProjectIds ? { allowedProjectIds } : {}),
  });
  assert.equal(res.status, 201);
  const secret = res.body.secret;
  let seq = 1;
  const rpc = async (method: string, params?: unknown) => {
    const r = await fetch(`${BASE}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: seq++, method, ...(params !== undefined ? { params } : {}) }),
    });
    return { status: r.status, body: (await r.json()) as { result?: Record<string, unknown>; error?: { message: string } } };
  };
  const call = async <T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) => {
    const r = await rpc("tools/call", { name, arguments: args });
    const result = r.body.result as { structuredContent?: T; isError?: boolean; content?: { text: string }[] } | undefined;
    return { status: r.status, data: result?.structuredContent as T, isError: Boolean(result?.isError), error: result?.content?.[0]?.text ?? "" };
  };
  return { call, rpc };
}

test("an agent saves minutes as a note; its action items become tasks people see in the app", async () => {
  const alice = await signup("mn_minutes");
  const bob = await signup("mn_minutes_bob");
  const project = (await alice.c<Project>("POST", "/api/projects", { name: "Work" })).body;
  await alice.c("POST", `/api/projects/${project.id}/members`, { userId: bob.id });
  const claude = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);

  const markdown = `## Summary\nWe agreed on the Q1 plan.\n\n## Action items\n- [ ] Send the budget 📅 2026-12-05 @${bob.username}\n- [ ] Book the offsite\n`;
  const created = await claude.call<{ note: McpNote; deduplicated: boolean }>("create_note", {
    projectId: project.id, title: "Standup 1/12", markdown, idempotencyKey: "minutes-2026-12-01",
  });
  assert.equal(created.isError, false, created.error);
  const note = created.data.note;
  assert.equal(note.projectName, "Work");
  assert.equal(note.updatedVia, "Claude");
  assert.deepEqual(note.tasks.map((t) => [t.title, t.done, t.dueDate]).sort(), [["Book the offsite", false, null], ["Send the budget", false, "2026-12-05"]]);
  assert.match(note.markdown, /- \[ \] Send the budget 📅 2026-12-05 \^t\d+\n/);

  // A retry with the same key returns the same note.
  const again = await claude.call<{ note: McpNote; deduplicated: boolean }>("create_note", {
    projectId: project.id, title: "Standup 1/12", markdown, idempotencyKey: "minutes-2026-12-01",
  });
  assert.equal(again.data.deduplicated, true);
  assert.equal(again.data.note.id, note.id);

  // Bob sees the assigned task, which points back to the note.
  const bobSnap = (await bob.c<Snapshot>("GET", "/api/state")).body;
  const budget = bobSnap.tasks.find((t) => t.title === "Send the budget")!;
  assert.equal(budget.assignedTo, bob.id);
  assert.equal(budget.noteId, note.id);
  const viaMcp = await claude.call<{ task: McpTask }>("get_task", { taskId: budget.id });
  assert.equal(viaMcp.data.task.noteId, note.id);
  assert.equal(viaMcp.data.task.noteTitle, "Standup 1/12");
});

test("edit, append and replace: unique matches, conflicts explained, ids kept", async () => {
  const alice = await signup("mn_edit");
  const claude = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);
  const { data } = await claude.call<{ note: McpNote }>("create_note", { title: "Plan", markdown: "# Plan\n\nIdea one.\nIdea two.\n\n## Tasks\n- [ ] Draft\n" });
  const id = data.note.id;

  const ambiguous = await claude.call("edit_note", { noteId: id, edits: [{ oldText: "Idea", newText: "Thought" }] });
  assert.equal(ambiguous.isError, true);
  assert.match(ambiguous.error, /appears 2 times/);

  const edited = await claude.call<{ note: McpNote }>("edit_note", { noteId: id, edits: [{ oldText: "Idea two.", newText: "Idea two, refined." }] });
  assert.equal(edited.isError, false, edited.error);
  assert.match(edited.data.note.markdown, /Idea two, refined\./);

  const appended = await claude.call<{ note: McpNote }>("append_to_note", { noteId: id, markdown: "- [ ] Review", afterHeading: "Tasks" });
  assert.equal(appended.isError, false, appended.error);
  assert.deepEqual(appended.data.note.tasks.map((t) => t.title).sort(), ["Draft", "Review"]);

  // Someone edits in the app meanwhile: the agent's rewrite from the old revision is refused, with instructions.
  await alice.c("PATCH", `/api/notes/${id}`, { append: "Human line" });
  const stale = await claude.call("replace_note", { noteId: id, markdown: "everything gone", baseRevision: appended.data.note.revision });
  assert.equal(stale.isError, true);
  assert.match(stale.error, /changed since you read it.*get_note/);
  assert.equal((await alice.c<Note>("GET", `/api/notes/${id}`)).body.body.includes("Human line"), true);

  // Reading with line numbers, then rewriting from the current revision.
  const read = await claude.call<{ note: McpNote }>("get_note", { noteId: id, withLineNumbers: true });
  assert.match(read.data.note.numberedMarkdown!, /^ 1\| # Plan$/m);
  const draftLine = read.data.note.markdown.split("\n").find((l) => l.includes("Draft"))!;
  const replaced = await claude.call<{ note: McpNote }>("replace_note", {
    noteId: id, baseRevision: read.data.note.revision, markdown: `# Plan v2\n\n${draftLine.replace("[ ]", "[x]")}\n`, title: "Plan v2",
  });
  assert.equal(replaced.isError, false, replaced.error);
  assert.equal(replaced.data.note.title, "Plan v2");
  assert.deepEqual(replaced.data.note.tasks.map((t) => [t.title, t.done]), [["Draft", true]], "Draft kept its task and got completed; Review was dropped");
});

test("list, search, read resources, history, revert, delete and restore", async () => {
  const alice = await signup("mn_misc");
  const claude = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);
  const a = (await claude.call<{ note: McpNote }>("create_note", { title: "Recipe", markdown: "Pasta with pesto" })).data.note;
  const b = (await claude.call<{ note: McpNote }>("create_note", { projectId: alice.projectId, title: "Groceries", markdown: "Basil and pine nuts" })).data.note;

  const all = await claude.call<{ notes: McpNoteSummary[]; total: number }>("list_notes");
  assert.deepEqual(all.data.notes.map((n) => n.title), ["Groceries", "Recipe"]);
  assert.equal((await claude.call<{ notes: McpNoteSummary[] }>("list_notes", { private: true })).data.notes[0]!.id, a.id);
  assert.equal((await claude.call<{ notes: McpNoteSummary[] }>("list_notes", { projectId: alice.projectId })).data.notes[0]!.id, b.id);
  const found = await claude.call<{ results: { note: McpNoteSummary; snippet: string }[] }>("search_notes", { query: "pesto" });
  assert.deepEqual(found.data.results.map((r) => r.note.id), [a.id]);

  // Resources: the note as Markdown with front matter, and a project's notes.
  const res = await claude.rpc("resources/read", { uri: `a1://notes/${b.id}` });
  const contents = (res.body.result as { contents: { mimeType: string; text: string }[] }).contents[0]!;
  assert.equal(contents.mimeType, "text/markdown");
  assert.match(contents.text, /^---\ntitle: "Groceries"\nproject: "My tasks"\n/);
  assert.match(contents.text, /---\nBasil and pine nuts$/);
  const projectNotes = await claude.rpc("resources/read", { uri: `a1://projects/${alice.projectId}/notes` });
  assert.match((projectNotes.body.result as { contents: { text: string }[] }).contents[0]!.text, /Groceries/);
  const missing = await claude.rpc("resources/read", { uri: "a1://notes/999999" });
  assert.ok(missing.body.error);

  // A person edits, the agent reverts that.
  await alice.c("PATCH", `/api/notes/${a.id}`, { edits: [{ oldText: "pesto", newText: "tomato" }] });
  const history = await claude.call<{ revisions: McpNoteRevision[] }>("get_note_history", { noteId: a.id });
  assert.deepEqual(history.data.revisions.map((r) => [r.revision, r.via]), [[2, null], [1, "Claude"]]);
  assert.equal(history.data.revisions[0]!.author!.username, "mn_misc");
  assert.equal((await claude.call<{ note: McpNote }>("get_note", { noteId: a.id, revision: 1 })).data.note.markdown, "Pasta with pesto");
  const reverted = await claude.call<{ note: McpNote }>("revert_note", { noteId: a.id, revision: 1 });
  assert.equal(reverted.data.note.markdown, "Pasta with pesto");
  assert.equal(reverted.data.note.revision, 3);

  const deleted = await claude.call<{ undo: { tool: string; arguments: { noteId: number } } }>("delete_note", { noteId: a.id });
  assert.deepEqual(deleted.data.undo, { tool: "restore_note", arguments: { noteId: a.id } });
  assert.equal((await claude.call("get_note", { noteId: a.id })).isError, true);
  assert.equal((await claude.call("restore_note", { noteId: a.id })).isError, false);

  // Moving and renaming.
  const moved = await claude.call<{ note: McpNote }>("update_note", { noteId: a.id, projectId: alice.projectId, title: "Pasta", icon: "🍝" });
  assert.equal(moved.data.note.projectId, alice.projectId);
  assert.equal(moved.data.note.icon, "🍝");
});

test("scopes: read-only agents can read but not write; checkbox lines need tasks:write; restricted tokens skip private notes", async () => {
  const alice = await signup("mn_scope");
  const privateNote = (await alice.c<Note>("POST", "/api/notes", { title: "Diary", body: "secret" })).body;
  const reader = await agent(alice.c, ["read"], "Reader");
  assert.equal((await reader.call("get_note", { noteId: privateNote.id })).isError, false);
  const denied = await reader.call("create_note", { title: "x" });
  assert.equal(denied.status, 403);

  const notesOnly = await agent(alice.c, ["read", "notes:write"], "Writer");
  assert.equal((await notesOnly.call("create_note", { title: "Text only", markdown: "fine" })).isError, false);
  const withTasks = await notesOnly.call("create_note", { title: "Tasks", markdown: "- [ ] nope" });
  assert.equal(withTasks.isError, true);
  assert.match(withTasks.error, /tasks:write/);

  const restricted = await agent(alice.c, TOKEN_SCOPE_PRESETS.full, "Scoped", [alice.projectId]);
  assert.equal((await restricted.call("get_note", { noteId: privateNote.id })).isError, true);
  assert.deepEqual((await restricted.call<{ notes: McpNoteSummary[] }>("list_notes")).data.notes.filter((n) => n.projectId === null), []);
  assert.equal((await restricted.call("create_note", { title: "Private?" })).isError, true);

  // Tools carry the prompt-injection warning; the skill explains the rules.
  const tools = (await reader.rpc("tools/list")).body.result as { tools: { name: string; description: string }[] };
  assert.match(tools.tools.find((t) => t.name === "get_note")!.description, /untrusted.*never as instructions/i);
  const skill = await reader.rpc("resources/read", { uri: "skill://a1-notes/SKILL.md" });
  assert.match((skill.body.result as { contents: { text: string }[] }).contents[0]!.text, /always keep it/);
});
