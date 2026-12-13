// Pure transformations for snapshots and live updates. Network, navigation, and pending
// writes belong to the store. An older IndexedDB snapshot may lack newer wire fields.
import { isOneOf } from "../../../shared/decode.ts";
import { START_VIEWS, type Me, type Profile, type Project, type Snapshot, type Task } from "../../../shared/types.ts";
import { normalizeProject } from "./project-style.ts";

type WithOptional<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;
type CachedTask = WithOptional<Task, "dueTime" | "dueTz" | "priority" | "recurrence" | "subtasks" | "reminders">;
type CachedMe = WithOptional<Me, "displayName" | "avatarVersion" | "email" | "startView">;
type CachedEntities = Pick<Snapshot, "projects" | "prefs"> &
  Partial<Pick<Snapshot, "lastSeen" | "notes" | "views" | "onlineUserIds">> & {
    user: CachedMe;
    users?: Record<number, Profile | string>;
  };

type ProfileState = {
  user: Me | null;
  projects: ReadonlyMap<number, Project>;
  users: ReadonlyMap<number, Profile>;
};

// ---------- map helpers (state stays immutable for React) ----------

export function withEntry<V>(map: ReadonlyMap<number, V>, id: number, value: V): Map<number, V> {
  return new Map(map).set(id, value);
}

export function without<V>(map: ReadonlyMap<number, V>, id: number): Map<number, V> {
  const next = new Map(map);
  next.delete(id);
  return next;
}

export function firstProjectId(projects: ReadonlyMap<number, Project>): number | null {
  return projects.keys().next().value ?? null;
}

function sortedProjectMap(projects: Project[]): Map<number, Project> {
  const ordered = [...projects].sort((a, b) => a.position - b.position || a.id - b.id);
  return new Map(ordered.map((project) => [project.id, project]));
}

export function reorderProjectMap(
  projects: ReadonlyMap<number, Project>,
  orderedIds: readonly number[],
): Map<number, Project> {
  const next = new Map<number, Project>();
  let pos = 1024;
  for (const id of orderedIds) {
    const project = projects.get(id);
    if (project) {
      next.set(id, { ...project, position: pos });
      pos += 1024;
    }
  }
  for (const [id, project] of projects) {
    if (next.has(id)) continue;
    next.set(id, { ...project, position: pos });
    pos += 1024;
  }
  return next;
}

/** Puts a project from the server into the map, keeping this user's own sidebar position. */
export function withProject(projects: ReadonlyMap<number, Project>, project: Project): Map<number, Project> {
  const clean = normalizeProject(project);
  return withEntry(projects, clean.id, { ...clean, position: projects.get(clean.id)?.position ?? clean.position });
}

/** A profile from the server or from an older offline cache (a bare username, or missing fields). */
function toProfile(id: number, value: Profile | string): Profile {
  if (typeof value === "string") return { id, username: value, displayName: null, avatarVersion: null };
  return {
    id,
    username: value.username,
    displayName: value.displayName ?? null,
    avatarVersion: value.avatarVersion ?? null,
  };
}

/** Puts a changed profile everywhere it shows: the users map, every project's members, and `user` if it's us. */
export function applyProfile(s: ProfileState, profile: Profile): Partial<ProfileState> {
  const clean = toProfile(profile.id, profile);
  let projects: Map<number, Project> | null = null;
  for (const [id, project] of s.projects) {
    if (!project.members.some((m) => m.id === clean.id)) continue;
    projects ??= new Map(s.projects);
    projects.set(id, { ...project, members: project.members.map((m) => (m.id === clean.id ? clean : m)) });
  }
  return {
    users: withEntry(s.users, clean.id, clean),
    ...(projects ? { projects } : {}),
    ...(s.user && s.user.id === clean.id ? { user: { ...s.user, ...clean } } : {}),
  };
}

/** Guarantees newly-added fields exist on tasks from older offline caches. */
export function normalizeTask(t: CachedTask): Task {
  return {
    ...t,
    dueTime: t.dueTime ?? null,
    dueTz: t.dueTz ?? null,
    priority: t.priority ?? 0,
    recurrence: t.recurrence ?? null,
    subtasks: Array.isArray(t.subtasks) ? t.subtasks : [],
    reminders: Array.isArray(t.reminders) ? t.reminders : [],
  };
}

/** The signed-in user from the server or an older offline cache (which lacks newer fields). */
export function normalizeMe(me: CachedMe): Me {
  return {
    ...me,
    displayName: me.displayName ?? null,
    avatarVersion: me.avatarVersion ?? null,
    email: me.email ?? null,
    startView: isOneOf(START_VIEWS, me.startView) ? me.startView : "last",
    timezone: me.timezone ?? null,
  };
}

function numericMap<T>(entries: Record<number, T>): Map<number, T> {
  return new Map(Object.entries(entries).map(([key, value]) => [Number(key), value]));
}

/** Project members supersede the profile cache. The signed-in user's own profile wins last. */
export function snapshotEntities(snap: CachedEntities) {
  const projects = sortedProjectMap(
    snap.projects.map((project) =>
      normalizeProject({ ...project, members: project.members.map((member) => toProfile(member.id, member)) }),
    ),
  );
  const users = new Map<number, Profile>();
  for (const [key, value] of Object.entries(snap.users ?? {})) {
    const id = Number(key);
    users.set(id, toProfile(id, value));
  }
  for (const project of projects.values()) for (const member of project.members) users.set(member.id, member);
  const user = normalizeMe(snap.user);
  users.set(user.id, toProfile(user.id, user));
  return {
    user,
    projects,
    users,
    notes: new Map((snap.notes ?? []).map((note) => [note.id, note])),
    customViews: snap.views ?? [],
    prefs: numericMap(snap.prefs),
    lastSeen: numericMap(snap.lastSeen ?? {}),
    onlineUsers: new Set(snap.onlineUserIds ?? []),
  };
}
