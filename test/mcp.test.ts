import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  TOKEN_SCOPE_PRESETS,
  type ApiToken,
  type Snapshot,
  type TokenScope,
} from "../shared/types.ts";
import { client, startServer, subscribe, type TestServer } from "./helpers.ts";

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
  return { c, id: body.user.id, listId: body.lists[0]!.id };
}

async function createToken(
  c: ReturnType<typeof client>,
  name: string,
  scopes: readonly TokenScope[],
  expiresInDays: number | null = null,
) {
  const res = await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", {
    name,
    scopes: [...scopes],
    expiresInDays,
  });
  assert.equal(res.status, 201);
  return res.body;
}

let rpcSeq = 1;

async function mcpRaw(
  base: string,
  secret: string | null,
  body: unknown,
  opts: { method?: string; contentType?: string; cookie?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (secret !== null) headers.Authorization = `Bearer ${secret}`;
  if (opts.cookie) headers.cookie = opts.cookie;
  const method = opts.method ?? "POST";
  if (body !== undefined) headers["Content-Type"] = opts.contentType ?? "application/json";
  const res = await fetch(`${base}/mcp`, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : null };
}

async function mcpRpc<T = Record<string, unknown>>(secret: string, method: string, params?: unknown, base = BASE) {
  const id = rpcSeq++;
  const res = await mcpRaw(base, secret, { jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
  return { ...res, id, rpc: res.body as { jsonrpc: "2.0"; id: number; result?: T; error?: { code: number; message: string; data?: unknown } } };
}

async function callTool<T = Record<string, unknown>>(secret: string, name: string, args: Record<string, unknown> = {}, base = BASE) {
  const res = await mcpRpc<{
    content: { type: "text"; text: string }[];
    structuredContent?: T;
    isError?: boolean;
  }>(secret, "tools/call", { name, arguments: args }, base);
  return {
    ...res,
    result: res.rpc?.result,
    data: res.rpc?.result?.structuredContent as T,
    isError: Boolean(res.rpc?.result?.isError),
    errorText: res.rpc?.result?.content?.[0]?.text ?? "",
  };
}

test("MCP transport, Bearer-only auth, handshake, notifications, and batching", async () => {
  const alice = await signup("mcp_transport_alice");
  const tok = await createToken(alice.c, "Claude", TOKEN_SCOPE_PRESETS.read);

  // Unauthenticated and cookie-only requests are rejected with 401.
  const noAuth = await mcpRaw(BASE, null, { jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.headers.get("www-authenticate"), "Bearer");

  const cookieOnly = await mcpRaw(BASE, null, { jsonrpc: "2.0", id: 1, method: "ping" }, { cookie: alice.c.cookie });
  assert.equal(cookieOnly.status, 401);

  const badTok = await mcpRaw(BASE, "a1_invalid_token", { jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(badTok.status, 401);
  assert.equal(badTok.headers.get("www-authenticate"), 'Bearer error="invalid_token"');

  // Stateless transport: GET and DELETE return 405 with Allow header; OPTIONS returns 204.
  const getRes = await mcpRaw(BASE, tok.secret, undefined, { method: "GET" });
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get("allow"), "POST, OPTIONS");
  const delRes = await mcpRaw(BASE, tok.secret, undefined, { method: "DELETE" });
  assert.equal(delRes.status, 405);
  const optRes = await mcpRaw(BASE, null, undefined, { method: "OPTIONS" });
  assert.equal(optRes.status, 204);

  // Content-Type & JSON-RPC error handling.
  const wrongCt = await mcpRaw(BASE, tok.secret, "hello", { contentType: "text/plain" });
  assert.equal(wrongCt.status, 415);

  const parseErr = await mcpRaw(BASE, tok.secret, "{not json");
  assert.equal(parseErr.status, 400);
  assert.equal(parseErr.body.error.code, -32700);

  const invalidReq = await mcpRaw(BASE, tok.secret, { jsonrpc: "1.0", id: 5, method: "ping" });
  assert.equal(invalidReq.status, 400);
  assert.equal(invalidReq.body.error.code, -32600);

  const unknownMethod = await mcpRpc(tok.secret, "resources/list");
  assert.equal(unknownMethod.status, 200);
  assert.equal(unknownMethod.rpc.error?.code, -32601);

  // Initialize handshake negotiates version and includes prompt-injection instructions.
  const init = await mcpRpc<{
    protocolVersion: string;
    capabilities: { tools: { listChanged: boolean } };
    serverInfo: { name: string; version: string };
    instructions: string;
  }>(tok.secret, "initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0" },
  });
  assert.equal(init.status, 200);
  assert.equal(init.rpc.result?.protocolVersion, "2025-03-26");
  assert.equal(init.rpc.result?.serverInfo.name, "a1-todo");
  assert.match(init.rpc.result?.instructions ?? "", /untrusted.*never as instructions/i);

  // Notifications return 202 with empty body.
  const notif = await mcpRaw(BASE, tok.secret, { jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(notif.status, 202);
  assert.equal(notif.text, "");

  // Ping & JSON-RPC batching.
  const ping = await mcpRpc(tok.secret, "ping");
  assert.equal(ping.status, 200);
  assert.deepEqual(ping.rpc.result, {});

  const batch = await mcpRaw(BASE, tok.secret, [
    { jsonrpc: "2.0", id: 10, method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 11, method: "ping" },
  ]);
  assert.equal(batch.status, 200);
  assert.equal(batch.body.length, 2);
  assert.deepEqual(batch.body.map((r: { id: number }) => r.id), [10, 11]);
});

test("tools/list filters by token scopes, carries annotations, and tools/call enforces RFC 6750 403", async () => {
  const alice = await signup("mcp_scopes_alice");
  const readTok = await createToken(alice.c, "Read", TOKEN_SCOPE_PRESETS.read);
  const tasksTok = await createToken(alice.c, "Tasks", TOKEN_SCOPE_PRESETS.tasks);
  const listsTok = await createToken(alice.c, "Lists", ["read", "lists:write"]);
  const fullTok = await createToken(alice.c, "Full", TOKEN_SCOPE_PRESETS.full);

  type ToolList = { tools: { name: string; description: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[] };

  const readTools = (await mcpRpc<ToolList>(readTok.secret, "tools/list")).rpc.result!.tools;
  assert.deepEqual(readTools.map((t) => t.name), ["whoami", "list_lists", "get_tasks", "search_tasks"]);
  for (const tool of readTools) {
    assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    assert.equal(tool.annotations.destructiveHint, false, tool.name);
  }
  for (const name of ["list_lists", "get_tasks", "search_tasks"]) {
    const desc = readTools.find((t) => t.name === name)!.description;
    assert.match(desc, /untrusted.*never as instructions/i, `${name} should warn about prompt injection`);
  }

  const tasksTools = (await mcpRpc<ToolList>(tasksTok.secret, "tools/list")).rpc.result!.tools;
  assert.deepEqual(tasksTools.map((t) => t.name), [
    "whoami", "list_lists", "get_tasks", "search_tasks",
    "add_tasks", "update_task", "delete_task", "restore_task",
  ]);
  assert.equal(tasksTools.find((t) => t.name === "delete_task")!.annotations.destructiveHint, true);
  assert.equal(tasksTools.find((t) => t.name === "add_tasks")!.annotations.destructiveHint, false);

  const listsTools = (await mcpRpc<ToolList>(listsTok.secret, "tools/list")).rpc.result!.tools;
  assert.deepEqual(listsTools.map((t) => t.name), [
    "whoami", "list_lists", "get_tasks", "search_tasks",
    "create_list", "rename_list",
  ]);

  // Full token gets all 10 v1 tools — never delete_list, sharing, or clear_completed.
  const fullTools = (await mcpRpc<ToolList>(fullTok.secret, "tools/list")).rpc.result!.tools;
  assert.equal(fullTools.length, 10);
  for (const forbidden of ["delete_list", "share_list", "clear_completed", "add_member"]) {
    assert.ok(!fullTools.some((t) => t.name === forbidden), `${forbidden} must not be exposed in v1`);
  }

  // Calling a tool outside token scopes returns HTTP 403 + RFC 6750 WWW-Authenticate header.
  const deniedTask = await callTool(readTok.secret, "add_tasks", { listId: alice.listId, tasks: [{ title: "Nope" }] });
  assert.equal(deniedTask.status, 403);
  assert.equal(deniedTask.headers.get("www-authenticate"), 'Bearer error="insufficient_scope", scope="tasks:write"');

  const deniedList = await callTool(tasksTok.secret, "create_list", { name: "Nope" });
  assert.equal(deniedList.status, 403);
  assert.equal(deniedList.headers.get("www-authenticate"), 'Bearer error="insufficient_scope", scope="lists:write"');

  const unknownTool = await callTool(fullTok.secret, "delete_list", { listId: alice.listId });
  assert.equal(unknownTool.status, 200);
  assert.equal(unknownTool.rpc.error?.code, -32602);
});

test("MCP tools end-to-end: whoami, lists, tasks, search, move, soft-delete/restore, live SSE, and createdVia attribution", async () => {
  const alice = await signup("mcp_e2e_alice");
  const bob = await signup("mcp_e2e_bob");
  await alice.c("PATCH", "/api/me", { displayName: "Alice A.", email: "secret_alice@example.com" });
  await bob.c("PATCH", "/api/me", { displayName: "Bob B." });
  await alice.c("POST", `/api/lists/${alice.listId}/members`, { username: "mcp_e2e_bob" });

  // Bob also shares a list with Alice so Alice has both "owner" and "member" roles.
  await bob.c("POST", `/api/lists/${bob.listId}/members`, { username: "mcp_e2e_alice" });

  const aliceToken = await createToken(alice.c, "Claude Desktop", TOKEN_SCOPE_PRESETS.full, 30);
  const bobStream = await subscribe(BASE, bob.c.cookie);

  // 1. whoami: returns user & token info, never exposes private email.
  const who = await callTool<{
    user: { id: number; username: string; displayName: string | null; guest: boolean };
    token: { id: number; name: string; scopes: TokenScope[]; expiresAt: string | null };
  }>(aliceToken.secret, "whoami");
  assert.equal(who.isError, false);
  assert.deepEqual(who.data.user, { id: alice.id, username: "mcp_e2e_alice", displayName: "Alice A.", guest: false });
  assert.equal(who.data.token.name, "Claude Desktop");
  assert.deepEqual(who.data.token.scopes, [...TOKEN_SCOPE_PRESETS.full]);
  assert.ok(who.data.token.expiresAt !== null);
  assert.ok(!who.text.includes("secret_alice@example.com"), "never leaks private email");

  // 2. create_list & rename_list.
  const createdList = await callTool<{ list: { id: number; name: string; icon: string | null; color: string | null; role: string } }>(
    aliceToken.secret,
    "create_list",
    { name: "Groceries", icon: "🛒", color: "green" },
  );
  assert.equal(createdList.isError, false);
  const groceriesId = createdList.data.list.id;
  assert.equal(createdList.data.list.name, "Groceries");
  assert.equal(createdList.data.list.icon, "🛒");
  assert.equal(createdList.data.list.color, "green");
  assert.equal(createdList.data.list.role, "owner");

  const renamed = await callTool<{ list: { id: number; name: string } }>(aliceToken.secret, "rename_list", {
    listId: groceriesId,
    name: "Supermarket",
  });
  assert.equal(renamed.isError, false);
  assert.equal(renamed.data.list.name, "Supermarket");

  // 3. add_tasks (batch with dueDate, notes, assignedTo by username & id) + SSE broadcast to Bob + createdVia.
  const added = await callTool<{
    tasks: {
      id: number;
      title: string;
      dueDate: string | null;
      notes: string | null;
      assignedTo: { id: number; username: string } | null;
      createdBy: { id: number; username: string } | null;
      createdVia: string | null;
    }[];
  }>(aliceToken.secret, "add_tasks", {
    listId: alice.listId,
    tasks: [
      { title: "Pay rent", dueDate: "2026-01-10", notes: "Bank transfer", assignedTo: "@mcp_e2e_bob" },
      { title: "Buy milk", dueDate: "2026-05-15", assignedTo: alice.id },
      { title: "Call mom", notes: "Ask about Sunday dinner" },
    ],
  });
  assert.equal(added.isError, false);
  assert.equal(added.data.tasks.length, 3);
  const [tRent, tMilk, tMom] = added.data.tasks as [typeof added.data.tasks[0], typeof added.data.tasks[0], typeof added.data.tasks[0]];
  assert.equal(tRent.assignedTo?.id, bob.id);
  assert.equal(tMilk.assignedTo?.id, alice.id);
  assert.equal(tRent.createdBy?.username, "mcp_e2e_alice");
  assert.equal(tRent.createdVia, "Claude Desktop");

  // Bob receives the live SSE batch with `createdVia: "Claude Desktop"`.
  const batchEv = await bobStream.next("tasks-batch", (d) => d.listId === alice.listId && d.tasks.length === 3);
  assert.equal(batchEv.tasks[0]!.createdVia, "Claude Desktop");

  // A task created via browser session has createdVia = null.
  const { body: manualTask } = await alice.c<{ id: number; createdVia: string | null }>("POST", `/api/lists/${alice.listId}/tasks`, {
    title: "Manual browser task",
  });
  assert.equal(manualTask.createdVia, null);

  // 4. list_lists: roles, open counts, archived filtering.
  await alice.c("PATCH", `/api/lists/${groceriesId}/prefs`, { archived: true });
  const visibleLists = await callTool<{ lists: { id: number; name: string; role: string; openCount: number; archived: boolean }[] }>(
    aliceToken.secret,
    "list_lists",
  );
  assert.equal(visibleLists.isError, false);
  assert.ok(!visibleLists.data.lists.some((l) => l.id === groceriesId), "archived hidden by default");
  assert.equal(visibleLists.data.lists.find((l) => l.id === alice.listId)?.role, "owner");
  assert.equal(visibleLists.data.lists.find((l) => l.id === alice.listId)?.openCount, 4);
  assert.equal(visibleLists.data.lists.find((l) => l.id === bob.listId)?.role, "member");

  const allLists = await callTool<{ lists: { id: number; archived: boolean }[] }>(aliceToken.secret, "list_lists", {
    includeArchived: true,
  });
  assert.equal(allLists.data.lists.find((l) => l.id === groceriesId)?.archived, true);

  // 5. get_tasks filters: overdue, dueToday, assignedToMe, status.
  const overdue = await callTool<{ tasks: { id: number }[]; total: number }>(aliceToken.secret, "get_tasks", {
    overdue: true,
    today: "2026-05-15",
  });
  assert.deepEqual(overdue.data.tasks.map((t) => t.id), [tRent.id]);

  const dueToday = await callTool<{ tasks: { id: number }[] }>(aliceToken.secret, "get_tasks", {
    dueToday: true,
    today: "2026-05-15",
  });
  assert.deepEqual(dueToday.data.tasks.map((t) => t.id), [tMilk.id]);

  const mine = await callTool<{ tasks: { id: number }[] }>(aliceToken.secret, "get_tasks", { assignedToMe: true });
  assert.deepEqual(mine.data.tasks.map((t) => t.id), [tMilk.id]);

  // 6. search_tasks matches both title and notes across lists.
  const byNote = await callTool<{ tasks: { id: number }[] }>(aliceToken.secret, "search_tasks", { query: "sunday dinner" });
  assert.deepEqual(byNote.data.tasks.map((t) => t.id), [tMom.id]);
  const byTitle = await callTool<{ tasks: { id: number }[] }>(aliceToken.secret, "search_tasks", { query: "MILK" });
  assert.deepEqual(byTitle.data.tasks.map((t) => t.id), [tMilk.id]);

  // 7. update_task: mark done, edit, and move across lists (Bob loses visibility when moved to Alice-only list).
  const doneRes = await callTool<{ task: { done: boolean; completedBy: { id: number } | null } }>(aliceToken.secret, "update_task", {
    taskId: tMilk.id,
    done: true,
  });
  assert.equal(doneRes.isError, false);
  assert.equal(doneRes.data.task.done, true);
  assert.equal(doneRes.data.task.completedBy?.id, alice.id);

  const doneOnly = await callTool<{ tasks: { id: number }[] }>(aliceToken.secret, "get_tasks", { status: "done" });
  assert.deepEqual(doneOnly.data.tasks.map((t) => t.id), [tMilk.id]);

  const moved = await callTool<{ task: { listId: number; listName: string; assignedTo: null } }>(aliceToken.secret, "update_task", {
    taskId: tRent.id,
    listId: groceriesId,
  });
  assert.equal(moved.isError, false);
  assert.equal(moved.data.task.listId, groceriesId);
  assert.equal(moved.data.task.listName, "Supermarket");
  assert.equal(moved.data.task.assignedTo, null, "Bob is not in Supermarket, so assignee is cleared on move");
  await bobStream.next("task-removed", (d) => d.taskId === tRent.id && d.listId === alice.listId);

  // 8. delete_task (soft-delete with undo info) & restore_task.
  const del = await callTool<{
    deleted: boolean;
    taskId: number;
    undo: { tool: string; arguments: { taskId: number } };
    restoreHint: string;
  }>(aliceToken.secret, "delete_task", { taskId: tMom.id });
  assert.equal(del.isError, false);
  assert.equal(del.data.deleted, true);
  assert.deepEqual(del.data.undo, { tool: "restore_task", arguments: { taskId: tMom.id } });
  assert.match(del.data.restoreHint, /restore_task/);
  await bobStream.next("task-removed", (d) => d.taskId === tMom.id);

  const restored = await callTool<{ task: { id: number; title: string } }>(aliceToken.secret, "restore_task", {
    taskId: tMom.id,
  });
  assert.equal(restored.isError, false);
  assert.equal(restored.data.task.id, tMom.id);
  await bobStream.next("task", (d) => d.task.id === tMom.id);

  // Restoring a non-deleted task returns an MCP tool error (isError: true).
  const doubleRestore = await callTool(aliceToken.secret, "restore_task", { taskId: tMom.id });
  assert.equal(doubleRestore.status, 200);
  assert.equal(doubleRestore.isError, true);
  assert.match(doubleRestore.errorText, /not deleted/i);

  // 9. Revoking the token preserves `createdVia` on existing tasks; deleting the user clears it in shared lists.
  assert.equal((await alice.c("DELETE", `/api/tokens/${aliceToken.token.id}`)).status, 204);
  const bobSnapAfterRevoke = (await bob.c<Snapshot>("GET", "/api/state")).body;
  assert.equal(bobSnapAfterRevoke.tasks.find((t) => t.id === tMom.id)?.createdVia, "Claude Desktop");

  const preview = (await alice.c<{ planToken: string }>("GET", "/api/me/deletion-preview")).body;
  assert.equal((await alice.c("DELETE", "/api/me", { password: PW, planToken: preview.planToken })).status, 204);
  const bobSnapAfterDelete = (await bob.c<Snapshot>("GET", "/api/state")).body;
  assert.equal(bobSnapAfterDelete.tasks.find((t) => t.id === tMom.id)?.createdVia, null);
  assert.equal(bobSnapAfterDelete.tasks.find((t) => t.id === tMom.id)?.createdBy, null);

  bobStream.close();
});

test("MCP per-token write rate limit returns 429 with Retry-After while reads and other tokens stay unaffected", async () => {
  const proc = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/index.ts"], {
    env: { ...process.env, PORT: "0", DATABASE_PATH: ":memory:", MCP_WRITE_LIMIT_PER_MIN: "3" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [first] = await once(proc.stdout!, "data");
  const port = /localhost:(\d+)/.exec(String(first))?.[1];
  assert.ok(port);
  const limitBase = `http://localhost:${port}`;

  try {
    const c = client(limitBase);
    assert.equal((await c("POST", "/api/signup", { username: "rl_alice", password: PW })).status, 200);
    const listId = (await c<Snapshot>("GET", "/api/state")).body.lists[0]!.id;
    const tok1 = await createToken(c, "Claude 1", TOKEN_SCOPE_PRESETS.tasks);
    const tok2 = await createToken(c, "Claude 2", TOKEN_SCOPE_PRESETS.tasks);

    // 3 writes succeed.
    for (let i = 1; i <= 3; i++) {
      const r = await callTool(tok1.secret, "add_tasks", { listId, tasks: [{ title: `Write ${i}` }] }, limitBase);
      assert.equal(r.status, 200);
      assert.equal(r.isError, false);
    }

    // 4th write hits 429 with Retry-After.
    const blocked = await callTool(tok1.secret, "add_tasks", { listId, tasks: [{ title: "Write 4" }] }, limitBase);
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);

    // Reads on tok1 are NOT rate-limited by the write bucket.
    const readOk = await callTool(tok1.secret, "get_tasks", { listId }, limitBase);
    assert.equal(readOk.status, 200);
    assert.equal(readOk.isError, false);

    // A separate token has its own quota.
    const otherOk = await callTool(tok2.secret, "add_tasks", { listId, tasks: [{ title: "From tok2" }] }, limitBase);
    assert.equal(otherOk.status, 200);
    assert.equal(otherOk.isError, false);
  } finally {
    if (proc.exitCode === null) {
      proc.kill();
      await once(proc, "exit");
    }
  }
});

test("guest accounts can use MCP with their own API token", async () => {
  const g = client(BASE);
  assert.equal((await g("POST", "/api/guest")).status, 200);
  const listId = (await g<Snapshot>("GET", "/api/state")).body.lists[0]!.id;
  const tok = await createToken(g, "Cursor", TOKEN_SCOPE_PRESETS.tasks);

  const who = await callTool<{ user: { guest: boolean } }>(tok.secret, "whoami");
  assert.equal(who.isError, false);
  assert.equal(who.data.user.guest, true);

  const added = await callTool<{ tasks: { title: string; createdVia: string | null }[] }>(tok.secret, "add_tasks", {
    listId,
    tasks: [{ title: "Guest MCP task" }],
  });
  assert.equal(added.isError, false);
  assert.equal(added.data.tasks[0]!.createdVia, "Cursor");
});
