// Client state + live sync + offline cache & outbox.
// On start, hydrates immediately from IndexedDB if available, then reconciles with /api/state
// and drains any queued offline writes before staying live over Server-Sent Events.

import { useSyncExternalStore } from "react";
import { t, tf } from "./i18n";
import { formatDueDate, localTimezone } from "./dates";
import { toast } from "@/components/ui/toaster";
import { api, ApiRequestError, setUnauthorizedHandler, UnauthorizedError } from "./api";
import { normalizeProject } from "./project-style";
import { routeTargetOf, snapshotView, type ActiveView } from "./view-route";
import { applyTheme, DENSITY_KEY, savedDensity, savedTheme, THEME_KEY, type Density, type Theme } from "./appearance";
import {
  clearOfflineData,
  enqueueOutbox,
  isNetworkError,
  projectOutbox,
  loadCachedSnapshot,
  newOpId,
  removeOutboxOp,
  saveCachedSnapshot,
  type OutboxOp,
} from "./offline";
import {
  getPendingInvite,
  parseRoute,
  setPendingInvite,
  syncRouteUrl,
  type SettingsSection,
} from "./router";
import { ensurePushSubscription, showLocalNotification } from "./push";
import { checkForPwaUpdate } from "./pwa-update";
import { storageGet, storageSet } from "./storage";
import { createdSubtaskId, createTempIds, isServerId, isTempId, keepLocalEdits, keepPendingRows, keepReminders, mergeSnapshotTasks, tempIdViolations, toServerId, type ServerId, type TempId } from "./temp-ids";
import { queuedReminderPath, queuedSubtaskPath, queuedTaskPath, reminderPath, subtaskPath, taskPath } from "./api-paths";
import { classifyNavTransition, prefersReducedMotion, runNavTransition } from "./view-transition";
import {
  DEFAULT_COMPLETED_MODE,
  DEFAULT_PROJECT_PREFS,
  type ApiToken,
  type CompletedMode,
  type CreateApiTokenRequest,
  type DeletionPreview,
  type GuestUpgrade,
  type InvitePreview,
  type Project,
  type ProjectPrefs,
  type ProjectUpdate,
  type Me,
  type MeUpdate,
  type Note,
  type NoteMeta,
  type OAuthAppGrant,
  type OAuthApproveRequest,
  type OAuthAuthorizePreview,
  type PasswordChange,
  type Profile,
  type RecurrenceRule,
  type ReminderInput,
  type SessionInfo,
  type ServerEventName,
  START_VIEWS,
  type StartView,
  type ServerEvents,
  type Snapshot,
  type CustomView,
  type Subtask,
  type Task,
  type TaskPatchResponse,
  type TaskPriority,
  type TaskReminder,
  type UserSearchResponse,
  type UserSearchResult,
} from "../../../shared/types.ts";

export type ConnectionStatus = "connecting" | "live" | "offline";

export type ProjectDialog = { kind: "share" | "rename" | "settings" | "transfer-leave"; projectId: number };

export type { ActiveView } from "./view-route";

/** A task the local user just checked: shown in place ("hold"), then animating out ("leave"). */
export type Settling = "hold" | "leave";

export type DetailFocusRequest = { taskId: number; field: "title" | "subtasks"; seq: number };

const TASK_VIEWS: ReadonlySet<ActiveView> = new Set(["project", "custom-view", "today", "upcoming", "all", "assigned"]);

export type State = {
  phase: "loading" | "signed-out" | "ready";
  user: Me | null;
  projects: ReadonlyMap<number, Project>;
  tasks: ReadonlyMap<number, Task>;
  /** Notes you can see (metadata only; an open note loads its body). */
  notes: ReadonlyMap<number, NoteMeta>;
  linkRevision: number;
  linkComposer: { projectId: number | null } | null;
  /** The note open in the note view. */
  currentNoteId: number | null;
  /** Your custom views (pages joining several projects), in order. */
  customViews: readonly CustomView[];
  /** The custom view open in the "custom-view" view. */
  currentCustomViewId: number | null;
  /** This user's per-project display prefs. Projects without an entry use DEFAULT_PROJECT_PREFS. */
  prefs: ReadonlyMap<number, ProjectPrefs>;
  /** Known profiles by user id (includes former members). Never key anything on usernames. */
  users: ReadonlyMap<number, Profile>;
  /** Per-project last_seen_at timestamp for unread activity dots. */
  lastSeen: ReadonlyMap<number, number>;
  /** Shared-project peers currently online over SSE. */
  onlineUsers: ReadonlySet<number>;
  view: ActiveView;
  currentProjectId: number | null;
  /** Task currently open in the Task Detail Inspector (split pane on desktop, sheet on narrow viewports). */
  selectedTaskId: number | null;
  /** Optional one-shot focus request when opening details (e.g. `s` focuses the subtask field). */
  detailFocus: DetailFocusRequest | null;
  joinToken: string | null;
  /** The Settings section to scroll to (from /settings/:section), if any. */
  settingsSection: SettingsSection | null;
  status: ConnectionStatus;
  /** Queued offline writes waiting to sync. */
  pendingOps: number;
  /** Tasks changed by someone else a moment ago, highlighted briefly. */
  flashing: ReadonlySet<number>;
  /** Tasks the local user just completed, kept in the open project for a moment. */
  settling: ReadonlyMap<number, Settling>;
  /** The share/rename/transfer dialog, for any project (not just the current one). */
  dialog: ProjectDialog | null;
  commandOpen: boolean;
  shortcutsOpen: boolean;
  /** The full-page welcome, shown in place of the app once right after a brand-new guest account is created. */
  onboardingOpen: boolean;
  captureOpen: boolean;
  captureDueDate: string | null;
  theme: Theme;
  density: Density;
  smartCapture: boolean;
  /** Desktop hover actions on task rows (date, priority, assign, move, note, delete). */
  quickActions: boolean;
};

const initialRoute = parseRoute();
if (initialRoute.kind === "join") setPendingInvite(initialRoute.token);
/**
 * Opened at "/" with no explicit route: the first snapshot that knows the user's start view picks
 * what to show. Cleared once applied, or as soon as the user navigates somewhere themselves.
 */
let startViewPending = initialRoute.kind === "default";

let state: State = {
  phase: "loading",
  user: null,
  projects: new Map(),
  tasks: new Map(),
  notes: new Map(),
  linkRevision: 0,
  linkComposer: null,
  currentNoteId: initialRoute.kind === "note" ? initialRoute.noteId : null,
  customViews: [],
  currentCustomViewId: initialRoute.kind === "custom-view" ? initialRoute.viewId : null,
  prefs: new Map(),
  users: new Map(),
  lastSeen: new Map(),
  onlineUsers: new Set(),
  view:
    initialRoute.kind === "projects" ||
    initialRoute.kind === "today" ||
    initialRoute.kind === "upcoming" ||
    initialRoute.kind === "all" ||
    initialRoute.kind === "assigned" ||
    initialRoute.kind === "search" ||
    initialRoute.kind === "notes" ||
    initialRoute.kind === "links" ||
    initialRoute.kind === "note" ||
    initialRoute.kind === "custom-view" ||
    initialRoute.kind === "admin" ||
    initialRoute.kind === "profile" ||
    initialRoute.kind === "settings" ||
    initialRoute.kind === "join" ||
    initialRoute.kind === "oauth-authorize"
      ? initialRoute.kind
      : "project",
  currentProjectId: initialRoute.kind === "project" ? initialRoute.projectId : Number(storageGet("projectId")) || null,
  selectedTaskId: null,
  detailFocus: null,
  joinToken: initialRoute.kind === "join" ? initialRoute.token : null,
  settingsSection: initialRoute.kind === "settings" ? initialRoute.section : null,
  status: navigator.onLine ? "connecting" : "offline",
  pendingOps: 0,
  flashing: new Set(),
  settling: new Map(),
  dialog: null,
  commandOpen: false,
  shortcutsOpen: false,
  onboardingOpen: false,
  captureOpen: false,
  captureDueDate: null,
  theme: savedTheme(),
  density: savedDensity(),
  smartCapture: storageGet("smartCapture") !== "0",
  quickActions: storageGet("quickActions") === "1", // opt-in
};

const listeners = new Set<() => void>();

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersistSnapshot(): void {
  if (state.phase !== "ready" || !state.user) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (state.phase !== "ready" || !state.user) return;
    const snap: Snapshot = {
      user: state.user,
      projects: [...state.projects.values()],
      tasks: [...state.tasks.values()],
      notes: [...state.notes.values()],
      prefs: Object.fromEntries(state.prefs.entries()),
      users: Object.fromEntries(state.users.entries()),
      lastSeen: Object.fromEntries(state.lastSeen.entries()),
      views: [...state.customViews],
      onlineUserIds: [],
    };
    void saveCachedSnapshot(snap);
  }, 150);
}

function set(patch: Partial<State> | ((s: State) => Partial<State>)): void {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  // A dialog for a project that's gone (deleted, left, unshared) closes by itself.
  if (state.dialog && !state.projects.has(state.dialog.projectId)) state = { ...state, dialog: null };
  // Close the Task Detail Inspector if its task disappeared or we left task views.
  if (
    state.selectedTaskId !== null &&
    (!TASK_VIEWS.has(state.view) || !state.tasks.has(state.selectedTaskId))
  ) {
    state = { ...state, selectedTaskId: null, detailFocus: null };
  }
  if (state.currentProjectId !== null) storageSet("projectId", String(state.currentProjectId));
  if (CHECK_INVARIANTS) checkInvariants();
  for (const l of listeners) l();
  schedulePersistSnapshot();
}

export function useStore(): State {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
  );
}

/** The current state, for event handlers outside React's render. */
export function getState(): State {
  return state;
}

// ---------- map helpers (state stays immutable for React) ----------

function withEntry<V>(map: ReadonlyMap<number, V>, id: number, value: V): Map<number, V> {
  return new Map(map).set(id, value);
}

function without<V>(map: ReadonlyMap<number, V>, id: number): Map<number, V> {
  const next = new Map(map);
  next.delete(id);
  return next;
}

function firstProjectId(projects: ReadonlyMap<number, Project>): number | null {
  return projects.keys().next().value ?? null;
}

function sortedProjectMap(projects: Project[]): Map<number, Project> {
  const ordered = [...projects].sort((a, b) => a.position - b.position || a.id - b.id);
  return new Map(ordered.map((l) => [l.id, l]));
}

function reorderProjectMap(projects: ReadonlyMap<number, Project>, orderedIds: number[]): Map<number, Project> {
  const next = new Map<number, Project>();
  let pos = 1024;
  for (const id of orderedIds) {
    const l = projects.get(id);
    if (l) {
      next.set(id, { ...l, position: pos });
      pos += 1024;
    }
  }
  for (const [id, l] of projects) {
    if (!next.has(id)) next.set(id, { ...l, position: pos }), (pos += 1024);
  }
  return next;
}


/** The name to show for a person: their display name, else their username. */
export function displayName(p: Pick<Profile, "username" | "displayName">): string {
  return p.displayName?.trim() || p.username;
}

/** Everything known about a user id: the signed-in user, the users map, or a project member. */
export function profileOf(id: number | null): Profile | undefined {
  if (id === null) return undefined;
  if (state.user?.id === id) return state.user;
  const cached = state.users.get(id);
  if (cached) return cached;
  for (const l of state.projects.values()) for (const m of l.members) if (m.id === id) return m;
  return undefined;
}

/**
 * "Ana (@ana)", or "@ana" without a display name. For notifications about what someone did:
 * display names aren't unique, so the @username is what tells two "Ana"s apart.
 */
export function whoIs(id: number | null): string {
  const p = profileOf(id);
  if (!p) return t("common.deletedUser");
  return p.displayName ? `${p.displayName} (@${p.username})` : `@${p.username}`;
}

/**
 * Display name for a user id, or `fallback` for an unknown one. A null id where a person used to be
 * (created/completed by) or an id no longer known means the account was deleted: "Deleted user".
 */
export function displayNameOf(id: number | null, fallback = t("common.deletedUser")): string {
  const p = profileOf(id);
  return p ? displayName(p) : fallback;
}

/** Old cached snapshots stored usernames as plain strings; newer servers send profiles. */
/** A profile from the server or from an older offline cache (a bare username, or missing fields). */
function toProfile(id: number, value: Profile | string): Profile {
  if (typeof value === "string") return { id, username: value, displayName: null, avatarVersion: null };
  return { id, username: value.username, displayName: value.displayName ?? null, avatarVersion: value.avatarVersion ?? null };
}

/** Puts a changed profile everywhere it shows: the users map, every project's members, and `user` if it's us. */
function applyProfile(s: State, profile: Profile): Partial<State> {
  const clean: Profile = {
    id: profile.id,
    username: profile.username,
    displayName: profile.displayName,
    avatarVersion: profile.avatarVersion,
  };
  let projects: Map<number, Project> | null = null;
  for (const [id, l] of s.projects) {
    if (!l.members.some((m) => m.id === clean.id)) continue;
    projects ??= new Map(s.projects);
    projects.set(id, { ...l, members: l.members.map((m) => (m.id === clean.id ? clean : m)) });
  }
  return {
    users: withEntry(s.users, clean.id, clean),
    ...(projects ? { projects } : {}),
    ...(s.user && s.user.id === clean.id ? { user: { ...s.user, ...clean } } : {}),
  };
}

