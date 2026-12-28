import { HttpError, json, readJson } from "../http.ts";
import { requireCan } from "../permissions.ts";
import { route } from "../router.ts";
import type { ServerEvents } from "../../shared/types.ts";
import { db, tx } from "../db.ts";
import { pickTaskUpdate } from "../task-input.ts";
import { clientOpIdOf, recalledTask, rememberCreatedTask } from "../task-ops.ts";
import type { TaskService } from "../task-service.ts";
import { parseNewTask } from "../task-writes.ts";
import { findLiveTask, getTask, markTaskDeleted, type TaskEvents } from "../tasks.ts";
import { parseRecurrence, parseTags } from "../validation.ts";

type TaskRoutes = Pick<TaskEvents, "toTask" | "broadcastTaskRow"> & {
  service: TaskService;
  broadcast(id: number, type: "task-removed", event: ServerEvents["task-removed"]): void;
};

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
      const item = parseNewTask(body, projectId, user.id, { surface: "rest", tags });
      const [row] = tasks.service.create(user, projectId, [item], {
        remember([created], now) {
          if (clientOpId && created) rememberCreatedTask(user.id, clientOpId, created.id, now);
        },
      });
      if (!row) throw new Error("Missing created task");
      json(res, 201, tasks.toTask(row, user.id));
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
      const items = body["titles"].map((title: unknown) =>
        parseNewTask({ title }, projectId, user.id, { surface: "rest", tags: [] }),
      );
      const rows = tasks.service.create(user, projectId, items, { bulk: true });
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
      json(res, 200, { taskIds: tasks.service.clearCompletedTasks(user, projectId) });
    },
    { scope: "tasks:write" },
  );

  route(
    "POST",
    "/api/projects/:id/uncheck-all",
    (_req, res, { user, params }) => {
      const projectId = Number(params["id"]);
      const rows = tasks.service.uncheckDoneTasks(user, projectId);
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
      const { updatedRow, nextRow } = tasks.service.update(user, input, "rest");
      const task = tasks.toTask(updatedRow, user.id);
      json(res, 200, nextRow ? { ...task, nextTask: tasks.toTask(nextRow, user.id) } : task);
    },
    { scope: "tasks:write" },
  );

  route(
    "DELETE",
    "/api/tasks/:id",
    (_req, res, { user, params }) => {
      tasks.service.trashTask(user, Number(params["id"]));
      json(res, 204);
    },
    { scope: "tasks:write" },
  );

  route(
    "POST",
    "/api/tasks/:id/restore",
    (_req, res, { user, params }) => {
      json(res, 200, tasks.toTask(tasks.service.restoreTrashedTask(user, Number(params["id"])), user.id));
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
        db.prepare("UPDATE tasks SET done = 0, completed_by = NULL, completed_via_token_id = NULL, completed_via_name = NULL, recurrence = ?, updated_at = ? WHERE id = ?").run(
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
