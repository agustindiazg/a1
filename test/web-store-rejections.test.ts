// Writes the server turns down, or whose answers come late, racing other writes in the web store:
// deterministic sessions in the simulated pages of test/model (see web-store-model.test.ts for the random ones).
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Task } from "../shared/types.ts";
import { convergenceProblems, invariantProblems, quiesce, requestProblems } from "./model/checks.ts";
import { PROJECT_ID } from "./model/fake-server.ts";
import { Session } from "./model/scenario.ts";
import { World, type Exchange } from "./model/world.ts";

/** A world with a page open and one task (id 1, "T1") the server has confirmed. */
async function worldWithTask(subtasks = 0): Promise<World> {
  const world = new World(0);
  await world.open();
  await world.serveAll();
  await new Session(world).apply({ kind: "create", subtasks });
  await world.serveAll();
  return world;
}

function pageOf(world: World): NonNullable<World["page"]> {
  assert.ok(world.page, "an open page");
  return world.page;
}

const rowOf = (world: World, id: number): Task | undefined => pageOf(world).api.getState().tasks.get(id);
const errors = (world: World): string[] => Array.from(pageOf(world).api.shownToasts(), (t) => t.kind).filter((kind) => kind === "error");
const isRequest = (method: string, path: RegExp) => (e: Exchange) => e.method === method && path.test(e.path);

/** Nothing left to explain once the network is back and quiet. */
async function converges(world: World): Promise<void> {
  await world.goOnline(); // a request the network dropped made the page think it was offline
  await quiesce(world);
  assert.deepEqual([...requestProblems(world), ...convergenceProblems(world), ...invariantProblems(world)], []);
}

test("the answer to one subtask add keeps the subtasks added after it that are still on their way or queued", async () => {
  for (const cutSecond of [false, true]) {
    const world = await worldWithTask();
    const { actions } = pageOf(world).api;
    void actions.addSubtask(1, "A");
    void actions.addSubtask(1, "B");
    await world.settle();
    if (cutSecond) world.cut((e) => JSON.stringify(e.body).includes('"B"')); // B fails on the network and is queued
    await world.settle();
    world.process();
    await world.respond(0); // the answer to A, made before B existed
    await world.settle();
    const titles = [...(rowOf(world, 1)?.subtasks ?? [])].map((st) => st.title).sort();
    assert.deepEqual([...titles], ["A", "B"], cutSecond ? "B was queued" : "B is on its way");
    await converges(world);
    assert.deepEqual([...(rowOf(world, 1)?.subtasks ?? [])].map((st) => st.title).sort(), ["A", "B"]);
  }
});

test("a task edit the server turns down after the creation was confirmed is undone on the task's real row", async () => {
  const world = new World(0);
  await world.open();
  await world.serveAll();
  const { actions } = pageOf(world).api;
  void actions.addTask(PROJECT_ID, "Old");
  void actions.updateTask(-1, { title: "New" });
  await world.settle();
  world.process();
  await world.respond(0); // the creation is confirmed; the edit is sent next
  await world.settle();
  assert.ok(world.reject(isRequest("PATCH", /^\/api\/tasks\/1$/)), "the edit is on its way");
  await world.respond(0);
  await world.settle();
  assert.equal(rowOf(world, 1)?.title, "Old", "the refused title is gone");
  assert.equal(errors(world).length, 1);
  await converges(world);
});

test("a task deleted while its creation was on its way comes back if the server turns the deletion down", async () => {
  const world = new World(0);
  await world.open();
  await world.serveAll();
  const { actions } = pageOf(world).api;
  void actions.addTask(PROJECT_ID, "T1");
  await world.settle();
  void actions.deleteTask(-1);
  await world.settle();
  world.process();
  await world.respond(0); // the creation is confirmed; the deletion is sent next
  await world.settle();
  assert.ok(world.reject(isRequest("DELETE", /^\/api\/tasks\/1$/)), "the deletion is on its way");
  await world.respond(0);
  await world.settle();
  assert.equal(rowOf(world, 1)?.title, "T1", "the task the server still has is back on screen");
  assert.equal(errors(world).length, 1);
  await converges(world);
});

test("checking the last subtask of a task whose creation was in flight completes it even if the edit has to be queued", async () => {
  const world = new World(0);
  await world.open();
  await world.serveAll();
  await new Session(world).apply({ kind: "create", subtasks: 1 });
  const { actions } = pageOf(world).api;
  const sub = rowOf(world, -1)?.subtasks[0];
  assert.ok(sub, "a task with one subtask");
  void actions.updateSubtask(-1, sub.id, { done: true });
  await world.settle();
  world.process();
  await world.respond(0); // the creation is confirmed; the edit is sent next
  await world.settle();
  assert.ok(world.cut(isRequest("PATCH", /^\/api\/subtasks\/\d+$/)), "the edit is on its way");
  await world.settle();
  assert.equal(rowOf(world, 1)?.done, true, "the task is done with its only subtask");
  await converges(world);
  assert.equal(world.server.liveTasks()[0]?.done, true);
});

test("an edit the server turns down doesn't bring back a task deleted here meanwhile", async () => {
  const world = await worldWithTask();
  const { actions } = pageOf(world).api;
  void actions.updateTask(1, { title: "New" });
  await world.settle();
  void actions.deleteTask(1);
  await world.settle();
  assert.ok(world.reject(isRequest("PATCH", /^\/api\/tasks\/1$/)), "the edit is on its way");
  await world.respond(0);
  await world.settle();
  assert.equal(rowOf(world, 1), undefined, "the deleted task stays gone");
  await converges(world);
  assert.equal(rowOf(world, 1), undefined);
});

/** How many subtask edits are sent to the server when a task is deleted, then one of its new subtasks is confirmed, with the Undo toast closed as `close` says. */
async function lateSubtaskEdits(close: "open" | "timeout" | "undo"): Promise<number> {
  const world = await worldWithTask();
  const { actions } = pageOf(world).api;
  void actions.addSubtask(1, "A");
  await world.settle();
  const sub = rowOf(world, 1)?.subtasks[0];
  assert.ok(sub && sub.id < 0, "a subtask still being created");
  void actions.updateSubtask(1, sub.id, { title: "A2" }); // waits for the creation
  void actions.deleteTask(1);
  await world.settle();
  world.process();
  world.process();
  await world.respond(1); // the deletion is answered: its Undo toast shows
  await world.settle();
  const toast = pageOf(world).api.shownToasts().find((t) => t.message === "Task deleted");
  assert.ok(toast?.action, "an Undo toast");
  if (close === "timeout") toast.dismiss("timeout");
  if (close === "undo") {
    toast.action.onAction();
    toast.dismiss("action");
  }
  await world.respond(0); // the subtask's creation is answered: its edit comes due
  await world.settle();
  if (close === "undo") {
    world.process();
    await world.respond(0); // the restore is answered: the held edit is sent
    await world.settle();
  }
  return world.inFlight.filter(isRequest("PATCH", /^\/api\/subtasks\/\d+$/)).length;
}

test("a deleted task's held subtask edits are kept for its Undo and let go when the toast closes", async () => {
  assert.equal(await lateSubtaskEdits("open"), 0, "held while Undo is possible");
  assert.equal(await lateSubtaskEdits("undo"), 1, "sent once the task is restored");
  assert.equal(await lateSubtaskEdits("timeout"), 1, "nothing is kept for an Undo that can't come");
});
