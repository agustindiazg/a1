// Model-based property tests of the web store: the real web/src/lib/store.ts, bundled and run in
// simulated pages (test/model), against a reference model of the server. Random sessions create,
// rename, check and delete tasks, add and check subtasks, press Undo, go offline and online, reload,
// and get the server's answers late or out of order. Deterministic: fixed seed, virtual time, seeded
// ids. A failure prints the shrunk session; replay one with `examples`. Explore more with
//   A1_MODEL_SEED=<n> A1_MODEL_RUNS=<n> node --test test/web-store-model.test.ts
//
// KNOWN below: the real bugs these properties found, shrunk; they stay as examples so they can't come
// back. A new known failure can run as `todo` (reports, doesn't fail `npm test`) until it is fixed.
import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import type { Task } from "../shared/types.ts";
import { convergenceProblems, intentProblems, invariantProblems, quiesce, requestProblems } from "./model/checks.ts";
import { opArb, Session, type Op } from "./model/scenario.ts";
import { World } from "./model/world.ts";

const SEED = Number(process.env["A1_MODEL_SEED"] ?? 20261208);
const RUNS = Number(process.env["A1_MODEL_RUNS"] ?? 150);

type Case = { ops: Op[]; uuidSeed: number };
type Checker = (world: World, session: Session) => string[];

const cases = fc.record({ ops: fc.array(opArb, { minLength: 4, maxLength: 40, size: "medium" }), uuidSeed: fc.nat() });
const without = (...kinds: Op["kind"][]) => cases.map(({ ops, uuidSeed }) => ({ ops: ops.filter((op) => !kinds.includes(op.kind)), uuidSeed }));

async function play({ ops, uuidSeed }: Case): Promise<{ world: World; session: Session }> {
  const world = new World(uuidSeed);
  await world.open();
  await world.serveAll();
  const session = new Session(world);
  for (const op of ops) await session.apply(op);
  await quiesce(world);
  return { world, session };
}

function holds(arb: fc.Arbitrary<Case>, checker: Checker, examples: Case[] = []): Promise<void> {
  const property = fc.asyncProperty(arb, async (c) => {
    const { world, session } = await play(c);
    const problems = checker(world, session);
    if (problems.length > 0) throw new Error(problems.join("\n"));
  });
  return fc.assert(property, { seed: SEED, numRuns: RUNS, examples: examples.map((e) => [e]) });
}

