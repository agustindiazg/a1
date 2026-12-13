import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { Snapshot, Task } from "../shared/types.ts";
import { mcpTool, newAccount, startServer, subscribe, type TestServer } from "./helpers.ts";

let server: TestServer;
before(async () => {
  server = await startServer();
});
after(() => server.stop());

async function clients(username: string) {
  const account = await newAccount(server.base, username);
  const token = await account.c<{ secret: string }>("POST", "/api/tokens", {
    name: "Agent",
    scopes: ["read", "projects:write", "tasks:write", "sharing"],
  });
  const tool = mcpTool(server.base, token.body.secret);
  const state = async () => (await account.c<Snapshot>("GET", "/api/state")).body;
  return { ...account, tool, state };
}

test("project edits preserve personal preferences across HTTP and MCP", async () => {
  const { c, projectId, tool, state } = await clients("prefs_across");
  const path = `/api/projects/${projectId}`;
  assert.equal((await c("PATCH", path + "/prefs", { completed: "hide", push: true })).status, 200);
  const update = await tool("update_project", { projectId, color: "green", archived: true, muted: true });
  assert.equal(update.isError, false, update.text);
  const prefs = await c("PATCH", path + "/prefs", { muted: false });
  assert.deepEqual(prefs.body, { completed: "hide", push: true, archived: true });
  assert.equal((await tool("rename_project", { projectId, name: "  Trips  " })).isError, false);
  assert.equal((await tool("rename_project", { projectId })).isError, true);
  assert.equal(
    (await tool("update_project", { projectId, name: "Bad", color: "invalid", archived: false })).isError,
    true,
  );
  const snapshot = await state();
  assert.equal(snapshot.projects[0]?.name, "Trips");
  assert.equal(snapshot.projects[0].color, "green");
  assert.deepEqual(snapshot.prefs[projectId], prefs.body);
});

test("HTTP and MCP create the same task details, including private offset reminders", async () => {
  const { c, projectId, tool, id, username, state } = await clients("task_across");
  const input = {
    title: "Flight",
    dueDate: "2035-04-12",
    dueTime: "14:30",
    dueTz: "UTC",
    priority: 2,
    tags: ["Travel", "travel"],
    subtasks: [{ title: "Check in", done: true }],
    reminders: [{ offsetMinutes: 30 }],
  };
  const created = await c<Task>("POST", `/api/projects/${projectId}/tasks`, { ...input, assignedTo: id });
  assert.equal(created.status, 201);
  const added = await tool("add_tasks", { projectId, tasks: [{ ...input, assignedTo: "@" + username }] });
  assert.equal(added.isError, false, added.text);
  const peer = await clients("task_peer");
  const shared = await tool("share_project", { projectId, username: "@" + peer.username });
  assert.equal(shared.isError, false, shared.text);
  const peerTasks = (await peer.state()).tasks.filter((task) => task.projectId === projectId);
  assert.deepEqual(
    peerTasks.map((task) => task.reminders),
    [[], []],
  );
  const { tasks } = await state();
  assert.equal(tasks.length, 2);
  for (const task of tasks) {
    assert.equal(task.assignedTo, id);
    assert.equal(task.priority, 2);
    assert.deepEqual(task.tags, ["Travel"]);
    assert.equal(task.subtasks[0]?.done, true);
    assert.equal(task.reminders[0]?.remindAt, Date.parse("2035-04-12T14:00:00Z"));
  }
});

test("a denied MCP batch rolls back preceding changes, including the next occurrence", async (t) => {
  const { c, projectId, tool, state } = await clients("batch_across");
  const other = await newAccount(server.base, "batch_other");
  const { body: task } = await c<Task>("POST", `/api/projects/${projectId}/tasks`, {
    title: "Daily",
    dueDate: "2035-04-12",
    recurrence: { freq: "daily", interval: 1, mode: "schedule" },
  });
  const beforeEdit = await state();
  const stream = await subscribe(server.base, c.cookie);
  t.after(() => stream.close());
  const result = await tool("update_tasks", {
    updates: [
      { taskId: task.id, done: true, addTags: ["finished"] },
      { taskId: task.id, projectId: other.projectId },
    ],
  });
  assert.equal(result.isError, true);
  assert.match(result.text, /Project not found/);
  assert.deepEqual((await state()).tasks, beforeEdit.tasks);
  assert.equal((await tool("update_task", { taskId: task.id, done: true })).isError, false);
  // The successful edit is a barrier on the same stream. The failed batch must never be visible.
  await stream.next("tasks-batch", (event) => event.tasks.some((item) => item.id === task.id && item.done));
  assert.doesNotMatch(stream.raw(), /finished/);
  assert.equal((await state()).tasks.length, 2);
});