/** Guarantees newly-added fields exist on tasks from older offline caches. */
function normalizeTask(t: Task): Task {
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
function normalizeMe(me: Me): Me {
  return {
    ...me,
    displayName: me.displayName ?? null,
    avatarVersion: me.avatarVersion ?? null,
    email: me.email ?? null,
    startView: (START_VIEWS as readonly string[]).includes(me.startView) ? me.startView : "last",
    timezone: me.timezone ?? null,
  };
}

function applyMe(raw: Me): void {
  const me = normalizeMe(raw);
  set((s) => ({ ...applyProfile(s, me), user: me }));
}

/** Puts a project from the server into the map, keeping this user's own sidebar position. */
function withProject(projects: ReadonlyMap<number, Project>, project: Project): Map<number, Project> {
  const clean = normalizeProject(project);
  return withEntry(projects, clean.id, { ...clean, position: projects.get(clean.id)?.position ?? clean.position });
}

export function prefsOf(projectId: number): ProjectPrefs {
  return state.prefs.get(projectId) ?? DEFAULT_PROJECT_PREFS;
}

export function defaultCompletedMode(): CompletedMode {
  return state.user?.defaultCompleted ?? DEFAULT_COMPLETED_MODE;
}

export function completedModeOf(projectId: number): CompletedMode {
  return state.prefs.get(projectId)?.completed ?? defaultCompletedMode();
}


// ---------- offline outbox ----------

let flushing = false;
/** Rows made on this device have temporary (negative) ids until the server confirms them. */
const tempIds = createTempIds();

/**
 * Tasks this device is creating, as it sent them (by temporary id). The server's own copy of such a task
 * can come back (live event, snapshot) before the answer to its creation does; shown, it would be a
 * second row for the same task, and edits to either could overtake each other. It is held back instead
 * (`heldEchoes`) until the creation settles.
 */
const creating = new Map<number, { projectId: number; title: string; subtasks: number }>();
const heldEchoes = new Map<number, Task>();

/**
 * Tasks this device is deleting (sent or queued): a live copy or a snapshot from before the deletion
 * reached the server doesn't bring one back.
 */
const deleting = new Set<number>();

/**
 * Tasks deleted here (by server id) whose Undo may still come, and the subtask edits that came due
 * meanwhile (they waited for their subtask's creation): sent after the task is restored, onto the
 * server's copy, instead of failing against the deleted task.
 */
const heldForRestore = new Map<number, { subtaskId: ServerId; patch: SubtaskPatch }[]>();

/** A subtask edit whose task was deleted here: kept for its Undo (false if the task isn't one deleted here). */
function holdForRestore(taskId: ServerId | TempId, subtaskId: ServerId | TempId, patch: SubtaskPatch): boolean {
  const held = heldForRestore.get(taskId);
  if (!held || isTempId(subtaskId) || state.tasks.has(taskId)) return false;
  held.push({ subtaskId, patch });
  return true;
}

/**
 * The Undo toast of a task deleted here closed without Undo (pressing it is `reason` "action", and
 * restoring then needs what was held): the task can't be restored from here any more, so nothing is kept for it.
 */
function undoWindowClosed(taskId: ServerId, reason: string): void {
  if (reason !== "action") heldForRestore.delete(taskId);
}

/** The task deleted here is back: the subtask edits held for it are made again on it (queued when the restore is). */
async function sendHeldEdits(taskId: ServerId, queued: boolean): Promise<void> {
  const held = heldForRestore.get(taskId) ?? [];
  heldForRestore.delete(taskId);
  for (const { subtaskId, patch } of held) {
    if (queued) await queueOfflineOp({ method: "PATCH", path: queuedSubtaskPath(subtaskId), body: patch });
    else void actions.updateSubtask(taskId, subtaskId, patch);
  }
}

/** The server's copy of a task this device is still creating, not yet on screen. */
function isEchoOfCreating(task: Task): boolean {
  if (task.createdBy !== state.user?.id || state.tasks.has(task.id)) return false;
  for (const c of creating.values()) if (c.projectId === task.projectId && c.title === task.title) return true;
  return false;
}

/** Holds the task back if it is such a copy (keeping the newest); false if it isn't one. */
function holdEcho(task: Task): boolean {
  if (!isEchoOfCreating(task)) return false;
  const held = heldEchoes.get(task.id);
  if (!held || held.updatedAt <= task.updatedAt) heldEchoes.set(task.id, task);
  return true;
}

/** A creation went through or failed: the copies no other creation explains appear (unless already newer here). */
function stopCreating(tempId: number): void {
  if (!creating.delete(tempId)) return;
  for (const task of heldEchoes.values()) {
    if (isEchoOfCreating(task)) continue;
    heldEchoes.delete(task.id);
    set((s) => {
      const cur = s.tasks.get(task.id);
      return cur && cur.updatedAt > task.updatedAt ? {} : { tasks: withEntry(s.tasks, task.id, task) };
    });
  }
}

/** The server's answer to a creation, or its copy held back meanwhile if that one is newer (the copy is used up). */
function latestOf(saved: Task): Task {
  const echo = heldEchoes.get(saved.id);
  heldEchoes.delete(saved.id);
  return echo && echo.updatedAt > saved.updatedAt ? echo : saved;
}

/** A queued task creation, by its path and body, for `creating`. */
function queuedCreation(op: OutboxOp): { projectId: number; title: string; subtasks: number } | null {
  const projectId = Number(/^\/api\/(?:projects|lists)\/(\d+)\/tasks$/.exec(op.path)?.[1]);
  const body = op.body && typeof op.body === "object" ? op.body : {};
  const title = "title" in body ? body.title : undefined;
  const subtasks = "subtasks" in body && Array.isArray(body.subtasks) ? body.subtasks.length : 0;
  return Number.isInteger(projectId) && typeof title === "string" ? { projectId, title: title.trim(), subtasks } : null;
}

/** The task a queued op deletes (by the path it is sent to), if it is a deletion. */
function queuedDeletion(method: string, path: string): number | null {
  const id = Number(/^\/api\/tasks\/(\d+)$/.exec(path)?.[1]);
  return method === "DELETE" && Number.isInteger(id) ? id : null;
}

/** A queued deletion was sent (or turned down): the server's word on the task counts again. */
function deletionSent(method: string, path: string): void {
  const id = queuedDeletion(method, path);
  if (id !== null) deleting.delete(id);
}

/** Subtasks added to a task whose creation is queued: queued behind it (by temporary id). */
const queuedSubtasks = new Set<number>();

/** The temporary ids of the subtasks a queued op is to create. */
function subtaskIdsOf(op: OutboxOp): number[] {
  return [...(op.tempSubtaskId !== undefined ? [op.tempSubtaskId] : []), ...(op.tempSubtaskIds ?? [])];
}

/** After a reload: what queued ops still have on their way (a creation's temporary id and echo, a deletion). */
function rememberQueued(op: OutboxOp): void {
  const deleted = queuedDeletion(op.method, op.path);
  if (deleted !== null) deleting.add(deleted);
  for (const id of subtaskIdsOf(op)) {
    tempIds.queued(id);
    queuedSubtasks.add(id);
  }
  if (op.tempReminderId !== undefined) tempIds.queued(op.tempReminderId);
  if (op.tempTaskId === undefined) return;
  tempIds.queued(op.tempTaskId);
  const creation = queuedCreation(op);
  if (!creation) return;
  creating.set(op.tempTaskId, creation);
  tempIds.reserve(createdSubtaskId(op.tempTaskId, creation.subtasks - 1)); // the ids of the subtasks it was made with
}

/**
 * The temporary ids of a task and of the subtasks it was created with, now that the server has given
 * them real ones. Those subtasks are in the order they were made, and their temporary ids follow the
 * task's (one below the other); so each is known by its place, even if some were deleted here since.
 */
function settleCreated(tempTaskId: number, saved: Task): void {
  addedWhileCreating.delete(tempTaskId); // they wait for their own requests' answers
  tempIds.together(() => {
    tempIds.settle(tempTaskId, toServerId(saved.id));
    const count = creating.get(tempTaskId)?.subtasks ?? 0;
    for (let place = 0; place < count; place++) {
      const real = saved.subtasks[place];
      if (real) tempIds.settle(createdSubtaskId(tempTaskId, place), toServerId(real.id));
    }
  });
}

/**
 * Subtasks added to a task while its creation is on its way, by the task's temporary id: when that
 * creation ends up queued or refused, so do they, together with it (see `releaseCreated`).
 */
const addedWhileCreating = new Map<number, number[]>();

function addingWhileCreating(taskId: number, tempSubId: number): void {
  if (isTempId(taskId)) addedWhileCreating.set(taskId, [...(addedWhileCreating.get(taskId) ?? []), tempSubId]);
}

/** Something that happens to a task made on this device (and to its subtasks): tracked, queued to send later, or refused. */
function releaseCreated(temp: Task, release: "track" | "queued" | "rejected"): void {
  const added = release === "track" ? [] : (addedWhileCreating.get(temp.id) ?? []);
  if (release !== "track") addedWhileCreating.delete(temp.id);
  tempIds.together(() => {
    tempIds[release](temp.id);
    for (const st of temp.subtasks) tempIds[release](st.id);
    // So an edit waiting on one of them is woken in its turn: before a deletion of the task made after it.
    for (const id of added) tempIds[release](id);
  });
}

/**
 * A request that would name a row the server doesn't have yet (created offline, its creation still
 * queued): it isn't sent, and the action fails as if offline.
 */
function sendable(id: ServerId | TempId): ServerId {
  if (isTempId(id)) throw new ApiRequestError(t("err.offline"), 409);
  return id;
}

/** Dev and test builds (VITE_A1_INVARIANTS=1, set by playwright.config.ts) check the store's invariants on every change; production doesn't. */
const CHECK_INVARIANTS = import.meta.env.DEV || import.meta.env.VITE_A1_INVARIANTS === "1";

/**
 * Reports each broken invariant as an uncaught error "a1 invariant: …" (the console shows it, and the
 * UI tests fail on any) without throwing into whatever action changed the state.
 */
function checkInvariants(): void {
  for (const problem of tempIdViolations(state.tasks.values(), tempIds.unsynced())) reportError(new Error(`a1 invariant: ${problem}`));
}

/**
 * Puts a row back as it was after its action failed (`removed`: the action took it off the screen), under
 * its real id if the server has confirmed it since. Not if the server turned its creation down, nor (for an
 * edit) if the task was deleted here meanwhile: neither brings it back.
 */
function restoreRow(id: number, prev: Task, removed = false): void {
  const unsynced = tempIds.unsynced();
  const target = tempIds.resolve(id);
  if (isTempId(target)) {
    if (!state.tasks.has(target) && !unsynced.has(target)) return;
    set((s) => ({ tasks: withEntry(s.tasks, target, prev) }));
    return;
  }
  if (!removed && (!state.tasks.has(target) || deleting.has(target))) return;
  const row = { ...prev, id: target, subtasks: settledSubtasks(prev.subtasks, unsynced).map((st) => ({ ...st, taskId: target })) };
  set((s) => ({ tasks: withEntry(s.tasks, target, row) }));
}

/**
 * Subtasks from a copy of a row made a while ago: those the server has confirmed since get their real
 * ids, and those it turned down (no longer on their way) are left out.
 */
function settledSubtasks(subtasks: readonly Subtask[], unsynced: ReadonlySet<number>): Subtask[] {
  return subtasks.flatMap((st) => {
    if (!isTempId(st.id) || unsynced.has(st.id)) return [st];
    const real = tempIds.resolve(st.id);
    return isServerId(real) ? [{ ...st, id: real }] : [];
  });
}

/**
 * Undoes a failed subtask write on the task's row as it is now (under its real id once the server has
 * confirmed it), not by restoring the copy from before: the server's answers to other writes, live
 * events and a deletion may have landed since. `bumped` is the `updatedAt` the write gave the row.
 */
function undoSubtaskWrite(taskId: number, prev: Task, bumped: number, undo: (subtasks: Subtask[]) => Subtask[]): void {
  const id = state.tasks.has(taskId) ? taskId : tempIds.resolve(taskId);
  set((s) => {
    const cur = s.tasks.get(id);
    if (!cur) return {};
    const updatedAt = cur.updatedAt === bumped ? prev.updatedAt : cur.updatedAt;
    return { tasks: withEntry(s.tasks, id, { ...cur, subtasks: undo(cur.subtasks), updatedAt }) };
  });
}

type SubtaskPatch = { title?: string; done?: boolean; position?: number };

/** A subtask edit that is queued: checking the last subtask still completes the task, on the row as it is here. */
function completeQueuedSubtask(taskId: number, patch: SubtaskPatch): void {
  const row = state.tasks.get(taskId) ?? state.tasks.get(tempIds.resolve(taskId));
  if (row) completeWithSubtasks(row, patch);
}

/**
 * A task with subtasks is done exactly when all of them are: after a subtask edit, checking the last one
 * completes the task, unchecking one reopens it (`task`: the row after the edit).
 */
function completeWithSubtasks(task: Task, patch: SubtaskPatch): void {
  if (patch.done === true && !task.done && task.subtasks.length > 0 && task.subtasks.every((st) => st.done)) {
    actions.checkTask(task.id, true);
  } else if (patch.done === false && task.done) {
    actions.checkTask(task.id, false);
  }
}

/**
 * Subtask edits made here: for each field of each subtask (by its server id), the number (in the order
 * the edits were made) of the latest edit that is sending it. An edit that waited for its subtask's
 * creation to be answered may find a later edit of the same field already on its way: that one wins.
 */
const subtaskWrites = new Map<string, number>();
let subtaskWriteCount = 0;

/** `patch` without the fields a later edit already sends (null if nothing is left); the rest is now this edit's to send. */
function claimSubtaskFields(write: number, subtaskId: number, patch: SubtaskPatch): SubtaskPatch | null {
  const mine: SubtaskPatch = { ...patch };
  for (const field of Object.keys(patch)) {
    const key = `${subtaskId}:${field}`;
    if ((subtaskWrites.get(key) ?? 0) > write) Reflect.deleteProperty(mine, field);
    else subtaskWrites.set(key, write);
  }
  return Object.keys(mine).length > 0 ? mine : null;
}

/** `patch` without the fields a later edit of the same subtask has taken over (null if nothing is left). */
function unsupersededSubtaskPatch(write: number, subtaskId: number, patch: SubtaskPatch): SubtaskPatch | null {
  const left: SubtaskPatch = { ...patch };
  for (const field of Object.keys(patch)) if (subtaskWrites.get(`${subtaskId}:${field}`) !== write) Reflect.deleteProperty(left, field);
  return Object.keys(left).length > 0 ? left : null;
}

/** Undoes a failed subtask edit: the fields it changed go back to what they were (`ids`: the subtask's temporary and real id). */
function undoSubtaskPatch({ taskId, prev, bumped, ids, patch }: { taskId: number; prev: Task; bumped: number; ids: readonly number[]; patch: SubtaskPatch }): void {
  const before = prev.subtasks.find((st) => st.id === ids[0]);
  if (!before) return;
  const revert = revertedFields(before, patch);
  undoSubtaskWrite(taskId, prev, bumped, (subtasks) => subtasks.map((st) => (ids.includes(st.id) ? { ...st, ...revert } : st)));
}

/** The fields of `patch` as `before` had them. */
function revertedFields(before: Subtask, patch: SubtaskPatch): Partial<Subtask> {
  return {
    ...(patch.title !== undefined ? { title: before.title } : {}),
    ...(patch.done !== undefined ? { done: before.done } : {}),
    ...(patch.position !== undefined ? { position: before.position } : {}),
  };
}

function remapPath(path: string): string {
  return path
    .replace(/^\/api\/lists(?=\/)/, "/api/projects") // queued by the app before lists became projects
    .replace(/\/(tasks|subtasks|reminders)\/(-\d+)/, (_, kind: string, neg: string) => `/${kind}/${tempIds.resolve(Number(neg))}`);
}

/** A body queued before lists became projects, in today's terms (task descriptions are gone). */
function remapBody(body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const { listId, listIds, notes: _notes, ...rest } = body as Record<string, unknown>;
  return { ...rest, ...(listId !== undefined && { projectId: listId }), ...(listIds !== undefined && { projectIds: listIds }) };
}

/**
 * The server's copy of a task, answering a subtask or reminder request, takes the row's place; if the
 * row is gone meanwhile (deleted here) the answer doesn't bring the task back.
 */
function applySavedTask(saved: Task): void {
  set((s) => {
    const cur = s.tasks.get(saved.id);
    return cur ? { tasks: withEntry(s.tasks, saved.id, keepPendingRows(saved, cur, tempIds.unsynced())) } : {};
  });
}

/**
 * Task edits made here, by number in the order they were made: which task (as named then) and which
 * fields. Kept while an earlier edit is still unanswered, which may need to know it was overtaken.
 */
const taskWrites = new Map<number, { id: number; fields: readonly string[] }>();
const openTaskWrites = new Set<number>();
let taskWriteCount = 0;

function startTaskWrite(id: number, fields: readonly string[]): number {
  const write = ++taskWriteCount;
  taskWrites.set(write, { id, fields });
  openTaskWrites.add(write);
  return write;
}

/** A task edit is over; a refused one (rolled back) overtakes nothing. */
function endTaskWrite(write: number, rejected: boolean): void {
  openTaskWrites.delete(write);
  if (rejected) taskWrites.delete(write);
  const oldest = Math.min(...openTaskWrites);
  for (const n of taskWrites.keys()) if (n < oldest) taskWrites.delete(n);
}

/** `patch` without the fields a later edit of the same task changed again (null if nothing is left). */
function unsupersededPatch<P extends object>(write: number, targetId: number, patch: P): Partial<P> | null {
  const later = new Set([...taskWrites].filter(([n, w]) => n > write && tempIds.resolve(w.id) === targetId).flatMap(([, w]) => w.fields));
  const left: Partial<P> = { ...patch };
  for (const field of later) Reflect.deleteProperty(left, field);
  return Object.keys(left).length > 0 ? left : null;
}

/** The fields of a task being created that edits on their way to the server will change, by the task's temporary id. */
function editsUnderway(tempTaskId: number, queued: readonly OutboxOp[]): Set<string> {
  const path = isTempId(tempTaskId) ? queuedTaskPath(tempTaskId) : null;
  const writes = [...openTaskWrites].map((w) => taskWrites.get(w)).filter((write) => write?.id === tempTaskId);
  const bodies = queued.filter((op) => op.method === "PATCH" && op.path === path).map((op) => op.body);
  return new Set([...writes.flatMap((write) => write?.fields ?? []), ...bodies.flatMap((body) => (body && typeof body === "object" ? Object.keys(body) : []))]);
}

/** Writes being queued right now (not yet counted in `pendingOps`). */
let queueing = 0;
/** The last `createdAt` given to a queued op: the outbox sends in this order, so it never repeats. */
let lastQueuedAt = 0;

/** A `createdAt` after every op already queued, even within the same millisecond. */
function nextQueuedAt(): number {
  lastQueuedAt = Math.max(Date.now(), lastQueuedAt + 1);
  return lastQueuedAt;
}

/**
 * A write must wait in the outbox: the device is offline, or earlier writes are still queued or being
 * sent (sent directly, it would overtake them).
 */
function behindOutbox(): boolean {
  return !navigator.onLine || flushing || queueing > 0 || state.pendingOps > 0;
}

/**
 * Queues a write. `offline`: the network is why (the badge says so). Otherwise it only waits for the
 * writes queued before it, and the outbox is sent now.
 */
async function queueOfflineOp(op: Omit<OutboxOp, "opId" | "createdAt">, opId = newOpId(), offline = !navigator.onLine): Promise<void> {
  queueing++;
  try {
    await enqueueOutbox({ ...op, opId, createdAt: nextQueuedAt() });
    const count = (await projectOutbox()).length;
    set({ pendingOps: count, ...(offline ? { status: "offline" as const } : {}) });
  } finally {
    queueing--;
  }
  if (!offline) void flushOutbox();
}

/**
 * Queued ops behind a creation that just went through name its task by the server's id from now on,
 * so a reload (which forgets temporary ids) still sends them to the right task.
 */
async function rewriteQueuedPaths(): Promise<void> {
  for (const op of await projectOutbox()) {
    const path = remapPath(op.path);
    if (path === op.path) continue;
    await enqueueOutbox({ ...op, path });
    // A deletion queued behind the creation: the server's copy stays hidden until it is sent.
    const deleted = queuedDeletion(op.method, path);
    if (deleted !== null) deleting.add(deleted);
  }
}

/** A queued task creation went through: the server's task takes the place of the one made here. */
async function adoptCreatedTask(tempTaskId: number, saved: Task): Promise<void> {
  const queued = await projectOutbox();
  const temp = state.tasks.get(tempTaskId);
  // Subtasks added after the creation was queued are queued behind it, and settle on their own.
  settleCreated(tempTaskId, saved);
  const made = keepLocalEdits(latestOf(saved), temp, editsUnderway(tempTaskId, queued), creating.get(tempTaskId)?.subtasks ?? 0);
  const latest = keepPendingRows(made, temp, tempIds.unsynced());
  await rewriteQueuedPaths();
  set((s) => {
    const next = without(s.tasks, tempTaskId);
    // Unless it was deleted here while its creation was queued (its deletion is queued behind it).
    if (!deleting.has(latest.id)) next.set(latest.id, latest);
    return {
      tasks: next,
      ...(s.selectedTaskId === tempTaskId ? { selectedTaskId: saved.id } : {}),
    };
  });
  stopCreating(tempTaskId);
}

/** The server turned a queued op down: drop it, and whoever waited on the task it would have created. */
async function dropOp(op: OutboxOp): Promise<void> {
  await removeOutboxOp(op.opId);
  deletionSent(op.method, remapPath(op.path));
  if (op.tempTaskId !== undefined) await dropCreation(op.tempTaskId);
  for (const id of subtaskIdsOf(op)) dropQueuedSubtask(id);
  if (op.tempReminderId !== undefined) dropQueuedReminder(op.tempReminderId);
}

/** A queued reminder won't be added (its task's creation or itself was turned down): it goes. */
function dropQueuedReminder(tempReminderId: number): void {
  tempIds.rejected(tempReminderId);
  set((s) => {
    const task = [...s.tasks.values()].find((t) => t.reminders.some((r) => r.id === tempReminderId));
    return task ? { tasks: withEntry(s.tasks, task.id, { ...task, reminders: task.reminders.filter((r) => r.id !== tempReminderId) }) } : {};
  });
}

/** A deletion the server says is already done (a retry after its answer was lost): nothing to report. */
function alreadyDone(op: OutboxOp, err: unknown): boolean {
  return op.method === "DELETE" && err instanceof ApiRequestError && err.status === 404;
}

/** Queued ops dropped with a creation the server turned down, while the outbox was being sent: skipped. */
const droppedWithCreation = new Set<string>();

/** Whether a queued op's path names one of these rows by temporary id. */
function namesRow(op: OutboxOp, ids: ReadonlySet<number>): boolean {
  const named = /\/(?:tasks|subtasks|reminders)\/(-\d+)(?:\/|$)/.exec(remapPath(op.path))?.[1];
  return named !== undefined && ids.has(Number(named));
}

/**
 * A queued task creation the server turned down: the row made here goes, with what waited on it
 * (actions waiting for it are dropped, and so are the ops queued behind it on the task or its subtasks).
 */
async function dropCreation(tempTaskId: number): Promise<void> {
  const made = creating.get(tempTaskId)?.subtasks ?? 0;
  const rows = new Set([tempTaskId, ...Array.from({ length: made }, (_, place) => createdSubtaskId(tempTaskId, place))]);
  const behind = (await projectOutbox()).filter((op) => namesRow(op, rows) || subtaskIdsOf(op).some((id) => rows.has(id)) || (op.tempReminderId !== undefined && rows.has(op.tempReminderId)));
  for (const op of behind) {
    for (const id of subtaskIdsOf(op)) rows.add(id);
    if (op.tempReminderId !== undefined) rows.add(op.tempReminderId);
  }
  const dependents = (await projectOutbox()).filter((op) => namesRow(op, rows));
  for (const op of new Set([...behind, ...dependents])) {
    droppedWithCreation.add(op.opId);
    await removeOutboxOp(op.opId);
    for (const id of subtaskIdsOf(op)) queuedSubtasks.delete(id);
  }
  tempIds.together(() => {
    for (const id of rows) tempIds.rejected(id);
  });
  set((s) => ({ tasks: without(s.tasks, tempTaskId), ...(s.selectedTaskId === tempTaskId ? { selectedTaskId: null } : {}) }));
  stopCreating(tempTaskId);
}

/** A queued subtask won't be created (its task's creation or itself was turned down): it goes. */
function dropQueuedSubtask(tempSubtaskId: number): void {
  queuedSubtasks.delete(tempSubtaskId);
  tempIds.rejected(tempSubtaskId);
  set((s) => {
    const task = [...s.tasks.values()].find((t) => t.subtasks.some((st) => st.id === tempSubtaskId));
    return task ? { tasks: withEntry(s.tasks, task.id, { ...task, subtasks: task.subtasks.filter((st) => st.id !== tempSubtaskId) }) } : {};
  });
}

/**
 * Queued subtasks went through (`tempSubtaskIds`, in the order of the request's titles): the server's task
 * (with them) takes the row's place, with each subtask as it is here by now (renamed or checked while it
 * waited: those edits are queued behind it) or without it (deleted here meanwhile: its deletion is queued behind it).
 */
function adoptCreatedSubtasks(tempSubtaskIds: readonly number[], res: SubtaskAnswer): void {
  const created = tempSubtaskIds.map((tempId, place) => ({ tempId, real: res.subtasks[place] }));
  for (const { tempId, real } of created) {
    queuedSubtasks.delete(tempId);
    if (real) tempIds.settle(tempId, toServerId(real.id));
    else tempIds.rejected(tempId);
  }
  const saved = normalizeTask(res.task);
  set((s) => {
    const cur = s.tasks.get(saved.id);
    if (!cur) return {};
    const subtasks = saved.subtasks.flatMap((st) => {
      const own = created.find(({ real }) => real?.id === st.id);
      const mine = own && cur.subtasks.find((x) => x.id === own.tempId);
      return !own ? [st] : mine ? [{ ...st, title: mine.title, done: mine.done }] : [];
    });
    return { tasks: withEntry(s.tasks, saved.id, keepPendingRows({ ...saved, subtasks }, cur, tempIds.unsynced())) };
  });
}

/**
 * Adds subtasks (titles already trimmed) to a task: they show at once with temporary ids, and are sent
 * with a key that lets the server tell a request sent again (its answer lost with the connection) from a
 * new add. Offline, behind queued ops or behind its task's creation they are queued, to go with the real id
 * (also after a reload). `single`: one title, sent as `title` (the apps' shape), not as `titles`.
 * Returns how many were added (queued ones count), 0 if the server refused them.
 */
async function addSubtasksTo(taskId: number, titles: string[], single: boolean): Promise<number> {
  const prev = state.tasks.get(taskId);
  if (!prev) return 0;
  const tempSubIds = titles.map(() => tempIds.next());
  const maxPos = prev.subtasks.reduce((m, s) => Math.max(m, s.position), 0);
  const optimistic: Subtask[] = titles.map((title, place) => ({ id: tempSubIds[place] ?? 0, taskId, title, done: false, position: maxPos + (place + 1) * 1024 }));
  const bumped = Date.now();
  for (const id of tempSubIds) {
    tempIds.track(id);
    addingWhileCreating(taskId, id);
  }
  set((s) => ({ tasks: withEntry(s.tasks, taskId, { ...prev, subtasks: [...prev.subtasks, ...optimistic], updatedAt: bumped }) }));
  const parentId = await tempIds.whenConfirmed(taskId);
  if (parentId === null) {
    tempIds.together(() => tempSubIds.forEach((id) => tempIds.rejected(id)));
    return 0;
  }
  const opId = newOpId();
  const body = { ...(single ? { title: titles[0] } : { titles }), clientOpId: opId };
  const queue = async (offline?: boolean) => {
    tempIds.together(() => tempSubIds.forEach((id) => tempIds.queued(id)));
    for (const id of tempSubIds) queuedSubtasks.add(id);
    await queueOfflineOp({ method: "POST", path: queuedTaskPath(parentId, "subtasks"), body, tempSubtaskIds: tempSubIds }, opId, offline);
    return titles.length;
  };
  // Offline, behind queued ops, or its task's creation is queued: so are the subtasks (behind the creation, sent with the real id).
  if (behindOutbox() || isTempId(parentId)) return queue();
  try {
    const res = await api<SubtaskAnswer>("POST", taskPath(sendable(parentId), "subtasks"), body);
    tempIds.together(() => tempSubIds.forEach((id, place) => { const real = res.subtasks[place]; if (real) tempIds.settle(id, toServerId(real.id)); }));
    applySavedTask(normalizeTask(res.task));
    return res.subtasks.length;
  } catch (err) {
    // Sent again when the connection is back, with the same key: if it had gone through, the server answers with those subtasks.
    if (isNetworkError(err)) return queue(true);
    tempIds.together(() => tempSubIds.forEach((id) => tempIds.rejected(id)));
    undoSubtaskWrite(taskId, prev, bumped, (subtasks) => subtasks.filter((st) => !tempSubIds.some((id) => id === st.id)));
    fail(err);
    return 0;
  }
}

type SubtaskAnswer = { task: Task; subtasks: Subtask[] };
/** What the server answers to a queued op. */
type QueuedAnswer = Task | SubtaskAnswer | ReminderAnswer | PromotionAnswer | ProjectPrefs | { ok: boolean } | void;

/** A queued op on a subtask, or a reminder on a task, whose creation was turned down: nowhere to go (its path still names a temporary id). */
function orphanedSubtask(op: OutboxOp, path: string): boolean {
  return (subtaskIdsOf(op).length > 0 && /\/-\d+(?:\/|$)/.test(path)) || /^\/api\/subtasks\/-\d+(?:\/|$)/.test(path) || /^\/api\/tasks\/-\d+\/reminders$/.test(path) || /^\/api\/reminders\/-\d+(?:\/|$)/.test(path);
}

/** A queued creation (of a task or of a subtask) went through: the server's rows take the place of the ones made here. */
async function adoptAnswer(op: OutboxOp, res: QueuedAnswer): Promise<void> {
  if (op.tempTaskId !== undefined && res && typeof res === "object" && "id" in res) await adoptCreatedTask(op.tempTaskId, normalizeTask(res));
  if (subtaskIdsOf(op).length > 0 && isSubtaskAnswer(res)) {
    adoptCreatedSubtasks(subtaskIdsOf(op), res);
    await rewriteQueuedPaths();
  }
  if (isReminderAnswer(res)) {
    if (op.tempReminderId !== undefined) tempIds.settle(op.tempReminderId, toServerId(res.reminder.id));
    adoptReminders(normalizeTask(res.task));
    await rewriteQueuedPaths();
  }
  if (isPromotionAnswer(res)) showPromotion(res);
}

type ReminderAnswer = { task: Task; reminder: TaskReminder };

/** The reminder with this id as the page shows it, and its task. */
function reminderOf(reminderId: number): { task: Task; reminder: TaskReminder } | null {
  for (const task of state.tasks.values()) {
    const reminder = task.reminders.find((r) => r.id === reminderId);
    if (reminder) return { task, reminder };
  }
  return null;
}

/** Shows a task's reminders changed (before the server says so). */
function showReminders(taskId: number, change: (reminders: TaskReminder[]) => TaskReminder[]): void {
  set((s) => {
    const task = s.tasks.get(taskId);
    return task ? { tasks: withEntry(s.tasks, taskId, { ...task, reminders: change(task.reminders) }) } : {};
  });
}

/** The server turned a change of this reminder down: it is shown as it was. */
function putBackReminder(taskId: number, was: TaskReminder): void {
  showReminders(taskId, (rs) => (rs.some((r) => r.id === was.id) ? rs.map((r) => (r.id === was.id ? was : r)) : [...rs, was]));
}

/** What the server will make of a reminder to add, as far as can be told here (the server's own answer replaces it). */
function guessedReminder(task: Task, id: number, input: ReminderInput): TaskReminder {
  const offset = input.offsetMinutes ?? null;
  const due = task.dueDate ? Date.parse(`${task.dueDate}T${task.dueTime ?? "09:00"}`) : Number.NaN;
  const remindAt = input.remindAt ?? (Number.isNaN(due) ? Date.now() + 60_000 : due - (offset ?? 0) * 60_000);
  return { id, taskId: task.id, offsetMinutes: input.remindAt === undefined ? offset : null, remindAt, sentAt: null };
}

/** Queues a reminder to add (to a task by its server or temporary id), shown at once with a temporary id of its own. */
async function queueReminder(taskId: number, targetId: ServerId | TempId, input: ReminderInput): Promise<void> {
  const task = state.tasks.get(taskId);
  const tempReminderId = tempIds.next();
  // The key lets the server tell a request sent again (its answer lost with the connection) from a new add.
  const opId = newOpId();
  tempIds.queued(tempReminderId);
  if (task) showReminders(taskId, (rs) => [...rs, guessedReminder(task, tempReminderId, input)]);
  await queueOfflineOp({ method: "POST", path: queuedTaskPath(targetId, "reminders"), body: { ...input, clientOpId: opId }, tempReminderId }, opId);
}
type PromotionAnswer = { parentTask: Task; task: Task };

function isReminderAnswer(res: unknown): res is ReminderAnswer {
  return typeof res === "object" && res !== null && "task" in res && "reminder" in res;
}

function isPromotionAnswer(res: unknown): res is PromotionAnswer {
  return typeof res === "object" && res !== null && "task" in res && "parentTask" in res;
}

/** A queued reminder add, snooze or deletion went through: the task has the server's reminders now (those added here and still queued, and whatever else was edited here since, stay). */
function adoptReminders(saved: Task): void {
  set((s) => {
    const cur = s.tasks.get(saved.id);
    return cur ? { tasks: withEntry(s.tasks, saved.id, keepReminders({ ...cur, reminders: saved.reminders }, cur, tempIds.unsynced())) } : {};
  });
}

/** A subtask became a task: the server's copy of its task, and the new task, take their places (if the parent is still here). */
function showPromotion(res: PromotionAnswer): void {
  const parent = normalizeTask(res.parentTask);
  const created = normalizeTask(res.task);
  set((s) => {
    const next = new Map(s.tasks);
    const cur = next.get(parent.id);
    if (cur) next.set(parent.id, keepPendingRows(parent, cur, tempIds.unsynced()));
    next.set(created.id, created);
    return { tasks: next };
  });
  toast.success(t("subtask.promoted"), { description: created.title });
}

function isSubtaskAnswer(res: unknown): res is SubtaskAnswer {
  return typeof res === "object" && res !== null && "task" in res && "subtasks" in res && Array.isArray(res.subtasks);
}

/** Something was queued while the outbox was being sent: read it again before stopping. */
let flushAgain = false;

function takeFlushAgain(): boolean {
  const again = flushAgain;
  flushAgain = false;
  return again;
}

async function flushOutbox(): Promise<boolean> {
  if (flushing) flushAgain = true;
  if (flushing || !navigator.onLine) return false;
  flushing = true;
  let flushedAny = false;
  try {
    flushAgain = false;
    do {
      const sent = await flushQueued();
      if (sent === null) return false;
      flushedAny ||= sent;
    } while (takeFlushAgain());
    return flushedAny;
  } finally {
    flushing = false;
  }
}

/** One pass over the outbox, oldest first: whether anything went through, or null if it stopped (offline, signed out). */
async function flushQueued(): Promise<boolean | null> {
  let flushedAny = false;
  droppedWithCreation.clear();
  const ops = await projectOutbox();
  for (const op of ops) lastQueuedAt = Math.max(lastQueuedAt, op.createdAt);
  set({ pendingOps: ops.length });
  for (const op of ops) {
    if (droppedWithCreation.has(op.opId)) continue;
    const path = remapPath(op.path);
    if (orphanedSubtask(op, path)) {
      await dropOp(op);
      continue;
    }
    try {
      const res = await api<QueuedAnswer>(op.method, path, remapBody(op.body));
      await adoptAnswer(op, res);
      await removeOutboxOp(op.opId);
      deletionSent(op.method, path);
      flushedAny = true;
    } catch (err) {
      if (err instanceof UnauthorizedError) return null;
      if (isNetworkError(err)) {
        set({ status: "offline" });
        return null;
      }
      // Server rejected with 4xx (e.g. task already deleted): drop bad op so queue doesn't jam.
      await dropOp(op);
      if (!alreadyDone(op, err)) fail(err); // say why, as when online (nothing is rolled back: what was shown stays as the server's copy corrects it)
    }
    const remaining = (await projectOutbox()).length;
    set({ pendingOps: remaining });
  }
  return flushedAny;
}

// ---------- sync ----------

let events: EventSource | null = null;

/** The start view a cached snapshot applied, so the server's snapshot can correct it. */
let startViewFromCache: StartView | null = null;

function applySnapshot(snap: Snapshot, { syncUrl = true, fromCache = false } = {}): void {
  const projects = sortedProjectMap(snap.projects.map((l) => normalizeProject({ ...l, members: l.members.map((m) => toProfile(m.id, m)) })));
  const route = parseRoute();
  // An older cache has no startView: wait for the server's snapshot to decide.
  const rawStart = (snap.user as Partial<Me>).startView;
  const startView: StartView | null =
    startViewPending && route.kind === "default" && rawStart && (START_VIEWS as readonly string[]).includes(rawStart) ? rawStart : null;
  // A cached snapshot can be stale (the preference may have changed on another device): show its
  // choice right away, but let the server's snapshot decide, unless the user navigated meanwhile.
  if (startView && fromCache) startViewFromCache = startView;
  if (startView && !fromCache) startViewPending = false;
  // The server says "last" but the cache had jumped to another view: go back to the last project.
  const undoCachedStart = !fromCache && startView === "last" && startViewFromCache !== null && startViewFromCache !== "last";
  // The server's list is the truth for the copies held back too: those it no longer has are gone.
  const snapIds = new Set(snap.tasks.map((t) => t.id));
  if (!fromCache) for (const id of heldEchoes.keys()) if (!snapIds.has(id)) heldEchoes.delete(id);
  const fresh = snap.tasks.map(normalizeTask).filter((task) => !deleting.has(task.id) && !holdEcho(task));
  set((s) => {
    // Keep tasks made on this device (negative ids) only while the server is still to confirm them.
    const tasks = mergeSnapshotTasks(fresh, s.tasks, tempIds.unsynced());

    const preferred = route.kind === "project" && projects.has(route.projectId) ? route.projectId : s.currentProjectId;
    const nextCurrent = preferred !== null && projects.has(preferred) ? preferred : firstProjectId(projects);
    const isPhone = typeof matchMedia === "function" && matchMedia("(max-width: 767px)").matches;
    const defaultView: ActiveView = isPhone && route.kind === "default" ? "projects" : "project";
    const nextView = snapshotView(route, s.view, {
      startView,
      undoCachedStart,
      superAdmin: Boolean(snap.user.superAdmin),
      fallback: defaultView,
    });
    // JSON object keys arrive as strings.
    const users = new Map<number, Profile>(
      Object.entries((snap.users ?? {}) as Record<string, Profile | string>).map(([id, p]) => [Number(id), toProfile(Number(id), p)]),
    );
    for (const l of projects.values()) for (const m of l.members) users.set(m.id, m);
    // A cached snapshot from before profiles existed lacks these fields.
    const user = normalizeMe(snap.user);
    users.set(user.id, { id: user.id, username: user.username, displayName: user.displayName, avatarVersion: user.avatarVersion });
    const lastSeen = new Map<number, number>(Object.entries(snap.lastSeen ?? {}).map(([id, ts]) => [Number(id), ts]));
    return {
      phase: "ready",
      user,
      projects,
      tasks,
      // Older caches have no notes.
      notes: new Map((snap.notes ?? []).map((n) => [n.id, n])),
      currentNoteId: route.kind === "note" ? route.noteId : s.currentNoteId,
      // Older caches have no views.
      customViews: snap.views ?? [],
      currentCustomViewId: route.kind === "custom-view" ? route.viewId : s.currentCustomViewId,
      // JSON object keys arrive as strings.
      prefs: new Map(Object.entries(snap.prefs).map(([id, p]) => [Number(id), p])),
      users,
      lastSeen,
      onlineUsers: new Set(snap.onlineUserIds ?? []),
      view: nextView,
      joinToken: route.kind === "join" ? route.token : s.joinToken,
      settingsSection: route.kind === "settings" ? route.section : s.settingsSection,
      currentProjectId: nextCurrent,
    };
  });
  if (syncUrl) syncRouteUrl(routeTargetOf(state), { replace: true });
}

let tzSyncedForUser: number | null = null;

async function loadSnapshot(): Promise<void> {
  const snap = await api<Snapshot>("GET", "/api/state");
  applySnapshot(snap);
  void saveCachedSnapshot(snap);
  const tz = localTimezone();
  if (tz && snap.user.id !== tzSyncedForUser && snap.user.timezone !== tz) {
    tzSyncedForUser = snap.user.id;
    void api<Me>("PATCH", "/api/me", { timezone: tz }).then(applyMe).catch(() => {});
  }
}

function on<K extends ServerEventName>(source: EventSource, type: K, handle: (data: ServerEvents[K]) => void): void {
  source.addEventListener(type, (e) => handle(JSON.parse((e as MessageEvent<string>).data) as ServerEvents[K]));
}

function flash(id: number): void {
  set((s) => ({ flashing: new Set(s.flashing).add(id) }));
  setTimeout(() => set((s) => {
    const next = new Set(s.flashing);
    next.delete(id);
    return { flashing: next };
  }), 900);
}

function removeProject(projectId: number): void {
  set((s) => {
    const projects = without(s.projects, projectId);
    const tasks = new Map([...s.tasks].filter(([, t]) => t.projectId !== projectId));
    const notes = new Map([...s.notes].filter(([, n]) => n.projectId !== projectId));
    const nextCurrent = s.currentProjectId === projectId ? firstProjectId(projects) : s.currentProjectId;
    return {
      projects,
      tasks,
      notes,
      prefs: without(s.prefs, projectId), // the server forgets them too, so a re-invite starts from defaults
      currentProjectId: nextCurrent,
    };
  });
  if (state.phase === "ready" && state.view === "project") {
    syncRouteUrl(routeTargetOf(state), { replace: true });
  }
}

let hasConnectedStream = false;

function connect(): void {
  if (!navigator.onLine) {
    set({ status: "offline" });
    return;
  }
  events?.close();
  set({ status: "connecting" });
  const source = new EventSource("/api/events");
  events = source;

  // Fires on the first connect *and* every reconnect, draining offline ops then resyncing.
  source.onopen = () => {
    set({ status: "live" });
    void flushOutbox().then(() => loadSnapshot().catch(() => {}));
    if (hasConnectedStream) {
      // A reconnected SSE stream often means a new deploy just rolled out.
      void checkForPwaUpdate({ force: true });
    }
    hasConnectedStream = true;
  };
  source.onerror = () => {
    hasConnectedStream = true;
    set({ status: navigator.onLine ? "connecting" : "offline" });
    // A dead session makes EventSource give up; find out whether to sign in or retry.
    if (source.readyState === EventSource.CLOSED) {
      if (!navigator.onLine) return;
      fetch("/api/state")
        .then((r) => (r.status === 401 ? signedOut() : setTimeout(connect, 3000)))
        .catch(() => setTimeout(connect, 3000));
    }
  };

  on(source, "task", ({ task: raw }) => {
    const task = normalizeTask(raw);
    if (deleting.has(task.id) || holdEcho(task)) return;
    const prev = state.tasks.get(task.id);
    if (prev && prev.updatedAt > task.updatedAt) return; // stale echo
    set((s) => ({ tasks: withEntry(s.tasks, task.id, keepPendingRows(task, prev, tempIds.unsynced())) }));
    if (!task.done) stopSettling(task.id);
    if (prev && prev.done !== task.done) flash(task.id);
    if (prev && !prev.done && task.done && task.completedBy !== state.user?.id && !prefsOf(task.projectId).muted) {
      const projectName = state.projects.get(task.projectId)?.name;
      const inOther = (state.view !== "project" || task.projectId !== state.currentProjectId) && projectName ? ` in "${projectName}"` : "";
      toast.success(`${whoIs(task.completedBy)} completed a task${inOther}`, { description: task.title });
      if (document.visibilityState !== "visible" && prefsOf(task.projectId).push) {
        showLocalNotification(`${displayNameOf(task.completedBy)} completed in ${projectName ?? "A1 Todo"}`, task.title, task.projectId);
      }
    } else if (!prev && task.createdBy !== state.user?.id && document.visibilityState !== "visible") {
      const p = prefsOf(task.projectId);
      if (p.push && !p.muted) {
        const projectName = state.projects.get(task.projectId)?.name ?? "A1 Todo";
        showLocalNotification(`${displayNameOf(task.createdBy)} added to ${projectName}`, task.title, task.projectId);
      }
    }
    if (state.view === "project" && state.currentProjectId === task.projectId) {
      void actions.markProjectSeen(task.projectId);
    }
  });
  on(source, "tasks-batch", ({ tasks }) => {
    set((s) => {
      const next = new Map(s.tasks);
      for (const raw of tasks) {
        const task = normalizeTask(raw);
        if (deleting.has(task.id) || holdEcho(task)) continue;
        const prev = next.get(task.id);
        if (prev && prev.updatedAt > task.updatedAt) continue;
        next.set(task.id, keepPendingRows(task, prev, tempIds.unsynced()));
        if (!task.done) stopSettling(task.id);
      }
      return { tasks: next };
    });
  });
  on(source, "task-removed", ({ taskId }) => {
    heldEchoes.delete(taskId);
    set((s) => ({ tasks: without(s.tasks, taskId) }));
  });
  on(source, "tasks-removed", ({ taskIds }) => {
    const drop = new Set(taskIds);
    for (const id of drop) heldEchoes.delete(id);
    set((s) => {
      const next = new Map(s.tasks);
      for (const id of drop) next.delete(id);
      return { tasks: next };
    });
  });
  on(source, "project", ({ project, tasks }) => {
    const isNew = !state.projects.has(project.id);
    set((s) => {
      const nextTasks = new Map(s.tasks);
      for (const t of tasks ?? []) nextTasks.set(t.id, t);
      const nextUsers = new Map(s.users);
      for (const m of project.members) nextUsers.set(m.id, m);
      return {
        // Keeps our local per-user position if we already have the project.
        projects: withProject(s.projects, project),
        tasks: nextTasks,
        users: nextUsers,
        currentProjectId: s.currentProjectId ?? project.id,
      };
    });
    if (isNew && project.ownerId !== state.user?.id) toast.info(`${whoIs(project.ownerId)} shared "${project.name}" with you`);
  });
  on(source, "project-removed", ({ projectId }) => removeProject(projectId));
  on(source, "projects-order", ({ projectIds }) => set((s) => ({ projects: reorderProjectMap(s.projects, projectIds) })));
  on(source, "prefs", ({ projectId, prefs }) => set((s) => ({ prefs: withEntry(s.prefs, projectId, prefs) })));
  on(source, "project-seen", ({ projectId, lastSeenAt }) =>
    set((s) => ({ lastSeen: withEntry(s.lastSeen, projectId, Math.max(s.lastSeen.get(projectId) ?? 0, lastSeenAt)) })),
  );
  on(source, "presence", ({ userId, online }) =>
    set((s) => {
      const next = new Set(s.onlineUsers);
      if (online) next.add(userId);
      else next.delete(userId);
      return { onlineUsers: next };
    }),
  );
  on(source, "user", ({ user }) => set((s) => applyProfile(s, user)));
  on(source, "me", ({ me }) => applyMe(me));
  on(source, "links-changed", () => actions.invalidateLinks());
  on(source, "views", ({ views }) => set({ customViews: views }));
  on(source, "note", ({ note }) => set((s) => ({ notes: withEntry(s.notes, note.id, note) })));
  on(source, "note-removed", ({ noteId }) => set((s) => ({ notes: without(s.notes, noteId) })));
  on(source, "reminder", (ev) => {
    const label = ev.dueTime ? `${ev.title} (${ev.dueTime})` : ev.title;
    toast.info(`${t("reminder.fired")}: ${label}`, {
      action: {
        label: t("reminder.snooze15"),
        onAction: () => void actions.snoozeReminder(ev.reminderId, 15),
      },
    });
    if (document.visibilityState !== "visible") {
      showLocalNotification(t("reminder.fired"), label, ev.projectId);
    }
  });
}

function signedOut(): void {
  events?.close();
  events = null;
  hasConnectedStream = false;
  // The next person to sign in on this device starts at the projects, not on this account's screen.
  storageSet("projectId", "");
  if (location.pathname.startsWith("/settings")) syncRouteUrl({ kind: "default" }, { replace: true });
  tempIds.clear();
  creating.clear();
  queuedSubtasks.clear();
  subtaskWrites.clear();
  heldForRestore.clear();
  addedWhileCreating.clear();
  heldEchoes.clear();
  deleting.clear();
  void clearOfflineData();
  set({
    phase: "signed-out",
    user: null,
    projects: new Map(),
    tasks: new Map(),
    notes: new Map(),
    linkRevision: 0,
    linkComposer: null,
    currentNoteId: null,
    customViews: [],
    currentCustomViewId: null,
    prefs: new Map(),
    users: new Map(),
    lastSeen: new Map(),
    onlineUsers: new Set(),
    pendingOps: 0,
    commandOpen: false,
    shortcutsOpen: false,
    onboardingOpen: false,
    captureOpen: false,
    captureDueDate: null,
    view: "project",
    settingsSection: null,
    currentProjectId: null,
    selectedTaskId: null,
    detailFocus: null,
  });
}
setUnauthorizedHandler(signedOut);

// Keep browser back/forward navigation synced with the active view/project.
addEventListener("popstate", (event) => {
  if (state.phase !== "ready") return;
  const target = parseRoute();
  const hasUAVisualTransition = Boolean((event as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition);
  const commit = (nextView: ActiveView, nextProjectId: number | null, apply: () => void) => {
    if (hasUAVisualTransition) {
      apply();
      return;
    }
    const kind = classifyNavTransition(state.view, state.currentProjectId, nextView, nextProjectId);
    runNavTransition(kind, apply);
  };
  if (
    target.kind === "projects" ||
    target.kind === "today" ||
    target.kind === "upcoming" ||
    target.kind === "all" ||
    target.kind === "assigned" ||
    target.kind === "search" ||
    target.kind === "notes" ||
    target.kind === "links" ||
    target.kind === "admin" ||
    target.kind === "profile"
  ) {
    commit(target.kind, state.currentProjectId, () => set({ view: target.kind, joinToken: null }));
  } else if (target.kind === "custom-view") {
    commit("custom-view", state.currentProjectId, () => set({ view: "custom-view", currentCustomViewId: target.viewId, joinToken: null }));
  } else if (target.kind === "note") {
    commit("note", state.currentProjectId, () => set({ view: "note", currentNoteId: target.noteId, joinToken: null }));
  } else if (target.kind === "settings") {
    commit("settings", state.currentProjectId, () => set({ view: "settings", settingsSection: target.section, joinToken: null }));
  } else if (target.kind === "join") {
    commit("join", state.currentProjectId, () => set({ view: "join", joinToken: target.token }));
  } else if (target.kind === "oauth-authorize") {
    commit("oauth-authorize", state.currentProjectId, () => set({ view: "oauth-authorize", joinToken: null }));
  } else if (target.kind === "project" && state.projects.has(target.projectId)) {
    commit("project", target.projectId, () => set({ view: "project", currentProjectId: target.projectId, joinToken: null }));
  }
});

// Mobile browsers freeze background tabs; resync as soon as the app is visible again.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || state.phase !== "ready") return;
  if (!navigator.onLine) return set({ status: "offline" });
  if (!events || events.readyState === EventSource.CLOSED) connect();
  else void flushOutbox().then(() => loadSnapshot().catch(() => {}));
});
addEventListener("online", () => {
  if (state.phase !== "ready") return;
  connect();
});
addEventListener("offline", () => set({ status: "offline" }));

