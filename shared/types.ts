// Types shared by the server and the web client: the API's wire format.

import type { BoardChange, SavedImage } from "./images.ts";

export type User = { id: number; username: string };

/**
 * What everyone who shares a project with this user sees. Usernames can change at any time,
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
  superAdmin?: true;
  guest: boolean;
  /** Optional, private (never sent to other users). Not verified yet (that's Phase 4). */
  email: string | null;
  /** Default completed-tasks display mode across all projects (overridable per project in ProjectPrefs). */
  defaultCompleted: CompletedMode;
  /** What to open when the app starts (on any device). */
  startView: StartView;
  /** Last known IANA timezone of this user (used as fallback when scheduling time reminders). */
  timezone?: string | null;
  /** Colors you picked for the tags of your private notes and links, by tag key (see shared/tags.ts). */
  tagColors?: Partial<Record<string, ProjectColor>>;
};

/** "last" = the project or view you had open last on this device (today's behavior). */
export const START_VIEWS = ["last", "today", "upcoming", "assigned"] as const;
export type StartView = (typeof START_VIEWS)[number];

// ---------- account rules (server validates; client mirrors them for instant feedback) ----------

export const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]+$/;
export const USERNAME_MAX = 32;
/** Reserved for guest accounts: a real account's username can't start with it. */
export const GUEST_PREFIX = "guest_";
export const DISPLAY_NAME_MAX = 50;
export const PASSWORD_MIN = 8;

/**
 * `code` sent next to `error` when POST /api/password-reset/confirm turns a token down (unknown, expired,
 * replaced or already used). The web app goes back to asking for a new link by this, not by the message text.
 */
export const RESET_LINK_INVALID = "reset_link_invalid";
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
 *        Same user row: projects, tasks and shares stay. The current session stays signed in.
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
 *        - each project you own that has other members passes to the member who joined it first
 *          (ties: lowest user id); every member gets the usual `project` event;
 *        - projects only you are in are deleted;
 *        - you leave every other project (its members get `project` events);
 *        - your tasks in shared projects stay; created/completed/assigned "by you" become null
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

/** `planToken` from the preview: if the projects changed since, DELETE /api/me answers 409 and deletes nothing. */
export type AccountDeletion = { password?: string; planToken?: string };

export type DeletionPreview = {
  /** Send back with the deletion; it fails (409) if anything below changed in between. */
  planToken: string;
  /** Shared projects you own: who gets each one. */
  transfers: { projectId: number; projectName: string; to: Profile }[];
  /** Projects only you are in: deleted with the account. */
  deletes: { projectId: number; projectName: string; taskCount: number }[];
  /** Projects owned by someone else that you'd leave. */
  leaves: { projectId: number; projectName: string }[];
};

export const EXPORT_FORMAT = "a1-todo-export/1";

