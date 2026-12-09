// The web store's offline outbox for actions on rows the server hasn't confirmed yet (promoting a
// subtask, adding a reminder) and for creations the server turns down: deterministic sessions in the
// simulated pages of test/model (see web-store-model.test.ts for the random ones).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Task } from "../shared/types.ts";
import { convergenceProblems, invariantProblems, quiesce, requestProblems } from "./model/checks.ts";
import { Session, type Op } from "./model/scenario.ts";
import { World } from "./model/world.ts";

/** The page of a world that is open. */
function pageOf(world: World): NonNullable<World["page"]> {
  assert.ok(world.page, "an open page");
  return world.page;
}

/** Each task on the page and on the server as "title [subtasks] reminders:n". */
function taskSummaries(world: World): { client: string[]; server: string[] } {
  const line = (task: Task) => `${task.title} [${task.subtasks.map((st) => st.title).join(", ")}] reminders:${task.reminders.length}`;
  const byTitle = (a: string, b: string) => a.localeCompare(b);
  return { client: [...pageOf(world).api.getState().tasks.values()].map(line).sort(byTitle), server: [...world.server.liveTasks()].map(line).sort(byTitle) };
}

test("promoting a subtask and adding a reminder to a task that waits for its creation are queued behind it, with the real ids, instead of failing as offline", async () => {
  for (const reload of [false, true]) {
    const world = new World(0);
    await world.open();
    await world.serveAll();
    const session = new Session(world);
    for (const op of [{ kind: "offline" }, { kind: "create", subtasks: 2 }, { kind: "addSubtask", pick: 0 }] satisfies Op[]) await session.apply(op);
    const { api } = pageOf(world);
    const [made, , added] = api.getState().tasks.get(-1)?.subtasks ?? [];
    assert.ok(made && added, "a task with subtasks of its own and one added");
    void api.actions.promoteSubtask(-1, made.id); // made with the task
    void api.actions.promoteSubtask(-1, added.id); // added later, still queued itself
    void api.actions.addReminder(-1, { remindAt: 5_000_000_000_000 });
    await world.settle();
    assert.deepEqual(Array.from(api.shownToasts(), (t) => t.message), [], "no error");
    if (reload) await session.apply({ kind: "reload" });
    await session.apply({ kind: "online" });
    await quiesce(world);
    const summaries = taskSummaries(world);
    assert.deepEqual(summaries.server, ["T1 [T1.s2] reminders:1", "T1.s1 [] reminders:0", "T1.s3 [] reminders:0"], reload ? "after a reload" : "");
    assert.deepEqual(summaries.client, summaries.server);
    assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
  }
});

test("promoting a subtask and adding a reminder on a confirmed task while offline are queued and sent when the connection is back", async () => {
  const world = new World(0);
  await world.open();
  await world.serveAll();
  const session = new Session(world);
  await session.apply({ kind: "create", subtasks: 2 });
  await world.serveAll();
  await session.apply({ kind: "offline" });
  const { api } = pageOf(world);
  const sub = api.getState().tasks.get(1)?.subtasks[0];
  assert.ok(sub);
  void api.actions.promoteSubtask(1, sub.id);
  void api.actions.addReminder(1, { remindAt: 5_000_000_000_000 });
  await world.settle();
  assert.deepEqual(Array.from(api.shownToasts(), (t) => t.message), [], "no error");
  await session.apply({ kind: "online" });
  await quiesce(world);
  const summaries = taskSummaries(world);
  assert.deepEqual(summaries.server, ["T1 [T1.s2] reminders:1", "T1.s1 [] reminders:0"]);
  assert.deepEqual(summaries.client, summaries.server);
  assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
});

test("a reminder queued for a task whose creation the server turns down is dropped, not sent with a temporary id", async () => {
  const world = new World(0);
  await world.open();
  await world.serveAll();
  await world.goOffline();
  const { api } = pageOf(world);
  void api.actions.addTask(99, "T1"); // a list the server doesn't have: it answers 400
  await world.settle();
  const temp = [...api.getState().tasks.keys()].find((id) => id < 0);
  assert.ok(temp, "the task shows while offline");
  void api.actions.addReminder(temp, { remindAt: 5_000_000_000_000 });
  await world.settle();
  await world.goOnline();
  await quiesce(world);
  assert.deepEqual(taskSummaries(world), { client: [], server: [] });
  assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
});

test("a task made offline whose creation the server turns down goes from the screen, with what was queued behind it, and the error is shown", async () => {
  for (const reload of [false, true]) {
    const world = new World(0);
    await world.open();
    await world.serveAll();
    await world.goOffline();
    const { api } = pageOf(world);
    void api.actions.addTask(99, "T1", { subtasks: ["made"] }); // a list the server doesn't have: it answers 400
    await world.settle();
    const temp = [...api.getState().tasks.keys()].find((id) => id < 0);
    assert.ok(temp !== undefined, "the task shows while offline");
    void api.actions.addSubtask(temp, "added");
    await world.settle();
    const [made, added] = api.getState().tasks.get(temp)?.subtasks ?? [];
    assert.ok(made && added);
    void api.actions.updateTask(temp, { title: "renamed" });
    void api.actions.updateSubtask(temp, made.id, { done: true });
    void api.actions.updateSubtask(temp, added.id, { title: "added, renamed" });
    void api.actions.addReminder(temp, { remindAt: 5_000_000_000_000 });
    await world.settle();
    if (reload) await world.open();
    await world.goOnline();
    await quiesce(world);
    const after = pageOf(world).api;
    assert.equal(after.getState().tasks.size, 0, reload ? "gone, after a reload too" : "gone");
    assert.equal(after.getState().pendingOps, 0, "nothing left queued");
    assert.deepEqual(world.server.liveTasks().length, 0);
    assert.ok(Array.from(after.shownToasts()).some((t) => t.message === "Bad task"), "the server's reason is shown");
    assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
  }
});