/** The minimal sessions the properties shrank to for each known bug (uuidSeed fixes the outbox's id order). */
const KNOWN = {
  sameMsOutboxOrder: { ops: [{ kind: "create", subtasks: 0 }, { kind: "delete", pick: 0 }, { kind: "offline" }, { kind: "process" }, { kind: "create", subtasks: 0 }], uuidSeed: 896804705 },
  queuedWhileOnline: { ops: [{ kind: "create", subtasks: 0 }, { kind: "offline" }, { kind: "online" }, { kind: "delete", pick: 0 }], uuidSeed: 0 },
  directWriteOvertakesOutbox: {
    ops: [{ kind: "create", subtasks: 0 }, { kind: "process" }, { kind: "offline" }, { kind: "delete", pick: 7 }, { kind: "online" }, { kind: "create", subtasks: 0 }, { kind: "check", pick: 0, done: false }, { kind: "undo" }],
    uuidSeed: 0,
  },
  staleRollback: {
    ops: [{ kind: "create", subtasks: 0 }, { kind: "process" }, { kind: "delete", pick: 0 }, { kind: "addSubtask", pick: 0 }, { kind: "respond", pick: 0 }, { kind: "serve" }, { kind: "addSubtask", pick: 0 }, { kind: "serve" }],
    uuidSeed: 0,
  },
  cachedTempSubtask: { ops: [{ kind: "create", subtasks: 0 }, { kind: "serve" }, { kind: "addSubtask", pick: 0 }, { kind: "wait", ms: 1000 }, { kind: "reload" }], uuidSeed: 0 },
  subtaskAddedWhileCreating: {
    ops: [{ kind: "create", subtasks: 0 }, { kind: "addSubtask", pick: 3 }, { kind: "checkSubtask", pick: 1, sub: 1, done: true }, { kind: "create", subtasks: 1 }, { kind: "serve" }, { kind: "create", subtasks: 2 }, { kind: "check", pick: 2, done: false }],
    uuidSeed: 0,
  },
  lostAnswerRetriedOverLaterEdit: {
    ops: [{ kind: "create", subtasks: 0 }, { kind: "check", pick: 1, done: true }, { kind: "online" }, { kind: "check", pick: 6, done: false }, { kind: "create", subtasks: 0 }, { kind: "process" }, { kind: "online" }, { kind: "respond", pick: 3 }, { kind: "serve" }, { kind: "process" }, { kind: "serve" }, { kind: "serve" }, { kind: "process" }, { kind: "serve" }, { kind: "offline" }],
    uuidSeed: 0,
  },
  queuedCreationSubtaskIdsReused: { ops: [{ kind: "create", subtasks: 2 }, { kind: "offline" }, { kind: "reload" }, { kind: "create", subtasks: 2 }], uuidSeed: 0 },
  answerRevivesDeletedTask: {
    ops: [{ kind: "create", subtasks: 2 }, { kind: "process" }, { kind: "check", pick: 5, done: true }, { kind: "respond", pick: 2 }, { kind: "delete", pick: 7 }, { kind: "serve" }, { kind: "edit", pick: 3 }, { kind: "process" }, { kind: "respond", pick: 4 }, { kind: "undo" }],
    uuidSeed: 0,
  },
  waitedEditOvertaken: { ops: [{ kind: "create", subtasks: 0 }, { kind: "edit", pick: 0 }, { kind: "process" }, { kind: "edit", pick: 1 }], uuidSeed: 0 },
  subtaskEditOvertakenWhileWaiting: {
    ops: [{ kind: "online" }, { kind: "create", subtasks: 0 }, { kind: "serve" }, { kind: "addSubtask", pick: 4 }, { kind: "process" }, { kind: "checkSubtask", pick: 7, sub: 1, done: false }, { kind: "serve" }, { kind: "process" }, { kind: "checkSubtask", pick: 1, sub: 0, done: true }],
    uuidSeed: 0,
  },
  subtaskEditOvertakenAfterLostAnswer: {
    ops: [{ kind: "create", subtasks: 0 }, { kind: "process" }, { kind: "addSubtask", pick: 6 }, { kind: "checkSubtask", pick: 3, sub: 2, done: false }, { kind: "respond", pick: 0 }, { kind: "create", subtasks: 1 }, { kind: "create", subtasks: 1 }, { kind: "process" }, { kind: "serve" }, { kind: "checkSubtask", pick: 7, sub: 0, done: true }],
    uuidSeed: 0,
  },
  subtaskEditLostToDeleteThenUndo: { ops: [{ kind: "create", subtasks: 0 }, { kind: "addSubtask", pick: 6 }, { kind: "serve" }, { kind: "checkSubtask", pick: 1, sub: 3, done: true }, { kind: "delete", pick: 4 }, { kind: "process" }, { kind: "serve" }, { kind: "serve" }, { kind: "respond", pick: 1 }, { kind: "undo" }], uuidSeed: 0 },
  subtaskEditQueuedAfterDeleteThenUndo: { ops: [{ kind: "create", subtasks: 1 }, { kind: "checkSubtask", pick: 0, sub: 1, done: true }, { kind: "delete", pick: 1 }, { kind: "offline" }, { kind: "undo" }], uuidSeed: 0 },
  addedSubtaskEditQueuedAfterDeleteThenUndo: { ops: [{ kind: "create", subtasks: 2 }, { kind: "addSubtask", pick: 6 }, { kind: "checkSubtask", pick: 1, sub: 2, done: true }, { kind: "delete", pick: 6 }, { kind: "offline" }, { kind: "undo" }], uuidSeed: 0 },
} satisfies Record<string, Case>;

