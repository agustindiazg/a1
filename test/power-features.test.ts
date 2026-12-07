import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { client, startServer, subscribe, type TestServer } from "./helpers.ts";
import { computeNextOccurrence, computeReminderEpochMs, formatRecurrenceSummary, validateRecurrenceRule } from "../shared/recurrence.ts";
import { parseQuickInput } from "../shared/quick-parse.ts";
import type { RecurrenceRule, Snapshot, Task, TaskPatchResponse } from "../shared/types.ts";

describe("shared recurrence engine", () => {
  it("computes schedule vs completion recurrences and skips overdue ghosts", () => {
    const daily: RecurrenceRule = { freq: "daily", interval: 1, mode: "schedule" };
    // Completed 5 days late: should jump to completedDateIso or later, never create a past date.
    const late = computeNextOccurrence(daily, "2026-11-20", "2026-11-30");
    assert.equal(late?.nextDueDate, "2026-11-30");

    const afterComp: RecurrenceRule = { freq: "daily", interval: 3, mode: "completion" };
    assert.equal(computeNextOccurrence(afterComp, "2026-11-20", "2026-11-30")?.nextDueDate, "2026-12-03");

    // Mon (1) & Thu (4): starting Mon 2026-11-30 -> Thu 2026-12-03 -> Mon 2026-12-07
    const monThu: RecurrenceRule = { freq: "weekly", interval: 1, mode: "schedule", byWeekday: [1, 4] };
    assert.equal(computeNextOccurrence(monThu, "2026-11-30", "2026-11-30")?.nextDueDate, "2026-12-03");
    assert.equal(computeNextOccurrence(monThu, "2026-12-03", "2026-12-03")?.nextDueDate, "2026-12-07");

    // Monthly clamping Jan 31 -> Feb 28 (non-leap 2027)
    const monthly: RecurrenceRule = { freq: "monthly", interval: 1, mode: "schedule" };
    assert.equal(computeNextOccurrence(monthly, "2027-01-31", "2027-01-31")?.nextDueDate, "2027-02-28");

    // Remaining count decrements and ends at 1
    const counted: RecurrenceRule = { freq: "daily", interval: 1, mode: "schedule", remainingCount: 2 };
    const step1 = computeNextOccurrence(counted, "2026-11-30", "2026-11-30");
    assert.equal(step1?.nextDueDate, "2026-12-01");
    assert.equal(step1?.nextRule.remainingCount, 1);
    assert.equal(computeNextOccurrence(step1.nextRule, "2026-12-01", "2026-12-01"), null);

    // Formatting & validation
    assert.equal(formatRecurrenceSummary({ freq: "weekly", interval: 1, mode: "schedule", byWeekday: [1, 2, 3, 4, 5] }, "es"), "Días hábiles (L–V)");
    assert.throws(() => validateRecurrenceRule({ freq: "hourly" }));
  });

  it("computes timezone-aware reminder epoch ms accurately", () => {
    // 2026-11-30 18:00 America/Argentina/Buenos_Aires (UTC-3) = 21:00 UTC
    const atTime = computeReminderEpochMs("2026-11-30", "18:00", "America/Argentina/Buenos_Aires", 0);
    assert.equal(new Date(atTime).toISOString(), "2026-11-30T21:00:00.000Z");
    const before15 = computeReminderEpochMs("2026-11-30", "18:00", "America/Argentina/Buenos_Aires", 15);
    assert.equal(new Date(before15).toISOString(), "2026-11-30T20:45:00.000Z");
  });
});

describe("shared inline quick-parse", () => {
  it("extracts priority, date, time, recurrence, reminder and @mention cleanly with dismissal", () => {
    const members = [
      { id: 1, username: "agus", displayName: "Agus" },
      { id: 2, username: "sofi", displayName: "Sofi" },
    ];
    const res = parseQuickInput("Pagar expensas mañana 10:00 cada mes 🔔15m p1 @sofi", {
      members,
      todayIso: "2026-11-30",
      locale: "es",
    });
    assert.equal(res.title, "Pagar expensas");
    assert.equal(res.dueDate, "2026-12-01");
    assert.equal(res.dueTime, "10:00");
    assert.equal(res.priority, 3);
    assert.equal(res.recurrence?.freq, "monthly");
    assert.equal(res.reminderOffsetMinutes, 15);
    assert.equal(res.assignee?.id, 2);

    // Dismissing priority keeps p1 literal in title
    const dismissed = parseQuickInput("Pagar expensas p1", {
      members,
      todayIso: "2026-11-30",
      locale: "es",
      dismissed: new Set(["priority"]),
    });
    assert.equal(dismissed.title, "Pagar expensas p1");
    assert.equal(dismissed.priority, null);

    // Casual text with no tokens stays completely untouched
    const casual = parseQuickInput("Comprar 2 litros de leche!", {
      members,
      todayIso: "2026-11-30",
      locale: "es",
    });
    assert.equal(casual.title, "Comprar 2 litros de leche!");
    assert.equal(casual.tokens.length, 0);
  });
});

