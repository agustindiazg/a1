import {
  computeNextOccurrence,
  computeReminderEpochMs,
  isValidIanaTimezone,
  validateRecurrenceRule,
} from "../shared/recurrence.ts";
import type { RecurrenceRule, ReminderInput } from "../shared/types.ts";
import { all, db, type TaskRow, type TaskReminderRow } from "./db.ts";
import { HttpError } from "./http.ts";
import { getTask, nextTaskPosition, userTimezone, type NewTask } from "./tasks.ts";

type Schedule = Pick<NewTask, "dueDate" | "dueTime" | "dueTz">;

const remindersForTaskAll = db.prepare("SELECT * FROM task_reminders WHERE task_id = ? ORDER BY remind_at ASC, id ASC");

export function parseStoredRecurrence(raw: string | null): RecurrenceRule | null {
  if (!raw) return null;
  try {
    return validateRecurrenceRule(JSON.parse(raw));
  } catch {
    return null;
  }
}

function localTodayInTz(tz: string | null): string {
  const safeTz = tz && isValidIanaTimezone(tz) ? tz : "UTC";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function resolveReminderAt(
  { dueDate, dueTime, dueTz }: Schedule,
  userId: number,
  input: ReminderInput,
): { offsetMinutes: number | null; remindAt: number } {
  if (input.offsetMinutes !== undefined && input.offsetMinutes !== null) {
    if (!dueDate) throw new HttpError(400, "A due date is required for offset-based reminders");
    const tz = dueTz ?? userTimezone(userId) ?? "UTC";
    return {
      offsetMinutes: input.offsetMinutes,
      remindAt: computeReminderEpochMs(dueDate, dueTime, tz, input.offsetMinutes),
    };
  }
  if (input.remindAt !== undefined) {
    return { offsetMinutes: null, remindAt: input.remindAt };
  }
  throw new HttpError(400, "Reminder requires offsetMinutes or remindAt");
}

export function replaceRemindersForTask(
  taskId: number,
  schedule: Schedule,
  inputs: ReminderInput[],
  { userId, now }: { userId: number; now: number },
): void {
  db.prepare("DELETE FROM task_reminders WHERE task_id = ? AND user_id = ?").run(taskId, userId);
  const ins = db.prepare(
    "INSERT INTO task_reminders (task_id, user_id, offset_minutes, remind_at, sent_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)",
  );
  for (const input of inputs) {
    const { offsetMinutes, remindAt } = resolveReminderAt(schedule, userId, input);
    ins.run(taskId, userId, offsetMinutes, remindAt, now);
  }
}

export function recalculateOffsetReminders(taskId: number, { dueDate, dueTime, dueTz }: Schedule): void {
  const rows = all<TaskReminderRow>(remindersForTaskAll, taskId);
  if (rows.length === 0) return;
  if (!dueDate) {
    db.prepare("DELETE FROM task_reminders WHERE task_id = ? AND offset_minutes IS NOT NULL").run(taskId);
    return;
  }
  const upd = db.prepare("UPDATE task_reminders SET remind_at = ?, sent_at = NULL WHERE id = ?");
  for (const r of rows) {
    if (r.offset_minutes === null) continue;
    const tz = dueTz ?? userTimezone(r.user_id) ?? "UTC";
    const nextAt = computeReminderEpochMs(dueDate, dueTime, tz, r.offset_minutes);
    upd.run(nextAt, r.id);
  }
}

function copyOffsetReminders(completedRow: TaskRow, nextId: number, dueDate: string, now: number): void {
  // Clone offset-based personal reminders for the next occurrence's due date.
  const rems = all<TaskReminderRow>(remindersForTaskAll, completedRow.id);
  if (rems.length > 0) {
    const insRem = db.prepare(
      "INSERT INTO task_reminders (task_id, user_id, offset_minutes, remind_at, sent_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)",
    );
    for (const r of rems) {
      if (r.offset_minutes === null) continue;
      const rTz = completedRow.due_tz ?? userTimezone(r.user_id) ?? "UTC";
      const nextRemindAt = computeReminderEpochMs(dueDate, completedRow.due_time, rTz, r.offset_minutes);
      insRem.run(nextId, r.user_id, r.offset_minutes, nextRemindAt, now);
    }
  }
}

export function spawnNextRecurrence(
  completedRow: TaskRow,
  rule: RecurrenceRule,
  actorId: number,
  now: number,
): TaskRow | null {
  const tz = completedRow.due_tz ?? userTimezone(actorId) ?? "UTC";
  const completedIso = localTodayInTz(tz);
  const next = computeNextOccurrence(rule, completedRow.due_date, completedIso);
  // Clear recurrence from the completed historical row so it stays cleanly in Completed.
  db.prepare("UPDATE tasks SET recurrence = NULL, updated_at = ? WHERE id = ?").run(now, completedRow.id);
  if (!next) return null;

  const nextPos = nextTaskPosition(completedRow.project_id);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO tasks
        (project_id, title, done, position, due_date, due_time, due_tz, priority, recurrence, assigned_to, note_id,
         created_by, completed_by, created_via_token_id, created_via_name, created_at, updated_at)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
    )
    .run(
      completedRow.project_id,
      completedRow.title,
      nextPos,
      next.nextDueDate,
      completedRow.due_time,
      completedRow.due_tz,
      completedRow.priority,
      JSON.stringify(next.nextRule),
      completedRow.assigned_to,
      completedRow.note_id,
      completedRow.created_by,
      completedRow.created_via_token_id,
      completedRow.created_via_name,
      now,
      now,
    );
  const nextId = Number(lastInsertRowid);

  db.prepare(
    `INSERT INTO subtasks (task_id, title, done, position, created_at, updated_at)
    SELECT ?, title, 0, position, ?, ? FROM subtasks WHERE task_id = ? ORDER BY position ASC, id ASC`,
  ).run(nextId, now, now, completedRow.id);
  copyOffsetReminders(completedRow, nextId, next.nextDueDate, now);
  return getTask(nextId);
}
