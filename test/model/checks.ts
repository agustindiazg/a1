// What must hold after a random session, once the network is back and quiet: the deterministic
// properties the store model test asserts.
import type { Task } from "../../shared/types.ts";
import type { Intent } from "./scenario.ts";
import type { World } from "./world.ts";

/** A task as the user sees it: what the client and the server must agree on. */
const view = (t: Task) => ({
  id: t.id,
  title: t.title,
  done: t.done,
  subtasks: [...t.subtasks].sort((a, b) => a.position - b.position || a.id - b.id).map((s) => `${s.title}:${s.done ? "x" : " "}`),
  reminders: t.reminders.map((r) => `${r.id}@${r.remindAt}${r.sentAt === null ? "" : " sent"}`).sort(),
});

/** Back online, every request answered, every timer run, and one resync (as when the tab comes back). */
export async function quiesce(world: World): Promise<void> {
  if (!world.online) await world.goOnline();
  for (let round = 0; round < 3; round++) {
    await world.serveAll();
    await world.clock.advance(5000);
  }
  world.page?.docEvents.dispatchEvent(new Event("visibilitychange"));
  await world.settle();
  await world.serveAll();
  await world.clock.advance(5000);
  await world.serveAll();
}

/** Requests that may never be made: a temporary id in a path, or an endpoint the model doesn't know. */
export function requestProblems(world: World): string[] {
  return [
    ...world.server.tempIdPaths.map((path) => `a temporary id reached the server: ${path}`),
    ...world.server.unknown.map((path) => `the model server doesn't know ${path}`),
  ];
}

/** The store's runtime invariants (temp-ids.ts tempIdViolations), checked on every change of every page. */
export function invariantProblems(world: World): string[] {
  return world.history.flatMap((p) => p.errors.map((e) => `page ${p.id}: ${e}`));
}

/** Once quiet, the client shows exactly the server's tasks, with nothing left to send. */
export function convergenceProblems(world: World): string[] {
  const state = world.page?.api.getState();
  if (!state) return ["no page"];
  const client = [...state.tasks.values()].sort((a, b) => a.id - b.id).map(view);
  const server = world.server.liveTasks().map(view);
  const problems: string[] = [];
  if (JSON.stringify(client) !== JSON.stringify(server)) problems.push(`client and server differ:\n  client ${JSON.stringify(client)}\n  server ${JSON.stringify(server)}`);
  if (state.pendingOps !== 0) problems.push(`${state.pendingOps} op(s) still queued`);
  if (state.status !== "live") problems.push(`status is ${state.status}, not live`);
  return problems;
}

/** Without reloads (which may lose what was in flight), every task-level change the user made sticks. */
export function intentProblems(world: World, intent: ReadonlyMap<string, Intent>): string[] {
  const byName = new Map<string, Task[]>();
  for (const task of world.server.liveTasks()) {
    const name = task.title.split("·")[0] ?? task.title;
    byName.set(name, [...(byName.get(name) ?? []), task]);
  }
  const problems = [...intent].flatMap(([name, want]) => taskIntentProblems(name, want, byName.get(name) ?? []));
  for (const name of byName.keys()) if (!intent.has(name)) problems.push(`the server has ${name}, which nobody created`);
  return problems;
}

function taskIntentProblems(name: string, want: Intent, got: Task[]): string[] {
  if (want.refused) return got.length > 1 ? [`${name}: the server has ${got.length} copies, expected at most 1`] : []; // a refused write: what it should be is unknown
  if (want.deleted) return got.length > 0 ? [`${name} was deleted but the server has it`] : [];
  const [task] = got;
  if (got.length !== 1 || !task) return [`${name}: the server has ${got.length} copies, expected 1`];
  const problems: string[] = [];
  if (task.title !== want.title) problems.push(`${name}: title "${task.title}", expected "${want.title}"`);
  if (want.done !== null && task.done !== want.done) problems.push(`${name}: done ${task.done}, expected ${want.done}`);
  problems.push(...subtaskIntentProblems(name, want, task));
  return problems;
}

function subtaskIntentProblems(name: string, want: Intent, task: Task): string[] {
  return task.subtasks.flatMap((st) => {
    const checked = want.subtasks[st.title];
    const twins = task.subtasks.filter((other) => other.title === st.title).length; // two subtasks with one title can't be told apart
    return checked !== undefined && twins === 1 && st.done !== checked ? [`${name}: subtask "${st.title}" done ${st.done}, expected ${checked}`] : [];
  });
}