// ---------- completing a task: hold it in place, then let it leave ----------

const HOLD_MS = 600;
const LEAVE_MS = 200;
const settleTimers = new Map<number, ReturnType<typeof setTimeout>[]>();

function setSettling(id: number, phase: Settling | null): void {
  set((s) => ({ settling: phase ? withEntry(s.settling, id, phase) : without(s.settling, id) }));
}

function stopSettling(id: number): void {
  for (const t of settleTimers.get(id) ?? []) clearTimeout(t);
  settleTimers.delete(id);
  if (state.settling.has(id)) setSettling(id, null);
}

function startSettling(id: number): void {
  stopSettling(id);
  setSettling(id, "hold");
  settleTimers.set(id, [
    setTimeout(() => setSettling(id, "leave"), HOLD_MS),
    setTimeout(() => stopSettling(id), HOLD_MS + LEAVE_MS),
  ]);
}

// ---------- helpers ----------

function nextLocalTaskPosition(projectId: number): number {
  let max = 0;
  for (const t of state.tasks.values()) if (t.projectId === projectId && t.position > max) max = t.position;
  return Math.max(max + 1024, Date.now());
}

/** A translated message for a rejected project update. */
/** A translated message for a failed project update; the 403 wording depends on what was changed. */
export function projectUpdateError(err: unknown, patch?: ProjectUpdate): string {
  if (err instanceof ApiRequestError) {
    if (err.status === 403) return patch?.invitePolicy !== undefined ? t("projectSettings.errForbidden") : t("projectSettings.errNoPermission");
    if (err.status === 404) return t("projectSettings.errGone");
    if (err.status === 400) return t("projectSettings.errInvalid");
  }
  return t("common.saveError");
}

