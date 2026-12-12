// Ordered offline writes. IndexedDB owns persistence and the store reconciles optimistic rows.
import { isRecord } from "../../../shared/decode.ts";
import { ApiRequestError, UnauthorizedError } from "./api.ts";
import { enqueueOutbox, isNetworkError, newOpId, projectOutbox, removeOutboxOp, type OutboxOp } from "./offline.ts";
import { createdSubtaskId } from "./temp-ids.ts";

const storage = { list: projectOutbox, put: enqueueOutbox, remove: removeOutboxOp };

type OutboxHooks = {
  online(): boolean;
  pendingCount(): number;
  update(patch: { pendingOps?: number; status?: "offline" }): void;
  resolve(id: number): number;
  deleting: Set<number>;
  send(op: OutboxOp): Promise<void>;
  reject(op: OutboxOp): Promise<void>;
  fail(error: unknown): void;
};

/** A queued task creation, by its path and body, for `creating`. */
export function queuedCreation(op: OutboxOp): { projectId: number; title: string; subtasks: number } | null {
  const projectId = Number(/^\/api\/(?:projects|lists)\/(\d+)\/tasks$/.exec(op.path)?.[1]);
  const body = op.body && typeof op.body === "object" ? op.body : {};
  const title = "title" in body ? body.title : undefined;
  const subtasks = "subtasks" in body && Array.isArray(body.subtasks) ? body.subtasks.length : 0;
  return Number.isInteger(projectId) && typeof title === "string" ? { projectId, title: title.trim(), subtasks } : null;
}

/** The task a queued op deletes (by the path it is sent to), if it is a deletion. */
export function queuedDeletion(method: string, path: string): number | null {
  const id = Number(/^\/api\/tasks\/(\d+)$/.exec(path)?.[1]);
  return method === "DELETE" && Number.isInteger(id) ? id : null;
}

/** The temporary ids of the subtasks a queued op is to create. */
export function subtaskIdsOf(op: OutboxOp): number[] {
  return [...(op.tempSubtaskId !== undefined ? [op.tempSubtaskId] : []), ...(op.tempSubtaskIds ?? [])];
}

/** A deletion the server says is already done (a retry after its answer was lost): nothing to report. */
function alreadyDone(op: OutboxOp, err: unknown): boolean {
  return op.method === "DELETE" && err instanceof ApiRequestError && err.status === 404;
}

/** A body queued before lists became projects, in today's terms (task descriptions are gone). */
function remapBody(body: unknown): unknown {
  if (!isRecord(body)) return body;
  const { listId, listIds, notes: _notes, ...rest } = body;
  return {
    ...rest,
    ...(listId !== undefined && { projectId: listId }),
    ...(listIds !== undefined && { projectIds: listIds }),
  };
}

function temporaryTarget(path: string): number | null {
  const id = /\/(?:tasks|subtasks|reminders)\/(-\d+)(?:\/|$)/.exec(path)?.[1];
  return id === undefined ? null : Number(id);
}

function createdChildren(op: OutboxOp): number[] {
  const ids = subtaskIdsOf(op);
  if (op.tempReminderId !== undefined) ids.push(op.tempReminderId);
  return ids;
}

export class Outbox {
  private readonly hooks: OutboxHooks;
  private readonly disk: typeof storage;
  private queueing = 0;
  private lastQueuedAt = 0;
  private flushing: Promise<boolean> | null = null;
  private flushAgain = false;
  private readonly dropped = new Set<string>();

  constructor(hooks: OutboxHooks, disk = storage) {
    this.hooks = hooks;
    this.disk = disk;
  }

  /** Seed the clock even on an offline boot, before another edit can overtake a persisted creation. */
  async read(): Promise<OutboxOp[]> {
    const ops = await this.disk.list();
    for (const op of ops) this.lastQueuedAt = Math.max(this.lastQueuedAt, op.createdAt);
    return ops;
  }

  /** A direct request must not overtake writes still being persisted or replayed. */
  shouldQueue(): boolean {
    return !this.hooks.online() || this.flushing !== null || this.queueing > 0 || this.hooks.pendingCount() > 0;
  }

