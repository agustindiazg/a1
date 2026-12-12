import { HttpError, json, readJson } from "../http.ts";
import { requireCan } from "../permissions.ts";
import { route, type SessionUser } from "../router.ts";
import type { ServerEvents, TaskPatchResponse } from "../../shared/types.ts";
import { db, tx, type TaskRow } from "../db.ts";
import { pickTaskUpdate, type McpTaskUpdateInput } from "../mcp.ts";
import { clientOpIdOf, recalledTask, rememberCreatedTask } from "../task-ops.ts";
import {
  findLiveTask,
  getTask,
  markTaskDeleted,
  nextTaskPosition,
  parseAssignee,
  userTimezone,
  type NewTask,
  type TaskEvents,
} from "../tasks.ts";
import {
  parseDueDate,
  parseDueTime,
  parseDueTz,
  parsePriority,
  parseRecurrence,
  parseSubtaskInputs,
  parseReminderInputs,
  parseTags,
  rejectTaskNotes,
  text,
} from "../validation.ts";

type TaskRoutes = TaskEvents & {
  insertTask(user: SessionUser, projectId: number, item: NewTask, at: { position: number; ts: number }): TaskRow;
  insertTasks(user: SessionUser, projectId: number, items: NewTask[], now: number): TaskRow[];
  setTags(id: number, tags: string[]): void;
  announceNewTasks(actorId: number, projectId: number, rows: TaskRow[]): void;
  clearCompletedTasks(user: SessionUser, projectId: number): number[];
  uncheckDoneTasks(user: SessionUser, projectId: number): TaskRow[];
  update(user: SessionUser, input: McpTaskUpdateInput & { position: unknown }): TaskPatchResponse;
  trashTask(user: SessionUser, id: number): void;
  restoreTrashedTask(user: SessionUser, id: number): TaskRow;
  broadcast(id: number, type: "task-removed", event: ServerEvents["task-removed"]): void;
};

const blankTask = (title: string): NewTask => ({
  title,
  dueDate: null,
  dueTime: null,
  dueTz: null,
  priority: 0,
  recurrence: null,
  subtasks: [],
  reminders: [],
  assignedTo: null,
});

function taskDates(body: Record<string, unknown>, userId: number) {
  const dueDate = body["dueDate"] === undefined ? null : parseDueDate(body["dueDate"]);
  const dueTime = body["dueTime"] === undefined ? null : parseDueTime(body["dueTime"]);
  const dueTz = body["dueTz"] === undefined ? (dueTime ? userTimezone(userId) : null) : parseDueTz(body["dueTz"]);
  if (dueTime && !dueDate) throw new HttpError(400, "dueDate is required when dueTime is set");
  return { dueDate, dueTime, dueTz };
}

function parseNewTask(body: Record<string, unknown>, projectId: number, userId: number): NewTask {
  const title = text(body["title"], "Title");
  const dates = taskDates(body, userId);
  const priority = body["priority"] === undefined ? 0 : parsePriority(body["priority"]);
  const recurrence = body["recurrence"] === undefined ? null : parseRecurrence(body["recurrence"]);
  const subtasks = body["subtasks"] === undefined ? [] : parseSubtaskInputs(body["subtasks"]);
  const reminders = body["reminders"] === undefined ? [] : parseReminderInputs(body["reminders"]);
  const assignedTo = body["assignedTo"] === undefined ? null : parseAssignee(body["assignedTo"], projectId);
  rejectTaskNotes(body["notes"]);
  return { title, ...dates, priority, recurrence, subtasks, reminders, assignedTo };
}

export function registerTaskRoutes(tasks: TaskRoutes): void {
  route(
    "POST",
    "/api/projects/:id/tasks",
    async (req, res, { user, params }) => {
      const projectId = Number(params["id"]);
      requireCan(user, projectId, "edit-tasks");
      const body = await readJson(req);
      const tags = parseTags(body["tags"]);
      const clientOpId = clientOpIdOf(body);
      if (clientOpId) {
        const existing = recalledTask(user.id, clientOpId);
        if (existing) {
          // The task may have moved since this client first sent the creation.
          requireCan(user, existing.project_id, "view");
          return json(res, 200, tasks.toTask(existing, user.id));
        }
      }
      const item = parseNewTask(body, projectId, user.id);
      const now = Date.now();
      const row = tx(() => {
        const created = tasks.insertTask(user, projectId, item, { position: nextTaskPosition(projectId), ts: now });
        if (tags.length) tasks.setTags(created.id, tags);
        if (clientOpId) rememberCreatedTask(user.id, clientOpId, created.id, now);
        return tags.length ? getTask(created.id) : created;
      });
      const task = tasks.toTask(row, user.id);
      tasks.announceNewTasks(user.id, projectId, [row]);
      json(res, 201, task);
    },
    { scope: "tasks:write" },
  );

  route(
    "POST",
    "/api/projects/:id/tasks/bulk",
    async (req, res, { user, params }) => {
      const projectId = Number(params["id"]);
      requireCan(user, projectId, "edit-tasks");
      const body = await readJson(req);
      if (!Array.isArray(body["titles"]) || body["titles"].length === 0)
        throw new HttpError(400, "At least one title is required");
      if (body["titles"].length > 50) throw new HttpError(400, "At most 50 tasks can be added at once");
      const titles = body["titles"].map((raw) => text(raw, "Title"));
      const rows = tx(() => tasks.insertTasks(user, projectId, titles.map(blankTask), Date.now()));
      tasks.broadcastTaskRows(projectId, rows);
      json(res, 201, { tasks: rows.map((row) => tasks.toTask(row)) });
    },
    { scope: "tasks:write" },
  );

  registerTaskEdits(tasks);
  registerRecurrenceUndo(tasks);
}

