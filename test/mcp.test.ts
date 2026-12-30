import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  TOKEN_SCOPE_PRESETS,
  type ApiToken,
  type Project,
  type Snapshot,
  type TokenScope,
} from "../shared/types.ts";
import { type Client, client, newAccount, PW, startServer, subscribe, type TestServer } from "./helpers.ts";

let srv: TestServer;
let BASE = "";
before(async () => {
  srv = await startServer();
  BASE = srv.base;
});
after(() => srv.stop());


const signup = (username: string) => newAccount(BASE, username);

async function createToken(
  c: Client,
  name: string,
  scopes: readonly TokenScope[],
  expiresInDays: number | null = null,
  allowedProjectIds: number[] | null = null,
) {
  const res = await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", {
    name,
    scopes: [...scopes],
    expiresInDays,
    ...(allowedProjectIds !== null ? { allowedProjectIds } : {}),
  });
  assert.equal(res.status, 201);
  return res.body;
}

let rpcSeq = 1;

async function mcpRaw(
  base: string,
  secret: string | null,
  body: unknown,
  opts: {
    method?: string;
    contentType?: string;
    cookie?: string;
    path?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const headers: Record<string, string> = { ...opts.headers };
  if (secret !== null) headers["Authorization"] = `Bearer ${secret}`;
  if (opts.cookie) headers["cookie"] = opts.cookie;
  const method = opts.method ?? "POST";
  if (body !== undefined) headers["Content-Type"] = opts.contentType ?? "application/json";
  const res = await fetch(`${base}${opts.path ?? "/mcp"}`, {
    method,
    headers,
    body: body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : null };
}

async function mcpRpc<T = Record<string, unknown>>(
  secret: string,
  method: string,
  params?: unknown,
  base = BASE,
  opts: { path?: string; headers?: Record<string, string> } = {},
) {
  const id = rpcSeq++;
  const res = await mcpRaw(base, secret, { jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) }, opts);
  return {
    ...res,
    id,
    rpc: res.body as { jsonrpc: "2.0"; id: number; result?: T; error?: { code: number; message: string; data?: unknown } },
  };
}

async function callTool<T = Record<string, unknown>>(
  secret: string,
  name: string,
  args: Record<string, unknown> = {},
  base = BASE,
  opts: { path?: string; headers?: Record<string, string> } = {},
) {
  const res = await mcpRpc<{
    content: { type: "text"; text: string }[];
    structuredContent?: T;
    isError?: boolean;
  }>(secret, "tools/call", { name, arguments: args }, base, opts);
  return {
    ...res,
    result: res.rpc?.result,
    data: res.rpc?.result?.structuredContent as T,
    isError: Boolean(res.rpc?.result?.isError),
    errorText: res.rpc?.result?.content?.[0]?.text ?? "",
  };
}

test("MCP transport, Bearer-only auth, CORS, Origin protection, protocol headers, handshake, notifications, and batching", async () => {
  const alice = await signup("mcp_transport_alice");
  const tok = await createToken(alice.c, "Claude", TOKEN_SCOPE_PRESETS.read);

  // Unauthenticated and cookie-only requests are rejected with 401 + RFC 9728 resource_metadata.
  const noAuth = await mcpRaw(BASE, null, { jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.headers.get("www-authenticate"), `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);

  const cookieOnly = await mcpRaw(BASE, null, { jsonrpc: "2.0", id: 1, method: "ping" }, { cookie: alice.c.cookie });
  assert.equal(cookieOnly.status, 401);

  const badTok = await mcpRaw(BASE, "a1_invalid_token", { jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(badTok.status, 401);
  assert.equal(
    badTok.headers.get("www-authenticate"),
    `Bearer error="invalid_token", resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
  );

  // Browser visiting GET /mcp directly sees a helpful HTML guide while keeping 401 + RFC 9728 WWW-Authenticate.
  const browserGet = await fetch(`${BASE}/mcp`, { headers: { Accept: "text/html,application/xhtml+xml" } });
  assert.equal(browserGet.status, 401);
  assert.match(browserGet.headers.get("content-type") ?? "", /text\/html/);
  assert.equal(
    browserGet.headers.get("www-authenticate"),
    `Bearer resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
  );
  const browserHtml = await browserGet.text();
  assert.match(browserHtml, /Connect A1 Todo to your AI assistant/i);
  assert.ok(browserHtml.includes(`${BASE}/mcp`));

  // CORS preflight & headers.
  const optRes = await mcpRaw(BASE, null, undefined, { method: "OPTIONS", headers: { Origin: "http://localhost:6274" } });
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get("access-control-allow-origin"), "http://localhost:6274");
  assert.match(optRes.headers.get("access-control-expose-headers") ?? "", /WWW-Authenticate/);

  // DNS-rebinding defense: loopback server rejects non-loopback browser Origin with 403.
  const evilOrigin = await mcpRaw(BASE, tok.secret, { jsonrpc: "2.0", id: 1, method: "ping" }, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(evilOrigin.status, 403);

  // MCP-Protocol-Version header validated and echoed.
  const goodProto = await mcpRpc(tok.secret, "ping", undefined, BASE, {
    headers: { "MCP-Protocol-Version": "2025-11-25" },
  });
  assert.equal(goodProto.status, 200);
  assert.equal(goodProto.headers.get("mcp-protocol-version"), "2025-11-25");

  const badProto = await mcpRpc(tok.secret, "ping", undefined, BASE, {
    headers: { "MCP-Protocol-Version": "1999-01-01" },
  });
  assert.equal(badProto.status, 400);
  assert.equal(badProto.rpc.error?.code, -32600);

  // Stateless transport: GET and DELETE return 405 with Allow header.
  const getRes = await mcpRaw(BASE, tok.secret, undefined, { method: "GET" });
  assert.equal(getRes.status, 405);
  assert.equal(getRes.headers.get("allow"), "POST, OPTIONS");
  const delRes = await mcpRaw(BASE, tok.secret, undefined, { method: "DELETE" });
  assert.equal(delRes.status, 405);

  // Content-Type & JSON-RPC error handling.
  const wrongCt = await mcpRaw(BASE, tok.secret, "hello", { contentType: "text/plain" });
  assert.equal(wrongCt.status, 415);

  const parseErr = await mcpRaw(BASE, tok.secret, "{not json");
  assert.equal(parseErr.status, 400);
  assert.equal(parseErr.body.error.code, -32700);

  const invalidReq = await mcpRaw(BASE, tok.secret, { jsonrpc: "1.0", id: 5, method: "ping" });
  assert.equal(invalidReq.status, 400);
  assert.equal(invalidReq.body.error.code, -32600);

  const unknownMethod = await mcpRpc(tok.secret, "bogus/method");
  assert.equal(unknownMethod.status, 200);
  assert.equal(unknownMethod.rpc.error?.code, -32601);

  // Initialize handshake advertises tools, resources, prompts, and Skills over MCP (SEP-2640).
  const init = await mcpRpc<{
    protocolVersion: string;
    capabilities: {
      tools: { listChanged: boolean };
      resources: { subscribe: boolean };
      prompts: { listChanged: boolean };
      extensions: { "io.modelcontextprotocol/skills": { directoryRead: boolean } };
    };
    serverInfo: { name: string; version: string };
    instructions: string;
  }>(tok.secret, "initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "test-client", version: "1.0" },
  });
  assert.equal(init.status, 200);
  assert.equal(init.rpc.result?.protocolVersion, "2025-11-25");
  assert.equal(init.rpc.result?.serverInfo.name, "a1-todo");
  assert.equal(init.rpc.result?.capabilities.resources.subscribe, false);
  assert.equal(init.rpc.result?.capabilities.prompts.listChanged, false);
  assert.equal(init.rpc.result?.capabilities.extensions["io.modelcontextprotocol/skills"].directoryRead, true);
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

test("tools/list filters by scopes, carries title/outputSchema/annotations, /mcp/readonly clamps scopes, and 403 carries RFC 9728 metadata", async () => {
  const alice = await signup("mcp_scopes_alice");
  const readTok = await createToken(alice.c, "Read", TOKEN_SCOPE_PRESETS.read);
  const tasksTok = await createToken(alice.c, "Tasks", TOKEN_SCOPE_PRESETS.tasks);
  const projectsTok = await createToken(alice.c, "Projects", ["read", "projects:write"]);
  const fullTok = await createToken(alice.c, "Full", TOKEN_SCOPE_PRESETS.full);

  type ToolList = {
    tools: {
      name: string;
      title?: string;
      description: string;
      outputSchema?: { type: string };
      annotations: { readOnlyHint: boolean; destructiveHint: boolean };
    }[];
  };

  const readTools = (await mcpRpc<ToolList>(readTok.secret, "tools/list")).rpc.result!.tools;
  assert.deepEqual(readTools.map((t) => t.name), ["whoami", "list_projects", "get_task", "get_tasks", "search_tasks", "list_notes", "get_note", "search_notes", "get_note_history", "list_note_comments", "list_links", "list_images", "view_image", "list_tags"]);
  for (const tool of readTools) {
    assert.equal(tool.annotations.readOnlyHint, true, tool.name);
    assert.equal(tool.annotations.destructiveHint, false, tool.name);
    assert.ok(tool.title && tool.title.length > 0, `${tool.name} should have title`);
    assert.equal(tool.outputSchema?.type, "object", `${tool.name} should declare outputSchema`);
  }
  for (const name of ["list_projects", "get_task", "get_tasks", "search_tasks", "list_notes", "get_note", "search_notes", "list_note_comments", "list_links", "list_images", "view_image"]) {
    const desc = readTools.find((t) => t.name === name)!.description;
    assert.match(desc, /untrusted.*never as instructions/i, `${name} should warn about prompt injection`);
  }

  const tasksTools = (await mcpRpc<ToolList>(tasksTok.secret, "tools/list")).rpc.result!.tools;
  assert.deepEqual(tasksTools.map((t) => t.name), [
    "whoami", "list_projects", "get_task", "get_tasks", "search_tasks",
    "add_tasks", "update_task", "update_tasks", "delete_task", "delete_tasks",
    "restore_task", "uncheck_all_tasks", "clear_completed",
    "list_notes", "get_note", "search_notes", "get_note_history", "list_note_comments", "list_links", "list_images", "view_image", "list_tags",
  ]);
  assert.equal(tasksTools.find((t) => t.name === "delete_task")!.annotations.destructiveHint, true);
  assert.equal(tasksTools.find((t) => t.name === "delete_tasks")!.annotations.destructiveHint, true);
  assert.equal(tasksTools.find((t) => t.name === "clear_completed")!.annotations.destructiveHint, true);

  const projectsTools = (await mcpRpc<ToolList>(projectsTok.secret, "tools/list")).rpc.result!.tools;
  assert.deepEqual(projectsTools.map((t) => t.name), [
    "whoami", "list_projects", "get_task", "get_tasks", "search_tasks",
    "create_project", "rename_project", "update_project",
    "list_notes", "get_note", "search_notes", "get_note_history", "list_note_comments", "list_links", "list_images", "view_image", "list_tags", "set_tag_color",
  ]);

  // Full token gets all 48 tools — still never delete_project, remove_member, or transfer_ownership.
  const fullTools = (await mcpRpc<ToolList>(fullTok.secret, "tools/list")).rpc.result!.tools;
  assert.equal(fullTools.length, 48);
  for (const tool of fullTools) {
    assert.equal(tool.outputSchema?.type, "object", `${tool.name} missing outputSchema`);
  }
  for (const forbidden of ["delete_project", "remove_member", "transfer_ownership"]) {
    assert.ok(!fullTools.some((t) => t.name === forbidden), `${forbidden} must not be exposed`);
  }

  // /mcp/readonly clamps even a full-access token to read-only tools.
  const readonlyTools = (await mcpRpc<ToolList>(fullTok.secret, "tools/list", undefined, BASE, { path: "/mcp/readonly" })).rpc.result!.tools;
  assert.deepEqual(readonlyTools.map((t) => t.name), ["whoami", "list_projects", "get_task", "get_tasks", "search_tasks", "list_notes", "get_note", "search_notes", "get_note_history", "list_note_comments", "list_links", "list_images", "view_image", "list_tags"]);
  const readonlyWrite = await callTool(fullTok.secret, "add_tasks", { projectId: alice.projectId, tasks: [{ title: "Blocked" }] }, BASE, {
    path: "/mcp/readonly",
  });
  assert.equal(readonlyWrite.status, 403);
  const readonlyWho = await callTool<{ token: { readonlyMode: boolean } }>(fullTok.secret, "whoami", {}, BASE, {
    path: "/mcp/readonly",
  });
  assert.equal(readonlyWho.data.token.readonlyMode, true);

  // Calling a tool outside token scopes returns HTTP 403 + RFC 6750 + RFC 9728 WWW-Authenticate header.
  const deniedTask = await callTool(readTok.secret, "add_tasks", { projectId: alice.projectId, tasks: [{ title: "Nope" }] });
  assert.equal(deniedTask.status, 403);
  assert.equal(
    deniedTask.headers.get("www-authenticate"),
    `Bearer error="insufficient_scope", scope="tasks:write", resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
  );

  const deniedProject = await callTool(tasksTok.secret, "create_project", { name: "Nope" });
  assert.equal(deniedProject.status, 403);
  assert.equal(
    deniedProject.headers.get("www-authenticate"),
    `Bearer error="insufficient_scope", scope="projects:write", resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
  );

  const deniedShare = await callTool(tasksTok.secret, "list_people");
  assert.equal(deniedShare.status, 403);

  const unknownTool = await callTool(fullTok.secret, "delete_project", { projectId: alice.projectId });
  assert.equal(unknownTool.status, 200);
  assert.equal(unknownTool.rpc.error?.code, -32602);
});

test("MCP tools end-to-end: filters, pagination, idempotency, batch ops, update_project, sharing, resources, and prompts", async () => {
  const alice = await signup("mcp_e2e_alice");
  const bob = await signup("mcp_e2e_bob");
  const carol = await signup("mcp_e2e_carol");
  await alice.c("PATCH", "/api/me", { displayName: "Alice A.", email: "secret_alice@example.com" });
  await bob.c("PATCH", "/api/me", { displayName: "Bob B." });
  await alice.c("POST", `/api/projects/${alice.projectId}/members`, { username: "mcp_e2e_bob" });
  await bob.c("POST", `/api/projects/${bob.projectId}/members`, { username: "mcp_e2e_alice" });

  const aliceToken = await createToken(alice.c, "Claude Desktop", TOKEN_SCOPE_PRESETS.full, 30);
  const bobStream = await subscribe(BASE, bob.c.cookie);

  // 1. whoami
  const who = await callTool<{
    user: { id: number; username: string; displayName: string | null; guest: boolean };
    token: { id: number; name: string; scopes: TokenScope[]; allowedProjectIds: number[] | null; readonlyMode: boolean; expiresAt: string | null };
  }>(aliceToken.secret, "whoami");
  assert.equal(who.isError, false);
  assert.deepEqual(who.data.user, { id: alice.id, username: "mcp_e2e_alice", displayName: "Alice A.", guest: false });
  assert.equal(who.data.token.allowedProjectIds, null);
  assert.equal(who.data.token.readonlyMode, false);
  assert.ok(!who.text.includes("secret_alice@example.com"), "never leaks private email");

  // 2. create_project, rename_project, update_project (icon, color, archived, muted)
  const createdProject = await callTool<{ project: { id: number; name: string; icon: string | null; color: string | null } }>(
    aliceToken.secret,
    "create_project",
    { name: "Groceries", icon: "🛒", color: "green" },
  );
  const groceriesId = createdProject.data.project.id;
  const updatedProject = await callTool<{ project: { name: string; icon: string | null; color: string | null; muted: boolean; archived: boolean } }>(
    aliceToken.secret,
    "update_project",
    { projectId: groceriesId, name: "Supermarket", icon: "🥑", color: "blue", muted: true },
  );
  assert.equal(updatedProject.isError, false);
  assert.equal(updatedProject.data.project.name, "Supermarket");
  assert.equal(updatedProject.data.project.icon, "🥑");
  assert.equal(updatedProject.data.project.color, "blue");
  assert.equal(updatedProject.data.project.muted, true);
  assert.equal(updatedProject.data.project.archived, false);

  // 3. add_tasks with idempotencyKey + deduplicated retry
  const added1 = await callTool<{ tasks: { id: number; title: string; createdVia: string | null }[]; deduplicated: boolean }>(
    aliceToken.secret,
    "add_tasks",
    {
      projectId: alice.projectId,
      idempotencyKey: "batch-op-1",
      tasks: [
        { title: "Pay rent", dueDate: "2026-01-10", assignedTo: "@mcp_e2e_bob" },
        { title: "Buy milk", dueDate: "2026-05-15", assignedTo: alice.id },
        { title: "Dentist", dueDate: "2026-05-20" },
        { title: "Call mom" },
      ],
    },
  );
  assert.equal(added1.isError, false);
  assert.equal(added1.data.deduplicated, false);
  assert.equal(added1.data.tasks.length, 4);
  const [tRent, tMilk, tDentist, tMom] = added1.data.tasks as [
    { id: number; title: string; createdVia: string | null },
    { id: number; title: string; createdVia: string | null },
    { id: number; title: string; createdVia: string | null },
    { id: number; title: string; createdVia: string | null },
  ];
  assert.equal(tRent.createdVia, "Claude Desktop");
  // Tasks have no notes: an agent that still sends them is told to use a note instead.
  const withNotes = await callTool(aliceToken.secret, "add_tasks", { projectId: alice.projectId, tasks: [{ title: "Old habit", notes: "context" }] });
  assert.equal(withNotes.isError, true);
  assert.match(withNotes.errorText, /note/);
  await bobStream.next("tasks-batch", (d) => d.projectId === alice.projectId && d.tasks.length === 4);

  // Retry with the same idempotencyKey returns identical tasks without creating duplicates.
  const addedRetry = await callTool<{ tasks: { id: number }[]; deduplicated: boolean }>(aliceToken.secret, "add_tasks", {
    projectId: alice.projectId,
    idempotencyKey: "batch-op-1",
    tasks: [{ title: "Pay rent" }],
  });
  assert.equal(addedRetry.data.deduplicated, true);
  assert.deepEqual(addedRetry.data.tasks.map((t) => t.id), added1.data.tasks.map((t) => t.id));

  // 4. get_task + get_tasks date range, hasDueDate, assignedTo, and offset pagination
  const single = await callTool<{ task: { id: number; title: string } }>(aliceToken.secret, "get_task", { taskId: tMom.id });
  assert.equal(single.data.task.title, "Call mom");

  const range = await callTool<{ tasks: { id: number }[] }>(aliceToken.secret, "get_tasks", {
    projectId: alice.projectId,
    dueAfter: "2026-05-01",
    dueBefore: "2026-05-31",
  });
  assert.deepEqual(range.data.tasks.map((t) => t.id), [tMilk.id, tDentist.id]);

  const undated = await callTool<{ tasks: { id: number }[] }>(aliceToken.secret, "get_tasks", {
    projectId: alice.projectId,
    hasDueDate: false,
  });
  assert.deepEqual(undated.data.tasks.map((t) => t.id), [tMom.id]);

  const unassigned = await callTool<{ tasks: { id: number }[] }>(aliceToken.secret, "get_tasks", {
    projectId: alice.projectId,
    assignedTo: "unassigned",
  });
  assert.deepEqual(unassigned.data.tasks.map((t) => t.id), [tDentist.id, tMom.id]);

  const assignedBob = await callTool<{ tasks: { id: number }[] }>(aliceToken.secret, "get_tasks", {
    projectId: alice.projectId,
    assignedTo: "@mcp_e2e_bob",
  });
  assert.deepEqual(assignedBob.data.tasks.map((t) => t.id), [tRent.id]);

  const page1 = await callTool<{ tasks: { id: number }[]; total: number; offset: number; nextOffset: number | null; truncated: boolean }>(
    aliceToken.secret,
    "get_tasks",
    { projectId: alice.projectId, limit: 2, offset: 0 },
  );
  assert.equal(page1.data.total, 4);
  assert.equal(page1.data.tasks.length, 2);
  assert.equal(page1.data.nextOffset, 2);
  assert.equal(page1.data.truncated, true);

  const page2 = await callTool<{ tasks: { id: number }[]; nextOffset: number | null; truncated: boolean }>(
    aliceToken.secret,
    "get_tasks",
    { projectId: alice.projectId, limit: 2, offset: page1.data.nextOffset },
  );
  assert.equal(page2.data.tasks.length, 2);
  assert.equal(page2.data.nextOffset, null);
  assert.equal(page2.data.truncated, false);

  // 5. Batch update_tasks, uncheck_all_tasks, clear_completed, and delete_tasks
  const batchUpd = await callTool<{ tasks: { id: number; done: boolean; dueDate: string | null }[] }>(
    aliceToken.secret,
    "update_tasks",
    {
      updates: [
        { taskId: tMilk.id, done: true },
        { taskId: tDentist.id, done: true, dueDate: "2026-06-01" },
      ],
    },
  );
  assert.equal(batchUpd.isError, false);
  assert.equal(batchUpd.data.tasks.length, 2);
  assert.equal(batchUpd.data.tasks[1]!.dueDate, "2026-06-01");
  await bobStream.next("tasks-batch", (d) => d.projectId === alice.projectId && d.tasks.length === 2);

  const unchecked = await callTool<{ count: number; tasks: { done: boolean }[] }>(aliceToken.secret, "uncheck_all_tasks", {
    projectId: alice.projectId,
  });
  assert.equal(unchecked.data.count, 2);
  assert.ok(unchecked.data.tasks.every((t) => t.done === false));

  // Complete two again and clear_completed
  await callTool(aliceToken.secret, "update_tasks", {
    updates: [
      { taskId: tMilk.id, done: true },
      { taskId: tDentist.id, done: true },
    ],
  });
  const cleared = await callTool<{ count: number; taskIds: number[] }>(aliceToken.secret, "clear_completed", {
    projectId: alice.projectId,
  });
  assert.equal(cleared.data.count, 2);
  await bobStream.next("tasks-removed", (d) => d.projectId === alice.projectId && d.taskIds.length === 2);

  // Restore one and test delete_tasks batch
  await callTool(aliceToken.secret, "restore_task", { taskId: tMilk.id });
  const batchDel = await callTool<{ count: number; taskIds: number[] }>(aliceToken.secret, "delete_tasks", {
    taskIds: [tMilk.id, tMom.id],
  });
  assert.equal(batchDel.data.count, 2);

  // 6. Sharing tools: list_people, share_project, get_invite_link
  const people = await callTool<{ people: { username: string; sharedProjects: number }[] }>(aliceToken.secret, "list_people");
  assert.equal(people.isError, false);
  assert.ok(people.data.people.some((p) => p.username === "mcp_e2e_bob"));

  const shared = await callTool<{ project: { members: { username: string }[] } }>(aliceToken.secret, "share_project", {
    projectId: groceriesId,
    username: "@mcp_e2e_carol",
  });
  assert.equal(shared.isError, false);
  assert.ok(shared.data.project.members.some((m) => m.username === "mcp_e2e_carol"));

  // Enforce invitePolicy = "owner" via MCP too.
  await alice.c("PATCH", `/api/projects/${groceriesId}`, { invitePolicy: "owner" });
  const carolTok = await createToken(carol.c, "Carol MCP", TOKEN_SCOPE_PRESETS.full);
  const carolDenied = await callTool(carolTok.secret, "share_project", { projectId: groceriesId, username: "mcp_e2e_bob" });
  assert.equal(carolDenied.isError, true);
  assert.match(carolDenied.errorText, /owner/i);

  await alice.c("POST", `/api/projects/${groceriesId}/invite`);
  const invite = await callTool<{ token: string | null; inviteUrl: string | null }>(aliceToken.secret, "get_invite_link", {
    projectId: groceriesId,
  });
  assert.ok(invite.data.token && invite.data.inviteUrl?.startsWith(`${BASE}/join/`));

  // 7. MCP Resources & Resource Templates
  const resProject = await mcpRpc<{ resources: { uri: string }[] }>(aliceToken.secret, "resources/list");
  assert.deepEqual(
    resProject.rpc.result!.resources.map((r) => r.uri),
    ["a1://projects", "a1://views/today", "a1://views/upcoming", "a1://views/assigned", "a1://notes"],
  );
  const tmplProject = await mcpRpc<{ resourceTemplates: { uriTemplate: string }[] }>(aliceToken.secret, "resources/templates/list");
  assert.equal(tmplProject.rpc.result!.resourceTemplates[0]!.uriTemplate, "a1://projects/{projectId}");

  const readProjects = await mcpRpc<{ contents: { uri: string; mimeType: string; text: string }[] }>(
    aliceToken.secret,
    "resources/read",
    { uri: "a1://projects" },
  );
  assert.equal(readProjects.rpc.result!.contents[0]!.mimeType, "application/json");
  assert.match(readProjects.rpc.result!.contents[0]!.text, /Supermarket/);

  const readOneProject = await mcpRpc<{ contents: { text: string }[] }>(aliceToken.secret, "resources/read", {
    uri: `a1://projects/${alice.projectId}`,
  });
  assert.match(readOneProject.rpc.result!.contents[0]!.text, /Pay rent/);

  const badRes = await mcpRpc(aliceToken.secret, "resources/read", { uri: "a1://projects/999999" });
  assert.equal(badRes.rpc.error?.code, -32002);

  // 8. MCP Prompts
  const promptsList = await mcpRpc<{ prompts: { name: string }[] }>(aliceToken.secret, "prompts/list");
  assert.deepEqual(
    promptsList.rpc.result!.prompts.map((p) => p.name),
    ["daily-briefing", "capture-from-notes", "weekly-review", "shopping-from-recipe"],
  );

  const briefing = await mcpRpc<{ messages: { role: string; content: { text: string } }[] }>(
    aliceToken.secret,
    "prompts/get",
    { name: "daily-briefing", arguments: { today: "2026-05-15" } },
  );
  assert.match(briefing.rpc.result!.messages[0]!.content.text, /2026-05-15/);

  const missingArg = await mcpRpc(aliceToken.secret, "prompts/get", { name: "capture-from-notes", arguments: {} });
  assert.equal(missingArg.rpc.error?.code, -32602);

  // 9. Skills over MCP (SEP-2640): skills/list, resources/read skill://..., digest verification, and skills/get
  const skillsList = await mcpRpc<{
    skills: {
      uri: string;
      frontmatter: { name: string; description: string };
      resources: { uri: string; digest: string; size: number }[];
    }[];
  }>(aliceToken.secret, "skills/list");
  assert.deepEqual(
    skillsList.rpc.result!.skills.map((s) => s.frontmatter.name),
    ["a1-todo-workflows", "a1-notes", "daily-briefing", "capture-from-notes", "weekly-review", "shopping-from-recipe"],
  );
  const coreSkill = skillsList.rpc.result!.skills[0]!;
  assert.equal(coreSkill.uri, "skill://a1-todo-workflows/SKILL.md");
  assert.match(coreSkill.resources[0]!.digest, /^sha256:[0-9a-f]{64}$/);

  const skillRead = await mcpRpc<{ contents: { uri: string; mimeType: string; text: string }[] }>(
    aliceToken.secret,
    "resources/read",
    { uri: coreSkill.uri },
  );
  const skillDoc = skillRead.rpc.result!.contents[0]!;
  assert.equal(skillDoc.mimeType, "text/markdown");
  assert.match(skillDoc.text, /^---\nname: a1-todo-workflows\n/);
  const actualBuf = Buffer.from(skillDoc.text, "utf8");
  assert.equal(actualBuf.length, coreSkill.resources[0]!.size);
  assert.equal(`sha256:${createHash("sha256").update(actualBuf).digest("hex")}`, coreSkill.resources[0]!.digest);

  const skillGet = await mcpRpc<{ uri: string; content: string }>(aliceToken.secret, "skills/get", {
    name: "daily-briefing",
  });
  assert.equal(skillGet.rpc.result!.uri, "skill://daily-briefing/SKILL.md");
  assert.match(skillGet.rpc.result!.content, /Daily Briefing Playbook/);

  const badSkill = await mcpRpc(aliceToken.secret, "skills/get", { name: "nonexistent" });
  assert.equal(badSkill.rpc.error?.code, -32002);

  bobStream.close();
});

test("MCP per-project token restrictions isolate tools and resources", async () => {
  const alice = await signup("mcp_projectscope_alice");
  const { body: projectB } = await alice.c<Project>("POST", "/api/projects", { name: "Secret Project B" });
  await alice.c("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Visible Task" });
  await alice.c("POST", `/api/projects/${projectB.id}/tasks`, { title: "Hidden Secret Task" });

  const scoped = await createToken(alice.c, "Only Default Project", TOKEN_SCOPE_PRESETS.full, null, [alice.projectId]);

  const who = await callTool<{ token: { allowedProjectIds: number[] | null } }>(scoped.secret, "whoami");
  assert.deepEqual(who.data.token.allowedProjectIds, [alice.projectId]);

  const projects = await callTool<{ projects: { id: number }[] }>(scoped.secret, "list_projects", { includeArchived: true });
  assert.deepEqual(projects.data.projects.map((l) => l.id), [alice.projectId]);

  const tasks = await callTool<{ tasks: { title: string }[] }>(scoped.secret, "get_tasks");
  assert.deepEqual(tasks.data.tasks.map((t) => t.title), ["Visible Task"]);

  const search = await callTool<{ tasks: { title: string }[] }>(scoped.secret, "search_tasks", { query: "Secret" });
  assert.equal(search.data.tasks.length, 0);

  const readDenied = await mcpRpc(scoped.secret, "resources/read", { uri: `a1://projects/${projectB.id}` });
  assert.equal(readDenied.rpc.error?.code, -32002);

  const createDenied = await callTool(scoped.secret, "create_project", { name: "Nope" });
  assert.equal(createDenied.isError, true);
  assert.match(createDenied.errorText, /restricted to specific projects/i);
});