test("online, with late and out-of-order answers and reloads: no temporary id is sent, and client and server agree once quiet", async () => {
  await holds(without("offline", "online"), (world) => [...requestProblems(world), ...convergenceProblems(world)]);
});

test("with network drops too: no temporary id is sent, and client and server agree once quiet", async () => {
  await holds(cases, (world) => [...requestProblems(world), ...convergenceProblems(world)], [KNOWN.sameMsOutboxOrder, KNOWN.queuedWhileOnline, KNOWN.queuedCreationSubtaskIdsReused]);
});

test("the store's invariants hold after every change, on every page", async () => {
  await holds(without("offline", "online"), (world) => invariantProblems(world), [KNOWN.staleRollback, KNOWN.cachedTempSubtask, KNOWN.queuedCreationSubtaskIdsReused]);
});

test("without reloads, every task the user created, renamed, checked or deleted ends up that way on the server", async () => {
  await holds(without("reload"), (world, session) => intentProblems(world, session.intent), [KNOWN.waitedEditOvertaken, KNOWN.directWriteOvertakesOutbox, KNOWN.subtaskAddedWhileCreating, KNOWN.lostAnswerRetriedOverLaterEdit, KNOWN.answerRevivesDeletedTask, KNOWN.subtaskEditOvertakenWhileWaiting, KNOWN.subtaskEditOvertakenAfterLostAnswer, KNOWN.subtaskEditLostToDeleteThenUndo, KNOWN.subtaskEditQueuedAfterDeleteThenUndo, KNOWN.addedSubtaskEditQueuedAfterDeleteThenUndo]);
});

test("a subtask added to a task whose creation is still on its way stays on screen when the creation is confirmed", async () => {
  // Stopped just after the creation's answer, while the subtask's own request is still out (`play` runs on to quiet).
  const live = new World(0);
  await live.open();
  await live.serveAll();
  const session = new Session(live);
  for (const op of [{ kind: "create", subtasks: 0 }, { kind: "addSubtask", pick: 0 }, { kind: "serve" }] satisfies Op[]) await session.apply(op);
  const titles = [...(live.page?.api.getState().tasks.values() ?? [])].flatMap((task) => task.subtasks.map((st) => `${task.title}/${st.title}@${st.taskId}`));
  assert.deepEqual(titles, ["T1/T1.s1@1"]);
  assert.deepEqual(invariantProblems(live), []);
});

/** The subtasks of each row, as "task/subtask@its task id", and of each task on the server. */
function subtaskViews(world: World): { client: string[]; server: string[] } {
  const view = (tasks: Iterable<{ title: string; subtasks: readonly { title: string; taskId: number }[] }>) =>
    [...tasks].flatMap((task) => task.subtasks.map((st) => `${task.title}/${st.title}@${st.taskId}`));
  return { client: view(world.page?.api.getState().tasks.values() ?? []), server: view(world.server.liveTasks()) };
}

test("a subtask added to a task created offline shows at once, waits behind the task's creation, and is sent with its real id", async () => {
  for (const reload of [false, true]) {
    const world = new World(0);
    await world.open();
    await world.serveAll();
    const session = new Session(world);
    for (const op of [{ kind: "offline" }, { kind: "create", subtasks: 1 }, { kind: "addSubtask", pick: 0 }] satisfies Op[]) await session.apply(op);
    assert.deepEqual(subtaskViews(world).client, ["T1/T1.s1@-1", "T1/T1.s2@-1"], "shown while offline");
    assert.deepEqual(Array.from(world.page?.api.shownToasts() ?? [], (t) => t.message), [], "no error");
    assert.equal(world.page?.api.getState().pendingOps, 2, "queued behind the creation");
    if (reload) await session.apply({ kind: "reload" });
    await session.apply({ kind: "online" });
    await quiesce(world);
    assert.deepEqual(subtaskViews(world), { client: ["T1/T1.s1@1", "T1/T1.s2@1"], server: ["T1/T1.s1@1", "T1/T1.s2@1"] }, reload ? "after a reload" : "");
    assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
  }
});