function registerTaskEdits(tasks: TaskRoutes): void {
  route(
    "DELETE",
    "/api/projects/:id/tasks",
    (_req, res, { user, params, query }) => {
      const projectId = Number(params["id"]);
      requireCan(user, projectId, "edit-tasks");
      if (query.get("done") !== "1") throw new HttpError(400, "Only done=1 bulk deletion is supported");
      json(res, 200, { taskIds: tasks.clearCompletedTasks(user, projectId) });
    },
    { scope: "tasks:write" },
  );

  route(
    "POST",
    "/api/projects/:id/uncheck-all",
    (_req, res, { user, params }) => {
      const projectId = Number(params["id"]);
      const rows = tasks.uncheckDoneTasks(user, projectId);
      tasks.broadcastTaskRows(projectId, rows); // each member gets their own reminders with the tasks, as from MCP uncheck_all_tasks
      json(res, 200, { tasks: rows.map((row) => tasks.toTask(row, user.id)) });
    },
    { scope: "tasks:write" },
  );

  route(
    "PATCH",
    "/api/tasks/:id",
    async (req, res, { user, params }) => {
      const body = await readJson(req);
      const input = { ...pickTaskUpdate(body), taskId: Number(params["id"]), position: body["position"] };
      json(res, 200, tasks.update(user, input));
    },
    { scope: "tasks:write" },
  );

  route(
    "DELETE",
    "/api/tasks/:id",
    (_req, res, { user, params }) => {
      tasks.trashTask(user, Number(params["id"]));
      json(res, 204);
    },
    { scope: "tasks:write" },
  );

  route(
    "POST",
    "/api/tasks/:id/restore",
    (_req, res, { user, params }) => {
      json(res, 200, tasks.toTask(tasks.restoreTrashedTask(user, Number(params["id"])), user.id));
    },
    { scope: "tasks:write" },
  );
}

function registerRecurrenceUndo(tasks: TaskRoutes): void {
  route(
    "POST",
    "/api/tasks/:id/undo-recurrence",
    async (req, res, { user, params }) => {
      const existing = getTask(Number(params["id"]));
      requireCan(user, existing.project_id, "edit-tasks");
      const body = await readJson(req);
      const recurrence = parseRecurrence(body["recurrence"]);
      if (!recurrence) throw new HttpError(400, "recurrence is required to undo recurring completion");
      const nextTaskId =
        body["nextTaskId"] === undefined || body["nextTaskId"] === null ? null : Number(body["nextTaskId"]);
      if (nextTaskId !== null && (!Number.isInteger(nextTaskId) || nextTaskId < 1)) {
        throw new HttpError(400, "Invalid nextTaskId");
      }
      const now = Date.now();
      const { restoredRow, removedNextId } = tx(() => {
        let removedId: number | null = null;
        if (nextTaskId !== null) {
          const spawned = findLiveTask(nextTaskId);
          if (spawned && spawned.project_id === existing.project_id) {
            // Trashed, not deleted: a note showing it drops its line, and its id isn't handed to a new task.
            markTaskDeleted(spawned.id, now);
            removedId = spawned.id;
          }
        }
        db.prepare("UPDATE tasks SET done = 0, completed_by = NULL, recurrence = ?, updated_at = ? WHERE id = ?").run(
          JSON.stringify(recurrence),
          now,
          existing.id,
        );
        return { restoredRow: getTask(existing.id), removedNextId: removedId };
      });
      if (removedNextId !== null)
        tasks.broadcast(existing.project_id, "task-removed", { taskId: removedNextId, projectId: existing.project_id });
      tasks.broadcastTaskRow(existing.project_id, restoredRow);
      json(res, 200, { task: tasks.toTask(restoredRow, user.id), removedTaskId: removedNextId });
    },
    { scope: "tasks:write" },
  );
}
