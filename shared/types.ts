// Types shared by the server and the web client: the API's wire format.

export type User = { id: number; username: string };

/**
 * What everyone who shares a list with this user sees. Usernames can change at any time,
 * so code must always key on `id`, never on `username`.
 */
export type Profile = User & {
  /** Optional friendly name; null = show the username. */
  displayName: string | null;
  /** Bumped on every photo change; null = no photo (show initials). See avatarUrl(). */
  avatarVersion: number | null;
};

export type Member = Profile;

/** The signed-in user. A guest has no password yet (see POST /api/guest and /api/me/upgrade). */
export type Me = Profile & {
  guest: boolean;
  /** Optional, private (never sent to other users). Not verified yet (that's Phase 4). */
  email: string | null;
  /** Default completed-tasks display mode across all lists (overridable per list in ListPrefs). */
  defaultCompleted: CompletedMode;
  /** What to open when the app starts (on any device). */
  startView: StartView;
  /** Last known IANA timezone of this user (used as fallback when scheduling time reminders). */
  timezone?: string | null;
};

/** "last" = the list or view you had open last on this device (today's behavior). */
export const START_VIEWS = ["last", "today", "upcoming", "assigned"] as const;
export type StartView = (typeof START_VIEWS)[number];

// ---------- account rules (server validates; client mirrors them for instant feedback) ----------

export const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]+$/;
export const USERNAME_MAX = 32;
/** Reserved for guest accounts: a real account's username can't start with it. */
export const GUEST_PREFIX = "guest_";
export const DISPLAY_NAME_MAX = 50;
export const PASSWORD_MIN = 8;
/** Avatars are cropped and resized in the browser to AVATAR_SIZE x AVATAR_SIZE before upload. */
export const AVATAR_SIZE = 256;
export const AVATAR_MAX_BYTES = 256 * 1024;
export const AVATAR_TYPES = ["image/webp", "image/png", "image/jpeg"] as const;

/** Where a user's photo is served. The version makes the URL change (and caches bust) on every new photo. */
export function avatarUrl(userId: number, avatarVersion: number): string {
  return `/api/users/${userId}/avatar?v=${avatarVersion}`;
}

/**
 * Account endpoints (session-only; API tokens get 403, except GET /api/me which needs `read`).
 *
 * GET    /api/me                                → Me (scope: read)
 * PATCH  /api/me            MeUpdate             → Me (session-only)
 *        409 username or email taken; 400 invalid. Any field omitted = unchanged.
 *        Guests can set displayName and the avatar; username/email need /upgrade first (400).
 * PUT    /api/me/avatar     raw image bytes      → Me (session-only)
 *        Content-Type one of AVATAR_TYPES, at most AVATAR_MAX_BYTES (413), bytes must match the type (415).
 * DELETE /api/me/avatar                         → Me (session-only)
 * GET    /api/users/:id/avatar?v=N             → the image (404 when none, session-only). Immutable-cached.
 * POST   /api/me/password   PasswordChange       → { ok: true; revokedSessions: number } (session-only)
 *        401 wrong current password; 400 for guests (use /upgrade) or a too-short password.
 *        Signs out every OTHER session of this user. API tokens keep working (revoke them separately).
 * POST   /api/me/upgrade    GuestUpgrade         → Me   (guests only, session-only; 400 otherwise)
 *        Same user row: lists, tasks and shares stay. The current session stays signed in.
 * GET    /api/me/sessions                       → { sessions: SessionInfo[] }  (newest use first, session-only)
 * DELETE /api/me/sessions/:id                   → { ok: true }   (404 if not yours; can't revoke the current one: 400)
 * DELETE /api/me/sessions                       → { ok: true; revokedSessions: number }  (all except the current one)
 */
export type MeUpdate = {
  username?: string;
  displayName?: string | null;
  email?: string | null;
  defaultCompleted?: CompletedMode;
  startView?: StartView;
  timezone?: string | null;
};
export type PasswordChange = { currentPassword: string; newPassword: string };
export type GuestUpgrade = { username: string; password: string; email?: string | null };

