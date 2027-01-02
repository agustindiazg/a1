// Contract scenarios: projects, tasks, subtasks and reminders, with the bodies the Swift apps send
// (ios/A1Kit/Sources/A1Kit/APIClient.swift, APIClient+More.swift).
import type { Project, Subtask, Task, TaskPatchResponse } from "../../shared/types.ts";
import { bodyOf, type Account, type Ctx } from "./context.ts";

const DAILY = { freq: "daily", interval: 1, mode: "schedule" } as const;

/** A second project for the run (so the starter one is never deleted). */
export async function projectScenarios(ctx: Ctx, a: Account): Promise<number> {
  const { rec } = ctx;
  const project = bodyOf(await rec.call<Project>(a.c, "POST /api/projects", { name: "Contract project" }), "project");
  await rec.call(a.c, `PATCH /api/projects/${project.id}`, { name: "Contract", description: "About", icon: "🧪", color: "blue", cover: "ocean", invitePolicy: "owner" });
  await rec.call(a.c, `PATCH /api/projects/${project.id}`, { description: null, icon: null, color: null, cover: null });
  await rec.call(a.c, `PATCH /api/projects/${project.id}/prefs`, { completed: "hide", muted: true, archived: false });
  await rec.call(a.c, `PATCH /api/projects/${project.id}/prefs`, { completed: null });
  bodyOf(await rec.call(a.c, "PATCH /api/projects/order", { projectIds: [project.id, a.projectId] }), "order");
  bodyOf(await rec.call(a.c, `POST /api/projects/${project.id}/seen`), "seen");
  return project.id;
}

export async function taskScenarios(ctx: Ctx, a: Account, projectId: number): Promise<void> {
  const { rec } = ctx;
  const quick = bodyOf(await rec.call<Task>(a.c, `POST /api/projects/${projectId}/tasks`, { title: "Quick", dueDate: "2099-12-24", clientOpId: "contract-quick" }), "quick add");
  const full = bodyOf(
    await rec.call<Task>(a.c, `POST /api/projects/${projectId}/tasks`, {
      title: "Full",
      dueDate: "2099-12-24",
      dueTime: "09:30",
      dueTz: "America/Buenos_Aires",
      priority: 2,
      subtasks: ["One", "Two"],
      reminders: [{ offsetMinutes: 30 }],
      assignedTo: a.id,
      clientOpId: "contract-full",
    }),
    "full add",
  );
  await rec.call(a.c, `PATCH /api/tasks/${quick.id}`, { title: "Quick!", position: 1.5, priority: 1, dueDate: null, dueTime: null, dueTz: null, assignedTo: null });
  await rec.call(a.c, `PATCH /api/tasks/${quick.id}`, { done: true });
  await rec.call(a.c, `POST /api/projects/${projectId}/uncheck-all`);
  await subtaskScenarios(ctx, a, full);
  await recurrenceScenarios(ctx, a, projectId);
  await rec.call(a.c, `PATCH /api/tasks/${quick.id}`, { done: true });
  await rec.call(a.c, `DELETE /api/projects/${projectId}/tasks?done=1`);
  await rec.call(a.c, `DELETE /api/tasks/${full.id}`);
  bodyOf(await rec.call(a.c, `POST /api/tasks/${full.id}/restore`), "restore");
  const [reminder] = full.reminders;
  if (!reminder) throw new Error("no reminder");
  bodyOf(await rec.call(a.c, `POST /api/reminders/${reminder.id}/snooze`, { minutes: 15 }), "snooze");
}

async function subtaskScenarios(ctx: Ctx, a: Account, task: Task): Promise<void> {
  const { rec } = ctx;
  const added = bodyOf(await rec.call<{ task: Task; subtasks: Subtask[] }>(a.c, `POST /api/tasks/${task.id}/subtasks`, { title: "Three" }), "subtask");
  const [first, second] = added.task.subtasks;
  if (!first || !second) throw new Error("subtasks missing");
  await rec.call(a.c, `PATCH /api/subtasks/${first.id}`, { title: "One!", done: true });
  await rec.call(a.c, `PATCH /api/subtasks/${first.id}`, { done: false });
  bodyOf(await rec.call(a.c, `POST /api/subtasks/${second.id}/promote`), "promote");
  bodyOf(await rec.call(a.c, `DELETE /api/subtasks/${first.id}`), "delete subtask");
}

async function recurrenceScenarios(ctx: Ctx, a: Account, projectId: number): Promise<void> {
  const { rec } = ctx;
  const repeating = bodyOf(
    await rec.call<Task>(a.c, `POST /api/projects/${projectId}/tasks`, { title: "Daily", dueDate: "2099-12-24", priority: 0, recurrence: DAILY, clientOpId: "contract-daily" }),
    "repeating add",
  );
  const done = bodyOf(await rec.call<TaskPatchResponse>(a.c, `PATCH /api/tasks/${repeating.id}`, { done: true }), "complete repeating");
  bodyOf(await rec.call(a.c, `POST /api/tasks/${repeating.id}/undo-recurrence`, { nextTaskId: done.nextTask?.id, recurrence: DAILY }), "undo recurrence");
}

/**
 * A reminder due now: the next reminder check (REMINDER_CHECK_MS) sends the "reminder" event (awaited at the end of the
 * run). On an account of its own, so when it fires never shows in the other recorded responses.
 */
export async function dueReminder(ctx: Ctx, a: Account): Promise<void> {
  await ctx.rec.call(a.c, `POST /api/projects/${a.projectId}/tasks`, {
    title: "Ring",
    dueDate: null,
    priority: 0,
    reminders: [{ remindAt: Date.now() }],
    clientOpId: "contract-ring",
  });
}