type PageActions = NonNullable<World["page"]>["api"]["actions"];

/** Requests a person can make on a task that answer with the task as the server has it now. */
const answersWithTask = {
  "adding a subtask": (a, task) => void a.addSubtask(task.id, "late"),
  "adding several subtasks": (a, task) => void a.addSubtasksBulk(task.id, ["late 1", "late 2"]),
  "checking a subtask": (a, task) => void a.updateSubtask(task.id, task.subtasks[0]?.id ?? 0, { done: true }),
  "deleting a subtask": (a, task) => void a.deleteSubtask(task.id, task.subtasks[0]?.id ?? 0),
  "adding a reminder": (a, task) => void a.addReminder(task.id, { remindAt: 5_000_000_000_000 }),
  "deleting a reminder": (a, task) => void a.deleteReminder(task.reminders[0]?.id ?? 0),
  "snoozing a reminder": (a, task) => void a.snoozeReminder(task.reminders[0]?.id ?? 0, 15),
} satisfies Record<string, (actions: PageActions, task: Task) => void>;

test("a late answer to a subtask or reminder request doesn't bring back a task deleted meanwhile", async () => {
  const revived: string[] = [];
  for (const [name, request] of Object.entries(answersWithTask)) {
    const world = new World(0);
    await world.open();
    await world.serveAll();
    const session = new Session(world);
    await session.apply({ kind: "create", subtasks: 1 });
    await world.serveAll();
    const actions = world.page?.api.actions;
    assert.ok(actions);
    void actions.addReminder(1, { remindAt: 4_000_000_000_000 });
    await world.settle();
    await world.serveAll();
    const task = world.page?.api.getState().tasks.get(1);
    assert.ok(task, `${name}: the task is there`);
    request(actions, task);
    await world.settle();
    world.process(); // the server has handled it; its answer is still on its way
    void actions.deleteTask(1);
    await world.settle();
    world.process();
    await world.clock.advance(0); // the live event of the deletion arrives first
    await world.respond(0); // the late answer to the request, after the deletion
    await world.settle();
    if ((world.page?.api.getState().tasks.size ?? 0) > 0) revived.push(name);
    await world.serveAll();
    assert.deepEqual([...requestProblems(world), ...invariantProblems(world)], [], name);
  }
  assert.deepEqual(revived, [], "answers that brought the deleted task back");
});

/** Each task's subtasks as "title:x" (done) or "title: ", on the page and on the server. */
function subtaskStates(world: World): { client: string[][]; server: string[][] } {
  const states = (tasks: Iterable<Task>) => [...tasks].map((task) => [...task.subtasks].sort((a, b) => a.position - b.position).map((st) => `${st.title}:${st.done ? "x" : " "}`));
  return { client: states(world.page?.api.getState().tasks.values() ?? []), server: states(world.server.liveTasks()) };
}

/** The page of a world that is open. */
function pageOf(world: World): NonNullable<World["page"]> {
  assert.ok(world.page, "an open page");
  return world.page;
}