// ---------- account lifecycle (Phase 2) ----------

/**
 * GET    /api/me/deletion-preview              → DeletionPreview
 *        What deleting the account would do, so the confirmation can say it plainly.
 * DELETE /api/me            AccountDeletion      → 204, and the session cookie is cleared
 *        Non-guests must send their current password: wrong or missing → 403 (not 401, so the client
 *        doesn't treat it as "signed out"); guests send no password. Rate-limited like password
 *        changes (429 with Retry-After).
 *        In one transaction:
 *        - each list you own that has other members passes to the member who joined it first
 *          (ties: lowest user id); every member gets the usual `list` event;
 *        - lists only you are in are deleted;
 *        - you leave every other list (its members get `list` events);
 *        - your tasks in shared lists stay; created/completed/assigned "by you" become null
 *          (the client shows "Deleted user"); members get a `tasks-batch` with those tasks;
 *        - invite links you created are deleted; if you were online, peers get `presence` offline;
 *        - sessions, API tokens, push subscriptions, prefs and photo are deleted; all your
 *          devices' SSE streams end.
 * GET    /api/me/export                        → AccountExport as a JSON file download
 *        (Content-Disposition: attachment). Session-only like the other account endpoints.
 *
 * Guest accounts with no session used for GUEST_INACTIVE_DAYS are deleted automatically by the
 * server (same rules as DELETE /api/me). POST /api/guest is rate-limited per IP.
 */
export const GUEST_INACTIVE_DAYS = 30;

/** `planToken` from the preview: if the lists changed since, DELETE /api/me answers 409 and deletes nothing. */
export type AccountDeletion = { password?: string; planToken?: string };

export type DeletionPreview = {
  /** Send back with the deletion; it fails (409) if anything below changed in between. */
  planToken: string;
  /** Shared lists you own: who gets each one. */
  transfers: { listId: number; listName: string; to: Profile }[];
  /** Lists only you are in: deleted with the account. */
  deletes: { listId: number; listName: string; taskCount: number }[];
  /** Lists owned by someone else that you'd leave. */
  leaves: { listId: number; listName: string }[];
};

export const EXPORT_FORMAT = "a1-todo-export/1";

export type AccountExport = {
  format: typeof EXPORT_FORMAT;
  exportedAt: string; // ISO 8601
  account: Me & { createdAt: number };
  lists: (List & { myPrefs: ListPrefs; tasks: Task[] })[];
  /** Names only, never secrets. */
  apiTokens: { name: string; createdAt: number; lastUsedAt: number | null }[];
};

export type SessionInfo = {
  /** Numeric id for revoking. Never the session token itself. */
  id: number;
  /** The session making this request. */
  current: boolean;
  userAgent: string | null;
  createdAt: number;
  lastUsedAt: number;
};

// ---------- list settings (Phase 3) ----------

/**
 * Shared list settings, the same for every member.
 *
 * PATCH /api/lists/:id   ListUpdate → List   (every field optional; omitted = unchanged)
 *   - name, icon, color, cover: any member (as renaming is today).
 *   - invitePolicy: the owner only (403 for others).
 *   400 on invalid values. Members get the usual `list` event.
 * POST /api/lists/:id/members: when invitePolicy is "owner", only the owner may invite (403).
 *   Invite links are created/reset/revoked by the owner only; reading the current link
 *   (GET /api/lists/:id/invite) follows invitePolicy, since passing it on is inviting.
 *   Switching invitePolicy to "owner" replaces the current link with a new one, so copies
 *   members saw before stop working.
 * icon: exactly one RGI emoji (trimmed); a text-style symbol like ☺ is stored with U+FE0F.
 *
 * Permissions live in one server function, can(user, list, action). Every member has a role in
 * list_members.role ("member" for now; the owner is lists.owner_id). Future roles (e.g. editor,
 * viewer) change that function, not each route.
 */
