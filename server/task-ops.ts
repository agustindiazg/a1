import { db, one, type TaskRow } from "./db.ts";

const q = {
  idempotency: db.prepare(`
    SELECT t.* FROM idempotency_keys k JOIN tasks t ON t.id = k.task_id
    WHERE k.user_id = ? AND k.op_key = ?`),
  insertIdempotency: db.prepare(
    "INSERT OR IGNORE INTO idempotency_keys (op_key, user_id, task_id, created_at) VALUES (?, ?, ?, ?)",
  ),
  taskOpRecall: db.prepare(
    "SELECT result_json FROM task_op_keys WHERE user_id = ? AND task_id = ? AND kind = ? AND op_key = ?",
  ),
  taskOpRemember: db.prepare(
    "INSERT OR IGNORE INTO task_op_keys (op_key, user_id, task_id, kind, result_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ),
};

export function recalledTask(userId: number, opKey: string): TaskRow | undefined {
  return one<TaskRow>(q.idempotency, userId, opKey);
}

export function rememberCreatedTask(userId: number, opKey: string, taskId: number, now: number): void {
  q.insertIdempotency.run(opKey, userId, taskId, now);
}

/** The optional key a client sends with a creation so that sending it again doesn't create twice (`clientOpId`). */
export function clientOpIdOf(body: Record<string, unknown>): string | null {
  const raw = body["clientOpId"];
  return typeof raw === "string" && raw.trim() ? raw.trim().slice(0, 64) : null;
}

/** An add on a task by a user, with the client key it came with (null: none); `kind` is "subtasks", "reminder" or "snooze". */
export type TaskOp = { userId: number; taskId: number; kind: "subtasks" | "reminder" | "snooze"; opKey: string | null };

/** What an earlier add of this kind on this task with the same client key answered, if any. */
export function recallTaskOp({ userId, taskId, kind, opKey }: TaskOp): { value: unknown } | null {
  if (!opKey) return null;
  const row = one<{ result_json: string }>(q.taskOpRecall, userId, taskId, kind, opKey);
  return row ? { value: JSON.parse(row.result_json) } : null;
}

export function rememberTaskOp({ userId, taskId, kind, opKey }: TaskOp, value: unknown, now: number): void {
  if (opKey) q.taskOpRemember.run(opKey, userId, taskId, kind, JSON.stringify(value), now);
}