describe("power features end-to-end (priorities, subtasks, reminders, recurrence, MCP)", () => {
  let srv: TestServer;

  before(async () => {
    srv = await startServer(":memory:");
  });

  after(async () => {
    await srv.stop();
  });

  it("supports priorities, subtasks (+ promote), personal reminders privacy, recurring completion + undo, and MCP", async () => {
    const alice = client(srv.base);
    const bob = client(srv.base);

    assert.equal((await alice("POST", "/api/signup", { username: "alice_pf", password: "password123" })).status, 200);
    assert.equal((await bob("POST", "/api/signup", { username: "bob_pf", password: "password123" })).status, 200);

    // Sync Alice timezone
    const tzRes = await alice("PATCH", "/api/me", { timezone: "America/Argentina/Buenos_Aires" });
    assert.equal(tzRes.status, 200);

    const aliceState = (await alice<Snapshot>("GET", "/api/state")).body;
    const projectId = aliceState.projects[0]!.id;
    const bobState = (await bob<Snapshot>("GET", "/api/state")).body;

    // Share project with Bob
    assert.equal((await alice("POST", `/api/projects/${projectId}/members`, { userId: bobState.user.id })).status, 200);

    const bobStream = await subscribe(srv.base, bob.cookie);
    try {
      // 1. Create task with priority, dueDate, dueTime, recurrence, subtasks, and personal reminder
      const createRes = await alice<Task>("POST", `/api/projects/${projectId}/tasks`, {
        title: "Pagar expensas",
        priority: 3,
        dueDate: "2026-12-05",
        dueTime: "10:00",
        dueTz: "America/Argentina/Buenos_Aires",
        recurrence: { freq: "monthly", interval: 1, mode: "schedule" },
        subtasks: ["Revisar liquidación", "Hacer transferencia"],
        reminders: [{ offsetMinutes: 15 }],
      });
      assert.equal(createRes.status, 201);
      const task = createRes.body;
      assert.equal(task.priority, 3);
      assert.equal(task.dueTime, "10:00");
      assert.equal(task.recurrence?.freq, "monthly");
      assert.equal(task.subtasks.length, 2);
      assert.equal(task.reminders.length, 1);
      assert.equal(task.reminders[0]!.offsetMinutes, 15);

      // Privacy check: Bob receives the task over SSE with subtasks, priority & recurrence, but ZERO of Alice's personal reminders!
      const bobEv = await bobStream.next("task", (e) => e.task.id === task.id);
      assert.equal(bobEv.task.priority, 3);
      assert.equal(bobEv.task.subtasks.length, 2);
      assert.equal(bobEv.task.reminders.length, 0);

      // 2. Subtasks: toggle, add, promote
      const firstSub = task.subtasks[0]!;
      const toggleSub = await alice<{ task: Task }>("PATCH", `/api/subtasks/${firstSub.id}`, { done: true });
      assert.equal(toggleSub.status, 200);
      assert.equal(toggleSub.body.task.subtasks.find((s) => s.id === firstSub.id)?.done, true);

      const addSub = await alice<{ task: Task }>("POST", `/api/tasks/${task.id}/subtasks`, { title: "Guardar comprobante" });
      assert.equal(addSub.status, 201);
      assert.equal(addSub.body.task.subtasks.length, 3);
      const thirdSub = addSub.body.task.subtasks[2]!;

      const promoteRes = await alice<{ parentTask: Task; task: Task }>("POST", `/api/subtasks/${thirdSub.id}/promote`);
      assert.equal(promoteRes.status, 201);
      assert.equal(promoteRes.body.parentTask.subtasks.length, 2);
      assert.equal(promoteRes.body.task.title, "Guardar comprobante");

      // 3. Snooze personal reminder
      const remId = task.reminders[0]!.id;
      const snoozeRes = await alice<{ task: Task }>("POST", `/api/reminders/${remId}/snooze`, { minutes: 30 });
      assert.equal(snoozeRes.status, 200);
      assert.equal(snoozeRes.body.task.reminders[0]!.offsetMinutes, null);
      // Restore offset-based reminder for recurrence clone test
      const restoreRem = await alice<TaskPatchResponse>("PATCH", `/api/tasks/${task.id}`, {
        reminders: [{ offsetMinutes: 15 }],
      });
      assert.equal(restoreRem.status, 200);

      // 4. Complete recurring task -> spawns next occurrence atomically with reset subtasks & cloned reminder
      const completeRes = await alice<TaskPatchResponse>("PATCH", `/api/tasks/${task.id}`, { done: true });
      assert.equal(completeRes.status, 200);
      assert.equal(completeRes.body.done, true);
      assert.equal(completeRes.body.recurrence, null);
      assert.ok(completeRes.body.nextTask, "expected nextTask to be spawned");
      const nextTask = completeRes.body.nextTask;
      assert.equal(nextTask.done, false);
      assert.equal(nextTask.dueDate, "2027-01-05");
      assert.equal(nextTask.dueTime, "10:00");
      assert.equal(nextTask.priority, 3);
      assert.equal(nextTask.recurrence?.freq, "monthly");
      assert.equal(nextTask.subtasks.length, 2);
      assert.ok(nextTask.subtasks.every((s) => !s.done), "cloned subtasks must reset to undone");
      assert.equal(nextTask.reminders.length, 1);

      // 5. Undo recurring completion atomically
      const undoRes = await alice<{ task: Task; removedTaskId: number | null }>("POST", `/api/tasks/${task.id}/undo-recurrence`, {
        nextTaskId: nextTask.id,
        recurrence: { freq: "monthly", interval: 1, mode: "schedule" },
      });
      assert.equal(undoRes.status, 200);
      assert.equal(undoRes.body.task.done, false);
      assert.equal(undoRes.body.task.recurrence?.freq, "monthly");
      assert.equal(undoRes.body.removedTaskId, nextTask.id);

      const afterUndo = (await alice<Snapshot>("GET", "/api/state")).body;
      assert.ok(!afterUndo.tasks.some((t) => t.id === nextTask.id), "spawned task should be deleted on undo");

      // 6. MCP integration: create token, call add_tasks & get_tasks with priority + recurrence + subtasks
      const tokRes = await alice<{ secret: string }>("POST", "/api/tokens", { name: "Claude", scopes: ["read", "tasks:write"] });
      assert.equal(tokRes.status, 201);
      const mcpCall = async (method: string, params: unknown) => {
        const res = await fetch(`${srv.base}/mcp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${tokRes.body.secret}`,
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        });
        assert.equal(res.status, 200);
        return (await res.json()) as { result?: { structuredContent?: Record<string, unknown> }; error?: unknown };
      };

      const mcpAdd = await mcpCall("tools/call", {
        name: "add_tasks",
        arguments: {
          projectId,
          tasks: [
            {
              title: "Backup semanal",
              priority: 2,
              dueDate: "2026-12-07",
              dueTime: "09:00",
              recurrence: { freq: "weekly", interval: 1, mode: "schedule", byWeekday: [1] },
              subtasks: ["Exportar DB", "Verificar checksum"],
            },
          ],
        },
      });
      assert.equal(mcpAdd.error, undefined);
      const addedMcp = (mcpAdd.result?.structuredContent?.["tasks"] as { priority: number; subtasks: unknown[]; recurrence: RecurrenceRule | null }[])[0]!;
      assert.equal(addedMcp.priority, 2);
      assert.equal(addedMcp.subtasks.length, 2);
      assert.equal(addedMcp.recurrence?.freq, "weekly");

      const mcpGet = await mcpCall("tools/call", {
        name: "get_tasks",
        arguments: { projectId, priority: 2, hasRecurrence: true },
      });
      assert.equal(mcpGet.error, undefined);
      const filtered = mcpGet.result?.structuredContent?.["tasks"] as { title: string }[];
      assert.equal(filtered.length, 1);
      assert.equal(filtered[0]!.title, "Backup semanal");
    } finally {
      bobStream.close();
    }
  });
});