test("subtasks that wait for their task's creation can be checked, renamed and deleted offline: the edits are queued behind it and sent with the real ids", async () => {
  for (const reload of [false, true]) {
    const world = new World(0);
    await world.open();
    await world.serveAll();
    const session = new Session(world);
    for (const op of [{ kind: "offline" }, { kind: "create", subtasks: 2 }, { kind: "addSubtask", pick: 0 }] satisfies Op[]) await session.apply(op);
    const { api } = pageOf(world);
    const { actions } = api;
    const [first, second, added] = api.getState().tasks.get(-1)?.subtasks ?? [];
    assert.ok(first && second && added, "a task with two subtasks of its own and one added");
    void actions.updateSubtask(-1, first.id, { done: true }); // made with the task
    void actions.deleteSubtask(-1, second.id); // made with the task
    void actions.updateSubtask(-1, added.id, { title: "renamed" }); // added later, still queued itself
    void actions.updateSubtask(-1, added.id, { done: true });
    await world.settle();
    const expected = ["T1.s1:x", "renamed:x"];
    assert.deepEqual(subtaskStates(world).client, [expected], "shown at once while offline");
    assert.deepEqual(Array.from(api.shownToasts(), (t) => t.message), [], "no error");
    if (reload) await session.apply({ kind: "reload" });
    await session.apply({ kind: "online" });
    await quiesce(world);
    assert.deepEqual(subtaskStates(world), { client: [expected], server: [expected] }, reload ? "after a reload" : "");
    assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
  }
});

test("a subtask added and deleted while its task's creation waits is never created", async () => {
  const world = new World(0);
  await world.open();
  await world.serveAll();
  const session = new Session(world);
  for (const op of [{ kind: "offline" }, { kind: "create", subtasks: 0 }, { kind: "addSubtask", pick: 0 }] satisfies Op[]) await session.apply(op);
  const { api } = pageOf(world);
  const { actions } = api;
  const added = api.getState().tasks.get(-1)?.subtasks[0];
  assert.ok(added);
  void actions.deleteSubtask(-1, added.id);
  await world.settle();
  await session.apply({ kind: "online" });
  await quiesce(world);
  assert.deepEqual(subtaskStates(world), { client: [[]], server: [[]] });
  assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
});

/** The task row with this id, as "title, done" and its subtasks as "title:x". */
function rowOf(world: World, id: number): string {
  const task = pageOf(world).api.getState().tasks.get(id);
  return task ? `${task.title}${task.done ? " ✓" : ""} [${task.subtasks.map((st) => `${st.title}:${st.done ? "x" : " "}`).join(", ")}]` : "no row";
}

test("edits made while a task is being created stay on screen when the creation is confirmed", async () => {
  for (const offline of [false, true]) {
    const world = new World(0);
    await world.open();
    await world.serveAll();
    if (offline) await world.goOffline();
    const { actions } = pageOf(world).api;
    void actions.addTask(1, "T1", { subtasks: ["a", "b"] });
    await world.settle();
    void actions.updateTask(-1, { title: "renamed" });
    actions.checkTask(-1, false);
    void actions.updateTask(-1, { done: true });
    void actions.updateSubtask(-1, -2, { done: true });
    void actions.deleteSubtask(-1, -3);
    await world.settle();
    const edited = "renamed ✓ [a:x]";
    assert.equal(rowOf(world, -1), edited, "edited on screen at once");
    if (offline) await world.goOnline();
    while (world.process()); // the server creates the task
    await world.respond(world.inFlight.filter((e) => e.reply !== null).findIndex((e) => e.method === "POST")); // its answer; the edits are only sent after it
    assert.equal(rowOf(world, 1), edited, offline ? "when the queued creation is confirmed" : "when the creation is confirmed");
    await quiesce(world);
    assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
  }
});

