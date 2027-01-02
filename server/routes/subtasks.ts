import { HttpError, json, readJson } from "../http.ts";
import { can, requireCan } from "../permissions.ts";
import { route, type SessionUser } from "../router.ts";
import { db, one, tx, type SubtaskRow } from "../db.ts";
import type { Subtask } from "../../shared/types.ts";
import { clientOpIdOf, recallTaskOp, rememberTaskOp, type TaskOp } from "../task-ops.ts";
import { findLiveTask, getTask, nextTaskPosition, requireTask, toSubtask, type TaskEvents } from "../tasks.ts";
import { text } from "../validation.ts";

const q = {
  subtaskById: db.prepare("SELECT * FROM subtasks WHERE id = ?"),
  maxSubtaskPosition: db.prepare("SELECT COALESCE(MAX(position), 0) AS maxPos FROM subtasks WHERE task_id = ?"),

  count: db.prepare("SELECT COUNT(*) AS n FROM subtasks WHERE task_id = ?"),
  touch: db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?"),
  remove: db.prepare("DELETE FROM subtasks WHERE id = ?"),
};

/** Like requireTask: a subtask whose task the user can't see answers like one that doesn't exist. */
function requireSubtask(user: SessionUser, id: number) {
  const existing = one<SubtaskRow>(q.subtaskById, id);
  const parent = existing ? findLiveTask(existing.task_id) : undefined;
  if (!existing || !parent || !can(user, parent.project_id, "view")) throw new HttpError(404, "Subtask not found");
  requireCan(user, parent.project_id, "edit-tasks");
  return { existing, parent };
}

function getSubtask(id: number): SubtaskRow {
  const subtask = one<SubtaskRow>(q.subtaskById, id);
  if (!subtask) throw new HttpError(404, "Subtask not found");
  return subtask;
}

function subtaskPosition(value: unknown, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new HttpError(400, "position must be a finite number");
  return value;
}

export function registerSubtaskRoutes(tasks: TaskEvents): void {
  route(
    "POST",
    "/api/tasks/:id/subtasks",
    async (req, res, { user, params }) => {
      const parent = requireTask(user, Number(params["id"]), "edit-tasks");
      const body = await readJson(req);
      const op: TaskOp = { userId: user.id, taskId: parent.id, kind: "subtasks", opKey: clientOpIdOf(body) };
      const replay = recallTaskOp(op);
      if (replay) return json(res, 200, { task: tasks.toTask(parent, user.id), subtasks: replay.value });
      const titles: string[] = Array.isArray(body["titles"])
        ? body["titles"].map((t) => text(t, "Subtask title"))
        : [text(body["title"], "Subtask title")];
      if (titles.length === 0) throw new HttpError(400, "At least one subtask title is required");
      const existingCount = one<{ n: number }>(q.count, parent.id)?.n ?? 0;
      if (existingCount + titles.length > 50) throw new HttpError(400, "At most 50 subtasks per task");
      const now = Date.now();
      const { updatedParent, created } = tx(() => {
        const basePos = one<{ maxPos: number }>(q.maxSubtaskPosition, parent.id)?.maxPos ?? 0;
        const ins = db.prepare(
          "INSERT INTO subtasks (task_id, title, done, position, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?)",
        );
        const added: Subtask[] = titles.map((t, i) => {
          const pos = basePos + (i + 1) * 1024;
          const { lastInsertRowid } = ins.run(parent.id, t, pos, now, now);
          return toSubtask(getSubtask(Number(lastInsertRowid)));
        });
        q.touch.run(now, parent.id);
        rememberTaskOp(op, added, now);
        return { updatedParent: getTask(parent.id), created: added };
      });
      tasks.broadcastTaskRow(parent.project_id, updatedParent);
      json(res, 201, { task: tasks.toTask(updatedParent, user.id), subtasks: created });
    },
    { scope: "tasks:write" },
  );

  registerSubtaskEdits(tasks);
}

function registerSubtaskEdits(tasks: TaskEvents): void {
  route(
    "PATCH",
    "/api/subtasks/:id",
    async (req, res, { user, params }) => {
      const { existing, parent } = requireSubtask(user, Number(params["id"]));
      const body = await readJson(req);
      const title = body["title"] === undefined ? existing.title : text(body["title"], "Subtask title");
      const done = body["done"] === undefined ? existing.done === 1 : body["done"] === true;
      const position = subtaskPosition(body["position"], existing.position);
      const now = Date.now();
      const { updatedParent, updatedSub } = tx(() => {
        db.prepare("UPDATE subtasks SET title = ?, done = ?, position = ?, updated_at = ? WHERE id = ?").run(
          title,
          done ? 1 : 0,
          position,
          now,
          existing.id,
        );
        q.touch.run(now, parent.id);
        return { updatedParent: getTask(parent.id), updatedSub: toSubtask(getSubtask(existing.id)) };
      });
      tasks.broadcastTaskRow(parent.project_id, updatedParent);
      json(res, 200, { task: tasks.toTask(updatedParent, user.id), subtask: updatedSub });
    },
    { scope: "tasks:write" },
  );

  route(
    "DELETE",
    "/api/subtasks/:id",
    (_req, res, { user, params }) => {
      const { existing, parent } = requireSubtask(user, Number(params["id"]));
      const now = Date.now();
      const updatedParent = tx(() => {
        q.remove.run(existing.id);
        q.touch.run(now, parent.id);
        return getTask(parent.id);
      });
      tasks.broadcastTaskRow(parent.project_id, updatedParent);
      json(res, 200, { task: tasks.toTask(updatedParent, user.id) });
    },
    { scope: "tasks:write" },
  );

  route(
    "POST",
    "/api/subtasks/:id/promote",
    (_req, res, { user, params }) => {
      const { existing, parent } = requireSubtask(user, Number(params["id"]));
      const now = Date.now();
      const { updatedParent, promotedRow } = tx(() => {
        const pos = nextTaskPosition(parent.project_id);
        const { lastInsertRowid } = db
          .prepare(
            `INSERT INTO tasks (project_id, title, done, position, created_by, completed_by,
           completed_via_token_id, completed_via_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            parent.project_id,
            existing.title,
            existing.done,
            pos,
            user.id,
            existing.done ? user.id : null,
            existing.done ? user.tokenId : null,
            existing.done ? user.tokenName : null,
            now,
            now,
          );
        q.remove.run(existing.id);
        q.touch.run(now, parent.id);
        return { updatedParent: getTask(parent.id), promotedRow: getTask(Number(lastInsertRowid)) };
      });
      tasks.broadcastTaskRows(parent.project_id, [updatedParent, promotedRow]);
      json(res, 201, { parentTask: tasks.toTask(updatedParent, user.id), task: tasks.toTask(promotedRow, user.id) });
    },
    { scope: "tasks:write" },
  );
}
