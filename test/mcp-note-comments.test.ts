import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TOKEN_SCOPE_PRESETS, type ApiToken, type Note, type NoteComment, type Project, type TokenScope } from "../shared/types.ts";
import type { McpNote, McpNoteComment } from "../server/mcp.ts";
import { asToken, type Client, mcpTool, newAccount, startServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => { srv = await startServer(); });
after(() => srv.stop());

const signup = (username: string) => newAccount(srv.base, username);

async function tokenSecret(c: Client, scopes: readonly TokenScope[], allowedProjectIds?: number[]) {
  const res = await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", {
    name: "Claude", scopes: [...scopes], ...(allowedProjectIds ? { allowedProjectIds } : {}),
  });
  assert.equal(res.status, 201);
  return res.body.secret;
}

async function agent(c: Client, scopes: readonly TokenScope[], allowedProjectIds?: number[]) {
  return mcpTool(srv.base, await tokenSecret(c, scopes, allowedProjectIds));
}

/** The HTTP status of an MCP tool call (403 when the token lacks the tool's scope). */
async function callStatus(secret: string, name: string, args: Record<string, unknown>): Promise<number> {
  const res = await asToken(srv.base, secret)("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  return res.status;
}

type Added = { comment: McpNoteComment; revision: number; deduplicated: boolean };

/** A tool call's structured result, failing the test if the call failed. */
function ok<T>(r: { isError: boolean; text: string; data?: T | undefined }): T {
  assert.ok(r.data, "the tool returns structured content");
  return r.data;
}

test("an agent keeps a payload beside a section of a note, and people see it anchored there", async () => {
  const alice = await signup("mnc_payload");
  const project = (await alice.c<Project>("POST", "/api/projects", { name: "Infra" })).body;
  const note = (await alice.c<Note>("POST", "/api/notes", { projectId: project.id, title: "Deploy", body: "## Deploy\nRun it\n\n## Rollback\nUndo it\n" })).body;
  const call = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);

  const payload = "```json\n{ \"replicas\": 3 }\n```";
  const added = await call<Added>("add_note_comment", { noteId: note.id, markdown: payload, anchor: { heading: "Deploy" }, idempotencyKey: "deploy-payload" });
  const { comment, revision } = ok(added);
  assert.deepEqual(comment.anchor, { line: 1, text: "## Deploy", heading: true });
  assert.equal(comment.markdown, payload);
  assert.equal(comment.updatedVia, "Claude");

  const inApp = (await alice.c<Note>("GET", `/api/notes/${note.id}`)).body;
  assert.equal(inApp.body, `## Deploy ^c${comment.id}\nRun it\n\n## Rollback\nUndo it\n`);
  assert.equal(inApp.revision, revision);
  assert.equal(inApp.updatedVia, "Claude");
  assert.deepEqual((await alice.c<NoteComment[]>("GET", `/api/notes/${note.id}/comments`)).body.map((c) => c.body), [payload]);

  const retried = await call<Added>("add_note_comment", { noteId: note.id, markdown: payload, anchor: { heading: "Deploy" }, idempotencyKey: "deploy-payload" });
  assert.equal(ok(retried).deduplicated, true);
  assert.equal(ok(retried).comment.id, comment.id);

  const read = await call<{ note: McpNote }>("get_note", { noteId: note.id });
  assert.deepEqual(ok(read).note.comments, [{ id: comment.id, anchor: comment.anchor, excerpt: "```json { \"replicas\": 3 } ```", size: Buffer.byteLength(payload) }]);
  const listed = await call<{ comments: McpNoteComment[] }>("list_note_comments", { noteId: note.id });
  assert.deepEqual(ok(listed).comments, [comment]);

  // Appending under a commented heading still finds it.
  const appended = await call<{ note: McpNote }>("append_to_note", { noteId: note.id, markdown: "Check health", afterHeading: "Deploy" });
  assert.match(ok(appended).note.markdown, /Run it\n\nCheck health\n\n## Rollback/);
});

test("anchors must match one line that can take a comment and has none", async () => {
  const alice = await signup("mnc_anchor_rules");
  const note = (await alice.c<Note>("POST", "/api/notes", { title: "Mine", body: "Step one\nStep two\n- [ ] Task\n```\ncode line\n```" })).body;
  const call = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);

  const ambiguous = await call("add_note_comment", { noteId: note.id, markdown: "x", anchor: { lineText: "Step" } });
  assert.equal(ambiguous.isError, true);
  assert.match(ambiguous.text, /2 lines/);
  const missing = await call("add_note_comment", { noteId: note.id, markdown: "x", anchor: { heading: "Nope" } });
  assert.match(missing.text, /not found/);
  for (const lineText of ["Task", "code line"]) {
    const refused = await call("add_note_comment", { noteId: note.id, markdown: "x", anchor: { lineText } });
    assert.match(refused.text, /can't go on checkbox lines/);
  }
  const both = await call("add_note_comment", { noteId: note.id, markdown: "x", anchor: { heading: "a", lineText: "b" } });
  assert.match(both.text, /exactly one of heading or lineText/);

  const first = await call<Added>("add_note_comment", { noteId: note.id, markdown: "x", anchor: { lineText: "Step two" } });
  const taken = await call("add_note_comment", { noteId: note.id, markdown: "y", anchor: { lineText: "Step two" } });
  assert.match(taken.text, new RegExp(`already has comment ${ok(first).comment.id}`));
  // Nothing half-done: a refused add leaves no comment behind.
  const listed = await call<{ comments: McpNoteComment[] }>("list_note_comments", { noteId: note.id });
  assert.deepEqual(ok(listed).comments.map((c) => c.id), [ok(first).comment.id]);
});

test("an agent edits, moves, detaches, deletes and restores a comment", async () => {
  const alice = await signup("mnc_lifecycle");
  const note = (await alice.c<Note>("POST", "/api/notes", { title: "Log", body: "## Monday\nNotes\n## Tuesday\nMore" })).body;
  const call = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);
  const { comment } = ok(await call<Added>("add_note_comment", { noteId: note.id, markdown: "raw log", anchor: { heading: "Monday" } }));

  const moved = await call<{ comment: McpNoteComment; revision: number }>("update_note_comment", { commentId: comment.id, markdown: "raw log v2", anchor: { heading: "Tuesday" } });
  assert.equal(ok(moved).comment.markdown, "raw log v2");
  assert.deepEqual(ok(moved).comment.anchor, { line: 3, text: "## Tuesday", heading: true });
  assert.equal((await alice.c<Note>("GET", `/api/notes/${note.id}`)).body.body, `## Monday\nNotes\n## Tuesday ^c${comment.id}\nMore`);

  const loose = await call<{ comment: McpNoteComment }>("update_note_comment", { commentId: comment.id, anchor: null });
  assert.equal(ok(loose).comment.anchor, null);
  assert.equal((await alice.c<Note>("GET", `/api/notes/${note.id}`)).body.body, "## Monday\nNotes\n## Tuesday\nMore");
  assert.match((await call("update_note_comment", { commentId: comment.id })).text, /Send markdown or anchor/);

  const deleted = await call<{ undo: { tool: string; arguments: { commentId: number } } }>("delete_note_comment", { commentId: comment.id });
  assert.deepEqual(ok(deleted).undo, { tool: "restore_note_comment", arguments: { commentId: comment.id } });
  assert.deepEqual(ok(await call<{ comments: McpNoteComment[] }>("list_note_comments", { noteId: note.id })).comments, []);
  const restored = await call<{ comment: McpNoteComment }>("restore_note_comment", { commentId: comment.id });
  assert.equal(ok(restored).comment.markdown, "raw log v2");
});

