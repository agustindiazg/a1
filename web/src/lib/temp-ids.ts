// Rows made on this device (a task or subtask just added, or added offline) get a temporary id below
// zero until the server confirms them with a real one. This is the one place that knows the rules:
// what a temporary id maps to, who is waiting for a confirmation, and which unconfirmed tasks are
// still worth keeping when a snapshot arrives. Pure: no store, no DOM.
import type { Subtask, Task, TaskReminder } from "../../../shared/types.ts";

declare const idKind: unique symbol;
/** A task or subtask id made on this device (below zero) that the server has never seen. */
export type TempId = number & { readonly [idKind]: "temp" };
/** A task or subtask id the server gave out. API paths and payloads take only these (see api-paths.ts). */
export type ServerId = number & { readonly [idKind]: "server" };

export const isTempId = (id: number): id is TempId => id < 0;
export const isServerId = (id: number): id is ServerId => id > 0;

/** An id the server sent back, checked: a row id from the server is always above zero. */
export function toServerId(id: number): ServerId {
  if (!isServerId(id)) throw new RangeError(`Expected an id from the server, got ${id}`);
  return id;
}

/** A row's id, as one of the two kinds (row ids are never zero). */
function rowId(id: number): ServerId | TempId {
  if (isServerId(id) || isTempId(id)) return id;
  throw new RangeError(`A row id is never ${id}`);
}

/**
 * What a waiting action should do once its row's creation is over: send to this server id, queue behind
 * the creation with the temporary id (it was queued to send later), or drop (the server refused it).
 */
export type Confirmation = ServerId | TempId | null;

/**
 * The temporary id of the subtask made together with its task at `place` (0 is the first): they get the
 * ids right below the task's, in order (see store.ts `addTask`).
 */
export const createdSubtaskId = (taskId: number, place: number): number => taskId - 1 - place;

export type TempIds = {
  /** A new temporary id. */
  next(): TempId;
  /** A creation request for `tempId` is on its way. */
  track(tempId: number): void;
  /** The server confirmed `tempId` as `realId`. */
  settle(tempId: number, realId: ServerId): void;
  /**
   * The creation is queued in the outbox, to send later (also how the outbox's ops are restored on a
   * new start); whoever waited carries on with the temporary id, to be queued behind it.
   */
  queued(tempId: number): void;
  /** `tempId` is taken (by a row an older session left in the outbox): never hand it out. */
  reserve(tempId: number): void;
  /** The server refused the creation; whoever waited drops its action. */
  rejected(tempId: number): void;
  /** The real id for `id`, or `id` itself when it isn't a confirmed temporary one. */
  resolve(id: number): ServerId | TempId;
  /** `id` once its creation is over: immediately unless a creation request for it is still in flight. */
  whenConfirmed(id: number): Promise<Confirmation>;
  /** Temporary ids that will still be confirmed: their creation is in flight or queued in the outbox. */
  unsynced(): ReadonlySet<number>;
  /** Forgets everything (sign-out); whoever waited drops its action. */
  clear(): void;
  /**
   * Runs `change` (which settles, queues or refuses several ids: a task and the subtasks made with it)
   * and then wakes whoever waited on any of them in the order they started waiting, so their requests
   * go out in the order the person made them (a subtask checked before its task was deleted is sent first).
   */
  together(change: () => void): void;
};

export function createTempIds(): TempIds {
  let last = 0;
  const confirmed = new Map<number, ServerId>();
  type Waiter = { order: number; wake: (outcome: Confirmation) => void };
  const waiting = new Map<number, Waiter[]>();
  const parked = new Set<number>();
  let waits = 0;
  /** Inside `together`: who is to be woken at its end, and with what. */
  let held: { waiter: Waiter; outcome: Confirmation }[] | null = null;

  function finish(tempId: number, outcome: Confirmation): void {
    const waiters = waiting.get(tempId) ?? [];
    waiting.delete(tempId);
    if (held) held.push(...waiters.map((waiter) => ({ waiter, outcome })));
    else for (const { wake } of waiters) wake(outcome);
  }

  const resolve = (id: number): ServerId | TempId => confirmed.get(id) ?? rowId(id);

  return {
    next: () => {
      last -= 1;
      if (!isTempId(last)) throw new RangeError("Temporary ids count down from -1");
      return last;
    },
    track: (tempId) => {
      waiting.set(tempId, waiting.get(tempId) ?? []);
    },
    settle: (tempId, realId) => {
      confirmed.set(tempId, realId);
      parked.delete(tempId);
      finish(tempId, realId);
    },
    reserve: (tempId) => {
      last = Math.min(last, tempId);
    },
    queued: (tempId) => {
      parked.add(tempId);
      last = Math.min(last, tempId); // never hand out an id an older session left in the outbox
      finish(tempId, rowId(tempId));
    },
    rejected: (tempId) => {
      parked.delete(tempId);
      finish(tempId, null);
    },
    resolve,
    whenConfirmed: (id) => {
      const waiters = waiting.get(id);
      if (!waiters) return Promise.resolve(resolve(id));
      return new Promise((wake) => waiters.push({ order: ++waits, wake }));
    },
    unsynced: () => new Set([...waiting.keys(), ...parked]),
    clear: () => {
      confirmed.clear();
      parked.clear();
      for (const tempId of waiting.keys()) finish(tempId, null);
    },
    together: (change) => {
      if (held) return change();
      held = [];
      try {
        change();
      } finally {
        const woken = held.sort((a, b) => a.waiter.order - b.waiter.order);
        held = null;
        for (const { waiter, outcome } of woken) waiter.wake(outcome);
      }
    },
  };
}

