// Random user sessions for the store model test: what a person (and their network) can do, played
// against the real store in a World, with what the server should end up holding as a result.
import fc from "fast-check";
import type { Task } from "../../shared/types.ts";
import { PROJECT_ID } from "./fake-server.ts";
import type { World } from "./world.ts";

/** Every step of a session by kind, with what it needs. */
type Steps = {
  create: { subtasks: number };
  edit: { pick: number };
  check: { pick: number; done: boolean };
  addSubtask: { pick: number };
  addSubtasksBulk: { pick: number };
  reminder: { pick: number; change: "add" | "delete" | "snooze" };
  checkSubtask: { pick: number; sub: number; done: boolean };
  delete: { pick: number };
  undo: object;
  offline: object;
  online: object;
  reload: object;
  process: object;
  respond: { pick: number };
  reject: object;
  serve: object;
  wait: { ms: number };
};
export type Op<K extends keyof Steps = keyof Steps> = { [P in K]: { kind: P } & Steps[P] }[K];
const USER_STEPS = new Set<keyof Steps>(["create", "edit", "check", "addSubtask", "addSubtasksBulk", "reminder", "checkSubtask", "delete", "undo"]);

const pick = fc.nat(7);
export const opArb: fc.Arbitrary<Op> = fc.oneof(
  { arbitrary: fc.record({ kind: fc.constant("create"), subtasks: fc.nat(2) }), weight: 5 },
  { arbitrary: fc.record({ kind: fc.constant("edit"), pick }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("check"), pick, done: fc.boolean() }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("addSubtask"), pick }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("addSubtasksBulk"), pick }), weight: 1 },
  { arbitrary: fc.record({ kind: fc.constant("reminder"), pick, change: fc.constantFrom("add" as const, "delete" as const, "snooze" as const) }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("checkSubtask"), pick, sub: fc.nat(3), done: fc.boolean() }), weight: 2 },
  { arbitrary: fc.record({ kind: fc.constant("delete"), pick }), weight: 1 },
  { arbitrary: fc.constant({ kind: "undo" as const }), weight: 1 },
  { arbitrary: fc.constant({ kind: "offline" as const }), weight: 1 },
  { arbitrary: fc.constant({ kind: "online" as const }), weight: 2 },
  { arbitrary: fc.constant({ kind: "reload" as const }), weight: 1 },
  { arbitrary: fc.constant({ kind: "process" as const }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("respond"), pick }), weight: 3 },
  { arbitrary: fc.constant({ kind: "reject" as const }), weight: 1 },
  { arbitrary: fc.constant({ kind: "serve" as const }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant("wait"), ms: fc.constantFrom(0, 100, 1000, 5000) }), weight: 1 },
);

/** What the user meant each task to be, by the name it was created with ("T3"). */
export type Intent = { title: string; done: boolean | null; deleted: boolean; subtasks: Readonly<Record<string, boolean>>; refused?: boolean };

/** A person needs at least this long between two actions. */
const HUMAN_MS = 50;

export class Session {
  readonly intent = new Map<string, Intent>();
  private created = 0;
  private edits = 0;

  private readonly world: World;

  constructor(world: World) {
    this.world = world;
  }

  /** The task rows on screen, in a stable order. */
  rows(): Task[] {
    const tasks = this.world.page?.api.getState().tasks;
    return tasks ? [...tasks.values()].sort((a, b) => a.id - b.id) : [];
  }

  private row(index: number): Task | undefined {
    const rows = this.rows();
    return rows[index % Math.max(1, rows.length)];
  }

  private remember(task: Task, change: Partial<Intent>): void {
    const name = task.title.split("·")[0] ?? task.title;
    const was = this.intent.get(name);
    if (was) this.intent.set(name, { ...was, ...change });
  }

  async apply(op: Op): Promise<void> {
    if (USER_STEPS.has(op.kind)) await this.world.clock.advance(HUMAN_MS);
    await this.step(op);
    await this.world.settle();
  }

  private async step<K extends keyof Steps>(op: Op<K>): Promise<void> {
    await this.steps[op.kind](op);
  }

  private readonly steps: { [K in keyof Steps]: (op: Op<K>) => unknown } = {
    create: (op) => this.withActions((a) => this.create(op.subtasks, a)),
    edit: (op) => this.withActions((a) => this.edit(op.pick, a)),
    check: (op) => this.withActions((a) => this.check(op.pick, op.done, a)),
    addSubtask: (op) => this.withActions((a) => this.addSubtask(op.pick, a)),
    addSubtasksBulk: (op) => this.withActions((a) => this.addSubtasksBulk(op.pick, a)),
    reminder: (op) => this.withActions((a) => this.reminder(op, a)),
    checkSubtask: (op) => this.withActions((a) => this.checkSubtask(op, a)),
    delete: (op) => this.withActions((a) => this.delete(op.pick, a)),
    undo: () => this.undo(),
    offline: () => this.world.goOffline(),
    online: () => this.world.goOnline(),
    reload: () => this.world.open(),
    process: () => this.world.process(),
    respond: (op) => this.world.respond(op.pick),
    reject: () => this.reject(),
    serve: () => this.serveOne(),
    wait: (op) => this.world.clock.advance(op.ms),
  };