function fail(err: unknown): void {
  toast.error(err instanceof Error ? err.message : "Something went wrong");
}

async function finishPendingInvite(): Promise<void> {
  const token = getPendingInvite();
  if (!token) return;
  setPendingInvite(null);
  try {
    const { project } = await api<{ project: Project }>("POST", `/api/invites/${encodeURIComponent(token)}/join`);
    await loadSnapshot();
    set({ view: "project", currentProjectId: project.id, joinToken: null });
    syncRouteUrl({ kind: "project", projectId: project.id }, { replace: true });
    toast.success(`Joined "${project.name}"`);
  } catch (err) {
    fail(err);
  }
}

/** What `updateTaskWithResult` can change on a task. */
type TaskPatch = {
  done?: boolean;
  title?: string;
  projectId?: number;
  position?: number;
  dueDate?: string | null;
  dueTime?: string | null;
  dueTz?: string | null;
  priority?: TaskPriority;
  recurrence?: RecurrenceRule | null;
  reminders?: ReminderInput[];
  assignedTo?: number | null;
};

type TaskUpdate = { id: number; prev: Task; optimistic: Task; patch: TaskPatch; write: number };
type TaskUpdateResult = { result: { task: Task; nextTask?: Task } | null; rejected: boolean };

/** Sends a task edit (`updateTaskWithResult`, its row already updated here); `rejected`: it was refused and rolled back. */
async function sendTaskEdit({ id, prev, optimistic, patch, write }: TaskUpdate): Promise<TaskUpdateResult> {
  // A task still being created waits for its real id; one queued offline is queued behind its creation.
  const targetId = await tempIds.whenConfirmed(id);
  if (targetId === null) return { result: null, rejected: true };
  if (behindOutbox() || isTempId(targetId)) {
    await queueOfflineOp({ method: "PATCH", path: queuedTaskPath(targetId), body: patch });
    return { result: { task: optimistic }, rejected: false };
  }
  try {
    const savedRaw = await api<TaskPatchResponse>("PATCH", taskPath(targetId), patch);
    const { nextTask: rawNext, ...savedBase } = savedRaw;
    const saved = normalizeTask(savedBase);
    const nextTask = rawNext ? normalizeTask(rawNext) : undefined;
    set((s) => {
      const next = new Map(s.tasks);
      const cur = next.get(saved.id);
      // Not if the row is gone meanwhile (deleted here): the answer doesn't bring it back.
      if (cur && cur.updatedAt <= saved.updatedAt) next.set(saved.id, saved);
      if (nextTask) next.set(nextTask.id, nextTask);
      return { tasks: next };
    });
    return { result: { task: saved, ...(nextTask ? { nextTask } : {}) }, rejected: false };
  } catch (err) {
    if (isNetworkError(err)) {
      // The request may have gone through before the connection dropped, and a later edit of the
      // same fields may have too: send again only what nothing later has changed since.
      const retry = unsupersededPatch(write, targetId, patch);
      if (retry) await queueOfflineOp({ method: "PATCH", path: queuedTaskPath(targetId), body: retry }, newOpId(), true);
      return { result: { task: optimistic }, rejected: false };
    }
    restoreRow(id, prev);
    if (!prev.done) stopSettling(id);
    fail(err);
    return { result: null, rejected: true };
  }
}