/** A confirmed task without the subtasks and reminders it was cached with that nothing will confirm any more. */
function withoutLeftoverRows(task: Task, unsynced: ReadonlySet<number>): Task {
  const subtasks = task.subtasks.filter((st) => !isTempId(st.id) || unsynced.has(st.id));
  const reminders = task.reminders.filter((r) => !isTempId(r.id) || unsynced.has(r.id));
  return subtasks.length === task.subtasks.length && reminders.length === task.reminders.length ? task : { ...task, subtasks, reminders };
}

/** The task fields an edit can change (the reminders aside, which a row doesn't show before the server answers). */
const EDITABLE_FIELDS = ["done", "title", "projectId", "position", "dueDate", "dueTime", "dueTz", "priority", "recurrence", "assignedTo"] as const satisfies readonly (keyof Task)[];

/** The subtasks a task was made with (the first `made` of the answer's), as they are in the row made here: checked or renamed, and without the deleted. */
function subtasksAsHere(saved: Task, temp: Task, made: number): { subtasks: Subtask[]; changed: boolean } {
  let changed = false;
  const subtasks = saved.subtasks.flatMap((st, place) => {
    if (place >= made) return [st];
    const here = temp.subtasks.find((x) => x.id === createdSubtaskId(temp.id, place));
    const title = here?.title.trim();
    if (here && title === st.title && here.done === st.done) return [st];
    changed = true;
    return here ? [{ ...st, title: here.title.trim(), done: here.done }] : [];
  });
  return { subtasks, changed };
}

/**
 * The server's answer to a task's creation, with what was changed on the row here since (`temp`, the
 * row made here): the fields in `edited` (edits on their way to the server), the subtasks it was made
 * with as they are now (checked, renamed), and without those deleted. Otherwise the answer would show
 * them as before until the edits' own answers come back. `subtasksMade`: how many subtasks it was made with.
 */
export function keepLocalEdits(saved: Task, temp: Task | undefined, edited: ReadonlySet<string>, subtasksMade: number): Task {
  if (!temp) return saved;
  const fields = EDITABLE_FIELDS.filter((field) => edited.has(field) || (field === "dueTime" && edited.has("dueDate")));
  const mine = Object.fromEntries(fields.map((field) => [field, temp[field]]));
  const completedBy = edited.has("done") ? { completedBy: temp.completedBy, completedVia: temp.completedVia } : {};
  const { subtasks, changed } = subtasksAsHere(saved, temp, subtasksMade);
  // Newer than the answer (and than the edits' own bump), so the live copy of the task that comes with it, or after it, doesn't undo them.
  const updatedAt = fields.length > 0 || changed ? Math.max(saved.updatedAt + 1, temp.updatedAt) : saved.updatedAt;
  return { ...saved, ...mine, ...completedBy, subtasks, updatedAt };
}

/**
 * The server's copy of a task, plus the subtasks and reminders added to the row here that the server
 * hasn't answered yet (`unsynced`: their request is on its way or waiting for the task's creation to be
 * answered), so a copy that was made before they were added doesn't make them vanish. A copy that already
 * has one (a subtask of the same title, a reminder at the same time, not among the confirmed ones here)
 * is the server's version of it: the one here goes.
 */