export type AccountExport = {
  format: typeof EXPORT_FORMAT;
  exportedAt: string; // ISO 8601
  account: Me & { createdAt: number };
  projects: (Project & { myPrefs: ProjectPrefs; tasks: Task[] })[];
  /** Every note you can see (yours and those in your projects), with its Markdown body. */
  notes: Note[];
  /** The comments of those notes. */
  noteComments: NoteComment[];
  links: SavedLink[];
  /** What you know about each image you can see. The pictures themselves are at GET /api/images/:id/file. */
  images: SavedImage[];
  views: CustomView[];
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

// ---------- project settings (Phase 3) ----------

/**
 * Shared project settings, the same for every member.
 *
 * PATCH /api/projects/:id   ProjectUpdate → Project   (every field optional; omitted = unchanged)
 *   - name, icon, color, cover: any member (as renaming is today).
 *   - invitePolicy: the owner only (403 for others).
 *   400 on invalid values. Members get the usual `project` event.
 * POST /api/projects/:id/members: when invitePolicy is "owner", only the owner may invite (403).
 *   Invite links are created/reset/revoked by the owner only; reading the current link
 *   (GET /api/projects/:id/invite) follows invitePolicy, since passing it on is inviting.
 *   Switching invitePolicy to "owner" replaces the current link with a new one, so copies
 *   members saw before stop working.
 * icon: exactly one RGI emoji (trimmed); a text-style symbol like ☺ is stored with U+FE0F.
 *
 * Permissions live in one server function, can(user, project, action). Every member has a role in
 * project_members.role ("member" for now; the owner is projects.owner_id). Future roles (e.g. editor,
 * viewer) change that function, not each route.
 */
export const PROJECT_COLORS = ["gray", "red", "orange", "yellow", "green", "blue", "purple", "pink"] as const;
export type ProjectColor = (typeof PROJECT_COLORS)[number];
/** Named Notion-style header covers (gradients); each client draws its own theme-aware version. */
export const PROJECT_COVERS = ["sunset", "ocean", "forest", "lavender", "peach", "mint", "dusk", "sand"] as const;
export type ProjectCover = (typeof PROJECT_COVERS)[number];
export const INVITE_POLICIES = ["members", "owner"] as const;
export type InvitePolicy = (typeof INVITE_POLICIES)[number];
/** An icon is ONE emoji (one grapheme, at most 16 UTF-16 units), kept apart from the name. */
export const PROJECT_ICON_MAX_UNITS = 16;
/** Optional short project description shown under the title when present. */
export const PROJECT_DESCRIPTION_MAX_LENGTH = 500;

export type ProjectUpdate = {
  name?: string;
  description?: string | null;
  icon?: string | null;
  color?: ProjectColor | null;
  cover?: ProjectCover | null;
  invitePolicy?: InvitePolicy;
};

export type Project = {
  /** Colors picked for the tags used in this project's tasks, notes and links, by tag key. */
  tagColors?: Partial<Record<string, ProjectColor>>;
  id: number;
  name: string;
  /** Optional short description shown under the title, or null. */
  description: string | null;
  /** One emoji, or null. Shown before the name; never part of it. */
  icon: string | null;
  /** A named color from PROJECT_COLORS (the client maps it to a theme-aware swatch), or null. */
  color: ProjectColor | null;
  /** A header cover from PROJECT_COVERS, shown above the tasks, or null. */
  cover: ProjectCover | null;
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

export const PROJECT_SORT_MODES = ["manual", "priority", "due"] as const;
export type ProjectSortMode = (typeof PROJECT_SORT_MODES)[number];

export type Task = {
  tags?: string[];
  id: number;
  projectId: number;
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
  /** The note this task is a checkbox line of, or null for a loose task. Tasks have no description: context lives in notes. */
  noteId: number | null;
  createdBy: number | null;
  completedBy: number | null;
  /** Name of the API token that created this task (e.g. "Claude"), or null if created in the app. */
  createdVia: string | null;
  /** Name of the API token that completed this task, or null if it is open or was completed in the app. */
  completedVia: string | null;
  createdAt: number;
  updatedAt: number;
};

/** PATCH /api/tasks/:id returns the updated task, plus `nextTask` when completing a recurring task spawns its next occurrence. */
export type TaskPatchResponse = Task & {
  nextTask?: Task;
};

export type InvitePreview = {
  token: string;
  projectName: string;
  ownerUsername: string;
  memberCount: number;
  alreadyMember: boolean;
  projectId?: number;
};

/**
 * How a user wants completed tasks shown. Global default lives on `Me.defaultCompleted`;
 * per-project `ProjectPrefs.completed` optionally overrides it for one project (null/omitted = inherit).
 * - "inline":  stay crossed out in place for 24 hours after the last task update (default for new accounts)
 * - "section": move to a collapsible "Completed" section
 * - "hide":    collapsed until revealed for the current visit
 */
export type CompletedMode = "inline" | "section" | "hide";
export const DEFAULT_COMPLETED_MODE: CompletedMode = "inline";
export type ProjectPrefs = {
  completed?: CompletedMode | null;
  muted?: boolean;
  archived?: boolean;
  push?: boolean;
};
export const DEFAULT_PROJECT_PREFS: ProjectPrefs = {};

/** OAuth-style scopes for personal API tokens (and future MCP / OAuth clients). `read` is always included. */
export const TOKEN_SCOPES = ["read", "tasks:write", "projects:write", "notes:write", "sharing"] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

/**
 * The one place that decides what a set of picked scopes means: unknown names are dropped, `read` is
 * always included, and the result is in TOKEN_SCOPES order. Every entry point (token creation, the
 * OAuth `scope` parameter, stored rows, the consent screen) must go through it so they can't drift.
 */
export function normalizeScopes(picked: Iterable<string>): TokenScope[] {
  const set = new Set<string>(picked);
  return TOKEN_SCOPES.filter((s) => s === "read" || set.has(s));
}

export const TOKEN_SCOPE_PRESETS = {
  read: ["read"],
  tasks: ["read", "tasks:write"],
  full: ["read", "tasks:write", "projects:write", "notes:write", "sharing"],
} as const satisfies Record<string, readonly TokenScope[]>;

export type TokenScopePreset = keyof typeof TOKEN_SCOPE_PRESETS;

export type CreateApiTokenRequest = {
  name: string;
  scopes?: TokenScope[];
  expiresInDays?: number | null;
  /** Optional project allowlist. `null` or omitted means all projects the user belongs to. */
  allowedProjectIds?: number[] | null;
};

export type ApiToken = {
  id: number;
  name: string;
  prefix: string;
  scopes: TokenScope[];
  /** Restricted project IDs, or null if the token can access all projects. */
  allowedProjectIds: number[] | null;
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
  allowedProjectIds: number[] | null;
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
  allowedProjectIds?: number[] | null;
  resource?: string | null;
  state?: string | null;
};

/** GET /api/state. `prefs` only has entries for projects the user customized. */
export type Snapshot = {
  user: Me;
  projects: Project[];
  tasks: Task[];
  /** Note metadata only; the Markdown body is loaded with GET /api/notes/:id. */
  notes: NoteMeta[];
  prefs: Record<number, ProjectPrefs>;
  /** Known profiles by id (includes former members referenced by existing tasks). */
  users: Record<number, Profile>;
  /** Per-project timestamp of when this user last viewed the project (for unread activity dots). */
  lastSeen: Record<number, number>;
  /** Peers currently connected with an active SSE stream. */
  /** Your custom views (empty for API tokens: views are for the apps). */
  views: CustomView[];
  onlineUserIds: number[];
};

/**
 * GET /api/users?q=<text>[&excludeProject=<projectId>]
 * - q empty: people you already share a project with ("your people"), most recent first,
 *   leaving out members of `excludeProject` (the project being shared).
 * - q given: fuzzy substring match on people you already share a project with,
 *   plus exact (case-insensitive) username match for anyone else.
 * Never includes yourself. At most 8 results.
 * `sharedProjects` is how many projects you currently share with them (0 for strangers).
 */
export type UserSearchResult = Profile & { sharedProjects: number };
export type UserSearchResponse = { users: UserSearchResult[] };

/** PATCH /api/projects/:id/prefs  body: Partial<ProjectPrefs>  → ProjectPrefs */

/** The picture a link's page offers, once the server has found it. Another `id` means another picture. */
export type LinkPreview = { id: number; width: number; height: number };

/**
 * A saved URL. Exactly one container is set: a project, or a private owner.
 * A `🔗` line in a note ("- 🔗 [Title](https://…) ^l45") is a saved link too (`noteId` is that note):
 * saving the note saves the link in the note's place, and changing the link anywhere rewrites the line.
 * Deleted links stay in the trash for 24 hours.
 *
 * REST (writes need the `notes:write` scope on API tokens; agents use the MCP tools *_link(s)):
 *   GET    /api/links              → SavedLink[]
 *   POST   /api/links              { url, title?, projectId?, noteId? } → SavedLink (noteId: pinned to that note, in its place)
 *   PATCH  /api/links/:id          { projectId?, title?, url? } → SavedLink
 *   DELETE /api/links/:id          soft delete, restorable for 24 hours (?pinnedTo=<noteId>: a note's
 *                                  links panel; 409 unless the link is still pinned to that note)
 *   POST   /api/links/:id/restore  → SavedLink
 *   GET    /api/links/:id/preview  → 302 to a signed URL of its picture (see SavedImage's /file); 404 without `preview`,
 *                                  or if `?v=<preview.id>` isn't the current one
 */
export type SavedLink = {
  tags?: string[];
  id: number;
  projectId: number | null;
  ownerId: number | null;
  url: string;
  title: string;
  /** The note this link is a 🔗 line of, or null. */
  noteId: number | null;
  /**
   * The note whose links list this one without a line in its text (saved from the note's links
   * panel), or null. Never set together with noteId. Older servers leave it out.
   */
  pinnedNoteId?: number | null;
  createdAt: number;
  /** Left out while there is none. It arrives seconds after saving the link, with a `links-changed` event. */
  preview?: LinkPreview;
};

/**
 * A custom view: one person's page joining several projects' tasks, notes and links, as if they were one
 * project. Personal (only its owner sees it). `projectIds` only lists projects the owner still belongs to.
 */
export type CustomView = {
  id: number;
  name: string;
  icon: string | null;
  /** A header cover from PROJECT_COVERS, like a project's, or null. */
  cover: ProjectCover | null;
  projectIds: number[];
  position: number;
  createdAt: number;
};

export const VIEW_NAME_MAX = 100;
export const VIEW_PROJECTS_MAX = 20;
export const VIEWS_MAX = 50;

/** Events pushed over Server-Sent Events at /api/events, keyed by event name. */
export type ServerEvents = {
  task: { task: Task };
  "tasks-batch": { projectId: number; tasks: Task[] };
  "task-removed": { taskId: number; projectId: number };
  "tasks-removed": { projectId: number; taskIds: number[] };
  /** `tasks` is included when the receiver just gained access to the project. */
  project: { project: Project; tasks?: Task[] };
  "project-removed": { projectId: number };
  /** Sent only to the user who reordered their sidebar projects. */
  "projects-order": { projectIds: number[] };
  /** Sent only to the user who changed it, so their other devices update. */
  prefs: { projectId: number; prefs: ProjectPrefs };
  /** Sent only to the user who marked a project seen, so unread dots clear on all their devices. */
  "project-seen": { projectId: number; lastSeenAt: number };
  /** Sent to shared-project peers when someone connects or disconnects. */
  presence: { userId: number; online: boolean };
  /**
   * A profile changed (username, display name or photo). Sent to everyone who shares a project
   * with that user, and to that user's own devices.
   */
  user: { user: Profile };
  /** The signed-in user's own account changed (email, guest upgrade...). Sent only to their own devices. */
  me: { me: Me };
  /** A note was created or changed (metadata only: refetch the body if `revision` moved). */
  note: { note: NoteMeta };
  /** A note was deleted, or the receiver can no longer see it. */
  "note-removed": { noteId: number; projectId: number | null };
  /** Invalidate links; never put saved URLs in the event history. */
  "links-changed": Record<string, never>;
  /** Saved images changed: refetch GET /api/images. */
  "images-changed": Record<string, never>;
  /** Images were moved on a Canvas: where the ones that changed are now. */
  "image-board": BoardChange;
  /** A note's comments changed: refetch them if the note is open. Never carries their text. */
  "note-comments-changed": { noteId: number; projectId: number | null };
  /** The user's custom views changed (all of them, in order). Sent only to their own browser/app sessions. */
  views: { views: CustomView[] };
  /** A personal task reminder fired. Sent only to the reminder owner's connected devices. */
  reminder: {
    reminderId: number;
    taskId: number;
    projectId: number;
    title: string;
    dueDate: string | null;
    dueTime: string | null;
    remindAt: number;
  };
};

export type ServerEventName = keyof ServerEvents;

export type ApiError = { error: string };

// ---------- notes (Markdown pages inside a project, or private) ----------

/**
 * A note is a title plus a Markdown body. It lives in a project (every member sees and edits it)
 * or in no project (`projectId: null`): then it is private to `ownerId`.
 *
 * The body is the single source of truth: what an agent writes over MCP is exactly what people see.
 *
 * Checkbox lines are real tasks: `- [ ] Book hotel 📅 2026-12-05 ^t123`. The hidden `^t123` ties the
 * line to task 123. Saving a note creates a task for each new line (in the note's project, or in the
 * owner's first project for a private note), updates tasks whose line changed (title, done, date) and
 * moves tasks whose line is gone to the trash. Changing such a task anywhere else rewrites its line.
 * `@username` at the end of a new line assigns the task (and is dropped from the line).
 * Likewise a `- 🔗 [Title](https://…) ^l45` line is saved link 45 (see SavedLink).
 * Deleting a note deletes its tasks and links (those pinned to it too); restoring it brings them back.
 * `revision` grows on every write and guards whole-body replaces (optimistic concurrency).
 *
 * REST (writes need the `notes:write` scope on API tokens):
 *   POST   /api/notes                         NoteCreate → Note
 *   GET    /api/notes/:id                     → Note
 *   PATCH  /api/notes/:id                     NoteUpdate → Note   (409 + { note } if baseRevision is stale)
 *   DELETE /api/notes/:id                     soft delete, restorable for 24 hours
 *   POST   /api/notes/:id/restore             → Note
 *   GET    /api/notes/:id/revisions           → NoteRevisionInfo[] (newest first)
 *   GET    /api/notes/:id/revisions/:revision → NoteRevision
 *   POST   /api/notes/:id/revert              { revision } → Note (a new revision with that content)
 *   GET    /api/notes/search?q=               → NoteSearchResult[]
 */
export const NOTE_TITLE_MAX = 200;
/** Maximum Markdown body size in UTF-8 bytes. */
export const NOTE_BODY_MAX_BYTES = 256 * 1024;

export type NoteMeta = {
  tags?: string[];
  id: number;
  /** The project the note lives in, or null for a private note. */
  projectId: number | null;
  /** For a private note, the only person who can see it; null for project notes. */
  ownerId: number | null;
  parentId: number | null;
  title: string;
  /** One emoji, or null. */
  icon: string | null;
  revision: number;
  position: number;
  /** The first words of the body as plain text, for lists. */
  excerpt: string;
  createdBy: number | null;
  updatedBy: number | null;
  /** Name of the API token behind the last change (e.g. "Claude"), or null if it was made in the app. */
  updatedVia: string | null;
  createdAt: number;
  updatedAt: number;
};

export type Note = NoteMeta & { body: string };

export type NoteCreate = {
  /** null (or omitted) creates a private note. */
  projectId?: number | null;
  title: string;
  icon?: string | null;
  body?: string;
  parentId?: number | null;
};

/** A text replacement: `oldText` must appear exactly once in the body. */
export type NoteEdit = { oldText: string; newText: string };

/**
 * Every field is optional. At most one of `body`, `edits` and `append` per request:
 * - body: replaces the whole body; requires `baseRevision` (409 if someone wrote meanwhile).
 * - edits: applied in order to the current body, all or nothing.
 * - append: Markdown added at the end (or at the end of the `afterHeading` section).
 * projectId moves the note (null makes it private to the person moving it).
 */
export type NoteUpdate = {
  title?: string;
  icon?: string | null;
  body?: string;
  edits?: NoteEdit[];
  append?: string;
  afterHeading?: string;
  baseRevision?: number;
  projectId?: number | null;
};

export type NoteRevisionInfo = {
  revision: number;
  title: string;
  authorId: number | null;
  via: string | null;
  createdAt: number;
  /** Body size in UTF-8 bytes. */
  size: number;
};

export type NoteRevision = NoteRevisionInfo & { body: string; icon: string | null };

export type NoteSearchResult = { note: NoteMeta; snippet: string };

// ---------- note comments: Markdown kept beside a note, anchored to one of its lines ----------

/**
 * A comment holds what shouldn't take up room in the note itself (a payload, a log, a draft) and is
 * anchored to one line of it by a hidden id at the end of that line: `## Deploy ^c12` (a heading
 * stands for its whole section). One comment per line; checkbox and 🔗 lines take none. The note's
 * body decides the anchor: a comment whose id is on no line is loose and stays with the note (shown
 * apart) until it's anchored again or deleted. Saving a note drops ids that aren't its comments.
 * Comments follow their note (moved, deleted, restored with it), aren't part of its revisions, and
 * are read and written by whoever can read and edit the note. Deleted ones stay in the trash for 24 hours.
 *
 * REST (writes need the `notes:write` scope on API tokens; agents use the MCP tools *_note_comment(s)):
 *   GET    /api/notes/:id/comments                      → NoteComment[] (oldest first)
 *   POST   /api/notes/:id/comments                      { body, clientOpId? } → NoteComment (loose until
 *                                                       a line of the note ends in its `^c<id>`)
 *   PATCH  /api/notes/:id/comments/:commentId           { body } → NoteComment
 *   DELETE /api/notes/:id/comments/:commentId           soft delete, restorable for 24 hours
 *   POST   /api/notes/:id/comments/:commentId/restore   → NoteComment
 */
export type NoteComment = {
  id: number;
  noteId: number;
  /** Markdown. */
  body: string;
  createdBy: number | null;
  updatedBy: number | null;
  /** Name of the API token behind the last change (e.g. "Claude"), or null if it was made in the app. */
  updatedVia: string | null;
  createdAt: number;
  updatedAt: number;
};

/** Maximum size of one comment, in UTF-8 bytes. */
export const NOTE_COMMENT_MAX_BYTES = 256 * 1024;
/** Maximum size of all of a note's comments together, in UTF-8 bytes. */
export const NOTE_COMMENTS_TOTAL_MAX_BYTES = 1024 * 1024;
/** Maximum number of comments one note keeps (deleted ones in the trash not counted). */
export const NOTE_COMMENTS_MAX = 100;

export type AdminUser = {
  orphan: number;
  projectCount: number;
  taskCount: number;
  noteCount: number;
  /** Latest session or personal token use; null when the account has none left. */
  lastActiveAt: number | null;
  id: number;
  username: string;
  email: string | null;
  created_at: number;
  super_admin: number;
  suspended: number;
  is_guest: number;
};

export type AdminSummary = {
  breakdown: { guests: number; openTasks: number; projectNotes: number };
  totals: Record<"users" | "tasks" | "notes", number>;
  history: { day: string; users: number; tasks: number; notes: number }[];
  metricsStarted: number;
};

export type AdminAction = "promote" | "demote" | "suspend" | "reactivate" | "revoke" | "deleteOrphan";

export type AdminAuditEntry = {
  id: number;
  action: AdminAction;
  createdAt: number;
  actorId: number;
  /** Null when the acting administrator's account was deleted. */
  actorName: string | null;
  targetId: number;
  /** Kept from the time of the action, so deleted accounts still have a name. */
  targetName: string | null;
  targetDeleted: 0 | 1;
};

export type AdminUserFilter = "all" | "registered" | "guests" | "orphans" | "suspended" | "admins";
export type AdminUserPage = { users: AdminUser[]; total: number; more: boolean };
export type AdminBulkResult = { id: number; ok: true } | { id: number; ok: false; error: string };
