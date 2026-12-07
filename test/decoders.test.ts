// Characterization of input validation at the API boundary (REST bodies and MCP JSON-RPC), pinned
// before the casts there were replaced with type guards: same statuses, same messages.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { asToken, mcpTool, newAccount, startServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => {
  srv = await startServer();
});
after(() => srv.stop());

type Err = { error: string };

test("REST rejects malformed values with the same status and message", async () => {
  const a = await newAccount(srv.base, "dec_rest");
  const create = (body: unknown) => a.c<Err>("POST", `/api/projects/${a.projectId}/tasks`, body);
  for (const priority of [1.5, 4, "x", -1]) {
    const res = await create({ title: "t", priority });
    assert.deepEqual([res.status, res.body.error], [400, "priority must be 0, 1, 2, or 3"]);
  }
  assert.equal((await create({ title: "t", priority: "2" })).status, 201);
  assert.equal((await create({ title: "t", priority: null })).status, 201);
  const subtask = await create({ title: "t", subtasks: [["a"]] });
  assert.deepEqual([subtask.status, subtask.body.error], [400, "Each subtask must be a string or { title, done? }"]);
  const reminder = await create({ title: "t", dueDate: "2030-01-01", reminders: [[]] });
  assert.deepEqual([reminder.status, reminder.body.error], [400, "Each reminder must be an object"]);
  const notJson = await a.c<Err>("POST", `/api/projects/${a.projectId}/tasks`, ["title"]);
  assert.deepEqual([notJson.status, notJson.body.error], [400, "Invalid JSON"]);

  const me = (body: unknown) => a.c<Err>("PATCH", "/api/me", body);
  assert.deepEqual((await me({ defaultCompleted: "nope" })).status, 400);
  assert.deepEqual((await me({ startView: 3 })).status, 400);
  assert.equal((await me({ defaultCompleted: "hide", startView: "today" })).status, 200);
  assert.equal((await a.c("PATCH", `/api/projects/${a.projectId}`, { cover: "nope" })).status, 400);
  assert.equal((await a.c("PATCH", `/api/projects/${a.projectId}`, { invitePolicy: "nobody" })).status, 400);
  assert.equal((await a.c("PATCH", `/api/projects/${a.projectId}/prefs`, { completed: 1 })).status, 400);

  const push = await a.c<Err>("POST", "/api/push/subscribe", { endpoint: "https://push.example/x", keys: ["p256dh"] });
  assert.equal(push.status, 400);
  assert.match(push.body.error, /p256dh/);

  const note = await a.c<{ id: number; revision: number }>("POST", "/api/notes", { projectId: a.projectId, title: "N", body: "hello" });
  const edits = (value: unknown) => a.c<Err>("PATCH", `/api/notes/${note.body.id}`, { edits: value, baseRevision: note.body.revision });
  assert.deepEqual(((await edits([["hello", "bye"]])).body.error), "edits[0] needs oldText and newText strings");
  assert.deepEqual(((await edits([null])).body.error), "edits[0] must be an object");
});

test("MCP rejects malformed JSON-RPC params and tool arguments the same way", async () => {
  const a = await newAccount(srv.base, "dec_mcp");
  const tok = await a.c<{ secret: string }>("POST", "/api/tokens", { name: "Agent", scopes: ["read", "notes:write"] });
  const rpc = async (body: unknown) => {
    const res = await asToken(srv.base, tok.body.secret)("POST", "/mcp", body);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  const invalid = await rpc(["not", "a", "request"]);
  assert.equal(invalid.status, 200);
  for (const method of ["tools/call", "resources/read", "prompts/get", "skills/get"]) {
    const res = await rpc({ jsonrpc: "2.0", id: 1, method, params: [] });
    assert.deepEqual(res.body.error, { code: -32602, message: "Invalid params: expected object" }, method);
  }
  const badArgs = await rpc({ jsonrpc: "2.0", id: 1, method: "prompts/get", params: { name: "capture-from-notes", arguments: [] } });
  assert.deepEqual(badArgs.body.error, { code: -32602, message: "Invalid params: arguments must be an object" });
  const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: [] });
  assert.ok(init.body.result.protocolVersion);

  const tool = mcpTool(srv.base, tok.body.secret);
  const priv = await tool("list_notes", { private: "yes" });
  assert.deepEqual([priv.isError, priv.text.includes("private must be a boolean")], [true, true]);
  assert.equal((await tool("list_notes", { private: false })).isError, false);
  const arr = await tool("list_links", { private: true });
  assert.equal(arr.isError, false, arr.text);
});
