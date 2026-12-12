// The web store's offline outbox for actions on rows the server hasn't confirmed yet (promoting a
// subtask, adding a reminder) and for creations the server turns down: deterministic sessions in the
// simulated pages of test/model (see web-store-model.test.ts for the random ones).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Task, TaskReminder } from "../shared/types.ts";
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

test("several subtasks added at once while offline show at once and are sent as one add when the connection is back, also after a reload", async () => {
  for (const [name, task] of [["a confirmed task", false], ["a task created offline", true]] as const) {
    for (const reload of [false, true]) {
      const world = new World(0);
      await world.open();
      await world.serveAll();
      const session = new Session(world);
      if (!task) {
        await session.apply({ kind: "create", subtasks: 1 });
        await world.serveAll();
      }
      await session.apply({ kind: "offline" });
      if (task) await session.apply({ kind: "create", subtasks: 1 });
      const { api } = pageOf(world);
      const id = task ? -1 : 1;
      void api.actions.addSubtasksBulk(id, ["b1", "b2", "b3"]);
      await world.settle();
      assert.deepEqual(taskSummaries(world).client, ["T1 [T1.s1, b1, b2, b3] reminders:0"], `${name}: shown while offline`);
      assert.deepEqual(Array.from(api.shownToasts(), (t) => t.message), [], `${name}: no error`);
      const second = api.getState().tasks.get(id)?.subtasks[2];
      assert.ok(second, "a queued subtask");
      void api.actions.updateSubtask(id, second.id, { done: true }); // an edit on one of them waits behind the add
      await world.settle();
      if (reload) await session.apply({ kind: "reload" });
      await session.apply({ kind: "online" });
      await quiesce(world);
      const where = `${name}${reload ? ", after a reload" : ""}`;
      assert.deepEqual(taskSummaries(world).server, ["T1 [T1.s1, b1, b2, b3] reminders:0"], where);
      assert.deepEqual(taskSummaries(world).client, taskSummaries(world).server, where);
      assert.deepEqual(world.server.liveTasks()[0]?.subtasks.map((st) => st.done), [false, false, true, false], `${where}: the edit reached the right subtask`);
      assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], [], where);
    }
  }
});

test("several subtasks added at once whose answer was lost with the connection are sent again with their key and aren't added twice", async () => {
  const world = new World(0);
  await world.open();
  await world.serveAll();
  const session = new Session(world);
  await session.apply({ kind: "create", subtasks: 0 });
  await world.serveAll();
  const { api } = pageOf(world);
  void api.actions.addSubtasksBulk(1, ["b1", "b2"]);
  await world.settle();
  while (world.process()); // the server adds them; the answer is still on its way
  await world.goOffline(); // and is lost
  assert.deepEqual(taskSummaries(world).client, ["T1 [b1, b2] reminders:0"], "still on screen");
  await session.apply({ kind: "online" });
  await quiesce(world);
  assert.deepEqual(taskSummaries(world), { client: ["T1 [b1, b2] reminders:0"], server: ["T1 [b1, b2] reminders:0"] });
  assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
});

test("a queued op the server turns down shows the server's error; a deletion it says is already done stays quiet", async () => {
  const world = new World(0);
  await world.open();
  await world.serveAll();
  const session = new Session(world);
  await session.apply({ kind: "create", subtasks: 1 });
  await world.serveAll();
  await session.apply({ kind: "create", subtasks: 0 });
  await world.serveAll();
  await world.goOffline();
  const { api } = pageOf(world);
  const sub = api.getState().tasks.get(1)?.subtasks[0];
  assert.ok(sub);
  void api.actions.updateSubtask(1, sub.id, { done: true }); // sent later (with the completion of its task): the task is gone by then
  void api.actions.deleteTask(2); // sent later: it is gone already
  await world.settle();
  for (const path of ["/api/tasks/1", "/api/tasks/2"]) world.server.handle({ method: "DELETE", path, body: null }, world.clock.now); // deleted elsewhere
  await world.goOnline();
  await quiesce(world);
  const errors = Array.from(pageOf(world).api.shownToasts(), (t) => `${t.kind}:${t.message}`);
  assert.deepEqual(errors.filter((message) => message.startsWith("error")), ["error:Subtask not found", "error:Task not found"], "one per refused op, none for the deletion");
  assert.equal(pageOf(world).api.getState().pendingOps, 0, "nothing left queued");
});

/** A task with two reminders the server has confirmed, on a page that is open. */
async function worldWithReminders(): Promise<{ world: World; session: Session }> {
  const world = new World(0);
  await world.open();
  await world.serveAll();
  const session = new Session(world);
  await session.apply({ kind: "create", subtasks: 0 });
  await world.serveAll();
  const { actions } = pageOf(world).api;
  void actions.addReminder(1, { remindAt: 5_000_000_000_000 });
  void actions.addReminder(1, { remindAt: 5_000_000_100_000 });
  await world.settle();
  await world.serveAll();
  return { world, session };
}

/** The reminders of the first task as "id@time", on the page and on the server. */
function reminderTimes(world: World): { client: string[]; server: string[] } {
  const times = (task?: Task) => (task?.reminders ?? []).map((r) => `${r.id < 0 ? "temp" : r.id}@${r.remindAt}`).sort();
  return { client: times([...pageOf(world).api.getState().tasks.values()][0]), server: times(world.server.liveTasks()[0]) };
}

