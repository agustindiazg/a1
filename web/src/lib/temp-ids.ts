// Rows made on this device (a task or subtask just added, or added offline) get a temporary id below
// zero until the server confirms them with a real one. This is the one place that knows the rules:
// what a temporary id maps to, who is waiting for a confirmation, and which unconfirmed tasks are
// still worth keeping when a snapshot arrives. Pure: no store, no DOM.
import type { Task } from "../../../shared/types.ts";

export const isTempId = (id: number): boolean => id < 0;

/**
 * What a waiting action should do once its row's creation is over: send to this id (the real one, or
 * the temporary one again when the creation was queued to send later), or drop (the server refused it).
 */
export type Confirmation = number | null;

export type TempIds = {
  /** A new temporary id. */
  next(): number;
  /** A creation request for `tempId` is on its way. */
  track(tempId: number): void;
  /** The server confirmed `tempId` as `realId`. */
  settle(tempId: number, realId: number): void;
  /**
   * The creation is queued in the outbox, to send later (also how the outbox's ops are restored on a
   * new start); whoever waited carries on with the temporary id, to be queued behind it.
   */
  queued(tempId: number): void;
  /** The server refused the creation; whoever waited drops its action. */
  rejected(tempId: number): void;
  /** The real id for `id`, or `id` itself when it isn't a confirmed temporary one. */
  resolve(id: number): number;
  /** `id` once its creation is over: immediately unless a creation request for it is still in flight. */
  whenConfirmed(id: number): Promise<Confirmation>;
  /** Temporary ids that will still be confirmed: their creation is in flight or queued in the outbox. */
  unsynced(): ReadonlySet<number>;
  /** Forgets everything (sign-out); whoever waited drops its action. */
  clear(): void;
};

export function createTempIds(): TempIds {
  let last = 0;
  const confirmed = new Map<number, number>();
  const waiting = new Map<number, ((outcome: Confirmation) => void)[]>();
  const parked = new Set<number>();

  function finish(tempId: number, outcome: Confirmation): void {
    const waiters = waiting.get(tempId) ?? [];
    waiting.delete(tempId);
    for (const wake of waiters) wake(outcome);
  }

  const resolve = (id: number): number => confirmed.get(id) ?? id;

  return {
    next: () => --last,
    track: (tempId) => {
      waiting.set(tempId, waiting.get(tempId) ?? []);
    },
    settle: (tempId, realId) => {
      confirmed.set(tempId, realId);
      parked.delete(tempId);
      finish(tempId, realId);
    },
    queued: (tempId) => {
      parked.add(tempId);
      last = Math.min(last, tempId); // never hand out an id an older session left in the outbox
      finish(tempId, tempId);
    },
    rejected: (tempId) => {
      parked.delete(tempId);
      finish(tempId, null);
    },
    resolve,
    whenConfirmed: (id) => {
      const waiters = waiting.get(id);
      if (!waiters) return Promise.resolve(resolve(id));
      return new Promise((wake) => waiters.push(wake));
    },
    unsynced: () => new Set([...waiting.keys(), ...parked]),
    clear: () => {
      confirmed.clear();
      parked.clear();
      for (const tempId of waiting.keys()) finish(tempId, null);
    },
  };
}

/**
 * The tasks after a snapshot arrives: the snapshot's own, plus tasks on this device that only exist
 * here. A task with a temporary id is kept only while something will still confirm it (`unsynced`: its
 * creation is queued in the outbox or in flight); otherwise it is a leftover (say, cached while a
 * request was on its way) and the server's list is the truth.
 */
export function mergeSnapshotTasks(fresh: readonly Task[], current: ReadonlyMap<number, Task>, unsynced: ReadonlySet<number>): Map<number, Task> {
  const tasks = new Map<number, Task>();
  for (const task of fresh) if (!isTempId(task.id) || unsynced.has(task.id)) tasks.set(task.id, task);
  for (const [id, task] of current) if (isTempId(id) && unsynced.has(id) && !tasks.has(id)) tasks.set(id, task);
  return tasks;
}
