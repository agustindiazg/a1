// Temporary ids (rows made on this device, not yet confirmed by the server): what a snapshot may keep,
// and how an action on an unconfirmed row waits for the server instead of sending a temporary id.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createTempIds, isServerId, isTempId, keepPendingRows, mergeSnapshotTasks, tempIdViolations, toServerId } from "../web/src/lib/temp-ids.ts";
import type { Task } from "../shared/types.ts";

function task(id: number, title = `Task ${id}`): Task {
  return {
    id, projectId: 1, title, done: false, position: 1, dueDate: null, dueTime: null, dueTz: null, priority: 0, recurrence: null,
    subtasks: [], reminders: [], assignedTo: null, noteId: null, createdBy: 1, completedBy: null, createdVia: null, completedVia: null, createdAt: 1, updatedAt: 1,
  };
}
const ids = (m: ReadonlyMap<number, Task>) => [...m.keys()];

test("a task with a temporary id that nothing will confirm is dropped when a snapshot arrives", () => {
  // The ghost: cached while its creation was on its way, so it comes back from the cache on every reload.
  const current = new Map([[-1, task(-1, "Ghost me")]]);
  assert.deepEqual(ids(mergeSnapshotTasks([task(7, "Ghost me")], current, new Set())), [7]);
});

test("a cached snapshot's own temporary-id tasks are dropped too, unless the outbox still has them", () => {
  const cached = [task(-1, "cached mid-flight"), task(-2, "still queued"), task(5)];
  assert.deepEqual(ids(mergeSnapshotTasks(cached, new Map(), new Set([-2]))), [-2, 5]);
});

test("a temporary-id task whose creation is queued or in flight survives a snapshot", () => {
  const current = new Map([[-1, task(-1)], [-2, task(-2)], [-3, task(-3)]]);
  const merged = mergeSnapshotTasks([task(7)], current, new Set([-1, -3]));
  assert.deepEqual(ids(merged).sort((a, b) => a - b), [-3, -1, 7]);
});

test("the server's version of a task wins over the local one with the same id", () => {
  const merged = mergeSnapshotTasks([task(7, "from server")], new Map([[7, task(7, "local")]]), new Set());
  assert.equal(merged.get(7)?.title, "from server");
});

test("a cached task keeps only the temporary-id subtasks something will still confirm", () => {
  // cachedTempSubtask: a subtask cached while its creation was on its way came back on every reload.
  const sub = (id: number) => ({ id, taskId: 7, title: `Sub ${id}`, done: false, position: 1 });
  const cached = { ...task(7), subtasks: [sub(3), sub(-4), sub(-5)] };
  const merged = mergeSnapshotTasks([cached], new Map(), new Set([-5]));
  assert.deepEqual(merged.get(7)?.subtasks.map((st) => st.id), [3, -5]);
  const clean = task(8);
  assert.equal(mergeSnapshotTasks([clean], new Map(), new Set()).get(8), clean, "a task without leftovers is kept as is");
});

const sub = (id: number, title: string, taskId = 7) => ({ id, taskId, title, done: false, position: 1 });

test("a copy of a task from the server keeps the subtasks added here that it hasn't answered yet", () => {
  // The subtask was added to a task whose creation was still on its way: the copy of the task that
  // comes back (the creation's answer, a live event, a snapshot) was made before it.
  const mine = { ...task(7), subtasks: [sub(3, "old"), sub(-4, "new", -2)] };
  const merged = keepPendingRows(task(7), mine, new Set([-4]));
  assert.deepEqual(merged.subtasks.map((st) => [st.id, st.title, st.taskId]), [[-4, "new", 7]]);
  const snapshot = mergeSnapshotTasks([{ ...task(7), subtasks: [sub(3, "old")] }], new Map([[7, mine]]), new Set([-4])).get(7);
  assert.deepEqual(snapshot?.subtasks.map((st) => st.id), [3, -4]);
});

test("a pending subtask goes once the server's copy has it, and nothing changes when none is pending", () => {
  const mine = { ...task(7), subtasks: [sub(3, "old"), sub(-4, "new")] };
  const answered = { ...task(7), subtasks: [sub(3, "old"), sub(9, "new")] };
  assert.equal(keepPendingRows(answered, mine, new Set([-4])), answered);
  const bare = task(7);
  assert.equal(keepPendingRows(bare, mine, new Set()), bare, "a temporary subtask nothing will confirm is not kept");
  const plain = task(8);
  assert.equal(keepPendingRows(plain, undefined, new Set([-4])), plain);
  assert.equal(keepPendingRows(plain, task(8), new Set([-4])), plain);
});

test("isTempId: ids below zero are temporary", () => {
  assert.deepEqual([-1, 0, 5].map(isTempId), [true, false, false]);
});

test("temporary ids are unique and negative", () => {
  const temp = createTempIds();
  const made = [temp.next(), temp.next(), temp.next()];
  assert.equal(new Set(made).size, 3);
  assert.ok(made.every(isTempId));
});

test("an action on a row whose creation is in flight waits, then uses the real id", async () => {
  const temp = createTempIds();
  const id = temp.next();
  temp.track(id);
  assert.deepEqual([...temp.unsynced()], [id]);
  let sentTo: number | null | undefined;
  const action = temp.whenConfirmed(id).then((target) => { sentTo = target; });
  await Promise.resolve();
  assert.equal(sentTo, undefined, "nothing is sent while the creation is in flight");
  temp.settle(id, toServerId(42));
  await action;
  assert.equal(sentTo, 42);
  assert.equal(temp.resolve(id), 42);
  assert.deepEqual([...temp.unsynced()], []);
});