test("comment tools follow the token's scopes and projects", async () => {
  const alice = await signup("mnc_scopes");
  const project = (await alice.c<Project>("POST", "/api/projects", { name: "Work" })).body;
  const shared = (await alice.c<Note>("POST", "/api/notes", { projectId: project.id, title: "Shared", body: "Line" })).body;
  const secret = (await alice.c<Note>("POST", "/api/notes", { title: "Private", body: "Line" })).body;
  const comment = (await alice.c<NoteComment>("POST", `/api/notes/${secret.id}/comments`, { body: "private" })).body;

  const readerSecret = await tokenSecret(alice.c, ["read"]);
  assert.equal((await mcpTool(srv.base, readerSecret)("list_note_comments", { noteId: secret.id })).isError, false);
  assert.equal(await callStatus(readerSecret, "add_note_comment", { noteId: secret.id, markdown: "x" }), 403);
  assert.equal(await callStatus(readerSecret, "delete_note_comment", { commentId: comment.id }), 403);

  const limited = await agent(alice.c, TOKEN_SCOPE_PRESETS.full, [project.id]);
  assert.match((await limited("list_note_comments", { noteId: secret.id })).text, /not found/i);
  assert.match((await limited("update_note_comment", { commentId: comment.id, markdown: "x" })).text, /not found/i);
  assert.equal((await limited("add_note_comment", { noteId: shared.id, markdown: "x", anchor: { lineText: "Line" } })).isError, false);
});