/** The reminders of a task on the page. */
function remindersOf(world: World, taskId: number): TaskReminder[] {
  return pageOf(world).api.getState().tasks.get(taskId)?.reminders ?? [];
}

/** The kinds of the toasts shown on the page (errors, successes). */
function toastKinds(world: World): string[] {
  return Array.from(pageOf(world).api.shownToasts(), (t) => t.kind);
}

test("deleting and snoozing a reminder offline show at once and are sent when the connection is back, also after a reload", async () => {
  for (const reload of [false, true]) {
    const { world, session } = await worldWithReminders();
    const { api } = pageOf(world);
    const [first, second] = remindersOf(world, 1);
    assert.ok(first && second, "two confirmed reminders");
    await session.apply({ kind: "offline" });
    void api.actions.deleteReminder(first.id);
    void api.actions.snoozeReminder(second.id, 30);
    await world.settle();
    const shown = remindersOf(world, 1);
    assert.deepEqual(shown.map((r) => r.id), [second.id], "the deleted one is gone at once");
    assert.ok(Number(shown[0]?.remindAt) < second.remindAt, "the snoozed one moved at once");
    assert.deepEqual(toastKinds(world), ["success"], "only the snooze confirmation, no error");
    if (reload) await session.apply({ kind: "reload" });
    await session.apply({ kind: "online" });
    await quiesce(world);
    const times = reminderTimes(world);
    assert.equal(times.server.length, 1, reload ? "after a reload" : "");
    assert.ok(Number(times.server[0]?.split("@")[1]) < second.remindAt, "snoozed on the server");
    assert.deepEqual(times.client, times.server);
    assert.ok(!toastKinds(world).includes("error"));
    assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
  }
});

test("a reminder added offline can be snoozed or deleted before it is sent: those wait behind its add and get its real id", async () => {
  for (const reload of [false, true]) {
    const world = new World(0);
    await world.open();
    await world.serveAll();
    const session = new Session(world);
    await session.apply({ kind: "offline" });
    await session.apply({ kind: "create", subtasks: 0 });
    const { api } = pageOf(world);
    void api.actions.addReminder(-1, { remindAt: 5_000_000_000_000 });
    void api.actions.addReminder(-1, { remindAt: 5_000_000_100_000 });
    await world.settle();
    const [kept, dropped] = remindersOf(world, -1);
    assert.ok(kept && dropped && kept.id < 0 && dropped.id < 0, "both show at once with temporary ids");
    void api.actions.snoozeReminder(kept.id, 45);
    void api.actions.deleteReminder(dropped.id);
    await world.settle();
    assert.equal(remindersOf(world, -1).length, 1, "the deleted one is gone at once");
    assert.deepEqual(toastKinds(world), ["success"], "no error");
    if (reload) await session.apply({ kind: "reload" });
    await session.apply({ kind: "online" });
    await quiesce(world);
    const times = reminderTimes(world);
    assert.equal(times.server.length, 1, reload ? "after a reload" : "");
    assert.ok(Number(times.server[0]?.split("@")[1]) < 5_000_000_000_000, "snoozed, not the time it was added with");
    assert.deepEqual(times.client, times.server);
    assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
  }
});

test("a snooze or deletion whose answer was lost with the connection is sent again without applying twice or showing an error", async () => {
  const { world, session } = await worldWithReminders();
  const { api } = pageOf(world);
  const [first, second] = remindersOf(world, 1);
  assert.ok(first && second);
  void api.actions.snoozeReminder(first.id, 30);
  void api.actions.deleteReminder(second.id);
  await world.settle();
  while (world.process()); // the server applies both; the answers are still on their way
  const snoozedAt = world.server.liveTasks()[0]?.reminders[0]?.remindAt;
  await world.goOffline(); // and are lost
  await world.clock.advance(60_000);
  await session.apply({ kind: "online" });
  await quiesce(world);
  assert.deepEqual(reminderTimes(world).server, [`${first.id}@${snoozedAt}`], "snoozed once, at the first time");
  assert.deepEqual(reminderTimes(world).client, reminderTimes(world).server);
  assert.ok(!toastKinds(world).includes("error"), "the retried deletion's 404 is quiet");
  assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
});

test("a queued snooze the server turns down shows its error and leaves the reminder as the server has it", async () => {
  const { world, session } = await worldWithReminders();
  const { api } = pageOf(world);
  const [first] = remindersOf(world, 1);
  assert.ok(first);
  await session.apply({ kind: "offline" });
  void api.actions.snoozeReminder(first.id, 30);
  await world.settle();
  world.server.handle({ method: "DELETE", path: `/api/reminders/${first.id}`, body: null }, world.clock.now); // deleted elsewhere
  await session.apply({ kind: "online" });
  await quiesce(world);
  assert.deepEqual(Array.from(pageOf(world).api.shownToasts(), (t) => t.message).filter((m) => m === "Reminder not found"), ["Reminder not found"]);
  assert.deepEqual(reminderTimes(world), { client: [`${first.id + 1}@5000000100000`], server: [`${first.id + 1}@5000000100000`] });
});