  private withActions(act: (actions: Actions) => void): void {
    const actions = this.world.page?.api.actions;
    if (actions) act(actions);
  }

  private async serveOne(): Promise<void> {
    if (this.world.process()) await this.world.respond(this.world.inFlight.filter((e) => e.reply !== null).length - 1);
  }

  private create(subtasks: number, actions: Actions): void {
    const name = `T${++this.created}`;
    const titles = Array.from({ length: subtasks }, (_, i) => `${name}.s${i + 1}`);
    this.intent.set(name, { title: name, done: false, deleted: false, subtasks: {} });
    void actions.addTask(PROJECT_ID, name, titles.length > 0 ? { subtasks: titles } : {});
  }

  private edit(index: number, actions: Actions): void {
    const task = this.row(index);
    if (!task) return;
    const title = `${task.title.split("·")[0] ?? task.title}·${++this.edits}`;
    this.remember(task, { title });
    void actions.updateTask(task.id, { title });
  }

  private check(index: number, done: boolean, actions: Actions): void {
    const task = this.row(index);
    if (!task) return;
    // Checking a task with subtasks, or later checking its subtasks, makes "done" the store's call.
    this.remember(task, { done: task.subtasks.length > 0 ? null : done });
    actions.checkTask(task.id, done);
  }

  private addSubtask(index: number, actions: Actions): void {
    const task = this.row(index);
    if (!task) return;
    this.remember(task, { done: null });
    void actions.addSubtask(task.id, `${task.title}.s${task.subtasks.length + 1}`);
  }

  private addSubtasksBulk(index: number, actions: Actions): void {
    const task = this.row(index);
    if (!task) return;
    this.remember(task, { done: null });
    const next = task.subtasks.length + 1;
    void actions.addSubtasksBulk(task.id, [`${task.title}.s${next}`, `${task.title}.s${next + 1}`]);
  }

  private reminder(op: { pick: number; change: "add" | "delete" | "snooze" }, actions: Actions): void {
    const task = this.row(op.pick);
    if (!task) return;
    this.remember(task, { done: null });
    const existing = task.reminders[op.pick % Math.max(1, task.reminders.length)];
    if (op.change === "add") void actions.addReminder(task.id, { remindAt: 5_000_000_000_000 + ++this.edits * 1000 });
    else if (existing && op.change === "delete") void actions.deleteReminder(existing.id);
    else if (existing) void actions.snoozeReminder(existing.id, 30);
  }

  private checkSubtask(op: { pick: number; sub: number; done: boolean }, actions: Actions): void {
    const task = this.row(op.pick);
    const sub = task?.subtasks[op.sub % Math.max(1, task.subtasks.length)];
    if (!task || !sub) return;
    // Also for subtasks still being added or created with their task: the edit waits for that and is sent after it.
    const was = this.intent.get(task.title.split("·")[0] ?? task.title);
    this.remember(task, { done: null, subtasks: { ...was?.subtasks, [sub.title]: op.done } });
    void actions.updateSubtask(task.id, sub.id, { done: op.done });
  }

  private delete(index: number, actions: Actions): void {
    const task = this.row(index);
    if (!task) return;
    this.remember(task, { deleted: true });
    void actions.deleteTask(task.id);
  }

  /** The server turns down the oldest task edit or deletion on its way: what that task should be is no longer known, only that it still exists. */
  private reject(): void {
    const hit = this.world.inFlight.find((e) => e.reply === null && (e.method === "PATCH" || e.method === "DELETE") && /^\/api\/tasks\/\d+$/.test(e.path));
    if (!hit || !this.world.reject((e) => e === hit)) return;
    const id = Number(hit.path.split("/").pop());
    const name = this.world.server.liveTasks().find((t) => t.id === id)?.title.split("·")[0];
    const was = name === undefined ? undefined : this.intent.get(name);
    if (name !== undefined && was) this.intent.set(name, { ...was, refused: true });
  }

  /** Presses Undo on the latest "Task deleted" toast that still has it. */
  private undo(): void {
    const toasts = this.world.page?.api.shownToasts() ?? [];
    const last = [...toasts].reverse().find((t) => t.message === "Task deleted" && t.action);
    if (!last?.action) return;
    const action = last.action;
    last.action = null;
    const name = (last.description ?? "").split("·")[0] ?? "";
    const was = this.intent.get(name);
    if (was) this.intent.set(name, { ...was, deleted: false });
    action.onAction();
  }
}

type Actions = NonNullable<World["page"]>["api"]["actions"];