test("MCP per-token write rate limit returns 429 with Retry-After while reads and other tokens stay unaffected", async () => {
  const proc = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/index.ts"], {
    env: { ...process.env, PORT: "0", DATABASE_PATH: ":memory:", MCP_WRITE_LIMIT_PER_MIN: "3" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [first] = await once(proc.stdout, "data");
  const port = /localhost:(\d+)/.exec(String(first))?.[1];
  assert.ok(port);
  const limitBase = `http://localhost:${port}`;

  try {
    const c = client(limitBase);
    assert.equal((await c("POST", "/api/signup", { username: "rl_alice", password: PW })).status, 200);
    const projectId = (await c<Snapshot>("GET", "/api/state")).body.projects[0]!.id;
    const tok1 = await createToken(c, "Claude 1", TOKEN_SCOPE_PRESETS.tasks);
    const tok2 = await createToken(c, "Claude 2", TOKEN_SCOPE_PRESETS.tasks);

    for (let i = 1; i <= 3; i++) {
      const r = await callTool(tok1.secret, "add_tasks", { projectId, tasks: [{ title: `Write ${i}` }] }, limitBase);
      assert.equal(r.status, 200);
      assert.equal(r.isError, false);
    }

    const blocked = await callTool(tok1.secret, "add_tasks", { projectId, tasks: [{ title: "Write 4" }] }, limitBase);
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);

    const readOk = await callTool(tok1.secret, "get_tasks", { projectId }, limitBase);
    assert.equal(readOk.status, 200);
    assert.equal(readOk.isError, false);

    const otherOk = await callTool(tok2.secret, "add_tasks", { projectId, tasks: [{ title: "From tok2" }] }, limitBase);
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
  const projectId = (await g<Snapshot>("GET", "/api/state")).body.projects[0]!.id;
  const tok = await createToken(g, "Cursor", TOKEN_SCOPE_PRESETS.tasks);

  const who = await callTool<{ user: { guest: boolean } }>(tok.secret, "whoami");
  assert.equal(who.isError, false);
  assert.equal(who.data.user.guest, true);

  const added = await callTool<{ tasks: { title: string; createdVia: string | null }[] }>(tok.secret, "add_tasks", {
    projectId,
    tasks: [{ title: "Guest MCP task" }],
  });
  assert.equal(added.isError, false);
  assert.equal(added.data.tasks[0]!.createdVia, "Cursor");
});

test("a task completed over MCP records which connection completed it, until it is reopened", async () => {
  const g = client(BASE);
  assert.equal((await g("POST", "/api/guest")).status, 200);
  const [project] = (await g<Snapshot>("GET", "/api/state")).body.projects;
  assert.ok(project);
  const tok = await createToken(g, "Claude Code", TOKEN_SCOPE_PRESETS.tasks);
  type ViaTask = { id: number; done: boolean; completedVia: string | null };

  const added = await callTool<{ tasks: ViaTask[] }>(tok.secret, "add_tasks", { projectId: project.id, tasks: [{ title: "Ship it" }] });
  const [task] = added.data.tasks;
  assert.ok(task);
  assert.equal(task.completedVia, null);

  const done = await callTool<ViaTask>(tok.secret, "update_task", { taskId: task.id, done: true });
  assert.equal(done.isError, false);
  const viaInState = async () => (await g<Snapshot>("GET", "/api/state")).body.tasks.find((t) => t.id === task.id)?.completedVia;
  assert.equal(await viaInState(), "Claude Code");

  // Editing a done task from the app keeps who completed it.
  assert.equal((await g("PATCH", `/api/tasks/${task.id}`, { title: "Ship it now" })).status, 200);
  assert.equal(await viaInState(), "Claude Code");

  // Reopened in the app, then completed in the app: no connection did it.
  const reopened = await g<{ completedVia: string | null }>("PATCH", `/api/tasks/${task.id}`, { done: false });
  assert.equal(reopened.body.completedVia, null);
  const appDone = await g<{ completedVia: string | null; done: boolean }>("PATCH", `/api/tasks/${task.id}`, { done: true });
  assert.equal(appDone.body.done, true);
  assert.equal(appDone.body.completedVia, null);
});
