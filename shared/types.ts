// Types shared by the server and the web client: the API's wire format.

export type User = { id: number; username: string };

export type Member = User;

/** The signed-in user. A guest has no password yet (see POST /api/guest). */
export type Me = User & { guest: boolean };

export type List = {
  id: number;
  name: string;
  ownerId: number;
  position: number;
  members: Member[];
};

export type Task = {
  id: number;
  listId: number;
  title: string;
  done: boolean;
  position: number;
  dueDate: string | null;
  assignedTo: number | null;
  notes: string | null;
  createdBy: number | null;
  completedBy: number | null;
  createdAt: number;
  updatedAt: number;
};

export type InvitePreview = {
  token: string;
  listName: string;
  ownerUsername: string;
  memberCount: number;
  alreadyMember: boolean;
  listId?: number;
};

/**
 * How a user wants completed tasks shown in one list. Per user *and* per list,
 * synced across that user's devices.
 * - "inline":  stay in place, crossed out
 * - "section": move to a collapsible "Completed" section (default)
 * - "hide":    hidden entirely
 */
export type CompletedMode = "inline" | "section" | "hide";
export type ListPrefs = {
  completed: CompletedMode;
  muted?: boolean;
  archived?: boolean;
  push?: boolean;
};
export const DEFAULT_LIST_PREFS: ListPrefs = { completed: "section" };

export type ApiToken = {
  id: number;
  name: string;
  prefix: string;
  createdAt: number;
  lastUsedAt: number | null;
};

/** GET /api/state. `prefs` only has entries for lists the user customized. */
export type Snapshot = {
  user: Me;
  lists: List[];
  tasks: Task[];
  prefs: Record<number, ListPrefs>;
  /** Known userId → username map (includes former members referenced by existing tasks). */
  users: Record<number, string>;
  /** Per-list timestamp of when this user last viewed the list (for unread activity dots). */
  lastSeen: Record<number, number>;
  /** Peers currently connected with an active SSE stream. */
  onlineUserIds: number[];
};

/**
 * GET /api/users?q=<text>[&excludeList=<listId>]
 * - q empty: people you already share a list with ("your people"), most recent first,
 *   leaving out members of `excludeList` (the list being shared).
 * - q given: fuzzy substring match on people you already share a list with,
 *   plus exact (case-insensitive) username match for anyone else.
 * Never includes yourself. At most 8 results.
 * `sharedLists` is how many lists you currently share with them (0 for strangers).
 */
export type UserSearchResult = User & { sharedLists: number };
export type UserSearchResponse = { users: UserSearchResult[] };

/** PATCH /api/lists/:id/prefs  body: Partial<ListPrefs>  → ListPrefs */

/** Events pushed over Server-Sent Events at /api/events, keyed by event name. */
export type ServerEvents = {
  task: { task: Task };
  "tasks-batch": { listId: number; tasks: Task[] };
  "task-removed": { taskId: number; listId: number };
  "tasks-removed": { listId: number; taskIds: number[] };
  /** `tasks` is included when the receiver just gained access to the list. */
  list: { list: List; tasks?: Task[] };
  "list-removed": { listId: number };
  /** Sent only to the user who reordered their sidebar lists. */
  "lists-order": { listIds: number[] };
  /** Sent only to the user who changed it, so their other devices update. */
  prefs: { listId: number; prefs: ListPrefs };
  /** Sent only to the user who marked a list seen, so unread dots clear on all their devices. */
  "list-seen": { listId: number; lastSeenAt: number };
  /** Sent to shared-list peers when someone connects or disconnects. */
  presence: { userId: number; online: boolean };
};

export type ServerEventName = keyof ServerEvents;

export type ApiError = { error: string };