export function keepPendingRows(incoming: Task, current: Task | undefined, unsynced: ReadonlySet<number>): Task {
  if (!current) return incoming;
  const pending = current.subtasks.filter((st) => isTempId(st.id) && unsynced.has(st.id));
  const withSubtasks = pending.length === 0 ? incoming : keepSubtasks(incoming, current, pending);
  return keepReminders(withSubtasks, current, unsynced);
}

function keepSubtasks(incoming: Task, current: Task, pending: readonly Subtask[]): Task {
  const echoed = new Map<string, number>();
  for (const st of incoming.subtasks) echoed.set(st.title, (echoed.get(st.title) ?? 0) + 1);
  for (const st of current.subtasks) if (!pending.includes(st)) echoed.set(st.title, (echoed.get(st.title) ?? 0) - 1);
  const kept = pending.filter((st) => {
    const left = echoed.get(st.title) ?? 0;
    if (left > 0) echoed.set(st.title, left - 1);
    return left <= 0;
  });
  return kept.length > 0 ? { ...incoming, subtasks: [...incoming.subtasks, ...kept.map((st) => ({ ...st, taskId: incoming.id }))] } : incoming;
}

/** What makes two reminders the same one: the offset from the due time when it has one, else the time. */
const reminderKey = (r: TaskReminder): string => (r.offsetMinutes !== null ? `offset ${r.offsetMinutes}` : `at ${r.remindAt}`);

export function keepReminders(incoming: Task, current: Task, unsynced: ReadonlySet<number>): Task {
  const pending = current.reminders.filter((r) => isTempId(r.id) && unsynced.has(r.id));
  if (pending.length === 0) return incoming;
  const echoed = new Map<string, number>();
  for (const r of incoming.reminders) echoed.set(reminderKey(r), (echoed.get(reminderKey(r)) ?? 0) + 1);
  for (const r of current.reminders) if (!pending.includes(r)) echoed.set(reminderKey(r), (echoed.get(reminderKey(r)) ?? 0) - 1);
  const kept = pending.filter((r) => {
    const left = echoed.get(reminderKey(r)) ?? 0;
    if (left > 0) echoed.set(reminderKey(r), left - 1);
    return left <= 0;
  });
  return kept.length > 0 ? { ...incoming, reminders: [...incoming.reminders, ...kept.map((r) => ({ ...r, taskId: incoming.id }))] } : incoming;
}

/**
 * The tasks after a snapshot arrives: the snapshot's own, plus tasks on this device that only exist
 * here. A task or subtask with a temporary id is kept only while something will still confirm it
 * (`unsynced`: its creation is queued in the outbox or in flight); otherwise it is a leftover (say,
 * cached while a request was on its way) and the server's list is the truth.
 */
export function mergeSnapshotTasks(fresh: readonly Task[], current: ReadonlyMap<number, Task>, unsynced: ReadonlySet<number>): Map<number, Task> {
  const tasks = new Map<number, Task>();
  for (const task of fresh) {
    if (!isTempId(task.id)) tasks.set(task.id, keepPendingRows(withoutLeftoverRows(task, unsynced), current.get(task.id), unsynced));
    else if (unsynced.has(task.id)) tasks.set(task.id, task);
  }
  for (const [id, task] of current) if (isTempId(id) && unsynced.has(id) && !tasks.has(id)) tasks.set(id, task);
  return tasks;
}

/** Reminders of a task with a temporary id that nothing will confirm. */
function reminderViolations(task: Task, unsynced: ReadonlySet<number>): string[] {
  return task.reminders.filter((r) => isTempId(r.id) && !unsynced.has(r.id)).map((r) => `reminder ${r.id} of task ${task.id} has a temporary id but no create in flight or queued`);
}

/**
 * Rows that break the rule above: a task with a temporary id must still be on its way to the server
 * (`unsynced`), and so must a subtask with one, unless its task is. Empty when all is well; the store
 * checks this in dev and test builds (see store.ts `checkInvariants`).
 */
export function tempIdViolations(tasks: Iterable<Task>, unsynced: ReadonlySet<number>): string[] {
  const found: string[] = [];
  for (const task of tasks) {
    const taskPending = isTempId(task.id) && unsynced.has(task.id);
    if (isTempId(task.id) && !taskPending) found.push(`task ${task.id} ("${task.title}") has a temporary id but no create in flight or queued`);
    for (const st of task.subtasks) {
      if (isTempId(st.id) && !taskPending && !unsynced.has(st.id)) found.push(`subtask ${st.id} ("${st.title}") of task ${task.id} has a temporary id but no create in flight or queued`);
    }
    if (!taskPending) found.push(...reminderViolations(task, unsynced));
  }
  return found;
}
