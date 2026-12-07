// REST PATCH /api/tasks/:id and the MCP update tools share one implementation (applyTaskUpdate).
// These pin the few places where the two surfaces are meant to differ, so the shared code keeps them.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Task } from "../shared/types.ts";
import { asToken, newAccount, startServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => {
  srv = await startServer();
});
after(() => srv.stop());

async function setup(username: string) {
  const alice = await newAccount(srv.base, username);
  const tok = await alice.c<{ secret: string }>("POST", "/api/tokens", { name: "Agent", scopes: ["read", "tasks:write"] });
  const created = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Pinned" });
  const callTool = async (name: string, args: Record<string, unknown>) => {
    const res = await asToken(srv.base, tok.body.secret)("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const body = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
    return { isError: Boolean(body.result.isError), text: body.result.content[0]?.text ?? "" };
  };
  return { alice, task: created.body, callTool };
}

test("REST takes position and only numeric assignees; projectId < 1 is a missing project", async () => {
  const { alice, task } = await setup("upd_rest");
  const moved = await alice.c<Task>("PATCH", `/api/tasks/${task.id}`, { position: 7.5 });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.position, 7.5);
  assert.equal((await alice.c("PATCH", `/api/tasks/${task.id}`, { position: "x" })).status, 400);
  assert.equal((await alice.c("PATCH", `/api/tasks/${task.id}`, { projectId: 0 })).status, 404);
  assert.equal((await alice.c("PATCH", `/api/tasks/${task.id}`, { projectId: "abc" })).status, 400);
  assert.equal((await alice.c("PATCH", `/api/tasks/${task.id}`, { assignedTo: "upd_rest" })).status, 400);
  const assigned = await alice.c<Task>("PATCH", `/api/tasks/${task.id}`, { assignedTo: alice.id });
  assert.equal(assigned.body.assignedTo, alice.id);
});

test("MCP takes usernames as assignees, rejects projectId < 1, and ignores position", async () => {
  const { alice, task, callTool } = await setup("upd_mcp");
  const me = await callTool("update_task", { taskId: task.id, assignedTo: "@upd_mcp" });
  assert.equal(me.isError, false, me.text);
  const zero = await callTool("update_task", { taskId: task.id, projectId: 0 });
  assert.equal(zero.isError, true);
  assert.match(zero.text, /Invalid projectId/);
  assert.equal((await callTool("update_task", { taskId: task.id, position: 99 })).isError, false);
  const { body } = await alice.c<{ tasks: Task[] }>("GET", "/api/state");
  const after = body.tasks.find((t) => t.id === task.id);
  assert.equal(after?.assignedTo, alice.id);
  assert.equal(after?.position, task.position);
});