// ---------- actions ----------

export const actions = {
  async boot(): Promise<void> {
    const [cached, queued] = await Promise.all([loadCachedSnapshot(), projectOutbox()]);
    for (const op of queued) rememberQueued(op);
    if (cached) {
      applySnapshot(cached, { syncUrl: false, fromCache: true });
      set({ pendingOps: queued.length, status: navigator.onLine ? "connecting" : "offline" });
    }
    if (!navigator.onLine) {
      if (!cached) signedOut();
      return;
    }
    try {
      await flushOutbox();
      await loadSnapshot();
      connect();
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        signedOut();
      } else if (cached) {
        set({ status: "offline" });
      } else {
        signedOut();
      }
    }
  },

  async signIn(mode: "login" | "signup", username: string, password: string): Promise<void> {
    await api("POST", mode === "login" ? "/api/login" : "/api/signup", { username, password });
    await loadSnapshot();
    connect();
    await finishPendingInvite();
  },

  /** One click: the server creates a guest_xxxxxxxx account and signs it in. */
  async signInAsGuest(): Promise<void> {
    const viaInvite = getPendingInvite() !== null;
    await api("POST", "/api/guest");
    await loadSnapshot();
    connect();
    await finishPendingInvite();
    // Skip the welcome page when the guest came from an invite link: they're mid-task already.
    if (!viaInvite) set({ onboardingOpen: true });
  },

  async signOut(): Promise<void> {
    await api("POST", "/api/logout").catch(() => {});
    signedOut();
  },

  selectProject(id: number): void {
    startViewPending = false;
    const kind = classifyNavTransition(state.view, state.currentProjectId, "project", id);
    runNavTransition(kind, () => {
      set((s) => {
        const selectedTask = s.selectedTaskId !== null ? s.tasks.get(s.selectedTaskId) : undefined;
        const keepSelected = selectedTask !== undefined && selectedTask.projectId === id;
        return {
          view: "project",
          currentProjectId: id,
          joinToken: null,
          ...(keepSelected ? {} : { selectedTaskId: null, detailFocus: null }),
        };
      });
    });
    syncRouteUrl({ kind: "project", projectId: id });
    void actions.markProjectSeen(id);
  },

  selectView(view: "projects" | "today" | "upcoming" | "all" | "assigned" | "search" | "notes" | "links" | "profile" | "admin"): void {
    startViewPending = false;
    const kind = classifyNavTransition(state.view, state.currentProjectId, view, state.currentProjectId);
    runNavTransition(kind, () => {
      set({ view, joinToken: null, selectedTaskId: null, detailFocus: null });
    });
    syncRouteUrl({ kind: view });
  },

  selectCustomView(id: number): void {
    startViewPending = false;
    const kind = classifyNavTransition(state.view, state.currentProjectId, "custom-view", state.currentProjectId);
    runNavTransition(kind, () => {
      set({ view: "custom-view", currentCustomViewId: id, joinToken: null, selectedTaskId: null, detailFocus: null });
    });
    syncRouteUrl({ kind: "custom-view", viewId: id });
  },

  /** Creates a view and opens it. Throws so the dialog can show why. */
  async createCustomView(input: { name: string; icon: string | null; projectIds: number[] }): Promise<CustomView> {
    const view = await api<CustomView>("POST", "/api/views", input);
    set((s) => ({ customViews: [...s.customViews.filter((v) => v.id !== view.id), view] }));
    actions.selectCustomView(view.id);
    return view;
  },

  async updateCustomView(id: number, patch: { name?: string; icon?: string | null; projectIds?: number[] }): Promise<void> {
    const view = await api<CustomView>("PATCH", `/api/views/${id}`, patch);
    set((s) => ({ customViews: s.customViews.map((v) => (v.id === id ? view : v)) }));
  },

  async deleteCustomView(id: number): Promise<void> {
    await api("DELETE", `/api/views/${id}`);
    set((s) => ({ customViews: s.customViews.filter((v) => v.id !== id) }));
    if (state.view === "custom-view" && state.currentCustomViewId === id) {
      if (typeof matchMedia === "function" && matchMedia("(max-width: 767px)").matches) actions.selectView("projects");
      else if (state.currentProjectId !== null && state.projects.has(state.currentProjectId)) actions.selectProject(state.currentProjectId);
      else actions.selectView("today");
    }
  },

  invalidateLinks(): void {
    set((s) => ({ linkRevision: s.linkRevision + 1 }));
  },

  openLinkComposer(projectId: number | null = null): void {
    if (projectId !== null && !state.projects.has(projectId)) return;
    if (projectId === null && state.view !== "links") actions.selectView("links");
    set({ linkComposer: { projectId } });
  },

  closeLinkComposer(): void {
    set({ linkComposer: null });
  },

  selectTask(id: number | null, opts?: { focus?: "title" | "subtasks" }): void {
    if (id !== null && !state.tasks.has(id)) return;
    set((s) => ({
      selectedTaskId: id,
      detailFocus: id !== null && opts?.focus ? { taskId: id, field: opts.focus, seq: (s.detailFocus?.seq ?? 0) + 1 } : null,
    }));
  },

  clearDetailFocus(): void {
    if (state.detailFocus !== null) set({ detailFocus: null });
  },

  setCommandOpen(commandOpen: boolean): void {
    set({ commandOpen });
  },

  setShortcutsOpen(shortcutsOpen: boolean): void {
    set({ shortcutsOpen });
  },

  setOnboardingOpen(onboardingOpen: boolean): void {
    set({ onboardingOpen });
  },

  setCaptureOpen(captureOpen: boolean, dueDate: string | null = null): void {
    set({ captureOpen, captureDueDate: captureOpen ? dueDate : null });
  },

  /** Opens Settings, scrolled to `section` if given. */
  openSettings(section: SettingsSection | null = null): void {
    startViewPending = false;
    const kind = classifyNavTransition(state.view, state.currentProjectId, "settings", state.currentProjectId);
    runNavTransition(kind, () => {
      set({ view: "settings", settingsSection: section, joinToken: null, commandOpen: false });
    });
    syncRouteUrl({ kind: "settings", section });
  },

  /** Leaves Settings for Profile on phones (where Settings lives), or the active project on desktop. */
  closeSettings(): void {
    if (typeof matchMedia === "function" && matchMedia("(max-width: 767px)").matches) {
      actions.selectView("profile");
      return;
    }
    const id = state.currentProjectId;
    if (id !== null && state.projects.has(id)) actions.selectProject(id);
    else actions.selectView("today");
  },

  // ---------- account (see the "Account endpoints" contract in shared/types.ts) ----------

  async updateMe(patch: MeUpdate): Promise<Me> {
    const me = await api<Me>("PATCH", "/api/me", patch);
    applyMe(me);
    return me;
  },

  /** Sets the user's global default completed-tasks mode across projects (optimistic, synced to all devices). */
  async setDefaultCompleted(defaultCompleted: CompletedMode): Promise<void> {
    const prev = state.user;
    if (!prev || prev.defaultCompleted === defaultCompleted) return;
    const optimistic: Me = { ...prev, defaultCompleted };
    set({ user: optimistic });
    try {
      const saved = await api<Me>("PATCH", "/api/me", { defaultCompleted });
      if (state.user === optimistic) applyMe(saved);
    } catch {
      if (state.user === optimistic) set({ user: prev });
      toast.error(t("project.prefsError"));
    }
  },

  /** What opens when the app starts at "/" (optimistic, synced to all devices). */
  async setStartView(startView: StartView): Promise<void> {
    const prev = state.user;
    if (!prev || prev.startView === startView) return;
    const optimistic: Me = { ...prev, startView };
    set({ user: optimistic });
    try {
      const saved = await api<Me>("PATCH", "/api/me", { startView });
      if (state.user === optimistic) applyMe(saved);
    } catch {
      if (state.user === optimistic) set({ user: prev });
      toast.error(t("project.prefsError"));
    }
  },

  /** `image` is already cropped and resized (see AVATAR_SIZE); its type must be one of AVATAR_TYPES. */
  async uploadAvatar(image: Blob): Promise<Me> {
    const me = await api<Me>("PUT", "/api/me/avatar", { raw: image, contentType: image.type });
    applyMe(me);
    return me;
  },

  async removeAvatar(): Promise<Me> {
    const me = await api<Me>("DELETE", "/api/me/avatar");
    applyMe(me);
    return me;
  },

  async changePassword(change: PasswordChange): Promise<number> {
    const { revokedSessions } = await api<{ ok: true; revokedSessions: number }>("POST", "/api/me/password", change);
    return revokedSessions;
  },

  /** Turns this guest into a full account on the same user row: projects, tasks and shares stay. */
  async upgradeGuest(upgrade: GuestUpgrade): Promise<Me> {
    const me = await api<Me>("POST", "/api/me/upgrade", upgrade);
    applyMe(me);
    return me;
  },

  /** What DELETE /api/me would do, for the confirmation. */
  async previewDeletion(): Promise<DeletionPreview> {
    return api<DeletionPreview>("GET", "/api/me/deletion-preview");
  },

  /**
   * Deletes the account (guests send no password). A wrong password is a 403 (ApiRequestError), so it
   * never signs anyone out. On success the server has already cleared the cookie: sign out locally,
   * which also wipes this device's offline snapshot and outbox.
   */
  /** `planToken` from the preview: the server refuses (409) if the projects changed since it was shown. */
  async deleteAccount(password: string | undefined, planToken: string | undefined): Promise<void> {
    await api("DELETE", "/api/me", { ...(password === undefined ? {} : { password }), ...(planToken ? { planToken } : {}) });
    signedOut();
  },

  async listSessions(): Promise<SessionInfo[]> {
    const { sessions } = await api<{ sessions: SessionInfo[] }>("GET", "/api/me/sessions");
    return sessions;
  },

  async revokeSession(id: number): Promise<void> {
    await api("DELETE", `/api/me/sessions/${id}`);
  },

  async revokeOtherSessions(): Promise<number> {
    const { revokedSessions } = await api<{ ok: true; revokedSessions: number }>("DELETE", "/api/me/sessions");
    return revokedSessions;
  },

  async listApiTokens(): Promise<ApiToken[]> {
    const { tokens } = await api<{ tokens: ApiToken[] }>("GET", "/api/tokens");
    return tokens;
  },

  async createApiToken(
    name: string,
    opts?: Omit<CreateApiTokenRequest, "name">,
  ): Promise<{ token: ApiToken; secret: string }> {
    const payload: CreateApiTokenRequest = { name, ...opts };
    return api<{ token: ApiToken; secret: string }>("POST", "/api/tokens", payload);
  },

  async revokeApiToken(id: number): Promise<void> {
    await api("DELETE", `/api/tokens/${id}`);
  },

  async previewOAuthAuthorize(search: string): Promise<OAuthAuthorizePreview> {
    const qStr = search.startsWith("?") ? search : search ? `?${search}` : "";
    return api<OAuthAuthorizePreview>("GET", `/api/oauth/authorize/preview${qStr}`);
  },

  async approveOAuthAuthorize(payload: OAuthApproveRequest): Promise<{ redirectTo: string }> {
    return api<{ redirectTo: string }>("POST", "/api/oauth/authorize", payload);
  },

  async listOAuthApps(): Promise<OAuthAppGrant[]> {
    const { apps } = await api<{ apps: OAuthAppGrant[] }>("GET", "/api/oauth/apps");
    return apps;
  },

  async revokeOAuthApp(familyId: string): Promise<void> {
    await api("DELETE", `/api/oauth/apps/${encodeURIComponent(familyId)}`);
  },

  async toggleProjectPush(projectId: number): Promise<void> {
    const enabled = Boolean(prefsOf(projectId).push);
    if (enabled) {
      await actions.setProjectPrefs(projectId, { push: false });
      toast.info("Push notifications disabled for this project");
      return;
    }
    const result = await ensurePushSubscription();
    if (result === "unsupported") {
      toast.error("Notifications are not supported in this browser");
      return;
    }
    if (result === "denied") {
      toast.error("Notification permission was blocked in your browser settings");
      return;
    }
    await actions.setProjectPrefs(projectId, { push: true });
    toast.success("Push notifications enabled for this project");
  },

  jumpToTask(taskId: number): void {
    const task = state.tasks.get(taskId);
    if (!task) return;
    actions.selectProject(task.projectId);
    if (typeof matchMedia === "function" && !matchMedia("(max-width: 767px)").matches) {
      actions.selectTask(taskId);
    }
    flash(taskId);
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`li[data-task-id="${taskId}"]`);
      row?.scrollIntoView({ block: "center", behavior: prefersReducedMotion() ? "auto" : "smooth" });
      row?.focus();
    });
  },

  async markProjectSeen(projectId: number): Promise<void> {
    if (!state.projects.has(projectId)) return;
    const now = Date.now();
    const prev = state.lastSeen.get(projectId) ?? 0;
    if (now - prev < 1500) return; // debounce rapid calls
    set((s) => ({ lastSeen: withEntry(s.lastSeen, projectId, now) }));
    if (!navigator.onLine) return;
    await api("POST", `/api/projects/${projectId}/seen`).catch(() => {});
  },

  openDialog(kind: ProjectDialog["kind"], projectId: number): void {
    set({ dialog: { kind, projectId } });
  },

  closeDialog(): void {
    set({ dialog: null });
  },

  /** Optimistic insert; queues to offline outbox on network failure, rolls back on 4xx. */
  async addTask(
    projectId: number,
    title: string,
    opts: {
      dueDate?: string | null;
      dueTime?: string | null;
      dueTz?: string | null;
      priority?: TaskPriority;
      recurrence?: RecurrenceRule | null;
      subtasks?: string[];
      reminders?: ReminderInput[];
      assignedTo?: number | null;
      tags?: string[];
    } = {},
  ): Promise<boolean> {
    const tempId = tempIds.next();
    const opId = newOpId();
    const now = Date.now();
    const position = nextLocalTaskPosition(projectId);
    const dueDate = opts.dueDate ?? null;
    const dueTime = dueDate ? (opts.dueTime ?? null) : null;
    const dueTz = dueTime ? (opts.dueTz ?? localTimezone()) : (opts.dueTz ?? null);
    const priority: TaskPriority = opts.priority ?? 0;
    const recurrence = opts.recurrence ?? null;
    const assignedTo = opts.assignedTo ?? null;
    const optimisticSubtasks: Subtask[] = (opts.subtasks ?? []).map((st, i) => ({
      id: tempIds.next(),
      taskId: tempId,
      title: st,
      done: false,
      position: (i + 1) * 1024,
    }));
    const optimistic: Task = {
      id: tempId,
      projectId,
      title,
      done: false,
      position,
      dueDate,
      dueTime,
      dueTz,
      priority,
      recurrence,
      subtasks: optimisticSubtasks,
      ...(opts.tags?.length ? { tags: opts.tags } : {}),
      reminders: [],
      assignedTo,
      noteId: null,
      createdBy: state.user?.id ?? null,
      completedBy: null,
      createdVia: null,
      createdAt: now,
      updatedAt: now,
    };
    releaseCreated(optimistic, "track");
    creating.set(tempId, { projectId, title: title.trim(), subtasks: optimisticSubtasks.length });
    set((s) => ({ tasks: withEntry(s.tasks, tempId, optimistic) }));
    const body = {
      title,
      ...(dueDate ? { dueDate } : {}),
      ...(dueTime ? { dueTime } : {}),
      ...(dueTz ? { dueTz } : {}),
      ...(priority ? { priority } : {}),
      ...(recurrence ? { recurrence } : {}),
      ...(opts.subtasks && opts.subtasks.length > 0 ? { subtasks: opts.subtasks } : {}),
      ...(opts.reminders && opts.reminders.length > 0 ? { reminders: opts.reminders } : {}),
      ...(opts.tags?.length ? { tags: opts.tags } : {}),
      ...(assignedTo !== null ? { assignedTo } : {}),
      clientOpId: opId,
    };
    if (behindOutbox()) {
      await queueOfflineOp({ method: "POST", path: `/api/projects/${projectId}/tasks`, body, tempTaskId: tempId }, opId);
      releaseCreated(optimistic, "queued");
      return true;
    }
    try {
      const answer = normalizeTask(await api<Task>("POST", `/api/projects/${projectId}/tasks`, body));
      settleCreated(tempId, answer);
      const here = state.tasks.get(tempId);
      const made = keepLocalEdits(latestOf(answer), here, editsUnderway(tempId, []), optimisticSubtasks.length);
      const task = keepPendingRows(made, here, tempIds.unsynced());
      // Deleted here while it was being created: the deletion waited for this answer and is on its way.
      const deletedHere = !state.tasks.has(tempId);
      if (deletedHere) deleting.add(task.id);
      set((s) => {
        const next = without(s.tasks, tempId);
        const cur = next.get(task.id);
        if (!deletedHere && (!cur || cur.updatedAt <= task.updatedAt)) next.set(task.id, task);
        return {
          tasks: next,
          ...(s.selectedTaskId === tempId ? { selectedTaskId: task.id } : {}),
        };
      });
      stopCreating(tempId);
      return true;
    } catch (err) {
      if (isNetworkError(err)) {
        await queueOfflineOp({ method: "POST", path: `/api/projects/${projectId}/tasks`, body, tempTaskId: tempId }, opId, true);
        releaseCreated(optimistic, "queued");
        return true;
      }
      releaseCreated(optimistic, "rejected");
      set((s) => ({ tasks: without(s.tasks, tempId) }));
      stopCreating(tempId);
      fail(err);
      return false;
    }
  },

  async addTasksBulk(projectId: number, titles: string[]): Promise<number> {
    const { tasks } = await api<{ tasks: Task[] }>("POST", `/api/projects/${projectId}/tasks/bulk`, { titles });
    set((s) => {
      const next = new Map(s.tasks);
      for (const task of tasks) next.set(task.id, normalizeTask(task));
      return { tasks: next };
    });
    return tasks.length;
  },

  /**
   * The local user checks or unchecks a task. Where completed tasks move away (section, hide),
   * the row first stays in place for a moment; unchecking during that moment cancels the move.
   */
  checkTask(id: number, done: boolean): void {
    const task = state.tasks.get(id);
    if (!task) return;
    const mode = completedModeOf(task.projectId);
    const originalRecurrence = task.recurrence;
    stopSettling(id);
    if (done && mode !== "inline" && !prefersReducedMotion()) startSettling(id);
    void actions.updateTaskWithResult(id, { done }).then((result) => {
      if (!result || !done) return;
      if (originalRecurrence && result.nextTask) {
        const nextDueLabel = result.nextTask.dueDate ? formatDueDate(result.nextTask.dueDate).label : "";
        // The server's ids (the row may have been created on this device a moment ago).
        const taskId = toServerId(result.task.id);
        const nextId = toServerId(result.nextTask.id);
        toast.success(tf("repeat.nextToast", { date: nextDueLabel }), {
          description: task.title,
          action: {
            label: t("task.restore"),
            onAction: () => void actions.undoRecurrence(taskId, nextId, originalRecurrence),
          },
        });
        return;
      }
      if (mode !== "hide") return;
      toast("Task completed", {
        description: task.title,
        action: {
          label: "Undo",
          onAction: () => (state.tasks.has(id) ? actions.checkTask(id, false) : toast.info("That task was deleted")),
        },
      });
    });
  },

  async undoRecurrence(taskId: ServerId, nextTaskId: ServerId | null, recurrence: RecurrenceRule): Promise<void> {
    try {
      const res = await api<{ task: Task; removedTaskId: number | null }>("POST", taskPath(taskId, "undo-recurrence"), {
        nextTaskId,
        recurrence,
      });
      const restored = normalizeTask(res.task);
      set((s) => {
        const next = new Map(s.tasks);
        if (res.removedTaskId !== null) next.delete(res.removedTaskId);
        next.set(restored.id, restored);
        return { tasks: next };
      });
      toast.info(t("repeat.undone"));
    } catch (err) {
      fail(err);
    }
  },

  /** Optimistic; queues offline on network error, rolls back on server 4xx. */
  async updateTask(
    id: number,
    patch: {
      done?: boolean;
      title?: string;
      projectId?: number;
      position?: number;
      dueDate?: string | null;
      dueTime?: string | null;
      dueTz?: string | null;
      priority?: TaskPriority;
      recurrence?: RecurrenceRule | null;
      reminders?: ReminderInput[];
      assignedTo?: number | null;
    },
  ): Promise<boolean> {
    const res = await actions.updateTaskWithResult(id, patch);
    return res !== null;
  },

  async updateTaskWithResult(
    id: number,
    patch: TaskPatch,
  ): Promise<{ task: Task; nextTask?: Task } | null> {
    const prev = state.tasks.get(id);
    if (!prev || !state.user) return null;
    const completedBy = patch.done === undefined ? prev.completedBy : patch.done ? state.user.id : null;
    const nextDueDate = patch.dueDate === undefined ? prev.dueDate : patch.dueDate;
    const nextDueTime = nextDueDate === null ? null : patch.dueTime === undefined ? prev.dueTime : patch.dueTime;
    const { reminders: _ignoredReminders, ...taskPatch } = patch;
    const optimistic: Task = {
      ...prev,
      ...taskPatch,
      dueDate: nextDueDate,
      dueTime: nextDueTime,
      completedBy,
      updatedAt: Date.now(),
    };
    set((s) => ({ tasks: withEntry(s.tasks, id, optimistic) }));
    const write = startTaskWrite(id, Object.keys(patch));
    const { result, rejected } = await sendTaskEdit({ id, prev, optimistic, patch, write });
    endTaskWrite(write, rejected);
    return result;
  },

  // ---------- subtasks ----------

  async addSubtask(taskId: number, title: string): Promise<boolean> {
    const clean = title.trim();
    return clean ? (await addSubtasksTo(taskId, [clean], true)) > 0 : false;
  },

  async addSubtasksBulk(taskId: number, titles: string[]): Promise<number> {
    const clean = titles.map((x) => x.trim()).filter(Boolean);
    return clean.length === 0 ? 0 : addSubtasksTo(taskId, clean, false);
  },

  async updateSubtask(taskId: number, subtaskId: number, patch: { title?: string; done?: boolean; position?: number }): Promise<boolean> {
    const prev = state.tasks.get(taskId);
    if (!prev) return false;
    const write = ++subtaskWriteCount;
    const updatedSubs = prev.subtasks.map((st) => (st.id === subtaskId ? { ...st, ...patch } : st));
    const bumped = Date.now();
    set((s) => ({ tasks: withEntry(s.tasks, taskId, { ...prev, subtasks: updatedSubs, updatedAt: bumped }) }));
    const targetId = await tempIds.whenConfirmed(subtaskId);
    if (targetId === null) return false;
    const sending = claimSubtaskFields(write, targetId, patch);
    if (!sending) return true; // a later edit of the same fields is on its way
    if (holdForRestore(tempIds.resolve(taskId), targetId, sending)) return true; // its task was deleted here meanwhile
    // Offline, behind queued ops, or its task's creation is queued: this is queued too (behind the creation, sent with the real id).
    if (behindOutbox() || isTempId(targetId)) {
      await queueOfflineOp({ method: "PATCH", path: queuedSubtaskPath(targetId), body: sending });
      completeQueuedSubtask(taskId, patch);
      return true;
    }
    try {
      const res = await api<{ task: Task }>("PATCH", subtaskPath(sendable(targetId)), sending);
      const saved = normalizeTask(res.task);
      applySavedTask(saved);
      completeWithSubtasks(saved, patch);
      return true;
    } catch (err) {
      if (isNetworkError(err)) {
        // The request may have gone through before the connection dropped, and a later edit of the same
        // fields may have too: send again only what nothing later has changed since.
        const retry = unsupersededSubtaskPatch(write, targetId, sending);
        if (retry) await queueOfflineOp({ method: "PATCH", path: queuedSubtaskPath(targetId), body: retry }, newOpId(), true);
        completeQueuedSubtask(taskId, patch);
        return true;
      }
      undoSubtaskPatch({ taskId, prev, bumped, ids: [subtaskId, targetId], patch });
      fail(err);
      return false;
    }
  },

  async deleteSubtask(taskId: number, subtaskId: number): Promise<void> {
    const prev = state.tasks.get(taskId);
    if (!prev) return;
    const bumped = Date.now();
    set((s) => ({
      tasks: withEntry(s.tasks, taskId, { ...prev, subtasks: prev.subtasks.filter((st) => st.id !== subtaskId), updatedAt: bumped }),
    }));
    const targetId = await tempIds.whenConfirmed(subtaskId);
    if (targetId === null) return;
    if (behindOutbox() || isTempId(targetId)) {
      await queueOfflineOp({ method: "DELETE", path: queuedSubtaskPath(targetId) });
      return;
    }
    try {
      const res = await api<{ task: Task }>("DELETE", subtaskPath(sendable(targetId)));
      const saved = normalizeTask(res.task);
      applySavedTask(saved);
    } catch (err) {
      if (isNetworkError(err)) {
        // Sent again when the connection is back (if it had gone through, the server says "not found" and the op is dropped).
        await queueOfflineOp({ method: "DELETE", path: queuedSubtaskPath(targetId) }, newOpId(), true);
        return;
      }
      const index = prev.subtasks.findIndex((st) => st.id === subtaskId);
      const before = prev.subtasks[index];
      if (before) {
        const back = { ...before, id: targetId };
        undoSubtaskWrite(taskId, prev, bumped, (subtasks) =>
          subtasks.some((st) => st.id === back.id) ? subtasks : [...subtasks.slice(0, index), back, ...subtasks.slice(index)],
        );
      }
      fail(err);
    }
  },

  async promoteSubtask(_taskId: number, subtaskId: number): Promise<void> {
    const targetId = await tempIds.whenConfirmed(subtaskId);
    if (targetId === null) return;
    // Offline, behind queued ops, or its subtask's creation is queued: so is this (behind the creation, sent with the real id); the task appears when the server answers.
    if (behindOutbox() || isTempId(targetId)) {
      await queueOfflineOp({ method: "POST", path: queuedSubtaskPath(targetId, "promote") });
      return;
    }
    try {
      showPromotion(await api<PromotionAnswer>("POST", subtaskPath(sendable(targetId), "promote")));
    } catch (err) {
      fail(err);
    }
  },

  // ---------- personal reminders ----------

  async addReminder(taskId: number, input: ReminderInput): Promise<TaskReminder | null> {
    const targetId = await tempIds.whenConfirmed(taskId);
    if (targetId === null) return null;
    // Offline, behind queued ops, or its task's creation is queued: so is this (behind the creation, sent with the real id); it shows at once.
    if (behindOutbox() || isTempId(targetId)) {
      await queueReminder(taskId, targetId, input);
      return null;
    }
    try {
      const res = await api<ReminderAnswer>("POST", taskPath(sendable(targetId), "reminders"), input);
      const saved = normalizeTask(res.task);
      applySavedTask(saved);
      return res.reminder;
    } catch (err) {
      fail(err);
      return null;
    }
  },

  async deleteReminder(reminderId: number): Promise<void> {
    const found = reminderOf(reminderId);
    if (found) showReminders(found.task.id, (rs) => rs.filter((r) => r.id !== reminderId));
    const targetId = await tempIds.whenConfirmed(reminderId);
    if (targetId === null) return;
    if (behindOutbox() || isTempId(targetId)) {
      await queueOfflineOp({ method: "DELETE", path: queuedReminderPath(targetId) });
      return;
    }
    try {
      const res = await api<{ task: Task }>("DELETE", reminderPath(sendable(targetId)));
      applySavedTask(normalizeTask(res.task));
    } catch (err) {
      // Sent again when the connection is back (if it had gone through, the server says "not found" and that is quiet).
      if (isNetworkError(err)) return queueOfflineOp({ method: "DELETE", path: queuedReminderPath(targetId) }, newOpId(), true);
      if (found && !(err instanceof ApiRequestError && err.status === 404)) putBackReminder(found.task.id, found.reminder);
      fail(err);
    }
  },

  async snoozeReminder(reminderId: number, minutes = 15): Promise<void> {
    const found = reminderOf(reminderId);
    if (found) showReminders(found.task.id, (rs) => rs.map((r) => (r.id === reminderId ? { ...r, remindAt: Date.now() + minutes * 60_000, sentAt: null, offsetMinutes: null } : r)));
    const targetId = await tempIds.whenConfirmed(reminderId);
    if (targetId === null) return;
    // The key lets the server tell a request sent again (its answer lost with the connection) from a new snooze.
    const opId = newOpId();
    const body = { minutes, clientOpId: opId };
    const queue = async (offline?: boolean) => {
      await queueOfflineOp({ method: "POST", path: queuedReminderPath(targetId, "snooze"), body }, opId, offline);
      toast.success(t("reminder.snoozed"));
    };
    if (behindOutbox() || isTempId(targetId)) return queue();
    try {
      const res = await api<{ task: Task }>("POST", reminderPath(sendable(targetId), "snooze"), body);
      applySavedTask(normalizeTask(res.task));
      toast.success(t("reminder.snoozed"));
    } catch (err) {
      if (isNetworkError(err)) return queue(true);
      if (found) putBackReminder(found.task.id, found.reminder);
      fail(err);
    }
  },

  reorderTask(id: number, position: number): void {
    void actions.updateTask(id, { position });
  },

  // ---------- notes ----------

  openNote(id: number): void {
    startViewPending = false;
    const kind = classifyNavTransition(state.view, state.currentProjectId, "note", state.currentProjectId);
    runNavTransition(kind, () => {
      set({ view: "note", currentNoteId: id, joinToken: null, selectedTaskId: null, detailFocus: null, commandOpen: false });
    });
    syncRouteUrl({ kind: "note", noteId: id });
  },

  /** Creates a note (private when `projectId` is null). Full editors open by default; quick capture can stay put. */
  async createNote(projectId: number | null, title = t("notes.untitled"), { body, tags, open = true }: {
    body?: string;
    tags?: string[];
    open?: boolean;
  } = {}): Promise<Note | null> {
    try {
      const note = await api<Note>("POST", "/api/notes", { projectId, title, body, tags });
      set((s) => ({ notes: withEntry(s.notes, note.id, note) }));
      if (open) actions.openNote(note.id);
      return note;
    } catch (err) {
      fail(err);
      return null;
    }
  },

  /**
   * A task's context: opens the note it's a checkbox line of, or makes one for it in the task's
   * project (titled like the task, with the task as its first line) and opens that.
   */
  async openTaskNote(taskId: number): Promise<void> {
    const task = state.tasks.get(taskId);
    if (!task || task.id < 0) return;
    if (task.noteId !== null && state.notes.has(task.noteId)) return actions.openNote(task.noteId);
    try {
      const line = `- [${task.done ? "x" : " "}] ${task.title}${task.dueDate ? ` 📅 ${task.dueDate}` : ""} ^t${task.id}`;
      const note = await api<Note>("POST", "/api/notes", { projectId: task.projectId, title: task.title.slice(0, 200), body: `${line}\n` });
      set((s) => ({
        notes: withEntry(s.notes, note.id, note),
        tasks: s.tasks.has(task.id) ? withEntry(s.tasks, task.id, { ...s.tasks.get(task.id)!, noteId: note.id }) : s.tasks,
      }));
      actions.openNote(note.id);
    } catch (err) {
      fail(err);
    }
  },

  /** Title, icon or place of a note. Returns the saved note (the open editor adopts its revision). */
  async updateNoteMeta(id: number, patch: { title?: string; icon?: string | null; projectId?: number | null }): Promise<Note | null> {
    const prev = state.notes.get(id);
    if (prev) set((s) => ({ notes: withEntry(s.notes, id, { ...prev, ...patch, ...(patch.projectId === null ? { ownerId: state.user?.id ?? null } : {}) }) }));
    try {
      const note = await api<Note>("PATCH", `/api/notes/${id}`, patch);
      set((s) => ({ notes: withEntry(s.notes, id, note) }));
      return note;
    } catch (err) {
      if (prev) set((s) => ({ notes: withEntry(s.notes, id, prev) }));
      fail(err);
      return null;
    }
  },

  async deleteNote(id: number): Promise<void> {
    const prev = state.notes.get(id);
    if (!prev) return;
    set((s) => ({ notes: without(s.notes, id) }));
    if (state.view === "note" && state.currentNoteId === id) actions.selectView("notes");
    try {
      await api("DELETE", `/api/notes/${id}`);
      toast(t("notes.deleted"), {
        description: prev.title,
        action: { label: t("common.undo"), onAction: () => void actions.restoreNote(id) },
      });
    } catch (err) {
      set((s) => ({ notes: withEntry(s.notes, id, prev) }));
      fail(err);
    }
  },

  async restoreNote(id: number): Promise<void> {
    try {
      const note = await api<Note>("POST", `/api/notes/${id}/restore`);
      set((s) => ({ notes: withEntry(s.notes, id, note) }));
    } catch (err) {
      fail(err);
    }
  },

  async deleteTask(id: number): Promise<void> {
    const prev = state.tasks.get(id);
    if (!prev) return;
    stopSettling(id);
    set((s) => ({ tasks: without(s.tasks, id) }));
    const targetId = await tempIds.whenConfirmed(id);
    if (targetId === null) return;
    if (!isTempId(targetId)) heldForRestore.set(targetId, []);
    if (behindOutbox() || isTempId(targetId)) {
      if (!isTempId(targetId)) deleting.add(targetId);
      await queueOfflineOp({ method: "DELETE", path: queuedTaskPath(targetId) });
      toast("Task deleted", {
        description: prev.title,
        action: { label: "Undo", onAction: () => void actions.restoreTask(id) },
        onDismiss: ({ reason }) => {
          if (!isTempId(targetId)) undoWindowClosed(targetId, reason);
        },
      });
      return;
    }
    deleting.add(targetId);
    try {
      await api("DELETE", taskPath(targetId));
      deleting.delete(targetId);
      toast("Task deleted", {
        description: prev.title,
        action: {
          label: "Undo",
          onAction: () => void actions.restoreTask(targetId),
        },
        onDismiss: ({ reason }) => undoWindowClosed(targetId, reason),
      });
    } catch (err) {
      if (isNetworkError(err)) {
        await queueOfflineOp({ method: "DELETE", path: queuedTaskPath(targetId) }, newOpId(), true);
        return;
      }
      deleting.delete(targetId);
      restoreRow(id, prev, true);
      fail(err);
    }
  },

  async restoreTask(id: number): Promise<void> {
    const targetId = await tempIds.whenConfirmed(id);
    if (targetId === null) return;
    deleting.delete(targetId);
    if (behindOutbox() || isTempId(targetId)) {
      await queueOfflineOp({ method: "POST", path: queuedTaskPath(targetId, "restore") });
      if (!isTempId(targetId)) await sendHeldEdits(targetId, true);
      return;
    }
    try {
      const task = await api<Task>("POST", taskPath(targetId, "restore"));
      set((s) => ({ tasks: withEntry(s.tasks, task.id, task) }));
      await sendHeldEdits(targetId, false);
    } catch (err) {
      if (isNetworkError(err)) {
        await queueOfflineOp({ method: "POST", path: queuedTaskPath(targetId, "restore") }, newOpId(), true);
        await sendHeldEdits(targetId, true);
        return;
      }
      heldForRestore.delete(targetId);
      fail(err);
    }
  },

  async clearCompleted(projectId: number): Promise<void> {
    const removed = [...state.tasks.values()].filter((t) => t.projectId === projectId && t.done && t.id > 0);
    if (removed.length === 0) return;
    set((s) => {
      const next = new Map(s.tasks);
      for (const t of removed) next.delete(t.id);
      return { tasks: next };
    });
    try {
      await api<{ taskIds: number[] }>("DELETE", `/api/projects/${projectId}/tasks?done=1`);
    } catch (err) {
      set((s) => {
        const next = new Map(s.tasks);
        for (const t of removed) next.set(t.id, t);
        return { tasks: next };
      });
      fail(err);
    }
  },

  async uncheckAll(projectId: number): Promise<void> {
    const affected = [...state.tasks.values()].filter((t) => t.projectId === projectId && t.done && t.id > 0);
    if (affected.length === 0) return;
    set((s) => {
      const next = new Map(s.tasks);
      for (const t of affected) next.set(t.id, { ...t, done: false, completedBy: null });
      return { tasks: next };
    });
    try {
      const { tasks } = await api<{ tasks: Task[] }>("POST", `/api/projects/${projectId}/uncheck-all`);
      set((s) => {
        const next = new Map(s.tasks);
        for (const t of tasks) next.set(t.id, t);
        return { tasks: next };
      });
    } catch (err) {
      set((s) => {
        const next = new Map(s.tasks);
        for (const t of affected) next.set(t.id, t);
        return { tasks: next };
      });
      fail(err);
    }
  },

  async createProject(name: string, opts?: { icon?: string | null; color?: Project["color"] }): Promise<void> {
    let project = normalizeProject(await api<Project>("POST", "/api/projects", { name }));
    const patch: ProjectUpdate = {};
    if (opts?.icon) patch.icon = opts.icon;
    if (opts?.color) patch.color = opts.color;
    if (patch.icon !== undefined || patch.color !== undefined) {
      try {
        project = normalizeProject(await api<Project>("PATCH", `/api/projects/${project.id}`, patch));
      } catch {
        // Keep the created project even if styling failed.
      }
    }
    set((s) => ({
      projects: withEntry(s.projects, project.id, project),
      view: "project",
      currentProjectId: project.id,
      joinToken: null,
      selectedTaskId: null,
      detailFocus: null,
    }));
    syncRouteUrl({ kind: "project", projectId: project.id });
  },

  async renameProject(id: number, name: string): Promise<void> {
    await actions.updateProject(id, { name }, { toast: false });
  },

  /**
   * Shared project settings (name, icon, color, who can invite), optimistic for everyone's view.
   * A network failure queues it for later; a rejection (400/403) rolls back, toasts unless
   * `toast: false`, and rethrows so a form can show it inline.
   */
  async updateProject(projectId: number, patch: ProjectUpdate, { toast: notify = true }: { toast?: boolean } = {}): Promise<void> {
    const prev = state.projects.get(projectId);
    if (!prev) return;
    const optimistic: Project = { ...prev, ...patch };
    set((s) => ({ projects: withEntry(s.projects, projectId, optimistic) }));
    const path = `/api/projects/${projectId}`;
    if (behindOutbox()) {
      await queueOfflineOp({ method: "PATCH", path, body: patch });
      return;
    }
    try {
      const saved = await api<Project>("PATCH", path, patch);
      // A live event or a newer edit may already be here; only replace our own optimistic copy.
      if (state.projects.get(projectId) === optimistic) set((s) => ({ projects: withProject(s.projects, saved) }));
    } catch (err) {
      if (isNetworkError(err)) {
        await queueOfflineOp({ method: "PATCH", path, body: patch }, newOpId(), true);
        return;
      }
      if (state.projects.get(projectId) === optimistic) set((s) => ({ projects: withEntry(s.projects, projectId, prev) }));
      if (notify) toast.error(projectUpdateError(err, patch));
      throw err;
    }
  },

  async reorderProjects(projectIds: number[]): Promise<void> {
    const prev = state.projects;
    set((s) => ({ projects: reorderProjectMap(s.projects, projectIds) }));
    if (behindOutbox()) {
      await queueOfflineOp({ method: "PATCH", path: "/api/projects/order", body: { projectIds } });
      return;
    }
    try {
      await api("PATCH", "/api/projects/order", { projectIds });
    } catch (err) {
      if (isNetworkError(err)) {
        await queueOfflineOp({ method: "PATCH", path: "/api/projects/order", body: { projectIds } }, newOpId(), true);
        return;
      }
      set({ projects: prev });
      fail(err);
    }
  },

  async deleteProject(id: number): Promise<void> {
    await api("DELETE", `/api/projects/${id}`);
    removeProject(id); // don't wait for the live event, so the caller can move focus
  },

  async transferOwnership(projectId: number, userId: number): Promise<void> {
    const project = await api<Project>("PATCH", `/api/projects/${projectId}/owner`, { userId });
    set((s) => ({ projects: withProject(s.projects, project) }));
  },

  async leaveProjectAsOwner(projectId: number, transferToUserId: number): Promise<void> {
    if (!state.user) return;
    await api("DELETE", `/api/projects/${projectId}/members/${state.user.id}?transferTo=${transferToUserId}`);
    removeProject(projectId);
  },

  async setProjectPrefs(projectId: number, patch: Partial<ProjectPrefs>): Promise<void> {
    const prev = state.prefs.get(projectId);
    const merged: ProjectPrefs = { ...prefsOf(projectId), ...patch };
    const optimistic: ProjectPrefs = {
      ...(merged.completed ? { completed: merged.completed } : {}),
      ...(merged.muted ? { muted: true } : {}),
      ...(merged.archived ? { archived: true } : {}),
      ...(merged.push ? { push: true } : {}),
    };
    set((s) => ({ prefs: withEntry(s.prefs, projectId, optimistic) }));
    if (behindOutbox()) {
      await queueOfflineOp({ method: "PATCH", path: `/api/projects/${projectId}/prefs`, body: patch });
      return;
    }
    try {
      const saved = await api<ProjectPrefs>("PATCH", `/api/projects/${projectId}/prefs`, patch);
      if (state.prefs.get(projectId) === optimistic) set((s) => ({ prefs: withEntry(s.prefs, projectId, saved) }));
    } catch (err) {
      if (isNetworkError(err)) {
        await queueOfflineOp({ method: "PATCH", path: `/api/projects/${projectId}/prefs`, body: patch }, newOpId(), true);
        return;
      }
      // A newer choice may have been made (and saved) meanwhile; don't clobber it.
      if (state.prefs.get(projectId) === optimistic) {
        set((s) => ({ prefs: prev ? withEntry(s.prefs, projectId, prev) : without(s.prefs, projectId) }));
      }
      toast.error(t("project.prefsError"));
    }
  },

  /** `projectId` is the project being shared: its members are left out of "your people". */
  async searchUsers(projectId: number, query: string, { signal }: { signal: AbortSignal }): Promise<UserSearchResult[]> {
    const params = new URLSearchParams({ q: query, excludeProject: String(projectId) });
    const { users } = await api<UserSearchResponse>("GET", `/api/users?${params}`, undefined, { signal });
    return users;
  },

  /** By user id: usernames can change, so a name picked a moment ago might belong to someone else now. */
  async addMember(projectId: number, userId: number): Promise<void> {
    const project = await api<Project>("POST", `/api/projects/${projectId}/members`, { userId });
    set((s) => ({ projects: withProject(s.projects, project) }));
  },

  async removeMember(projectId: number, userId: number): Promise<void> {
    await api("DELETE", `/api/projects/${projectId}/members/${userId}`);
    if (userId === state.user?.id) removeProject(projectId);
  },

  async getInvite(projectId: number): Promise<string | null> {
    const { token } = await api<{ token: string | null }>("GET", `/api/projects/${projectId}/invite`);
    return token;
  },

  async createInvite(projectId: number): Promise<string> {
    const { token } = await api<{ token: string }>("POST", `/api/projects/${projectId}/invite`);
    return token;
  },

  async revokeInvite(projectId: number): Promise<void> {
    await api("DELETE", `/api/projects/${projectId}/invite`);
  },

  async previewInvite(token: string): Promise<InvitePreview> {
    return api<InvitePreview>("GET", `/api/invites/${encodeURIComponent(token)}`);
  },

  async joinInvite(token: string): Promise<Project> {
    setPendingInvite(null);
    const { project } = await api<{ project: Project }>("POST", `/api/invites/${encodeURIComponent(token)}/join`);
    await loadSnapshot();
    set({ view: "project", currentProjectId: project.id, joinToken: null });
    syncRouteUrl({ kind: "project", projectId: project.id }, { replace: true });
    return project;
  },

  setTheme(theme: Theme): void {
    storageSet(THEME_KEY, theme);
    applyTheme(theme);
    set({ theme });
  },

  setDensity(density: Density): void {
    storageSet(DENSITY_KEY, density);
    set({ density });
  },

  setSmartCapture(smartCapture: boolean): void {
    storageSet("smartCapture", smartCapture ? "1" : "0");
    set({ smartCapture });
  },

  setQuickActions(quickActions: boolean): void {
    storageSet("quickActions", quickActions ? "1" : "0");
    set({ quickActions });
  },
};