test("subtask edits on a confirmed task made offline show at once and are sent when the connection is back", async () => {
  for (const reload of [false, true]) {
    const world = new World(0);
    await world.open();
    await world.serveAll();
    const session = new Session(world);
    await session.apply({ kind: "create", subtasks: 3 });
    await world.serveAll();
    await session.apply({ kind: "offline" });
    const { api } = pageOf(world);
    const [first, second, third] = api.getState().tasks.get(1)?.subtasks ?? [];
    assert.ok(first && second && third, "a confirmed task with three subtasks");
    void api.actions.updateSubtask(1, first.id, { done: true });
    void api.actions.updateSubtask(1, second.id, { title: "renamed" });
    void api.actions.deleteSubtask(1, third.id);
    void api.actions.addSubtask(1, "added");
    await world.settle();
    const expected = ["T1.s1:x", "renamed: ", "added: "];
    assert.deepEqual(subtaskStates(world).client, [expected], "shown at once while offline");
    assert.deepEqual(Array.from(api.shownToasts(), (t) => t.message), [], "no error");
    if (reload) await session.apply({ kind: "reload" });
    await session.apply({ kind: "online" });
    await quiesce(world);
    assert.deepEqual(subtaskStates(world), { client: [expected], server: [expected] }, reload ? "after a reload" : "");
    assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
  }
});

test("a subtask edit whose answer was lost with the connection isn't sent again over a later edit of the same field", async () => {
  const world = new World(0);
  await world.open();
  await world.serveAll();
  const session = new Session(world);
  await session.apply({ kind: "create", subtasks: 1 });
  await world.serveAll();
  const { api } = pageOf(world);
  const sub = api.getState().tasks.get(1)?.subtasks[0];
  assert.ok(sub);
  void api.actions.updateSubtask(1, sub.id, { done: true });
  await world.settle();
  void api.actions.updateSubtask(1, sub.id, { done: false });
  await world.settle();
  while (world.process()); // the server applies both, in order
  await world.respond(1); // the second answer arrives; the first is lost with the connection
  await world.goOffline();
  await session.apply({ kind: "online" });
  await quiesce(world);
  assert.deepEqual(subtaskStates(world), { client: [["T1.s1: "]], server: [["T1.s1: "]] });
  assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
});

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
  assert.deepEqual(taskSummaries(world).server, []);
  assert.deepEqual(requestProblems(world), []); // (the row made here stays on screen until a reload: not this test's business)
});

test("a subtask add whose answer was lost with the connection stays, is sent again with its key, and isn't added twice", async () => {
  for (const reload of [false, true]) {
    const world = new World(0);
    await world.open();
    await world.serveAll();
    const session = new Session(world);
    await session.apply({ kind: "create", subtasks: 0 });
    await world.serveAll();
    const { api } = pageOf(world);
    void api.actions.addSubtask(1, "added");
    await world.settle();
    while (world.process()); // the server adds it; the answer is still on its way
    await world.goOffline(); // and is lost
    const added = api.getState().tasks.get(1)?.subtasks[0];
    assert.ok(added, "still on screen");
    void api.actions.updateSubtask(1, added.id, { done: true });
    await world.settle();
    assert.deepEqual(subtaskStates(world).client, [["added:x"]], "checked on screen");
    assert.deepEqual(Array.from(api.shownToasts(), (t) => t.message), [], "no error");
    if (reload) await session.apply({ kind: "reload" });
    await session.apply({ kind: "online" });
    await quiesce(world);
    assert.deepEqual(subtaskStates(world), { client: [["added:x"]], server: [["added:x"]] }, reload ? "after a reload" : "");
    assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
  }
});

test("a subtask checked while it waits for its creation survives its task being deleted and restored with Undo", async () => {
  const sessions = { online: KNOWN.subtaskEditLostToDeleteThenUndo, offline: KNOWN.subtaskEditQueuedAfterDeleteThenUndo, "added, offline": KNOWN.addedSubtaskEditQueuedAfterDeleteThenUndo };
  for (const [name, session] of Object.entries(sessions)) {
    const { world, session: played } = await play(session);
    assert.deepEqual(intentProblems(world, played.intent), [], name);
    assert.ok(subtaskStates(world).server.flat().some((st) => st.endsWith(":x")), `${name}: the check reached the server`);
    assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], [], name);
  }
});