export const LIST_COLORS = ["gray", "red", "orange", "yellow", "green", "blue", "purple", "pink"] as const;
export type ListColor = (typeof LIST_COLORS)[number];
/** Named Notion-style header covers (gradients); each client draws its own theme-aware version. */
export const LIST_COVERS = ["sunset", "ocean", "forest", "lavender", "peach", "mint", "dusk", "sand"] as const;
export type ListCover = (typeof LIST_COVERS)[number];
export const INVITE_POLICIES = ["members", "owner"] as const;
export type InvitePolicy = (typeof INVITE_POLICIES)[number];
/** An icon is ONE emoji (one grapheme, at most 16 UTF-16 units), kept apart from the name. */
export const LIST_ICON_MAX_UNITS = 16;

export type ListUpdate = {
  name?: string;
  icon?: string | null;
  color?: ListColor | null;
  cover?: ListCover | null;
  invitePolicy?: InvitePolicy;
};

export type List = {
  id: number;
  name: string;
  /** One emoji, or null. Shown before the name; never part of it. */
  icon: string | null;
  /** A named color from LIST_COLORS (the client maps it to a theme-aware swatch), or null. */
  color: ListColor | null;
  /** A header cover from LIST_COVERS, shown above the tasks, or null. */
  cover: ListCover | null;
  /** Who can invite people by username. */
  invitePolicy: InvitePolicy;
  ownerId: number;
  position: number;
  members: Member[];
};

export const TASK_PRIORITIES = [0, 1, 2, 3] as const;
/** 0 = none, 1 = low (!), 2 = medium (!!), 3 = high (!!!). */
export type TaskPriority = (typeof TASK_PRIORITIES)[number];

export const RECURRENCE_FREQS = ["daily", "weekly", "monthly", "yearly"] as const;
export type RecurrenceFreq = (typeof RECURRENCE_FREQS)[number];

export const RECURRENCE_MODES = ["schedule", "completion"] as const;
export type RecurrenceMode = (typeof RECURRENCE_MODES)[number];

export type RecurrenceRule = {
  freq: RecurrenceFreq;
  /** Positive integer >= 1 (e.g. 2 = every 2 weeks). */
  interval: number;
  /** "schedule" = anchored to calendar; "completion" = relative to completion date. */
  mode: RecurrenceMode;
  /** 0 = Sunday .. 6 = Saturday (optional for weekly). */
  byWeekday?: number[];
  /** 1..31 or -1 for last day of month (optional for monthly). */
  byMonthDay?: number;
  /** Optional inclusive YYYY-MM-DD end date. */
  endDate?: string | null;
  /** Optional remaining occurrence count (>= 1). */
  remainingCount?: number | null;
};

export type Subtask = {
  id: number;
  taskId: number;
  title: string;
  done: boolean;
  position: number;
};

export type TaskReminder = {
  id: number;
  taskId: number;
  /** Minutes before due date/time (0 = at due time, 15 = 15 min before), or null for custom absolute timestamp. */
  offsetMinutes: number | null;
  /** Epoch ms UTC when the reminder fires. */
  remindAt: number;
  /** Epoch ms UTC when delivered, or null while pending. */
  sentAt: number | null;
};

export type ReminderInput = {
  offsetMinutes?: number | null;
  remindAt?: number;
};

export const LIST_SORT_MODES = ["manual", "priority", "due"] as const;
export type ListSortMode = (typeof LIST_SORT_MODES)[number];

export type Task = {
  id: number;
  listId: number;
  title: string;
  done: boolean;
  position: number;
  dueDate: string | null;
  /** Optional local wall-clock time "HH:MM" (24h). */
  dueTime: string | null;
  /** Optional IANA timezone for resolving dueTime & reminders. */
  dueTz: string | null;
  priority: TaskPriority;
  recurrence: RecurrenceRule | null;
  subtasks: Subtask[];
  /** Personal reminders for the currently signed-in user. */
  reminders: TaskReminder[];
  assignedTo: number | null;
  notes: string | null;
  createdBy: number | null;
  completedBy: number | null;
  /** Name of the API token that created this task (e.g. "Claude"), or null if created in the app. */
  createdVia: string | null;
  createdAt: number;
  updatedAt: number;
};

