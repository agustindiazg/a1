// Apply live events to the store. Single-task events also drive UI effects.
// Batch updates use the same conflict rules without showing individual notifications.
import { positionsArrived } from "./image-positions.ts";
import type { Me, Project, ServerEvents, Task } from "../../../shared/types.ts";
import type { LiveHandlers } from "./live-sync.ts";
import type { State } from "./store.ts";
import { applyProfile, normalizeTask, reorderProjectMap, withEntry, without, withProject } from "./store-entities.ts";
import { keepPendingRows } from "./temp-ids.ts";

type LiveStore = {
  getState(): State;
  set(patch: Partial<State> | ((state: State) => Partial<State>)): void;
  unsynced(): ReadonlySet<number>;
  hideTask(task: Task): boolean;
  forgetEcho(id: number): void;
  stopSettling(id: number): void;
  taskChanged(task: Task, previous: Task | undefined): void;
  shared(project: Project): void;
  removeProject(id: number): void;
  applyMe(me: Me): void;
  invalidateLinks(): void;
  invalidateImages(): void;
  invalidateNoteComments(): void;
  reminder(event: ServerEvents["reminder"]): void;
};

function mergeTasks(store: LiveStore, incoming: readonly Task[]): Task[] {
  const current = store.getState().tasks;
  let next: Map<number, Task> | undefined;
  const accepted: Task[] = [];
  for (const raw of incoming) {
    const task = normalizeTask(raw);
    if (store.hideTask(task)) continue;
    const previous = (next ?? current).get(task.id);
    if (previous && previous.updatedAt > task.updatedAt) continue;
    next ??= new Map(current);
    next.set(task.id, keepPendingRows(task, previous, store.unsynced()));
    accepted.push(task);
  }
  if (next) store.set({ tasks: next });
  for (const task of accepted) if (!task.done) store.stopSettling(task.id);
  return accepted;
}

function removeTasks(store: LiveStore, ids: readonly number[]): void {
  const tasks = new Map(store.getState().tasks);
  for (const id of ids) {
    store.forgetEcho(id);
    tasks.delete(id);
  }
  store.set({ tasks });
}

function receiveProject(store: LiveStore, { project, tasks }: ServerEvents["project"]): void {
  const state = store.getState();
  const users = new Map(state.users);
  for (const member of project.members) users.set(member.id, member);
  const nextTasks = new Map(state.tasks);
  for (const task of tasks ?? []) nextTasks.set(task.id, task);
  store.set({
    projects: withProject(state.projects, project),
    tasks: nextTasks,
    users,
    currentProjectId: state.currentProjectId ?? project.id,
  });
  if (!state.projects.has(project.id) && project.ownerId !== state.user?.id) store.shared(project);
}

export function storeEvents(store: LiveStore): LiveHandlers {
  return {
    task({ task }) {
      const prev = store.getState().tasks.get(task.id);
      const [accepted] = mergeTasks(store, [task]);
      if (accepted) store.taskChanged(accepted, prev);
    },
    "tasks-batch": ({ tasks }) => {
      mergeTasks(store, tasks);
    },
    "task-removed": ({ taskId }) => removeTasks(store, [taskId]),
    "tasks-removed": ({ taskIds }) => removeTasks(store, taskIds),
    project: (data) => receiveProject(store, data),
    "project-removed": ({ projectId }) => store.removeProject(projectId),
    "projects-order": ({ projectIds }) => store.set((s) => ({ projects: reorderProjectMap(s.projects, projectIds) })),
    prefs: ({ projectId, prefs }) => store.set((s) => ({ prefs: withEntry(s.prefs, projectId, prefs) })),
    "project-seen": ({ projectId, lastSeenAt }) =>
      store.set((s) => ({
        lastSeen: withEntry(s.lastSeen, projectId, Math.max(s.lastSeen.get(projectId) ?? 0, lastSeenAt)),
      })),
    presence({ userId, online }) {
      const onlineUsers = new Set(store.getState().onlineUsers);
      if (online) onlineUsers.add(userId);
      else onlineUsers.delete(userId);
      store.set({ onlineUsers });
    },
    user: ({ user }) => store.set((s) => applyProfile(s, user)),
    me: ({ me }) => store.applyMe(me),
    "links-changed": () => store.invalidateLinks(),
    "images-changed": () => store.invalidateImages(),
    "image-board": positionsArrived,
    "note-comments-changed": () => store.invalidateNoteComments(),
    views: ({ views }) => store.set({ customViews: views }),
    note: ({ note }) => store.set((s) => ({ notes: withEntry(s.notes, note.id, note) })),
    "note-removed": ({ noteId }) => store.set((s) => ({ notes: without(s.notes, noteId) })),
    reminder: (event) => store.reminder(event),
  };
}