test("every waiting action is woken, in order, and later ones are not held at all", async () => {
  const temp = createTempIds();
  const id = temp.next();
  temp.track(id);
  const order: string[] = [];
  const first = temp.whenConfirmed(id).then((t) => order.push(`first:${t}`));
  const second = temp.whenConfirmed(id).then((t) => order.push(`second:${t}`));
  temp.settle(id, toServerId(9));
  await Promise.all([first, second]);
  assert.deepEqual(order, ["first:9", "second:9"]);
  assert.equal(await temp.whenConfirmed(id), 9);
});

test("a row that was refused is dropped by whoever waited for it", async () => {
  const temp = createTempIds();
  const id = temp.next();
  temp.track(id);
  const waiter = temp.whenConfirmed(id);
  temp.rejected(id);
  assert.equal(await waiter, null);
});

test("a creation queued for later sends the waiting action on with the temporary id, to be queued behind it", async () => {
  const temp = createTempIds();
  const id = temp.next();
  temp.track(id);
  const waiter = temp.whenConfirmed(id);
  temp.queued(id);
  assert.equal(await waiter, id);
  assert.equal(temp.resolve(id), id);
});

test("a queued creation stays unsynced until it is confirmed, and its id is never handed out again", () => {
  const temp = createTempIds();
  temp.queued(-5); // restored from the outbox of an earlier session
  assert.deepEqual([...temp.unsynced()], [-5]);
  assert.equal(temp.next(), -6);
  temp.settle(-5, toServerId(70));
  assert.deepEqual([...temp.unsynced()], []);
  temp.queued(-8);
  temp.rejected(-8);
  assert.deepEqual([...temp.unsynced()], []);
});

test("real ids and temporary ids nobody is creating pass straight through", async () => {
  const temp = createTempIds();
  assert.equal(await temp.whenConfirmed(12), 12);
  assert.equal(await temp.whenConfirmed(-99), -99);
});

test("clearing (sign-out) drops whoever waited and forgets the mapping", async () => {
  const temp = createTempIds();
  const id = temp.next();
  temp.track(id);
  const pending = temp.whenConfirmed(id);
  const other = temp.next();
  temp.track(other);
  temp.settle(other, toServerId(3));
  temp.clear();
  assert.equal(await pending, null);
  assert.equal(temp.resolve(other), other);
});

test("ids from the server are checked: above zero, never a temporary or zero id", () => {
  assert.equal(toServerId(7), 7);
  assert.throws(() => toServerId(-1), RangeError);
  assert.throws(() => toServerId(0), RangeError);
  assert.deepEqual([-1, 0, 5].map(isServerId), [false, false, true]);
});

test("invariant: a temporary-id task or subtask must still be on its way to the server", () => {
  const withSub = (id: number, subId: number): Task => ({ ...task(id), subtasks: [{ id: subId, taskId: id, title: "sub", done: false, position: 1024 }] });
  // All good: a real task, an in-flight task with its subtask, a real task with an in-flight subtask.
  assert.deepEqual(tempIdViolations([task(5), withSub(-1, -2), withSub(6, -3)], new Set([-1, -3])), []);
  // The ghost of SAM-4 (a temporary task nothing will confirm) and an orphaned temporary subtask.
  const found = tempIdViolations([task(-4, "Ghost me"), withSub(6, -5)], new Set());
  assert.equal(found.length, 2);
  assert.match(found[0] ?? "", /task -4 \("Ghost me"\) has a temporary id/);
  assert.match(found[1] ?? "", /subtask -5 .* of task 6/);
});

test("rows settled together wake whoever waited on any of them in the order they started waiting", async () => {
  const temp = createTempIds();
  const task = temp.next();
  const sub = temp.next();
  temp.track(task);
  temp.track(sub);
  const woke: string[] = [];
  const subEdit = temp.whenConfirmed(sub).then(() => woke.push("subtask edit"));
  const taskDelete = temp.whenConfirmed(task).then(() => woke.push("task deletion"));
  temp.together(() => {
    temp.settle(task, toServerId(1));
    temp.settle(sub, toServerId(2));
  });
  await Promise.all([subEdit, taskDelete]);
  assert.deepEqual(woke, ["subtask edit", "task deletion"]);
});

const rem = (id: number, remindAt: number, offsetMinutes: number | null = null) => ({ id, taskId: 7, offsetMinutes, remindAt, sentAt: null });

test("a copy of a task from the server keeps the reminders added here that it hasn't answered yet, and drops them once it has them", () => {
  const mine = { ...task(7), reminders: [rem(3, 100), rem(-5, 200), rem(-6, 300, 15)] };
  const stale = { ...task(7), reminders: [rem(3, 100)] };
  assert.deepEqual(keepPendingRows(stale, mine, new Set([-5, -6])).reminders.map((r) => r.id), [3, -5, -6]);
  const answered = { ...task(7), reminders: [rem(3, 100), rem(9, 200), rem(10, 999, 15)] };
  assert.equal(keepPendingRows(answered, mine, new Set([-5, -6])), answered, "the server's copy of each one replaces the temporary one");
  assert.deepEqual(keepPendingRows(stale, mine, new Set()).reminders.map((r) => r.id), [3], "one nothing will confirm is not kept");
});