  async enqueue(
    op: Omit<OutboxOp, "opId" | "createdAt">,
    opId = newOpId(),
    offline = !this.hooks.online(),
  ): Promise<void> {
    this.queueing++;
    try {
      this.lastQueuedAt = Math.max(Date.now(), this.lastQueuedAt + 1);
      await this.disk.put({ ...op, opId, createdAt: this.lastQueuedAt });
      const pendingOps = (await this.disk.list()).length;
      this.hooks.update({ pendingOps, ...(offline ? { status: "offline" } : {}) });
    } finally {
      this.queueing--;
    }
    if (!offline) void this.flush();
  }

  private remapPath(path: string): string {
    return path
      .replace(/^\/api\/lists(?=\/)/, "/api/projects")
      .replace(
        /\/(tasks|subtasks|reminders)\/(-\d+)/,
        (_, kind: string, neg: string) => "/" + kind + "/" + this.hooks.resolve(Number(neg)),
      );
  }

  /** Persist confirmed ids before removing the creation. A reload forgets the in-memory mapping. */
  async rewritePaths(): Promise<void> {
    for (const op of await this.disk.list()) {
      const path = this.remapPath(op.path);
      if (path === op.path) continue;
      await this.disk.put({ ...op, path });
      const deleted = queuedDeletion(op.method, path);
      if (deleted !== null) this.hooks.deleting.add(deleted);
    }
  }

  /** A rejected task takes its original subtasks, queued additions and their later edits with it. */
  async dropDependents(tempTaskId: number, subtaskCount: number): Promise<Set<number>> {
    const rows = new Set([
      tempTaskId,
      ...Array.from({ length: subtaskCount }, (_, place) => createdSubtaskId(tempTaskId, place)),
    ]);
    const namesRow = (op: OutboxOp) => {
      const id = temporaryTarget(this.remapPath(op.path));
      return id !== null && rows.has(id);
    };
    const behind = (await this.disk.list()).filter(
      (op) => namesRow(op) || createdChildren(op).some((id) => rows.has(id)),
    );
    for (const op of behind) {
      for (const id of createdChildren(op)) rows.add(id);
    }
    const dependents = (await this.disk.list()).filter(namesRow);
    for (const op of [...behind, ...dependents]) {
      if (this.dropped.has(op.opId)) continue;
      this.dropped.add(op.opId);
      await this.disk.remove(op.opId);
    }
    return rows;
  }

  /** A snapshot must wait for a running replay, even when another caller started it. */
  drain(): Promise<boolean> {
    return this.flushing ?? this.flush();
  }

  /** Writes enqueued during replay request another pass without waiting on their own sender. */
  flush(): Promise<boolean> {
    if (this.flushing) {
      this.flushAgain = true;
      return Promise.resolve(false);
    }
    if (!this.hooks.online()) return Promise.resolve(false);
    this.flushing = this.runPasses();
    return this.flushing;
  }

  private async runPasses(): Promise<boolean> {
    let sentAny = false;
    try {
      do {
        const sent = await this.flushQueued();
        if (sent === null) return false;
        sentAny ||= sent;
      } while (this.flushAgain);
      return sentAny;
    } finally {
      this.flushing = null;
    }
  }

  private async flushQueued(): Promise<boolean | null> {
    this.flushAgain = false;
    this.dropped.clear();
    const ops = await this.read();
    this.hooks.update({ pendingOps: ops.length });
    let sentAny = false;
    for (const op of ops) {
      if (this.dropped.has(op.opId)) continue;
      const sent = await this.replay(op);
      if (sent === null) return null;
      sentAny ||= sent;
      this.hooks.update({ pendingOps: (await this.disk.list()).length });
    }
    return sentAny;
  }

  /** True when sent, false when discarded, null when the whole pass must stop. */
  private async replay(op: OutboxOp): Promise<boolean | null> {
    const path = this.remapPath(op.path);
    const deleted = queuedDeletion(op.method, path);
    // Creations precede their edits. An unresolved target here has lost its creation.
    let sent = false;
    let failure: unknown;
    if (temporaryTarget(path) === null) {
      try {
        await this.hooks.send({ ...op, path, body: remapBody(op.body) });
        sent = true;
      } catch (err) {
        if (err instanceof UnauthorizedError) return null;
        if (isNetworkError(err)) {
          this.hooks.update({ status: "offline" });
          return null;
        }
        failure = err;
      }
    }
    await this.disk.remove(op.opId);
    if (deleted !== null) this.hooks.deleting.delete(deleted);
    if (!sent) await this.hooks.reject(op);
    if (failure !== undefined && !alreadyDone(op, failure)) this.hooks.fail(failure);
    return sent;
  }
}
