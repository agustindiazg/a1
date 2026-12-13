// Subtask and reminder adds take an optional client key (`clientOpId`), as task creation does: the PWA's
// outbox sends one, so a request sent again after its answer was lost doesn't add twice. Without a key
// nothing changes (the iOS/macOS apps don't send one).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Subtask, Task, TaskReminder } from "../shared/types.ts";
import { newAccount, startServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => {
  srv = await startServer();
});
after(() => srv.stop());

type SubtaskAnswer = { task: Task; subtasks: Subtask[] };
type ReminderAnswer = { task: Task; reminder: TaskReminder };

test("a subtask add sent again with the same client key answers the first add instead of adding twice", async () => {
  const alice = await newAccount(srv.base, "opkey_sub");
  const task = (await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Parent" })).body;
  const first = await alice.c<SubtaskAnswer>("POST", `/api/tasks/${task.id}/subtasks`, { title: "Once", clientOpId: "op-1" });
  assert.equal(first.status, 201);
  const again = await alice.c<SubtaskAnswer>("POST", `/api/tasks/${task.id}/subtasks`, { title: "Once", clientOpId: "op-1" });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.subtasks, first.body.subtasks, "the first answer's subtask");
  assert.deepEqual(again.body.task.subtasks.map((st) => st.title), ["Once"], "added once");
  const bulk = await alice.c<SubtaskAnswer>("POST", `/api/tasks/${task.id}/subtasks`, { titles: ["A", "B"], clientOpId: "op-2" });
  const bulkAgain = await alice.c<SubtaskAnswer>("POST", `/api/tasks/${task.id}/subtasks`, { titles: ["A", "B"], clientOpId: "op-2" });
  assert.deepEqual(bulkAgain.body.subtasks, bulk.body.subtasks);
  const plain = await alice.c<SubtaskAnswer>("POST", `/api/tasks/${task.id}/subtasks`, { title: "Once" });
  const plainAgain = await alice.c<SubtaskAnswer>("POST", `/api/tasks/${task.id}/subtasks`, { title: "Once" });
  assert.equal(plain.status, 201);
  assert.equal(plainAgain.status, 201);
  assert.deepEqual(plainAgain.body.task.subtasks.map((st) => st.title), ["Once", "A", "B", "Once", "Once"], "without a key, every add adds");
  const other = (await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Other" })).body;
  const sameKeyElsewhere = await alice.c<SubtaskAnswer>("POST", `/api/tasks/${other.id}/subtasks`, { title: "Elsewhere", clientOpId: "op-1" });
  assert.equal(sameKeyElsewhere.status, 201, "a key counts per task");
});

test("a reminder add sent again with the same client key answers the first add instead of adding twice", async () => {
  const alice = await newAccount(srv.base, "opkey_rem");
  const task = (await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Ring", dueDate: "2026-12-24" })).body;
  const at = Date.now() + 86_400_000;
  const first = await alice.c<ReminderAnswer>("POST", `/api/tasks/${task.id}/reminders`, { remindAt: at, clientOpId: "rem-1" });
  assert.equal(first.status, 201);
  const again = await alice.c<ReminderAnswer>("POST", `/api/tasks/${task.id}/reminders`, { remindAt: at, clientOpId: "rem-1" });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.reminder, first.body.reminder);
  assert.equal(again.body.task.reminders.length, 1, "added once");
  const plain = await alice.c<ReminderAnswer>("POST", `/api/tasks/${task.id}/reminders`, { remindAt: at });
  assert.equal(plain.status, 201);
  assert.equal(plain.body.task.reminders.length, 2, "without a key, every add adds");
});

test("a snooze sent again with the same client key answers the first snooze; without a key every snooze applies", async () => {
  const alice = await newAccount(srv.base, "opkey_snz");
  const task = (await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Snooze me", dueDate: "2026-12-24" })).body;
  const added = await alice.c<ReminderAnswer>("POST", `/api/tasks/${task.id}/reminders`, { remindAt: Date.now() + 3_600_000 });
  const id = added.body.reminder.id;
  const first = await alice.c<ReminderAnswer>("POST", `/api/reminders/${id}/snooze`, { minutes: 15, clientOpId: "snz-1" });
  assert.equal(first.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const again = await alice.c<ReminderAnswer>("POST", `/api/reminders/${id}/snooze`, { minutes: 15, clientOpId: "snz-1" });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.reminder, first.body.reminder, "the first snooze's answer, not a later time");
  const plain = await alice.c<ReminderAnswer>("POST", `/api/reminders/${id}/snooze`, { minutes: 15 });
  assert.ok(plain.body.reminder.remindAt > first.body.reminder.remindAt, "without a key it snoozes again");
});

test("a retried task creation respects the current project's visibility after a move", async () => {
  const owner = await newAccount(srv.base, "opkey_owner");
  const author = await newAccount(srv.base, "opkey_author");
  const shared = await owner.c<{ id: number }>("POST", "/api/projects", { name: "Shared" });
  const project = `/api/projects/${shared.body.id}`;
  assert.equal((await owner.c("POST", `${project}/members`, { userId: author.id })).status, 200);
  const input = { title: "Travel", clientOpId: "trip" };
  const created = await author.c<Task>("POST", `${project}/tasks`, input);
  assert.equal(created.status, 201);
  const replay = await author.c<Task>("POST", `${project}/tasks`, input);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.id, created.body.id);
  const moved = await owner.c("PATCH", `/api/tasks/${created.body.id}`, { projectId: owner.projectId });
  assert.equal(moved.status, 200);
  assert.equal((await author.c("POST", `${project}/tasks`, input)).status, 404);
});
