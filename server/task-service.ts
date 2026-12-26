import type { ServerEvents } from "../shared/types.ts";
import { all, db, one, tx, type TaskRow } from "./db.ts";
import { HttpError } from "./http.ts";
import { requireCan } from "./permissions.ts";
import { memberIds } from "./projects.ts";
import { notifyProjectPush } from "./push.ts";
import type { TaskUpdateInput } from "./task-input.ts";
import {
  applyTaskUpdate,
  insertTasks,
  type TaskActor,
  type TaskCreator,
  type TaskSurface,
  type TaskUpdateResult,
} from "./task-writes.ts";
import {
  findTaskIncludingDeleted,
  getTask,
  markTaskDeleted,
  unmarkTaskDeleted,
  type NewTask,
  type TaskEvents,
} from "./tasks.ts";

type Events = Pick<TaskEvents, "broadcastTaskRow" | "broadcastTaskRows"> & {
  broadcast<K extends "task-removed" | "tasks-removed">(id: number, type: K, data: ServerEvents[K]): void;
  sendTo(ids: number[], type: "task-removed", data: ServerEvents["task-removed"]): void;
  rememberNextLine(result: TaskUpdateResult): void;
};

type CreateOptions = {
  bulk?: boolean;
  /** Store the caller's retry key in the same transaction as the new tasks. */
  remember?(rows: TaskRow[], now: number): void;
};

const projectName = db.prepare("SELECT name FROM projects WHERE id = ?");

function pushTask(actorId: number, row: TaskRow, action: "added to" | "completed in"): void {
  const project = one<{ name: string }>(projectName, row.project_id);
  if (project) notifyProjectPush(row.project_id, actorId, { action, projectName: project.name, body: row.title });
}

function deleteOne(user: TaskActor, taskId: number, now: number): TaskRow {
  const existing = getTask(taskId);
  requireCan(user, existing.project_id, "edit-tasks");
  markTaskDeleted(existing.id, now);
  return existing;
}

/** Public operations commit before notifying devices. Notes use applyTaskUpdate in their own transaction. */
export class TaskService {
  private readonly events: Events;
  constructor(events: Events) {
    this.events = events;
  }

  create(user: TaskCreator & TaskActor, projectId: number, items: NewTask[], options: CreateOptions = {}): TaskRow[] {
    requireCan(user, projectId, "edit-tasks");
    const now = Date.now();
    const rows = tx(() => {
      const created = insertTasks(user, projectId, items, now);
      options.remember?.(created, now);
      return created;
    });
    const [only] = rows;
    if (!options.bulk && rows.length === 1 && only) {
      this.events.broadcastTaskRow(projectId, only);
      pushTask(user.id, only, "added to");
    } else this.events.broadcastTaskRows(projectId, rows);
    return rows;
  }

  update(user: TaskActor, input: TaskUpdateInput & { position?: unknown }, surface: TaskSurface): TaskUpdateResult {
    const result = tx(() => applyTaskUpdate(user, input, surface, Date.now()));
    this.events.rememberNextLine(result);
    this.sendUpdate(result);
    if (!result.existing.done && result.updatedRow.done) pushTask(user.id, result.updatedRow, "completed in");
    return result;
  }

  /** Batch edits send one event per project, except moves whose former members need separate removals. */
  updateMany(user: TaskActor, updates: TaskUpdateInput[]): TaskRow[] {
    const now = Date.now();
    const applied = tx(() => updates.map((input, i) => applyTaskUpdate(user, input, "mcp", now + i)));
    // The first broadcast can resync an entire note, including later edits in this batch.
    for (const result of applied) this.events.rememberNextLine(result);
    const byProject = new Map<number, TaskRow[]>();
    for (const result of applied) {
      if (result.movedFrom !== null) {
        this.sendUpdate(result);
        continue;
      }
      const id = result.updatedRow.project_id;
      const rows = byProject.get(id) ?? [];
      rows.push(result.updatedRow);
      if (result.nextRow) rows.push(result.nextRow);
      byProject.set(id, rows);
    }
    for (const [id, rows] of byProject) {
      if (rows.length === 1 && rows[0]) this.events.broadcastTaskRow(id, rows[0]);
      else this.events.broadcastTaskRows(id, rows);
    }
    return applied.map((result) => result.updatedRow);
  }

