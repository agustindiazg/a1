// The reference model of the server's state for the store model tests: tasks and subtasks of one
// user's one project, held in plain maps, answering the endpoints the web store calls for them the
// way server/index.ts does (same status codes, response shapes and live events).
import type { Me, Project, Snapshot, Subtask, Task, TaskReminder } from "../../shared/types.ts";

export type Request = { method: string; path: string; body: unknown };
export type Reply = { status: number; body: unknown };
/** A live event for the user's open streams (GET /api/events). */
export type LiveEvent = { event: "task" | "task-removed"; data: unknown };

type Row = { task: Task; deleted: boolean };
type Handled = { reply: Reply; events: LiveEvent[] };
type Route = { method: string; pattern: RegExp; handle: (id: number, body: unknown, now: number) => Handled };

export const PROJECT_ID = 1;
const USER: Me = {
  id: 1, username: "model", displayName: null, avatarVersion: null, guest: false, email: null,
  defaultCompleted: "inline", startView: "last", timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
};
const PROJECT: Project = {
  id: PROJECT_ID, name: "Inbox", description: null, icon: null, color: null, cover: null,
  invitePolicy: "owner", ownerId: USER.id, position: 1024, members: [USER],
};

function field(body: unknown, key: string): unknown {
  return typeof body === "object" && body !== null && key in body ? Reflect.get(body, key) : undefined;
}
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const ok = (body: unknown, events: LiveEvent[] = [], status = 200): Handled => ({ reply: { status, body }, events });
const notFound = (what: string): Handled => ({ reply: { status: 404, body: { error: `${what} not found` } }, events: [] });
const taskEvent = (task: Task): LiveEvent => ({ event: "task", data: { task } });

export class FakeServer {
  private readonly rows = new Map<number, Row>();
  private readonly byClientOp = new Map<string, number>();
  /** Subtask and reminder adds by their client key (kind, task and key), with what they added. */
  private readonly addedByClientOp = new Map<string, unknown>();
  private nextTask = 1;
  private nextSub = 1;
  private nextReminder = 1;
  /** Requests whose path named a negative (temporary) id: the client must never send one. */
  readonly tempIdPaths: string[] = [];
  /** Requests to endpoints this model doesn't know. */
  readonly unknown: string[] = [];

  private readonly routes: Route[] = [
    { method: "POST", pattern: /^\/api\/projects\/(-?\d+)\/tasks$/, handle: (id, body, now) => this.createTask(id, body, now) },
    { method: "PATCH", pattern: /^\/api\/tasks\/(-?\d+)$/, handle: (id, body, now) => this.patchTask(id, body, now) },
    { method: "DELETE", pattern: /^\/api\/tasks\/(-?\d+)$/, handle: (id, _body, now) => this.deleteTask(id, now) },
    { method: "POST", pattern: /^\/api\/tasks\/(-?\d+)\/restore$/, handle: (id, _body, now) => this.restoreTask(id, now) },
    { method: "POST", pattern: /^\/api\/tasks\/(-?\d+)\/subtasks$/, handle: (id, body, now) => this.addSubtasks(id, body, now) },
    { method: "PATCH", pattern: /^\/api\/subtasks\/(-?\d+)$/, handle: (id, body, now) => this.patchSubtask(id, body, now) },
    { method: "DELETE", pattern: /^\/api\/subtasks\/(-?\d+)$/, handle: (id, _body, now) => this.deleteSubtask(id, now) },
    { method: "POST", pattern: /^\/api\/subtasks\/(-?\d+)\/promote$/, handle: (id, _body, now) => this.promoteSubtask(id, now) },
    { method: "POST", pattern: /^\/api\/tasks\/(-?\d+)\/reminders$/, handle: (id, body, now) => this.addReminder(id, body, now) },
    { method: "DELETE", pattern: /^\/api\/reminders\/(-?\d+)$/, handle: (id, _body, now) => this.deleteReminder(id, now) },
    { method: "POST", pattern: /^\/api\/reminders\/(-?\d+)\/snooze$/, handle: (id, body, now) => this.snoozeReminder(id, body, now) },
    { method: "GET", pattern: /^\/api\/state$/, handle: () => ok(this.snapshot()) },
    { method: "GET", pattern: /^\/version\.json(\?|$)/, handle: () => ok({ buildId: "model" }) },
    { method: "PATCH", pattern: /^\/api\/me$/, handle: () => ok(USER) },
    { method: "POST", pattern: /^\/api\/projects\/(-?\d+)\/seen$/, handle: () => ok({ ok: true }) },
  ];

