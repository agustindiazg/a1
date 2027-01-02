import type { RecurrenceRule, ReminderInput, Subtask, Task, TaskPriority } from "../shared/types.ts";
import { db, isProjectMember, one, type SubtaskRow, type TaskRow } from "./db.ts";
import { HttpError } from "./http.ts";
import { can, requireCan, type ProjectAction } from "./permissions.ts";

export type NewTask = {
  title: string;
  tags: string[];
  dueDate: string | null;
  dueTime: string | null;
  dueTz: string | null;
  priority: TaskPriority;
  recurrence: RecurrenceRule | null;
  subtasks: { title: string; done: boolean }[];
  reminders: ReminderInput[];
  assignedTo: number | null;
};

export type TaskEvents = {
  toTask(row: TaskRow, userId?: number): Task;
  broadcastTaskRow(projectId: number, row: TaskRow): void;
  broadcastTaskRows(projectId: number, rows: TaskRow[]): void;
};

const q = {
  taskAny: db.prepare("SELECT * FROM tasks WHERE id = ?"),
  untrashTask: db.prepare("UPDATE tasks SET deleted_at = NULL, updated_at = ? WHERE id = ?"),

  maxTaskPosition: db.prepare(
    "SELECT COALESCE(MAX(position), 0) AS maxPos FROM tasks WHERE project_id = ? AND deleted_at IS NULL",
  ),
  task: db.prepare("SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL"),
  trashTask: db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?"),
};

export function findTaskIncludingDeleted(id: number): TaskRow | undefined {
  return one<TaskRow>(q.taskAny, id);
}

export function unmarkTaskDeleted(id: number, now: number): void {
  q.untrashTask.run(now, id);
}

export function findLiveTask(id: number): TaskRow | undefined {
  return one<TaskRow>(q.task, id);
}

export function markTaskDeleted(id: number, now: number): void {
  q.trashTask.run(now, now, id);
}

export function getTask(id: number): TaskRow {
  const t = findLiveTask(id);
  if (!t) throw new HttpError(404, "Task not found");
  return t;
}

/**
 * A task the actor may act on. One that doesn't exist and one in a project they can't see get the
 * same 404, so ids can't be probed; a member who lacks `action` gets 403. `deleted` also finds trashed ones.
 */
export function requireTask(
  actor: { id: number; allowedProjectIds?: ReadonlySet<number> | null },
  id: number,
  action: ProjectAction,
  { deleted = false }: { deleted?: boolean } = {},
): TaskRow {
  const row = deleted ? findTaskIncludingDeleted(id) : findLiveTask(id);
  if (!row || !can(actor, row.project_id, "view")) throw new HttpError(404, "Task not found");
  requireCan(actor, row.project_id, action);
  return row;
}

export function nextTaskPosition(projectId: number): number {
  const maxPos = one<{ maxPos: number }>(q.maxTaskPosition, projectId)?.maxPos ?? 0;
  return Math.max(maxPos + 1024, Date.now());
}

export function toSubtask(r: SubtaskRow): Subtask {
  return { id: r.id, taskId: r.task_id, title: r.title, done: r.done === 1, position: r.position };
}

export function parseAssignee(value: unknown, projectId: number): number | null {
  if (value === null || value === "") return null;
  const uid = Number(value);
  if (!Number.isInteger(uid) || !isProjectMember(projectId, uid)) {
    throw new HttpError(400, "Assignee must be a member of this project");
  }
  return uid;
}

export function userTimezone(userId: number): string | null {
  const row = one<{ timezone: string | null }>(db.prepare("SELECT timezone FROM users WHERE id = ?"), userId);
  return row?.timezone ?? null;
}