  private sendUpdate({ updatedRow, nextRow, movedFrom }: TaskUpdateResult): void {
    const id = updatedRow.project_id;
    if (movedFrom !== null) {
      const stillIn = new Set(memberIds(id));
      const removedFor = memberIds(movedFrom).filter((uid) => !stillIn.has(uid));
      if (removedFor.length)
        this.events.sendTo(removedFor, "task-removed", { taskId: updatedRow.id, projectId: movedFrom });
    }
    if (nextRow) this.events.broadcastTaskRows(id, [updatedRow, nextRow]);
    else this.events.broadcastTaskRow(id, updatedRow);
  }

  trashTask(user: TaskActor, taskId: number): TaskRow {
    const existing = deleteOne(user, taskId, Date.now());
    this.events.broadcast(existing.project_id, "task-removed", { taskId: existing.id, projectId: existing.project_id });
    return existing;
  }

  trashMany(user: TaskActor, taskIds: number[]): void {
    const now = Date.now();
    const byProject = tx(() => {
      const grouped = new Map<number, number[]>();
      for (const id of taskIds) {
        const existing = deleteOne(user, id, now);
        const arr = grouped.get(existing.project_id) ?? [];
        arr.push(existing.id);
        grouped.set(existing.project_id, arr);
      }
      return grouped;
    });
    for (const [projectId, ids] of byProject) {
      if (ids.length === 1 && ids[0] !== undefined)
        this.events.broadcast(projectId, "task-removed", { taskId: ids[0], projectId });
      else this.events.broadcast(projectId, "tasks-removed", { projectId, taskIds: ids });
    }
  }

  restoreTrashedTask(user: TaskActor, taskId: number): TaskRow {
    const existing = findTaskIncludingDeleted(taskId);
    if (!existing) throw new HttpError(404, "Task not found");
    requireCan(user, existing.project_id, "edit-tasks");
    if (existing.deleted_at === null) throw new HttpError(409, "Task is not deleted");
    unmarkTaskDeleted(existing.id, Date.now());
    const row = getTask(existing.id);
    this.events.broadcastTaskRow(row.project_id, row);
    return row;
  }

  /** Soft-deletes a project's completed tasks (note-linked ones stay: their note owns them). */
  clearCompletedTasks(user: TaskActor, projectId: number): number[] {
    requireCan(user, projectId, "edit-tasks");
    const now = Date.now();
    const taskIds = tx(() => {
      const rows = all<{ id: number }>(
        db.prepare("SELECT id FROM tasks WHERE project_id = ? AND done = 1 AND deleted_at IS NULL AND note_id IS NULL"),
        projectId,
      );
      if (rows.length > 0) {
        db.prepare(
          "UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE project_id = ? AND done = 1 AND deleted_at IS NULL AND note_id IS NULL",
        ).run(now, now, projectId);
      }
      return rows.map((r) => r.id);
    });
    if (taskIds.length > 0) this.events.broadcast(projectId, "tasks-removed", { projectId, taskIds });
    return taskIds;
  }

  uncheckDoneTasks(user: TaskActor, projectId: number): TaskRow[] {
    requireCan(user, projectId, "edit-tasks");
    const now = Date.now();
    const rows = tx(() => {
      const ids = all<{ id: number }>(
        db.prepare("SELECT id FROM tasks WHERE project_id = ? AND done = 1 AND deleted_at IS NULL"),
        projectId,
      ).map((r) => r.id);
      if (ids.length === 0) return [];
      db.prepare(
        "UPDATE tasks SET done = 0, completed_by = NULL, completed_via_token_id = NULL, completed_via_name = NULL, updated_at = ? WHERE project_id = ? AND done = 1 AND deleted_at IS NULL",
      ).run(now, projectId);
      return ids.map((id) => getTask(id));
    });

    if (rows.length) this.events.broadcastTaskRows(projectId, rows);
    return rows;
  }
}