  handle(req: Request, now: number): Handled {
    if (/\/-\d+(\/|$)/.test(req.path)) this.tempIdPaths.push(`${req.method} ${req.path}`);
    for (const route of this.routes) {
      const match = route.pattern.exec(req.path);
      if (route.method === req.method && match) return route.handle(Number(match[1]), req.body, now);
    }
    this.unknown.push(`${req.method} ${req.path}`);
    return { reply: { status: 404, body: { error: "Not found" } }, events: [] };
  }

  snapshot(): Snapshot {
    return { user: USER, projects: [PROJECT], tasks: this.liveTasks(), notes: [], prefs: {}, users: {}, lastSeen: {}, views: [], onlineUserIds: [] };
  }

  /** The project's tasks that aren't in the trash, by id. */
  liveTasks(): Task[] {
    return [...this.rows.values()].filter((r) => !r.deleted).map((r) => r.task).sort((a, b) => a.id - b.id);
  }

  private live(id: number): Row | undefined {
    const row = this.rows.get(id);
    return row && !row.deleted ? row : undefined;
  }

  private touch(row: Row, patch: Partial<Task>, now: number): Task {
    row.task = { ...row.task, ...patch, updatedAt: now };
    return row.task;
  }

  private createTask(projectId: number, body: unknown, now: number): Handled {
    const clientOpId = text(field(body, "clientOpId"));
    const seen = clientOpId === null ? undefined : this.byClientOp.get(clientOpId);
    const existing = seen === undefined ? undefined : this.rows.get(seen);
    if (existing) return ok(existing.task);
    const title = text(field(body, "title"));
    if (projectId !== PROJECT_ID || title === null) return { reply: { status: 400, body: { error: "Bad task" } }, events: [] };
    const id = this.nextTask++;
    const titles = field(body, "subtasks");
    const subtasks = Array.isArray(titles) ? titles.map((t, i) => this.newSubtask(id, String(t), (i + 1) * 1024)) : [];
    const task: Task = {
      id, projectId, title, done: false, position: id * 1024, dueDate: null, dueTime: null, dueTz: null, priority: 0, recurrence: null,
      subtasks, reminders: [], assignedTo: null, noteId: null, createdBy: USER.id, completedBy: null, createdVia: null, completedVia: null, createdAt: now, updatedAt: now,
    };
    this.rows.set(id, { task, deleted: false });
    if (clientOpId !== null) this.byClientOp.set(clientOpId, id);
    return ok(task, [taskEvent(task)], 201);
  }

  private newSubtask(taskId: number, title: string, position: number): Subtask {
    return { id: this.nextSub++, taskId, title, done: false, position };
  }

  private patchTask(id: number, body: unknown, now: number): Handled {
    const row = this.live(id);
    if (!row) return notFound("Task");
    const title = text(field(body, "title")) ?? row.task.title;
    const done = field(body, "done");
    const isDone = typeof done === "boolean" ? done : row.task.done;
    const task = this.touch(row, { title, done: isDone, completedBy: isDone ? USER.id : null }, now);
    return ok(task, [taskEvent(task)]);
  }

  private deleteTask(id: number, now: number): Handled {
    const row = this.live(id);
    if (!row) return notFound("Task");
    row.deleted = true;
    this.touch(row, {}, now);
    return { reply: { status: 204, body: null }, events: [{ event: "task-removed", data: { taskId: id, projectId: row.task.projectId } }] };
  }

  private restoreTask(id: number, now: number): Handled {
    const row = this.rows.get(id);
    if (!row) return notFound("Task");
    if (!row.deleted) return { reply: { status: 409, body: { error: "Task is not deleted" } }, events: [] };
    row.deleted = false;
    const task = this.touch(row, {}, now);
    return ok(task, [taskEvent(task)]);
  }

  private addSubtasks(id: number, body: unknown, now: number): Handled {
    const row = this.live(id);
    if (!row) return notFound("Task");
    const many = field(body, "titles");
    const opKey = text(field(body, "clientOpId"));
    const seen = opKey === null ? undefined : this.addedByClientOp.get(`subtasks:${id}:${opKey}`);
    if (seen !== undefined) return ok({ task: row.task, subtasks: seen });
    const titles = Array.isArray(many) ? many.map(String) : [text(field(body, "title")) ?? ""];
    const base = row.task.subtasks.reduce((max, st) => Math.max(max, st.position), 0);
    const created = titles.map((t, i) => this.newSubtask(id, t, base + (i + 1) * 1024));
    const task = this.touch(row, { subtasks: [...row.task.subtasks, ...created] }, now);
    if (opKey !== null) this.addedByClientOp.set(`subtasks:${id}:${opKey}`, created);
    return ok({ task, subtasks: created }, [taskEvent(task)], 201);
  }