/** PATCH /api/tasks/:id returns the updated task, plus `nextTask` when completing a recurring task spawns its next occurrence. */
export type TaskPatchResponse = Task & {
  nextTask?: Task;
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
 * How a user wants completed tasks shown. Global default lives on `Me.defaultCompleted`;
 * per-list `ListPrefs.completed` optionally overrides it for one list (null/omitted = inherit).
 * - "inline":  stay crossed out in place for 24 hours after the last task update (default for new accounts)
 * - "section": move to a collapsible "Completed" section
 * - "hide":    collapsed until revealed for the current visit
 */
export type CompletedMode = "inline" | "section" | "hide";
export const DEFAULT_COMPLETED_MODE: CompletedMode = "inline";
export type ListPrefs = {
  completed?: CompletedMode | null;
  muted?: boolean;
  archived?: boolean;
  push?: boolean;
};
export const DEFAULT_LIST_PREFS: ListPrefs = {};

/** OAuth-style scopes for personal API tokens (and future MCP / OAuth clients). `read` is always included. */
export const TOKEN_SCOPES = ["read", "tasks:write", "lists:write", "sharing"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

export const TOKEN_SCOPE_PRESETS = {
  read: ["read"],
  tasks: ["read", "tasks:write"],
  full: ["read", "tasks:write", "lists:write", "sharing"],
} as const satisfies Record<string, readonly TokenScope[]>;

export type TokenScopePreset = keyof typeof TOKEN_SCOPE_PRESETS;

export type CreateApiTokenRequest = {
  name: string;
  scopes?: TokenScope[];
  expiresInDays?: number | null;
  /** Optional list allowlist. `null` or omitted means all lists the user belongs to. */
  allowedListIds?: number[] | null;
};

export type ApiToken = {
  id: number;
  name: string;
  prefix: string;
  scopes: TokenScope[];
  /** Restricted list IDs, or null if the token can access all lists. */
  allowedListIds: number[] | null;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number | null;
};

export type OAuthAppGrant = {
  familyId: string;
  clientId: string;
  clientName: string;
  clientUri: string | null;
  scopes: TokenScope[];
  allowedListIds: number[] | null;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number;
};

export type OAuthAuthorizePreview = {
  clientId: string;
  clientName: string;
  clientUri: string | null;
  redirectUri: string;
  redirectHost: string;
  requestedScopes: TokenScope[];
  resource: string | null;
  state: string | null;
};

export type OAuthApproveRequest = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  scopes: TokenScope[];
  allowedListIds?: number[] | null;
  resource?: string | null;
  state?: string | null;
};

/** GET /api/state. `prefs` only has entries for lists the user customized. */
export type Snapshot = {
  user: Me;
  lists: List[];
  tasks: Task[];
  prefs: Record<number, ListPrefs>;
  /** Known profiles by id (includes former members referenced by existing tasks). */
  users: Record<number, Profile>;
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
export type UserSearchResult = Profile & { sharedLists: number };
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
  /**
   * A profile changed (username, display name or photo). Sent to everyone who shares a list
   * with that user, and to that user's own devices.
   */
  user: { user: Profile };
  /** The signed-in user's own account changed (email, guest upgrade...). Sent only to their own devices. */
  me: { me: Me };
  /** A personal task reminder fired. Sent only to the reminder owner's connected devices. */
  reminder: {
    reminderId: number;
    taskId: number;
    listId: number;
    title: string;
    dueDate: string | null;
    dueTime: string | null;
    remindAt: number;
  };
};

export type ServerEventName = keyof ServerEvents;

export type ApiError = { error: string };
