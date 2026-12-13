import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiRequestError, UnauthorizedError } from "../web/src/lib/api.ts";
import type { OutboxOp } from "../web/src/lib/offline.ts";
import { Outbox } from "../web/src/lib/outbox.ts";

function fixture(seed: OutboxOp[] = []) {
  const ops = new Map(seed.map((op) => [op.opId, op]));
  const state = { online: false, pendingOps: seed.length, status: "" };
  const sent: OutboxOp[] = [];
  const rejected: string[] = [];
  const errors: unknown[] = [];
  const ids = new Map<number, number>();
  const deleting = new Set<number>();
  const hooks = {
    online: () => state.online,
    pendingCount: () => state.pendingOps,
    update: (patch: { pendingOps?: number; status?: "offline" }) => Object.assign(state, patch),
    resolve: (id: number) => ids.get(id) ?? id,
    deleting,
    async send(op: OutboxOp) {
      sent.push(op);
    },
    async reject(op: OutboxOp) {
      rejected.push(op.opId);
    },
    fail: (error: unknown) => errors.push(error),
  };
  const queue = new Outbox(hooks, {
    async list() {
      return [...ops.values()].sort((a, b) => a.createdAt - b.createdAt);
    },
    async put(op) {
      ops.set(op.opId, op);
    },
    async remove(id) {
      ops.delete(id);
    },
  });
  return { queue, state, hooks, ids, deleting, sent, rejected, errors, ops };
}

const creation: OutboxOp = {
  method: "POST",
  path: "/api/lists/3/tasks",
  opId: "create",
  tempTaskId: -1,
  body: { title: "Tea", clientOpId: "create", listId: 3, notes: "old" },
  createdAt: Date.UTC(2100, 0),
};

test("offline boot orders new edits after stored writes even if the clock moved backwards", async () => {
  const { queue, state, ids, hooks, sent, ops, deleting } = fixture([creation]);
  await queue.read();
  await Promise.all([
    queue.enqueue({ method: "PATCH", path: "/api/tasks/-1", body: { title: "Milk" } }, "edit"),
    queue.enqueue({ method: "DELETE", path: "/api/tasks/-1" }, "delete"),
  ]);
  assert.deepEqual(
    (await queue.read()).map((op) => op.createdAt),
    [creation.createdAt, creation.createdAt + 1, creation.createdAt + 2],
  );
  assert.equal(await queue.flush(), false);
  assert.equal(state.pendingOps, 3);
  state.online = true;
  hooks.send = async (op) => {
    sent.push(op);
    if (op.opId === "create") {
      ids.set(-1, 42);
      await queue.rewritePaths();
      assert.equal(ops.get("edit")?.path, "/api/tasks/42");
      assert.ok(deleting.has(42));
    }
  };
  assert.equal(await queue.flush(), true);
  assert.deepEqual(
    sent.map((op) => op.path),
    ["/api/projects/3/tasks", "/api/tasks/42", "/api/tasks/42"],
  );
  assert.deepEqual(sent[0]?.body, { title: "Tea", clientOpId: "create", projectId: 3 });
  assert.equal(state.pendingOps, 0);
  assert.equal(deleting.size, 0);
  assert.equal(queue.shouldQueue(), false);
});

test("a write queued while sending is picked up once, without parallel replay", async () => {
  const { queue, state, hooks, sent } = fixture([creation]);
  state.online = true;
  hooks.send = async (op) => {
    sent.push(op);
    if (op.opId !== "create") return;
    assert.ok(queue.shouldQueue());
    await queue.enqueue({ method: "PATCH", path: "/api/tasks/8" }, "second");
    assert.equal(await queue.flush(), false);
    assert.equal(sent.length, 1);
  };
  assert.equal(await queue.flush(), true);
  assert.deepEqual(
    sent.map((op) => op.opId),
    ["create", "second"],
  );
  assert.equal(state.pendingOps, 0);
});

test("interrupted replay keeps the same operation and clientOpId for the next attempt", async () => {
  const { queue, state, hooks, sent, ops, errors } = fixture([creation]);
  state.online = true;
  for (const error of [new TypeError("connection lost"), new UnauthorizedError()]) {
    state.status = "";
    hooks.send = async (op) => {
      sent.push(op);
      throw error;
    };
    assert.equal(await queue.flush(), false);
    assert.equal(state.status, error instanceof TypeError ? "offline" : "");
    assert.equal(state.pendingOps, 1);
    assert.deepEqual(ops.get("create"), creation);
  }
  hooks.send = async (op) => {
    sent.push(op);
  };
  assert.equal(await queue.flush(), true);
  assert.deepEqual(sent, [sent[0], sent[0], sent[0]]);
  assert.deepEqual(errors, []);
});

test("orphaned edits never send negative ids and leave no stale pending count", async () => {
  const { queue, state, sent, rejected } = fixture();
  for (const kind of ["tasks", "subtasks", "reminders"]) {
    await queue.enqueue({ method: "DELETE", path: `/api/${kind}/-3` }, kind);
  }
  state.online = true;
  assert.equal(await queue.flush(), false);
  assert.deepEqual(rejected, ["tasks", "subtasks", "reminders"]);
  assert.deepEqual(sent, []);
  assert.equal(state.pendingOps, 0);
  assert.equal(queue.shouldQueue(), false);
});

test("a retried deletion returning 404 is quiet, other rejections are reported without blocking later writes", async () => {
  const { queue, state, hooks, sent, errors } = fixture();
  await queue.enqueue({ method: "DELETE", path: "/api/tasks/3" }, "gone");
  await queue.enqueue({ method: "PATCH", path: "/api/tasks/4" }, "bad");
  await queue.enqueue({ method: "PATCH", path: "/api/tasks/5" }, "ok");
  const error = new ApiRequestError("Missing", 404);
  hooks.send = async (op) => {
    sent.push(op);
    if (op.opId !== "ok") throw error;
  };
  state.online = true;
  assert.equal(await queue.flush(), true);
  assert.deepEqual(errors, [error]);
  assert.deepEqual(
    sent.map((op) => op.opId),
    ["gone", "bad", "ok"],
  );
  assert.equal(state.pendingOps, 0);
});