  private patchSubtask(id: number, body: unknown, now: number): Handled {
    const row = [...this.rows.values()].find((r) => !r.deleted && r.task.subtasks.some((st) => st.id === id));
    if (!row) return notFound("Subtask");
    const done = field(body, "done");
    const title = text(field(body, "title"));
    const subtasks = row.task.subtasks.map((st) => (st.id === id ? { ...st, ...(typeof done === "boolean" ? { done } : {}), ...(title === null ? {} : { title }) } : st));
    const task = this.touch(row, { subtasks }, now);
    return ok({ task, subtask: subtasks.find((st) => st.id === id) }, [taskEvent(task)]);
  }

  private deleteSubtask(id: number, now: number): Handled {
    const row = [...this.rows.values()].find((r) => !r.deleted && r.task.subtasks.some((st) => st.id === id));
    if (!row) return notFound("Subtask");
    const task = this.touch(row, { subtasks: row.task.subtasks.filter((st) => st.id !== id) }, now);
    return ok({ task }, [taskEvent(task)]);
  }

  private promoteSubtask(id: number, now: number): Handled {
    const row = [...this.rows.values()].find((r) => !r.deleted && r.task.subtasks.some((st) => st.id === id));
    const sub = row?.task.subtasks.find((st) => st.id === id);
    if (!row || !sub) return notFound("Subtask");
    const parentTask = this.touch(row, { subtasks: row.task.subtasks.filter((st) => st.id !== id) }, now);
    const taskId = this.nextTask++;
    const task: Task = { ...parentTask, id: taskId, title: sub.title, done: sub.done, position: taskId * 1024, subtasks: [], reminders: [], completedBy: sub.done ? USER.id : null, createdAt: now, updatedAt: now };
    this.rows.set(taskId, { task, deleted: false });
    return ok({ parentTask, task }, [taskEvent(parentTask), taskEvent(task)], 201);
  }

  private addReminder(id: number, body: unknown, now: number): Handled {
    const row = this.live(id);
    if (!row) return notFound("Task");
    const opKey = text(field(body, "clientOpId"));
    const seen = opKey === null ? undefined : this.addedByClientOp.get(`reminder:${id}:${opKey}`);
    if (seen !== undefined) return ok({ task: row.task, reminder: seen });
    const offset = field(body, "offsetMinutes");
    const at = field(body, "remindAt");
    const reminder: TaskReminder = {
      id: this.nextReminder++,
      taskId: id,
      offsetMinutes: typeof offset === "number" ? offset : null,
      remindAt: typeof at === "number" ? at : now + 60_000,
      sentAt: null,
    };
    const task = this.touch(row, { reminders: [...row.task.reminders, reminder] }, now);
    if (opKey !== null) this.addedByClientOp.set(`reminder:${id}:${opKey}`, reminder);
    return ok({ task, reminder }, [taskEvent(task)], 201);
  }

  private deleteReminder(id: number, now: number): Handled {
    const row = [...this.rows.values()].find((r) => !r.deleted && r.task.reminders.some((rm) => rm.id === id));
    if (!row) return notFound("Reminder");
    const task = this.touch(row, { reminders: row.task.reminders.filter((rm) => rm.id !== id) }, now);
    return ok({ task }, [taskEvent(task)]);
  }

  private snoozeReminder(id: number, body: unknown, now: number): Handled {
    const row = [...this.rows.values()].find((r) => !r.deleted && r.task.reminders.some((rm) => rm.id === id));
    if (!row) return notFound("Reminder");
    const opKey = text(field(body, "clientOpId"));
    const seen = opKey === null ? undefined : this.addedByClientOp.get(`snooze:${row.task.id}:${opKey}`);
    if (seen !== undefined) return ok({ task: row.task, reminder: seen });
    const minutes = field(body, "minutes");
    const remindAt = now + (typeof minutes === "number" ? minutes : 15) * 60_000;
    const task = this.touch(row, { reminders: row.task.reminders.map((rm) => (rm.id === id ? { ...rm, remindAt, sentAt: null, offsetMinutes: null } : rm)) }, now);
    const reminder = task.reminders.find((rm) => rm.id === id);
    if (opKey !== null) this.addedByClientOp.set(`snooze:${row.task.id}:${opKey}`, reminder);
    return ok({ task, reminder }, [taskEvent(task)]);
  }
}
