import { AsyncLocalStorage } from "node:async_hooks";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join, normalize, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type BinaryLike } from "node:crypto";
import { promisify } from "node:util";
import type { SQLInputValue, StatementSync } from "node:sqlite";
import { HttpError, json, prereadJson, readJson, readRaw } from "./http.ts";
import { DENIED, can, isProjectAllowed, projectAccess, requireCan } from "./permissions.ts";
import {
  COMPLETED_MODES, ProjectService, createProject, formatPrefs, inviteTokenFor, memberIds, prefsOf,
  removeMember, starterProject, transferOwnership,
} from "./projects.ts";
import { registerProjectRoutes } from "./routes/projects.ts";
import { registerSharingRoutes } from "./routes/sharing.ts";
import { registerLinkRoutes, type LinkChange } from "./routes/links.ts";
import { registerImageBoardRoutes, registerImageRoutes } from "./routes/images.ts";
import { LinkPreviews, previewKey, previewOf, purgeLinkPreviews } from "./link-previews.ts";
import { readUrl, storageConfigured } from "./storage.ts";
import { ImageBoardService } from "./image-board-service.ts";
import { ImageService, imagesVisibleTo, purgeImages, requireImage, sweepStoredImages, toSavedImage, type ImageRow } from "./images.ts";
import { registerNoteRoutes } from "./routes/notes.ts";
import { registerNoteCommentRoutes } from "./routes/note-comments.ts";
import { registerOAuthRoutes } from "./routes/oauth.ts";
import { registerPushRoutes } from "./routes/push.ts";
import { registerPasswordResetRoutes } from "./routes/password-reset.ts";
import { parseTagChange, retag, setEntityTags, storedTags } from "./tags.ts";
import { registerTagRoutes, type TagEntity } from "./routes/tags.ts";
import { registerSubtaskRoutes } from "./routes/subtasks.ts";
import { registerTaskRoutes } from "./routes/tasks.ts";
import { clientOpIdOf, recallTaskOp, rememberTaskOp, type TaskOp } from "./task-ops.ts";
import { findLiveTask, findTaskIncludingDeleted, getTask, markTaskDeleted, nextTaskPosition, requireTask, toSubtask, unmarkTaskDeleted } from "./tasks.ts";
import type { TaskUpdateInput } from "./task-input.ts";
import { applyTaskUpdate, parseNewTask, type TaskUpdateResult } from "./task-writes.ts";
import { TaskService } from "./task-service.ts";
import { registerTokenRoutes } from "./routes/tokens.ts";
import { registerViewRoutes, viewsOf } from "./routes/views.ts";
import { parseAllowedProjectIds, parseStoredAllowedProjectIds, parseStoredScopes, tokensForUser } from "./tokens.ts";
import { callRoute, publicRoute, route, routes, sessionRoute, type SessionUser } from "./router.ts";
import {
  checkNoteSize, parseNoteCommentBody, parseNoteEdits, parseNoteMarkdown, parseNoteTitle, parseTag, parseTags,
  text, parseUsername, parsePassword, parseDisplayName, parseEmail, matchesMagic,
  parseIcon,
  parseDueDate, parseDueTz, parseReminderInputs,
} from "./validation.ts";
import {
  db, tx, one, all, isProjectMember,
  type NoteCommentRow, type NoteRevisionRow, type NoteRow, type ProjectPrefsRow, type ProjectRow, type SubtaskRow, type TaskReminderRow, type TaskRow, type UserRow,
} from "./db.ts";
import {
  matchesTag, tagColor, tagKey, TAG_COLOR_LIMIT, TAG_COLORS, uniqueTags, type TagColor, type TagColors,
} from "../shared/tags.ts";
import {
  NoteOpError, appendMarkdown, applyEdits, canonicalUrl, cleanSnippet, commentAnchorLine, excerptOf, ftsQuery, parseLinkLines, parseTaskLines,
  renderLinkLine, renderTaskLine, rewriteLines, type CommentAnchorTarget, type LinkLine, type TaskLine, type NoteChange, type NoteCreateInput,
} from "./notes.ts";
import { keepCommentIds, parseCommentAnchors, withCommentId, withoutLineIds } from "../shared/note-lines.ts";
import {
  dispatchMcpRequest,
  type McpProjectSummary,
  type McpPerson,
  type McpImage,
  type McpLink,
  type McpNote,
  type McpNoteComment,
  type McpNoteCommentAnchor,
  type McpNoteSummary,
  type McpNoteUpdateInput,
  type McpPrincipal,
  type McpService,
  type McpTask,
} from "./mcp.ts";
import {
  OAuthError,
  dispatchPublicOAuth,
  isResourceAllowedForMcpPath,
  publicOrigin,
  purgeExpiredOAuthArtifacts,
  sha256Hex,
  type OAuthDeps,
} from "./oauth.ts";
import { isOneOf } from "../shared/decode.ts";
import { BOARD_AGENT_MOVE_MAX } from "../shared/images.ts";
import { createUatGate } from "./uat.ts";
import { IS_DEV_DEPLOY, devIndexHtml, devManifest } from "./app-env.ts";
import { notifyProjectPush, notifyReminderPush } from "./push.ts";
import { parseStoredRecurrence, resolveReminderAt } from "./task-schedule.ts";
import {
  AVATAR_MAX_BYTES, AVATAR_TYPES, EXPORT_FORMAT, GUEST_INACTIVE_DAYS, GUEST_PREFIX,
  DEFAULT_COMPLETED_MODE, NOTE_COMMENTS_MAX, NOTE_COMMENTS_TOTAL_MAX_BYTES, START_VIEWS, TASK_PRIORITIES, TOKEN_SCOPES,
} from "../shared/types.ts";
import type {
  AccountExport, AdminAction, AdminAuditEntry, AdminBulkResult, AdminUser, CompletedMode, DeletionPreview, Note, NoteComment, NoteMeta, NoteRevision, NoteRevisionInfo,
  NoteSearchResult, Project, Me, Profile, SavedLink,
  ServerEventName, ServerEvents, SessionInfo, Snapshot, StartView, Subtask, Task,
  TaskPriority, TaskReminder, TokenScope, UserSearchResponse, UserSearchResult,
} from "../shared/types.ts";

// Importing this entry point registers every route before callers inspect the table.
export { routes, type Access, type Route } from "./router.ts";

const scrypt = promisify(scryptCb) as (password: BinaryLike, salt: BinaryLike, keylen: number) => Promise<Buffer>;
const PORT = Number(process.env["PORT"] ?? 3000);
const STATIC_DIR = join(import.meta.dirname, "..", "dist");
const uatAllows = createUatGate(process.env["A1_UAT"] === "1", process.env["A1_UAT_KEY"]);
const SESSION_DAYS = 30;
const SESSION_TOUCH_MS = 60_000;

// ---------- rate limiting (in-memory sliding window) ----------

/** Each key's hits, and the window they count in. */
const rateBuckets = new Map<string, { hits: number[]; windowMs: number }>();

// X-Forwarded-For is only trusted when the app runs behind a proxy that sets it (TRUST_PROXY=1).
// Otherwise any client could send a new value per request and dodge every per-IP rate limit.
// TRUST_PROXY=1: one proxy in front that appends the client IP to X-Forwarded-For. Its entry is the
// RIGHTMOST one; anything to the left came from the client and can be forged.
// TRUST_PROXY=cloudflare: Cloudflare in front; it sets CF-Connecting-IP and overwrites client values.
const TRUST_PROXY = process.env["TRUST_PROXY"] ?? "";

function clientIp(req: IncomingMessage): string {
  if (TRUST_PROXY === "cloudflare") {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf.trim()) return cf.trim();
  } else if (TRUST_PROXY === "1") {
    const fwd = req.headers["x-forwarded-for"];
    if (typeof fwd === "string" && fwd.trim()) return fwd.split(",").at(-1)!.trim();
  }
  return req.socket.remoteAddress ?? "unknown";
}

function checkRateLimit(key: string, max: number, windowMs: number): void {
  const now = Date.now();
  const cutoff = now - windowMs;
  const hits = (rateBuckets.get(key)?.hits ?? []).filter((t) => t > cutoff);
  if (hits.length >= max) {
    const retryAfter = Math.max(1, Math.ceil((hits[0]! + windowMs - now) / 1000));
    rateBuckets.set(key, { hits, windowMs });
    throw new HttpError(429, "Too many attempts. Try again shortly.", { "Retry-After": String(retryAfter) });
  }
  hits.push(now);
  rateBuckets.set(key, { hits, windowMs });
}

/** Keys hold whatever a caller sent (a username to log in as), so ones whose hits no longer count are dropped. */
function pruneRateBuckets(now = Date.now()): void {
  for (const [key, { hits, windowMs }] of rateBuckets) {
    if ((hits.at(-1) ?? 0) <= now - windowMs) rateBuckets.delete(key);
  }
}
setInterval(pruneRateBuckets, 10 * 60 * 1000).unref();

const SOFT_DELETE_TTL_MS = 24 * 60 * 60 * 1000;
function logError(what: string, err: unknown): void {
  console.error(what, err);
}
function purgeDeletedTasks(): void {
  const cutoff = Date.now() - SOFT_DELETE_TTL_MS;
  db.prepare("DELETE FROM tasks WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff);
  db.prepare("DELETE FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff);
  db.prepare("DELETE FROM links WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff);
  purgeImages(cutoff);
  purgeLinkPreviews();
  sweepStoredImages().catch((err: unknown) => logError("Couldn't delete old images from storage, will retry", err));
  db.prepare("DELETE FROM note_comments WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff);
  db.prepare("DELETE FROM idempotency_keys WHERE created_at < ?").run(cutoff);
  db.prepare("DELETE FROM task_op_keys WHERE created_at < ?").run(cutoff);
  db.prepare("DELETE FROM mcp_idempotency_keys WHERE created_at < ?").run(cutoff);
  purgeExpiredOAuthArtifacts();
}
purgeDeletedTasks();
setInterval(purgeDeletedTasks, 60 * 60 * 1000).unref();

// ---------- auth helpers ----------

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `${salt.toString("hex")}:${key.toString("hex")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (!stored.includes(":")) return false; // guest accounts have no password
  const [saltHex = "", keyHex = ""] = stored.split(":");
  const key = await scrypt(password, Buffer.from(saltHex, "hex"), 64);
  return timingSafeEqual(key, Buffer.from(keyHex, "hex"));
}

function parseCookies(header = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k) out[k] = decodeURIComponent(v.join("="));
  }
  return out;
}

function sessionCookie(req: IncomingMessage, token: string, maxAge: number): string {
  // Behind a trusted proxy, its X-Forwarded-Proto says whether this request really came over HTTPS,
  // so the same deploy works on its HTTPS domain and over plain HTTP by IP (where a Secure cookie
  // would be dropped by the browser). Without a proxy, production always marks the cookie Secure.
  const forwardedHttps = req.headers["x-forwarded-proto"] === "https";
  const secure = TRUST_PROXY ? forwardedHttps : forwardedHttps || process.env["NODE_ENV"] === "production";
  return `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

/**
 * The id for a new user: above every id ever handed out, including deleted users'. SQLite would
 * otherwise reuse a deleted user's id (no AUTOINCREMENT on `users`), and anything still pointing at
 * the old person (a late request, a stale screen, rate-limit buckets) would land on the new one.
 */
function nextUserId(): number {
  const row = one<{ next: number }>(db.prepare(`
    SELECT MAX(COALESCE((SELECT MAX(id) FROM users), 0),
               COALESCE((SELECT CAST(value AS INTEGER) FROM server_config WHERE key = 'max_deleted_user_id'), 0)) + 1 AS next`))!;
  return row.next;
}

function rememberDeletedUserId(userId: number): void {
  db.prepare(`
    INSERT INTO server_config (key, value) VALUES ('max_deleted_user_id', ?1)
    ON CONFLICT (key) DO UPDATE SET value = MAX(CAST(value AS INTEGER), ?1)`).run(userId);
}

function currentTokenUser(req: IncomingMessage): Extract<SessionUser, { via: "token" }> | null {
  const authHeader = req.headers.authorization;
  const bearer = typeof authHeader === "string" ? /^Bearer\s+(.+)$/i.exec(authHeader) : null;
  if (!bearer) return null;
  const raw = bearer[1]!.trim();
  if (!raw) return null;
  const row = one<{
    token_id: number;
    token_name: string;
    scopes: string;
    allowed_project_ids: string | null;
    resource: string | null;
    expires_at: number | null;
    id: number;
    username: string;
    is_guest: 0 | 1;
  }>(q.tokenUser, sha256Hex(raw));
  if (!row) return null;
  const now = Date.now();
  if (row.expires_at !== null && row.expires_at <= now) return null;
  q.touchToken.run(now, row.token_id);
  const parsedAllowed = parseStoredAllowedProjectIds(row.allowed_project_ids);
  return {
    id: row.id,
    username: row.username,
    guest: row.is_guest === 1,
    via: "token",
    scopes: new Set(parseStoredScopes(row.scopes)),
    allowedProjectIds: parsedAllowed ? new Set(parsedAllowed) : null,
    resource: row.resource ?? null,
    tokenId: row.token_id,
    tokenName: row.token_name,
    tokenExpiresAt: row.expires_at,
  };
}

function currentUser(req: IncomingMessage): SessionUser | null {
  const token = parseCookies(req.headers.cookie)["sid"];
  if (token) {
    const row = one<{ id: number; username: string; is_guest: 0 | 1; created_at: number; last_used_at: number | null }>(
      q.sessionUser,
      token,
    );
    if (row) {
      const now = Date.now();
      // Expires SESSION_DAYS after its last use, not after sign-in: an active guest (no password)
      // must never be locked out of their own account.
      if (now - (row.last_used_at ?? row.created_at) > SESSION_DAYS * 864e5) {
        q.deleteSession.run(token);
      } else {
        // At most one write per session per minute; the cookie's lifetime is renewed with it.
        const renewed = now - (row.last_used_at ?? 0) > SESSION_TOUCH_MS;
        if (renewed) q.touchSession.run(now, token);
        return {
          id: row.id,
          username: row.username,
          guest: row.is_guest === 1,
          via: "session",
          token,
          scopes: null,
          allowedProjectIds: null,
          resource: null,
          tokenId: null,
          tokenName: null,
          tokenExpiresAt: null,
          renewed,
        };
      }
    }
  }
  return currentTokenUser(req);
}

// ---------- data access ----------

// Every query that returns people selects these columns (see toProfile), joined with
// `LEFT JOIN avatars a ON a.user_id = u.id`.
const PROFILE_COLS = "u.id, u.username, u.display_name, a.version AS avatar_version";
type ProfileRow = { id: number; username: string; display_name: string | null; avatar_version: number | null };

const q = {
  sessionUser: db.prepare(`
    SELECT u.id, u.username, u.is_guest, s.created_at, s.last_used_at
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND u.suspended = 0`),
  tokenUser: db.prepare(`
    SELECT t.id AS token_id, t.name AS token_name, t.scopes, t.allowed_project_ids, t.resource, t.expires_at, u.id, u.username, u.is_guest
    FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND u.suspended = 0`),
  touchToken: db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?"),
  touchSession: db.prepare("UPDATE sessions SET last_used_at = ? WHERE token = ?"),
  deleteSession: db.prepare("DELETE FROM sessions WHERE token = ?"),
  sessionsForUser: db.prepare(`
    SELECT id, token, user_agent, created_at, COALESCE(last_used_at, created_at) AS last_used_at
    FROM sessions WHERE user_id = ? AND created_at > ?
    ORDER BY COALESCE(last_used_at, created_at) DESC, id DESC`),
  sessionById: db.prepare("SELECT token FROM sessions WHERE id = ? AND user_id = ?"),
  otherSessionTokens: db.prepare("SELECT token FROM sessions WHERE user_id = ? AND token != ?"),
  userTagColors: db.prepare("SELECT tag_colors FROM users WHERE id = ?"),
  setUserTagColors: db.prepare("UPDATE users SET tag_colors = ? WHERE id = ?"),
  setProjectTagColors: db.prepare("UPDATE projects SET tag_colors = ? WHERE id = ?"),
  me: db.prepare(`SELECT ${PROFILE_COLS}, u.super_admin, u.is_guest, u.email, u.default_completed, u.start_view, u.timezone, u.tag_colors FROM users u LEFT JOIN avatars a ON a.user_id = u.id WHERE u.id = ?`),
  userById: db.prepare("SELECT * FROM users WHERE id = ?"),
  sharesProject: db.prepare(`
    SELECT 1 FROM project_members a JOIN project_members b ON b.project_id = a.project_id
    WHERE a.user_id = ? AND b.user_id = ? LIMIT 1`),
  usernameTaken: db.prepare("SELECT 1 FROM users WHERE username = ? AND id != ?"),
  emailTaken: db.prepare("SELECT 1 FROM users WHERE email = ? AND id != ?"),
  avatar: db.prepare("SELECT image, mime FROM avatars WHERE user_id = ?"),
  upsertAvatar: db.prepare(`
    INSERT INTO avatars (user_id, image, mime, version) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT (user_id) DO UPDATE SET image = excluded.image, mime = excluded.mime,
      version = MAX(avatars.version + 1, excluded.version)`),
  deleteAvatar: db.prepare("DELETE FROM avatars WHERE user_id = ?"),
  // Single-query bulk snapshot helpers (no N+1 per project).
  stateProjects: db.prepare(`
    SELECT l.*, m.position, m.last_seen_at
    FROM projects l JOIN project_members m ON m.project_id = l.id
    WHERE m.user_id = ?
    ORDER BY m.position ASC, l.created_at ASC`),
  stateMembers: db.prepare(`
    SELECT m.project_id, ${PROFILE_COLS}
    FROM project_members my
    JOIN project_members m ON m.project_id = my.project_id
    JOIN users u ON u.id = m.user_id
    LEFT JOIN avatars a ON a.user_id = u.id
    WHERE my.user_id = ?
    ORDER BY u.username`),
  stateTasks: db.prepare(`
    SELECT t.*
    FROM tasks t
    JOIN project_members m ON m.project_id = t.project_id
    WHERE m.user_id = ? AND t.deleted_at IS NULL
    ORDER BY t.position DESC, t.created_at DESC`),
  project: db.prepare("SELECT * FROM projects WHERE id = ?"),
  projectPosition: db.prepare("SELECT position FROM project_members WHERE project_id = ? AND user_id = ?"),
  members: db.prepare(`
    SELECT ${PROFILE_COLS} FROM project_members m JOIN users u ON u.id = m.user_id LEFT JOIN avatars a ON a.user_id = u.id
    WHERE m.project_id = ? ORDER BY u.username`),
  tasksForProject: db.prepare("SELECT * FROM tasks WHERE project_id = ? AND deleted_at IS NULL ORDER BY position DESC, created_at DESC"),
  subtasksForTask: db.prepare("SELECT * FROM subtasks WHERE task_id = ? ORDER BY position ASC, id ASC"),
  subtasksForProject: db.prepare(`
    SELECT s.* FROM subtasks s JOIN tasks t ON t.id = s.task_id
    WHERE t.project_id = ? AND t.deleted_at IS NULL
    ORDER BY s.position ASC, s.id ASC`),
  subtasksForUser: db.prepare(`
    SELECT s.* FROM subtasks s
    JOIN tasks t ON t.id = s.task_id
    JOIN project_members m ON m.project_id = t.project_id
    WHERE m.user_id = ? AND t.deleted_at IS NULL
    ORDER BY s.position ASC, s.id ASC`),
  remindersForTaskUser: db.prepare("SELECT * FROM task_reminders WHERE task_id = ? AND user_id = ? ORDER BY remind_at ASC, id ASC"),
  remindersForUser: db.prepare(`
    SELECT r.* FROM task_reminders r
    JOIN tasks t ON t.id = r.task_id
    JOIN project_members m ON m.project_id = t.project_id AND m.user_id = r.user_id
    WHERE r.user_id = ? AND t.deleted_at IS NULL
    ORDER BY r.remind_at ASC, r.id ASC`),
  remindersForProjectUser: db.prepare(`
    SELECT r.* FROM task_reminders r
    JOIN tasks t ON t.id = r.task_id
    WHERE t.project_id = ? AND r.user_id = ? AND t.deleted_at IS NULL
    ORDER BY r.remind_at ASC, r.id ASC`),
  reminderById: db.prepare("SELECT * FROM task_reminders WHERE id = ?"),
  pendingRemindersDue: db.prepare(`
    SELECT r.*, t.project_id, t.title, t.due_date, t.due_time
    FROM task_reminders r
    JOIN tasks t ON t.id = r.task_id
    JOIN project_members m ON m.project_id = t.project_id AND m.user_id = r.user_id
    WHERE r.sent_at IS NULL AND r.remind_at <= ? AND t.done = 0 AND t.deleted_at IS NULL
    ORDER BY r.remind_at ASC
    LIMIT 100`),
  userByName: db.prepare("SELECT * FROM users WHERE username = ?"),
  mcpOpRecall: db.prepare("SELECT response_json FROM mcp_idempotency_keys WHERE user_id = ? AND op_key = ?"),
  mcpOpRemember: db.prepare("INSERT OR IGNORE INTO mcp_idempotency_keys (op_key, user_id, response_json, created_at) VALUES (?, ?, ?, ?)"),
  // "Your people": everyone sharing a project with ?1, most recently connected first
  // (the latest joined_at of either side across the projects you share), minus the members of project ?2
  // (the project being shared, so people who already have access don't use up the 8 slots).
  people: db.prepare(`
    SELECT ${PROFILE_COLS}, COUNT(*) AS sharedProjects, MAX(MAX(me.joined_at, them.joined_at)) AS recent
    FROM project_members me
    JOIN project_members them ON them.project_id = me.project_id AND them.user_id != me.user_id
    JOIN users u ON u.id = them.user_id
    LEFT JOIN avatars a ON a.user_id = u.id
    WHERE me.user_id = ?1
      AND u.id NOT IN (SELECT user_id FROM project_members WHERE project_id = ?2)
    GROUP BY u.id
    ORDER BY recent DESC, u.username
    LIMIT 8`),
  // Username search for ?1: fuzzy substring (?2 = "%frag%", ?3 = "frag%") only on people you already
  // share a project with, plus exact (case-insensitive) match (?4 = "frag") for strangers so nobody can
  // enumerate usernames across the platform.
  searchUsers: db.prepare(`
    SELECT ${PROFILE_COLS},
      (SELECT COUNT(*) FROM project_members me JOIN project_members them ON them.project_id = me.project_id
       WHERE me.user_id = ?1 AND them.user_id = u.id) AS sharedProjects
    FROM users u
    LEFT JOIN avatars a ON a.user_id = u.id
    WHERE u.id != ?1 AND (
      (u.username LIKE ?2 ESCAPE '\\' AND EXISTS (
        SELECT 1 FROM project_members me JOIN project_members them ON them.project_id = me.project_id
        WHERE me.user_id = ?1 AND them.user_id = u.id
      ))
      OR u.username = ?4
    )
    ORDER BY (u.username = ?4) DESC, (u.username LIKE ?3 ESCAPE '\\') DESC, (sharedProjects > 0) DESC, u.username
    LIMIT 8`),
  prefsForUser: db.prepare(`
    SELECT p.* FROM project_prefs p
    JOIN project_members m ON m.project_id = p.project_id AND m.user_id = p.user_id
    WHERE p.user_id = ?`),
  peerIds: db.prepare(`
    SELECT DISTINCT them.user_id
    FROM project_members me
    JOIN project_members them ON them.project_id = me.project_id
    WHERE me.user_id = ? AND them.user_id != ?`),
};

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, "\\$&");
}

function toProfile(r: ProfileRow): Profile {
  return { id: r.id, username: r.username, displayName: r.display_name, avatarVersion: r.avatar_version };
}

function getMe(userId: number): Me {
  const r = one<ProfileRow & { super_admin: number; is_guest: 0 | 1; email: string | null; default_completed: CompletedMode; start_view: StartView; timezone: string | null; tag_colors: string }>(q.me, userId);
  if (!r) throw new HttpError(401, "Not signed in");
  return {
    ...toProfile(r),
    ...(r.super_admin ? { superAdmin: true as const } : {}),
    guest: r.is_guest === 1,
    email: r.email,
    defaultCompleted: r.default_completed,
    startView: r.start_view,
    timezone: r.timezone ?? null,
    ...tagColorFields(r.tag_colors),
  };
}

/** Everything in Me except the private fields, i.e. what peers may see. */
function profileOf(me: Me): Profile {
  return { id: me.id, username: me.username, displayName: me.displayName, avatarVersion: me.avatarVersion };
}

function toReminder(r: TaskReminderRow): TaskReminder {
  return { id: r.id, taskId: r.task_id, offsetMinutes: r.offset_minutes, remindAt: r.remind_at, sentAt: r.sent_at };
}

function groupSubtasks(rows: SubtaskRow[]): Map<number, Subtask[]> {
  const map = new Map<number, Subtask[]>();
  for (const r of rows) {
    const arr = map.get(r.task_id) ?? [];
    arr.push(toSubtask(r));
    map.set(r.task_id, arr);
  }
  return map;
}

function groupReminders(rows: TaskReminderRow[]): Map<number, TaskReminder[]> {
  const map = new Map<number, TaskReminder[]>();
  for (const r of rows) {
    const arr = map.get(r.task_id) ?? [];
    arr.push(toReminder(r));
    map.set(r.task_id, arr);
  }
  return map;
}

function toTask(
  t: TaskRow,
  forUserId?: number,
  preloaded?: { subtasks?: Map<number, Subtask[]>; reminders?: Map<number, TaskReminder[]> | undefined },
): Task {
  const subtasks = preloaded?.subtasks
    ? (preloaded.subtasks.get(t.id) ?? [])
    : all<SubtaskRow>(q.subtasksForTask, t.id).map(toSubtask);
  const reminders = preloaded?.reminders
    ? (preloaded.reminders.get(t.id) ?? [])
    : forUserId !== undefined
      ? all<TaskReminderRow>(q.remindersForTaskUser, t.id, forUserId).map(toReminder)
      : [];
  const prio = isOneOf(TASK_PRIORITIES, t.priority) ? t.priority : 0;
  return {
    id: t.id,
    projectId: t.project_id,
    title: t.title,
    done: t.done === 1,
    position: t.position,
    dueDate: t.due_date,
    dueTime: t.due_time ?? null,
    dueTz: t.due_tz ?? null,
    priority: prio,
    recurrence: parseStoredRecurrence(t.recurrence ?? null),
    subtasks,
    reminders,
    assignedTo: t.assigned_to,
    noteId: t.note_id,
    ...tagFields(t.tags),
    createdBy: t.created_by,
    completedBy: t.completed_by,
    createdVia: t.created_via_name ?? null,
    completedVia: t.completed_via_name ?? null,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  };
}

/** The one place a project row becomes a `Project` (snapshot, events, export, responses). */
function toProject(l: ProjectRow, position: number, members: Profile[]): Project {
  return {
    id: l.id, name: l.name, description: l.description ?? null, icon: l.icon, color: l.color, cover: l.cover ?? null, invitePolicy: l.invite_policy,
    ownerId: l.owner_id, position, members, ...tagColorFields(l.tag_colors),
  };
}

function getProject(id: number, forUserId?: number): Project {
  const l = one<ProjectRow>(q.project, id);
  if (!l) throw new HttpError(404, "Project not found");
  const members = all<ProfileRow>(q.members, id).map(toProfile);
  const posRow = forUserId === undefined ? undefined : one<{ position: number }>(q.projectPosition, id, forUserId);
  return toProject(l, posRow?.position ?? l.created_at, members);
}

function tasksOf(projectId: number, forUserId?: number): Task[] {
  const rows = all<TaskRow>(q.tasksForProject, projectId);
  if (rows.length === 0) return [];
  const subtasks = groupSubtasks(all<SubtaskRow>(q.subtasksForProject, projectId));
  const reminders = forUserId !== undefined ? groupReminders(all<TaskReminderRow>(q.remindersForProjectUser, projectId, forUserId)) : undefined;
  return rows.map((r) => toTask(r, forUserId, { subtasks, reminders }));
}

// ---------- realtime (Server-Sent Events) ----------
// In-memory fan-out with per-user sequence buffer for Last-Event-ID replay.

/** `end()` unregisters the stream synchronously (so no event is written after it) and closes it. */
type Stream = { res: ServerResponse; user: SessionUser; end: () => void };
type BufferedEvent = { seq: number; projectId: number | null; type: ServerEventName; payload: string };
const streams = new Map<number, Set<Stream>>();
const eventHistory = new Map<number, BufferedEvent[]>();
const HISTORY_LIMIT = 100;
let eventSeq = 0;

function projectIdOfEvent<K extends ServerEventName>(type: K, data: ServerEvents[K]): number | null {
  if (type === "task") return (data as ServerEvents["task"]).task.projectId;
  if (type === "tasks-batch") return (data as ServerEvents["tasks-batch"]).projectId;
  if (type === "task-removed") return (data as ServerEvents["task-removed"]).projectId;
  if (type === "tasks-removed") return (data as ServerEvents["tasks-removed"]).projectId;
  if (type === "project") return (data as ServerEvents["project"]).project.id;
  if (type === "project-removed") return (data as ServerEvents["project-removed"]).projectId;
  if (type === "prefs") return (data as ServerEvents["prefs"]).projectId;
  if (type === "project-seen") return (data as ServerEvents["project-seen"]).projectId;
  if (type === "reminder") return (data as ServerEvents["reminder"]).projectId;
  if (type === "note") return (data as ServerEvents["note"]).note.projectId;
  // They all carry a projectId, null for private ones.
  if (type === "note-removed" || type === "note-comments-changed" || type === "image-board") return (data as { projectId: number | null }).projectId;
  return null;
}

function eventAllowedForStream(s: { allowedProjectIds: ReadonlySet<number> | null; tokenId: number | null }, type: ServerEventName, projectId: number | null): boolean {
  if (type === "views") return s.tokenId === null;
  if (!s.allowedProjectIds) return true;
  if (type === "projects-order") return false;
  // Private notes and images belong to no project, so a token restricted to some projects never sees them.
  if ((type === "note" || type === "note-removed" || type === "note-comments-changed" || type === "image-board") && projectId === null) return false;
  if (projectId !== null) return s.allowedProjectIds.has(projectId);
  return true;
}

function sendTo<K extends ServerEventName>(userIds: number[], type: K, data: ServerEvents[K]): void {
  const seq = ++eventSeq;
  const projectId = projectIdOfEvent(type, data);
  const payload = `id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const uid of userIds) {
    const hist = eventHistory.get(uid) ?? [];
    hist.push({ seq, projectId, type, payload });
    if (hist.length > HISTORY_LIMIT) hist.splice(0, hist.length - HISTORY_LIMIT);
    eventHistory.set(uid, hist);
    for (const s of streams.get(uid) ?? []) {
      if (eventAllowedForStream(s.user, type, projectId)) s.res.write(payload);
    }
  }
}

function broadcast<K extends ServerEventName>(projectId: number, type: K, data: ServerEvents[K]): void {
  sendTo(memberIds(projectId), type, data);
  syncNotesAfterTaskEvent(type, data);
}

/** Every task change ends in one of these events, so it's where checkbox lines in notes catch up. */
function syncNotesAfterTaskEvent<K extends ServerEventName>(type: K, data: ServerEvents[K]): void {
  if (type === "task") syncNotesForTasks([(data as ServerEvents["task"]).task.id]);
  else if (type === "tasks-batch") syncNotesForTasks((data as ServerEvents["tasks-batch"]).tasks.map((t) => t.id));
  else if (type === "task-removed") syncNotesForTasks([(data as ServerEvents["task-removed"]).taskId]);
  else if (type === "tasks-removed") syncNotesForTasks((data as ServerEvents["tasks-removed"]).taskIds);
}

/** Sends a task event to every project member, attaching only each member's own personal reminders. */
function broadcastTaskRow(projectId: number, row: TaskRow, recipients = memberIds(projectId)): void {
  const subtasks = groupSubtasks(all<SubtaskRow>(q.subtasksForTask, row.id));
  for (const uid of recipients) {
    sendTo([uid], "task", { task: toTask(row, uid, { subtasks }) });
  }
  syncNotesForTasks([row.id]);
}

/** Sends a tasks-batch event to every project member, attaching only each member's own personal reminders. */
function broadcastTaskRows(projectId: number, rows: TaskRow[], recipients = memberIds(projectId)): void {
  if (rows.length === 0) return;
  const subtasks = groupSubtasks(all<SubtaskRow>(q.subtasksForProject, projectId));
  for (const uid of recipients) {
    const reminders = groupReminders(all<TaskReminderRow>(q.remindersForProjectUser, projectId, uid));
    sendTo([uid], "tasks-batch", { projectId, tasks: rows.map((r) => toTask(r, uid, { subtasks, reminders })) });
  }
  syncNotesForTasks(rows.map((r) => r.id));
}

function peersOf(userId: number): number[] {
  return all<{ user_id: number }>(q.peerIds, userId, userId).map((r) => r.user_id);
}

/** Ends the open SSE streams of these signed-out sessions (by session token). */
function endSessionStreams(userId: number, tokens: Iterable<string>): void {
  const set = new Set(tokens);
  set.delete(""); // API-token streams aren't sessions
  if (set.size === 0) return;
  for (const s of [...(streams.get(userId) ?? [])]) if (s.user.via === "session" && set.has(s.user.token)) s.end();
}

/** Ends any open SSE streams authenticated with a revoked API token. */
function endTokenStreams(userId: number, tokenId: number): void {
  for (const s of [...(streams.get(userId) ?? [])]) if (s.user.tokenId === tokenId) s.end();
}

function endTokenStreamsByIds(userId: number, tokenIds: number[]): void {
  const set = new Set(tokenIds);
  for (const s of [...(streams.get(userId) ?? [])]) if (s.user.tokenId !== null && set.has(s.user.tokenId)) s.end();
}

/** A profile changed: tell everyone who shares a project with this user, and their own devices. */
function announceProfile(me: Me): void {
  sendTo([me.id, ...peersOf(me.id)], "user", { user: profileOf(me) });
}

/** The account changed: only this user's own devices get the private `Me`. */
function announceMe(me: Me): void {
  sendTo([me.id], "me", { me });
}

function sameProfile(a: Profile, b: Profile): boolean {
  return a.username === b.username && a.displayName === b.displayName && a.avatarVersion === b.avatarVersion;
}

/** Sends `user` (if the public profile changed) and `me` (if anything changed) after an account write. */
function announceAccountChange(before: Me, after: Me): void {
  if (!sameProfile(before, after)) announceProfile(after);
  if (JSON.stringify(before) !== JSON.stringify(after)) announceMe(after);
}

function openStream(req: IncomingMessage, res: ServerResponse, user: SessionUser): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write("retry: 2000\n\n");
  const lastId = Number(req.headers["last-event-id"]);
  if (Number.isInteger(lastId) && lastId > 0) {
    const hist = eventHistory.get(user.id) ?? [];
    for (const ev of hist) {
      if (ev.seq > lastId && eventAllowedForStream(user, ev.type, ev.projectId)) res.write(ev.payload);
    }
  }
  const wasOnline = (streams.get(user.id)?.size ?? 0) > 0;
  const set = streams.get(user.id) ?? new Set<Stream>();
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  // Runs once, whether the client went away or the server ended the stream (sign-out, revoked session).
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    set.delete(entry);
    if (set.size === 0) {
      if (streams.get(user.id) === set) streams.delete(user.id);
      const peers = peersOf(user.id);
      if (peers.length > 0) sendTo(peers, "presence", { userId: user.id, online: false });
    }
  };
  const entry: Stream = { res, user, end: () => { cleanup(); res.end(); } };
  res.on("close", cleanup);
  streams.set(user.id, set.add(entry));
  if (!wasOnline) {
    const peers = peersOf(user.id);
    if (peers.length > 0) sendTo(peers, "presence", { userId: user.id, online: true });
  }
}

/** Runs a write, turning a lost race on a unique username/email into 409 instead of 500. */
function uniqueWrite<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("UNIQUE constraint failed: users.username")) throw new HttpError(409, "Username is taken");
    if (msg.includes("UNIQUE constraint failed: users.email")) throw new HttpError(409, "Email is already in use");
    throw err;
  }
}

type DueReminderRow = TaskReminderRow & {
  project_id: number;
  title: string;
  due_date: string | null;
  due_time: string | null;
};

function processDueReminders(): void {
  const now = Date.now();
  const due = all<DueReminderRow>(q.pendingRemindersDue, now);
  if (due.length === 0) return;
  const markSent = db.prepare("UPDATE task_reminders SET sent_at = ? WHERE id = ? AND sent_at IS NULL");
  for (const r of due) {
    const info = markSent.run(now, r.id);
    if (info.changes === 0) continue;
    sendTo([r.user_id], "reminder", {
      reminderId: r.id,
      taskId: r.task_id,
      projectId: r.project_id,
      title: r.title,
      dueDate: r.due_date,
      dueTime: r.due_time,
      remindAt: r.remind_at,
    });
    const projectRow = one<ProjectRow>(q.project, r.project_id);
    const body = r.due_time ? `${r.title} (${r.due_time})` : r.title;
    notifyReminderPush(r.user_id, {
      title: projectRow ? `Reminder · ${projectRow.name}` : "Reminder · A1 Todo",
      body,
      projectId: r.project_id,
    });
  }
}
// How often due reminders go out. Tests shorten it (REMINDER_CHECK_MS) so they don't sit out the 15 s.
const REMINDER_CHECK_MS = Math.max(50, Number(process.env["REMINDER_CHECK_MS"]) || 15_000);
setInterval(processDueReminders, REMINDER_CHECK_MS).unref();

// ---------- routes ----------

function startSession(req: IncomingMessage, res: ServerResponse, userId: number): void {
  const token = randomBytes(32).toString("base64url");
  const userAgent = (req.headers["user-agent"] ?? "").slice(0, 300) || null;
  const now = Date.now();
  db.prepare("INSERT INTO sessions (token, user_id, created_at, user_agent, last_used_at) VALUES (?, ?, ?, ?, ?)")
    .run(token, userId, now, userAgent, now);
  json(res, 200, { ok: true }, { "Set-Cookie": sessionCookie(req, token, SESSION_DAYS * 86400) });
}

publicRoute("POST", "/api/signup", async (req, res) => {
  checkRateLimit(`signup:ip:${clientIp(req)}`, 50, 15 * 60_000);
  const body = await readJson(req);
  const username = parseUsername(body["username"]);
  const password = parsePassword(body["password"], "Password");
  if (q.userByName.get(username)) throw new HttpError(409, "Username is taken");
  const hash = await hashPassword(password);
  const userId = uniqueWrite(() =>
    tx(() => Number(db.prepare("INSERT INTO users (id, username, password_hash, default_completed, created_at) VALUES (?, ?, ?, ?, ?)").run(nextUserId(), username, hash, DEFAULT_COMPLETED_MODE, Date.now()).lastInsertRowid)));
  createProject(userId, starterProject);
  startSession(req, res, userId);
});

// One-click guest account: a random guest_xxxxxxxx user with no password, signed in right away.
// It's a normal user otherwise (can share, be invited), so it can be upgraded in place (POST /api/me/upgrade).
// It starts without projects.
publicRoute("POST", "/api/guest", (req, res) => {
  checkRateLimit(`guest:ip:${clientIp(req)}`, 20, 60 * 60_000);
  const userId = tx(() => {
    let username = "";
    do username = GUEST_PREFIX + randomBytes(4).toString("hex");
    while (q.userByName.get(username));
    const now = Date.now();
    const { lastInsertRowid } = db
      .prepare("INSERT INTO users (id, username, password_hash, is_guest, default_completed, created_at) VALUES (?, ?, '', 1, ?, ?)")
      .run(nextUserId(), username, DEFAULT_COMPLETED_MODE, now);
    return Number(lastInsertRowid);
  });
  startSession(req, res, userId);
});

publicRoute("POST", "/api/login", async (req, res) => {
  const ip = clientIp(req);
  checkRateLimit(`login:ip:${ip}`, 60, 5 * 60_000);
  const body = await readJson(req);
  const rawUsername = String(body["username"] ?? "").trim();
  checkRateLimit(`login:user:${ip}:${rawUsername.toLowerCase()}`, 10, 5 * 60_000);
  // Also per account across all IPs, so rotating addresses doesn't allow unlimited guesses.
  checkRateLimit(`login:account:${rawUsername.toLowerCase()}`, 30, 15 * 60_000);
  const row = one<UserRow>(q.userByName, rawUsername);
  if (!row || !(await verifyPassword(String(body["password"] ?? ""), row.password_hash))) {
    throw new HttpError(401, "Wrong username or password");
  }
  if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND suspended = 0").get(row.id)) throw new HttpError(403, "Account suspended");
  startSession(req, res, row.id);
});

sessionRoute("POST", "/api/logout", (req, res, { user }) => {
  // A guest has no password, so once signed out nobody can get back in: delete the account now
  // (projects shared with others pass to them, like any account deletion) instead of leaving it for
  // the inactive-guest cleanup.
  if (user.guest) {
    deleteUser(user.id);
  } else {
    db.prepare("DELETE FROM sessions WHERE token = ?").run(user.token);
    endSessionStreams(user.id, [user.token]);
  }
  json(res, 200, { ok: true }, { "Set-Cookie": sessionCookie(req, "", 0) });
});

// Full snapshot: loaded on start and after reconnect using 3 JOIN queries (no N+1).
route("GET", "/api/state", (_req, res, { user }) => {
  const projectRows = all<ProjectRow & { position: number; last_seen_at: number }>(q.stateProjects, user.id)
    .filter((l) => isProjectAllowed(user, l.id));
  const me = getMe(user.id);
  const membersByProject = new Map<number, Profile[]>();
  const users: Record<number, Profile> = { [me.id]: profileOf(me) };
  for (const m of all<ProfileRow & { project_id: number }>(q.stateMembers, user.id)) {
    if (!isProjectAllowed(user, m.project_id)) continue;
    const profile = users[m.id] ?? toProfile(m);
    const arr = membersByProject.get(m.project_id) ?? [];
    arr.push(profile);
    membersByProject.set(m.project_id, arr);
    users[m.id] = profile;
  }
  const projects: Project[] = projectRows.map((l) => toProject(l, l.position, membersByProject.get(l.id) ?? []));
  const subtasksByTask = groupSubtasks(all<SubtaskRow>(q.subtasksForUser, user.id));
  const remindersByTask = groupReminders(all<TaskReminderRow>(q.remindersForUser, user.id));
  const tasks = all<TaskRow>(q.stateTasks, user.id)
    .filter((t) => isProjectAllowed(user, t.project_id))
    .map((t) => toTask(t, user.id, { subtasks: subtasksByTask, reminders: remindersByTask }));
  const notes = notesVisibleTo(user).map(toNoteMeta);
  // Resolve historical usernames (e.g. former members referenced by createdBy/completedBy/assignedTo).
  const missingIds = new Set<number>();
  for (const uid of [...tasks.flatMap((t) => [t.createdBy, t.completedBy, t.assignedTo]), ...notes.flatMap((n) => [n.createdBy, n.updatedBy])]) {
    if (uid !== null && !(uid in users)) missingIds.add(uid);
  }
  if (missingIds.size > 0) {
    const placeholders = [...missingIds].map(() => "?").join(",");
    for (const u of all<ProfileRow>(
      db.prepare(`SELECT ${PROFILE_COLS} FROM users u LEFT JOIN avatars a ON a.user_id = u.id WHERE u.id IN (${placeholders})`),
      ...missingIds,
    )) {
      users[u.id] = toProfile(u);
    }
  }
  const lastSeen: Record<number, number> = Object.fromEntries(projectRows.map((l) => [l.id, l.last_seen_at]));
  const onlineUserIds = peersOf(user.id).filter((uid) => (streams.get(uid)?.size ?? 0) > 0);
  const snapshot: Snapshot = {
    user: me,
    projects,
    tasks,
    notes,
    prefs: Object.fromEntries(
      all<ProjectPrefsRow>(q.prefsForUser, user.id)
        .filter((p) => isProjectAllowed(user, p.project_id))
        .map((p) => [p.project_id, formatPrefs(p)]),
    ),
    users,
    lastSeen,
    views: user.via === "session" ? viewsOf(user.id) : [],
    onlineUserIds,
  };
  json(res, 200, snapshot);
}, { scope: "read" });

// ---------- account: profile, avatar, password, guest upgrade, sessions ----------

function requireAdmin(user: SessionUser): void {
  if (user.via !== "session" || !db.prepare("SELECT 1 FROM users WHERE id = ? AND super_admin = 1 AND suspended = 0").get(user.id)) {
    throw new HttpError(403, "Administrator access required");
  }
}

function protectLastAdmin(id: number): void {
  if (db.prepare(`SELECT 1 FROM users WHERE id = ? AND super_admin = 1 AND suspended = 0
    AND NOT EXISTS (SELECT 1 FROM users WHERE id != ? AND super_admin = 1 AND suspended = 0)`).get(id, id)) {
    throw new HttpError(409, "At least one active administrator is required");
  }
}

function auditAdmin(actorId: number, targetId: number, action: AdminAction): void {
  db.prepare(`INSERT INTO admin_audit (actor_id, target_id, target_name, action, created_at)
    VALUES (?, ?, (SELECT username FROM users WHERE id = ?), ?, ?)`).run(actorId, targetId, targetId, action, Date.now());
}

sessionRoute("GET", "/api/admin/audit", (_req, res, { user, query }) => {
  requireAdmin(user);
  const page = Number(query.get("page") ?? 0);
  if (!Number.isSafeInteger(page) || page < 0 || page > 1e7) throw new HttpError(400, "Invalid page");
  const rows = db.prepare(`
    SELECT a.id, a.action, a.created_at AS createdAt, a.actor_id AS actorId, actor.username AS actorName,
      a.target_id AS targetId, COALESCE(target.username, a.target_name) AS targetName, target.id IS NULL AS targetDeleted
    FROM admin_audit a LEFT JOIN users actor ON actor.id = a.actor_id LEFT JOIN users target ON target.id = a.target_id
    ORDER BY a.created_at DESC, a.id DESC LIMIT 21 OFFSET ?
  `).all(page * 20) as AdminAuditEntry[];
  json(res, 200, { entries: rows.slice(0, 20), more: rows.length > 20 }, { "Cache-Control": "no-store" });
});

sessionRoute("GET", "/api/admin/summary", (_req, res, { user, query }) => {
  requireAdmin(user);
  const days = Number(query.get("days") ?? 7);
  if (days !== 7 && days !== 30) throw new HttpError(400, "Invalid period");
  const history = db.prepare(`
    WITH RECURSIVE dates(day) AS (SELECT date('now', ?) UNION ALL SELECT date(day, '+1 day') FROM dates WHERE day < date('now'))
    SELECT dates.day, SUM(CASE WHEN kind = 'users' THEN total ELSE 0 END) AS users,
      SUM(CASE WHEN kind = 'tasks' THEN total ELSE 0 END) AS tasks,
      SUM(CASE WHEN kind = 'notes' THEN total ELSE 0 END) AS notes
    FROM dates LEFT JOIN daily_creations USING(day) GROUP BY dates.day ORDER BY dates.day
  `).all(`-${days - 1} days`);
  const counts = db.prepare(`
    SELECT * FROM
      (SELECT COUNT(*) AS users, COUNT(*) FILTER (WHERE is_guest = 1) AS guests FROM users),
      (SELECT COUNT(*) AS tasks, COUNT(*) FILTER (WHERE done = 0) AS openTasks FROM tasks WHERE deleted_at IS NULL),
      (SELECT COUNT(*) AS notes, COUNT(project_id) AS projectNotes FROM notes WHERE deleted_at IS NULL)
  `).get()!;
  const { users, tasks, notes, guests, openTasks, projectNotes } = counts;
  const totals = { users, tasks, notes };
  const breakdown = { guests, openTasks, projectNotes };
  const config = db.prepare("SELECT value FROM server_config WHERE key = 'metrics_started'").get();
  json(res, 200, { totals, breakdown, history, metricsStarted: Number(config?.["value"]) }, { "Cache-Control": "no-store" });
});

// Guests have no login password. Include credentials that can still issue a new access token.
const orphanGuestCondition = `u.is_guest = 1 AND u.super_admin = 0
  AND NOT EXISTS (SELECT 1 FROM sessions WHERE user_id = u.id AND COALESCE(last_used_at, created_at) >= $sessionCutoff)
  AND NOT EXISTS (SELECT 1 FROM api_tokens WHERE user_id = u.id AND (expires_at IS NULL OR expires_at > $now))
  AND NOT EXISTS (SELECT 1 FROM oauth_refresh_tokens WHERE user_id = u.id AND expires_at > $now AND revoked_at IS NULL AND replaced_by_id IS NULL)
  AND NOT EXISTS (SELECT 1 FROM oauth_codes WHERE user_id = u.id AND expires_at > $now AND used_at IS NULL)`;

function guestAccessWindow() {
  const now = Date.now();
  return { now, sessionCutoff: now - SESSION_DAYS * 864e5 };
}

const ADMIN_USER_FILTERS = ["all", "registered", "guests", "orphans", "suspended", "admins"] as const;

sessionRoute("GET", "/api/admin/users", (_req, res, { user, query }) => {
  requireAdmin(user);
  const page = Number(query.get("page") ?? 0);
  if (!Number.isSafeInteger(page) || page < 0 || page > 1e7) throw new HttpError(400, "Invalid page");
  const filter = query.get("filter") ?? "all";
  if (!(ADMIN_USER_FILTERS as readonly string[]).includes(filter)) throw new HttpError(400, "Invalid filter");
  const where = `(instr(lower(u.username), $term) OR instr(lower(u.email), $term)) AND CASE $filter
    WHEN 'registered' THEN u.is_guest = 0 WHEN 'guests' THEN u.is_guest = 1 WHEN 'orphans' THEN (${orphanGuestCondition})
    WHEN 'suspended' THEN u.suspended = 1 WHEN 'admins' THEN u.super_admin = 1 ELSE 1 END`;
  const params = { ...guestAccessWindow(), term: (query.get("q") ?? "").trim().toLowerCase(), filter };
  const rows = db.prepare(`
    WITH page AS MATERIALIZED (
      SELECT u.id, u.username, u.email, u.created_at, u.is_guest, u.super_admin, u.suspended,
        (${orphanGuestCondition}) AS orphan
      FROM users u WHERE ${where}
      ORDER BY u.created_at DESC, u.id DESC LIMIT 10 OFFSET $offset
    )
    SELECT page.*,
      (SELECT COUNT(*) FROM project_members WHERE user_id = page.id) AS projectCount,
      (SELECT COUNT(*) FROM tasks t JOIN project_members m ON m.project_id = t.project_id
        WHERE m.user_id = page.id AND t.deleted_at IS NULL) AS taskCount,
      (SELECT COUNT(*) FROM notes WHERE deleted_at IS NULL AND (owner_id = page.id OR
        project_id IN (SELECT project_id FROM project_members WHERE user_id = page.id))) AS noteCount,
      MAX(COALESCE((SELECT MAX(COALESCE(last_used_at, created_at)) FROM sessions WHERE user_id = page.id), 0),
        COALESCE((SELECT MAX(last_used_at) FROM api_tokens WHERE user_id = page.id), 0)) AS lastActiveAt
    FROM page ORDER BY created_at DESC, id DESC
  `).all({ ...params, offset: page * 10 }) as AdminUser[];
  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM users u WHERE ${where}`).get(params) as { total: number };
  for (const row of rows) row.lastActiveAt ||= null;
  json(res, 200, { users: rows, total, more: (page + 1) * 10 < total }, { "Cache-Control": "no-store" });
});

const ADMIN_ACTIONS = ["promote", "demote", "suspend", "reactivate", "revoke", "deleteOrphan"] as const satisfies readonly AdminAction[];

function parseAdminAction(value: unknown): AdminAction {
  if (!isOneOf(ADMIN_ACTIONS, value)) throw new HttpError(400, "Unknown action");
  return value;
}

/** Applies one administrator action to one account, audits it, and tells open clients. Throws HttpError when not allowed. */
function applyAdminAction(actorId: number, id: number, action: AdminAction): void {
  if (action === "deleteOrphan") {
    if (!deleteUser(id, { orphanDeletionBy: actorId })) throw new HttpError(404, "User not found");
    return;
  }
  tx(() => {
    const target = db.prepare("SELECT is_guest, suspended FROM users WHERE id = ?").get(id);
    if (!target) throw new HttpError(404, "User not found");
    if (target["is_guest"]) throw new HttpError(409, "Guest accounts must be upgraded first");
    if (action === "suspend" || action === "demote") protectLastAdmin(id);
    switch (action) {
      case "promote":
        if (target["suspended"]) throw new HttpError(409, "Account suspended");
        db.prepare("UPDATE users SET super_admin = 1 WHERE id = ?").run(id);
        break;
      case "demote":
        db.prepare("UPDATE users SET super_admin = 0 WHERE id = ?").run(id);
        break;
      case "reactivate":
        db.prepare("UPDATE users SET suspended = 0 WHERE id = ?").run(id);
        break;
      case "suspend":
        db.prepare("UPDATE users SET suspended = 1 WHERE id = ?").run(id);
        for (const table of ["api_tokens", "oauth_codes", "oauth_refresh_tokens", "push_subscriptions", "sessions"]) {
          db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(id);
        }
        break;
      case "revoke":
        db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
        break;
    }
    auditAdmin(actorId, id, action);
  });
  if (action === "promote" || action === "demote") announceMe(getMe(id));
  if (action === "suspend" || action === "revoke") {
    for (const stream of [...(streams.get(id) ?? [])]) {
      if (action === "suspend" || stream.user.via === "session") stream.end();
    }
  }
}

sessionRoute("POST", "/api/admin/users/:id", async (req, res, { user, params }) => {
  const body = await readJson(req);
  requireAdmin(user);
  applyAdminAction(user.id, Number(params["id"]), parseAdminAction(body["action"]));
  json(res, 200, { ok: true });
});

// Each account succeeds or fails on its own (e.g. the last administrator stays protected), so one refusal doesn't block the rest.
sessionRoute("POST", "/api/admin/bulk", async (req, res, { user }) => {
  const body = await readJson(req);
  requireAdmin(user);
  const action = parseAdminAction(body["action"]);
  const ids = body["ids"];
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100 || !ids.every(Number.isSafeInteger) || new Set(ids).size !== ids.length) {
    throw new HttpError(400, "ids must be 1 to 100 distinct account IDs");
  }
  const results: AdminBulkResult[] = ids.map((id: number) => {
    try {
      applyAdminAction(user.id, id, action);
      return { id, ok: true };
    } catch (err) {
      if (!(err instanceof HttpError)) throw err;
      return { id, ok: false, error: err.message };
    }
  });
  json(res, 200, { results });
});

route("GET", "/api/me", (_req, res, { user }) => {
  json(res, 200, getMe(user.id));
}, { scope: "read" });

sessionRoute("PATCH", "/api/me", async (req, res, { user }) => {
  const body = await readJson(req);
  const before = getMe(user.id);
  const sets: string[] = [];
  const values: (string | null)[] = [];
  if (body["username"] !== undefined) {
    if (before.guest) throw new HttpError(400, "Guests need to create an account (upgrade) before choosing a username");
    const username = parseUsername(body["username"]);
    if (q.usernameTaken.get(username, user.id)) throw new HttpError(409, "Username is taken");
    sets.push("username = ?");
    values.push(username);
  }
  if (body["displayName"] !== undefined) {
    sets.push("display_name = ?");
    values.push(parseDisplayName(body["displayName"]));
  }
  if (body["email"] !== undefined) {
    if (before.guest) throw new HttpError(400, "Guests need to create an account (upgrade) before adding an email");
    const email = parseEmail(body["email"]);
    if (email !== null && q.emailTaken.get(email, user.id)) throw new HttpError(409, "Email is already in use");
    sets.push("email = ?");
    values.push(email);
  }
  const { defaultCompleted, startView } = body;
  if (defaultCompleted !== undefined) {
    if (!isOneOf(COMPLETED_MODES, defaultCompleted)) {
      throw new HttpError(400, `defaultCompleted must be one of: ${COMPLETED_MODES.join(", ")}`);
    }
    sets.push("default_completed = ?");
    values.push(defaultCompleted);
  }
  if (startView !== undefined) {
    if (!isOneOf(START_VIEWS, startView)) throw new HttpError(400, `startView must be one of: ${START_VIEWS.join(", ")}`);
    sets.push("start_view = ?");
    values.push(startView);
  }
  if (body["timezone"] !== undefined) {
    sets.push("timezone = ?");
    values.push(parseDueTz(body["timezone"]));
  }
  if (sets.length > 0) {
    uniqueWrite(() => db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).run(...values, user.id));
  }
  const after = getMe(user.id);
  announceAccountChange(before, after);
  json(res, 200, after);
});

sessionRoute("PUT", "/api/me/avatar", async (req, res, { user }) => {
  const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (!isOneOf(AVATAR_TYPES, type)) {
    throw new HttpError(415, `Photo must be one of: ${AVATAR_TYPES.join(", ")}`);
  }
  const image = await readRaw(req, AVATAR_MAX_BYTES);
  if (!matchesMagic(type, image)) throw new HttpError(415, `The file isn't a valid ${type} image`);
  const before = getMe(user.id);
  // Versions only grow, even across delete + re-upload, so an old immutable-cached URL never shows a new photo.
  q.upsertAvatar.run(user.id, image, type, Math.max(Date.now(), (before.avatarVersion ?? 0) + 1));
  const after = getMe(user.id);
  announceAccountChange(before, after);
  json(res, 200, after);
});

sessionRoute("DELETE", "/api/me/avatar", (_req, res, { user }) => {
  const before = getMe(user.id);
  q.deleteAvatar.run(user.id);
  const after = getMe(user.id);
  announceAccountChange(before, after);
  json(res, 200, after);
});

sessionRoute("GET", "/api/users/:id/avatar", (_req, res, { user, params }) => {
  const ownerId = Number(params["id"]);
  // Only you and people you share a project with (the people who see your profile) get your photo.
  // Others get the same 404 as "no photo", so ids can't be probed.
  const visible = ownerId === user.id || q.sharesProject.get(user.id, ownerId);
  const row = visible ? one<{ image: Uint8Array; mime: string }>(q.avatar, ownerId) : undefined;
  if (!row) throw new HttpError(404, "No photo");
  res.writeHead(200, {
    "Content-Type": row.mime,
    "Content-Length": String(row.image.byteLength),
    // The URL carries ?v=<version>, so a given URL's bytes never change. Private: it needs a
    // session, so a CDN in front must not store it and hand it to others.
    "Cache-Control": "private, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'",
  });
  res.end(row.image);
});

sessionRoute("POST", "/api/me/temporary-password", (_req, res, { user }) => {
  checkRateLimit(`temporary-password:${user.id}`, 5, 15 * 60_000);
  if (user.guest) throw new HttpError(400, "Create an account first");
  const password = randomBytes(18).toString("base64url");
  const expiresAt = Date.now() + 60 * 60_000;
  db.prepare(`INSERT INTO temporary_passwords (user_id, session_token, password_hash, expires_at)
    VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET
    session_token = excluded.session_token, password_hash = excluded.password_hash, expires_at = excluded.expires_at`)
    .run(user.id, user.token, sha256Hex(password), expiresAt);
  json(res, 200, { password, expiresAt }, { "Cache-Control": "no-store" });
});

sessionRoute("POST", "/api/me/password", async (req, res, { user }) => {
  checkRateLimit(`password:user:${user.id}`, 10, 5 * 60_000);
  checkRateLimit(`password-day:user:${user.id}`, 50, 24 * 60 * 60_000);
  const body = await readJson(req);
  const row = one<UserRow>(q.userById, user.id)!;
  if (row.is_guest) throw new HttpError(400, "Guests don't have a password yet: create an account instead");
  const newPassword = parsePassword(body["newPassword"], "New password");
  const temporary = one<{ password_hash: string; expires_at: number }>(
    db.prepare("SELECT password_hash, expires_at FROM temporary_passwords WHERE user_id = ? AND session_token = ?"), user.id, user.token);
  const usesTemporary = typeof body["currentPassword"] === "string" && temporary !== undefined && temporary !== null
    && temporary.expires_at > Date.now() && sha256Hex(body["currentPassword"]) === temporary.password_hash;
  if (typeof body["currentPassword"] !== "string" || (!usesTemporary && !(await verifyPassword(body["currentPassword"], row.password_hash)))) {
    throw new HttpError(401, "Current password is wrong or temporary password expired");
  }
  if (newPassword === body["currentPassword"]) throw new HttpError(400, "Choose a different new password");
  const hash = await hashPassword(newPassword);
  const revoked = tx(() => {
    // Revalidate after asynchronous hashing: concurrent changes must not reuse a credential.
    if (one<UserRow>(q.userById, user.id)?.password_hash !== row.password_hash) throw new HttpError(409, "Password changed. Try again");
    if (usesTemporary) {
      const consumed = db.prepare("DELETE FROM temporary_passwords WHERE user_id = ? AND session_token = ? AND password_hash = ? AND expires_at > ?")
        .run(user.id, user.token, temporary.password_hash, Date.now());
      if (!consumed.changes) throw new HttpError(401, "Temporary password expired or already used");
    }
    db.prepare("DELETE FROM temporary_passwords WHERE user_id = ?").run(user.id);
    db.prepare("UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?").run(hash, Date.now(), user.id);
    const tokens = all<{ token: string }>(q.otherSessionTokens, user.id, user.token).map((r) => r.token);
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND token != ?").run(user.id, user.token);
    return tokens;
  });
  endSessionStreams(user.id, revoked);
  announceMe(getMe(user.id));
  json(res, 200, { ok: true, revokedSessions: revoked.length });
});

sessionRoute("POST", "/api/me/upgrade", async (req, res, { user }) => {
  const body = await readJson(req);
  const before = getMe(user.id);
  if (!before.guest) throw new HttpError(400, "This account already has a password");
  const username = parseUsername(body["username"]);
  const password = parsePassword(body["password"], "Password");
  const email = parseEmail(body["email"]);
  if (q.usernameTaken.get(username, user.id)) throw new HttpError(409, "Username is taken");
  if (email !== null && q.emailTaken.get(email, user.id)) throw new HttpError(409, "Email is already in use");
  const hash = await hashPassword(password);
  const { changes } = uniqueWrite(() =>
    db.prepare("UPDATE users SET username = ?, password_hash = ?, email = ?, is_guest = 0, password_changed_at = ? WHERE id = ? AND is_guest = 1")
      .run(username, hash, email, Date.now(), user.id));
  // Two upgrades at once: the first one wins; the second must not report success.
  if (Number(changes) === 0) throw new HttpError(409, "This account was already saved from another device");
  const after = getMe(user.id);
  announceAccountChange(before, after);
  json(res, 200, after);
});

sessionRoute("GET", "/api/me/sessions", (_req, res, { user }) => {
  const rows = all<{ id: number; token: string; user_agent: string | null; created_at: number; last_used_at: number }>(
    q.sessionsForUser, user.id, Date.now() - SESSION_DAYS * 864e5,
  );
  const sessions: SessionInfo[] = rows.map((r) => ({
    id: r.id,
    current: r.token === user.token,
    userAgent: r.user_agent,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at,
  }));
  json(res, 200, { sessions });
});

sessionRoute("DELETE", "/api/me/sessions/:id", (_req, res, { user, params }) => {
  const row = one<{ token: string }>(q.sessionById, Number(params["id"]), user.id);
  if (!row) throw new HttpError(404, "Session not found");
  if (row.token === user.token) throw new HttpError(400, "That's this device: sign out instead");
  q.deleteSession.run(row.token);
  endSessionStreams(user.id, [row.token]);
  json(res, 200, { ok: true });
});

sessionRoute("DELETE", "/api/me/sessions", (_req, res, { user }) => {
  const revoked = tx(() => {
    const tokens = all<{ token: string }>(q.otherSessionTokens, user.id, user.token).map((r) => r.token);
    db.prepare("DELETE FROM sessions WHERE user_id = ? AND token != ?").run(user.id, user.token);
    return tokens;
  });
  endSessionStreams(user.id, revoked);
  json(res, 200, { ok: true, revokedSessions: revoked.length });
});

// ---------- account lifecycle: delete, export, inactive guest cleanup ----------

const qLife = {
  // Every project the user is in, plus (defensively) any project they own without being a member:
  // projects.owner_id is ON DELETE CASCADE, so an owned project missed here would vanish with the user.
  projects: db.prepare(`
    SELECT l.id, l.name, l.owner_id,
      (SELECT COUNT(*) FROM project_members o WHERE o.project_id = l.id AND o.user_id != ?1) AS others,
      (SELECT COUNT(*) FROM tasks t WHERE t.project_id = l.id AND t.deleted_at IS NULL) AS task_count
    FROM projects l LEFT JOIN project_members m ON m.project_id = l.id AND m.user_id = ?1
    WHERE m.user_id IS NOT NULL OR l.owner_id = ?1
    ORDER BY m.position, l.created_at, l.id`),
  // Who inherits a project: the other member who joined first; ties go to the lowest user id.
  heir: db.prepare("SELECT user_id FROM project_members WHERE project_id = ? AND user_id != ? ORDER BY joined_at ASC, user_id ASC LIMIT 1"),
  profile: db.prepare(`SELECT ${PROFILE_COLS} FROM users u LEFT JOIN avatars a ON a.user_id = u.id WHERE u.id = ?`),
  // Every live task that mentions the user, in any project (including projects they already left).
  tasksMentioning: db.prepare(`
    SELECT id, project_id FROM tasks WHERE deleted_at IS NULL AND ?1 IN (created_by, completed_by, assigned_to)`),
  // created/completed/assigned "by" the user become null (the client shows "Deleted user").
  forgetInTasks: db.prepare(`
    UPDATE tasks SET
      created_by           = CASE WHEN created_by   = ?1 THEN NULL ELSE created_by END,
      created_via_token_id = CASE WHEN created_by   = ?1 THEN NULL ELSE created_via_token_id END,
      created_via_name     = CASE WHEN created_by   = ?1 THEN NULL ELSE created_via_name END,
      completed_by         = CASE WHEN completed_by = ?1 THEN NULL ELSE completed_by END,
      completed_via_token_id = CASE WHEN completed_by = ?1 THEN NULL ELSE completed_via_token_id END,
      completed_via_name   = CASE WHEN completed_by = ?1 THEN NULL ELSE completed_via_name END,
      assigned_to          = CASE WHEN assigned_to  = ?1 THEN NULL ELSE assigned_to END,
      updated_at           = CASE WHEN deleted_at IS NULL THEN ?2 ELSE updated_at END
    WHERE ?1 IN (created_by, completed_by, assigned_to)`),
  deleteProject: db.prepare("DELETE FROM projects WHERE id = ?"),
  // A link the deleted user handed out shouldn't keep admitting people to a project someone else now owns.
  deleteInvitesBy: db.prepare("DELETE FROM project_invites WHERE created_by = ?"),
  deleteRows: [
    "DELETE FROM sessions WHERE user_id = ?",
    "DELETE FROM api_tokens WHERE user_id = ?",
    "DELETE FROM push_subscriptions WHERE user_id = ?",
    "DELETE FROM task_reminders WHERE user_id = ?",
    "DELETE FROM project_prefs WHERE user_id = ?",
    "DELETE FROM avatars WHERE user_id = ?",
    "DELETE FROM idempotency_keys WHERE user_id = ?",
    "DELETE FROM task_op_keys WHERE user_id = ?",
    "DELETE FROM project_members WHERE user_id = ?",
  ].map((sql) => db.prepare(sql)),
  deleteUser: db.prepare("DELETE FROM users WHERE id = ?"),
  inactiveGuests: db.prepare(`
    SELECT u.id FROM users u
    WHERE u.is_guest = 1 AND MAX(
      COALESCE((SELECT MAX(COALESCE(s.last_used_at, s.created_at)) FROM sessions s WHERE s.user_id = u.id), 0),
      COALESCE((SELECT MAX(t.last_used_at) FROM api_tokens t WHERE t.user_id = u.id), 0),
      u.created_at
    ) < ?`),
};

type DeletionPlan = {
  transfers: { projectId: number; projectName: string; toId: number }[];
  deletes: { projectId: number; projectName: string; taskCount: number }[];
  leaves: { projectId: number; projectName: string }[];
};

/** What deleting this user does to each of their projects. Shared by the preview and deleteUser so they can't drift. */
function planDeletion(userId: number): DeletionPlan {
  const plan: DeletionPlan = { transfers: [], deletes: [], leaves: [] };
  type Row = { id: number; name: string; owner_id: number; others: number; task_count: number };
  for (const l of all<Row>(qLife.projects, userId)) {
    if (l.others === 0) {
      plan.deletes.push({ projectId: l.id, projectName: l.name, taskCount: l.task_count });
    } else if (l.owner_id === userId) {
      const heir = one<{ user_id: number }>(qLife.heir, l.id, userId)!;
      plan.transfers.push({ projectId: l.id, projectName: l.name, toId: heir.user_id });
    } else {
      plan.leaves.push({ projectId: l.id, projectName: l.name });
    }
  }
  return plan;
}

/** Identifies a plan: if projects change between the preview and the confirmation, the token changes. */
function planToken(plan: DeletionPlan): string {
  return sha256Hex(JSON.stringify(plan)).slice(0, 32);
}

function deletionPreview(userId: number): DeletionPreview {
  const plan = planDeletion(userId);
  return {
    planToken: planToken(plan),
    transfers: plan.transfers.map(({ projectId, projectName, toId }) => ({
      projectId, projectName, to: toProfile(one<ProfileRow>(qLife.profile, toId)!),
    })),
    deletes: plan.deletes,
    leaves: plan.leaves,
  };
}

/**
 * Deletes a user and everything that is only theirs, in one transaction (see DELETE /api/me in
 * shared/types.ts). Then tells the remaining members and ends all of the user's SSE streams.
 * Returns false if the user no longer exists.
 */
export function deleteUser(userId: number, admin?: { orphanDeletionBy: number }): boolean {
  const peers = peersOf(userId);
  const done = tx(() => {
    if (!q.userById.get(userId)) return null;
    if (admin) {
      const orphan = db.prepare(`SELECT 1 FROM users u WHERE u.id = $id AND ${orphanGuestCondition}`)
        .get({ ...guestAccessWindow(), id: userId });
      if (!orphan) throw new HttpError(409, "Only guest accounts without valid access can be deleted here");
      auditAdmin(admin.orphanDeletionBy, userId, "deleteOrphan");
    }
    protectLastAdmin(userId);
    const plan = planDeletion(userId);
    const kept = [...plan.transfers, ...plan.leaves].map((l) => l.projectId);
    // Projects that stay and show something "by" this user, so their members see "Deleted user" live.
    const doomed = new Set(plan.deletes.map((d) => d.projectId));
    const touched = new Map<number, number[]>(kept.map((projectId) => [projectId, []]));
    for (const r of all<{ id: number; project_id: number }>(qLife.tasksMentioning, userId)) {
      if (doomed.has(r.project_id)) continue;
      touched.set(r.project_id, [...(touched.get(r.project_id) ?? []), r.id]);
    }
    qLife.forgetInTasks.run(userId, Date.now());
    for (const t of plan.transfers) transferOwnership(t.projectId, t.toId);
    for (const projectId of kept) removeMember(projectId, userId);
    for (const d of plan.deletes) qLife.deleteProject.run(d.projectId);
    qLife.deleteInvitesBy.run(userId);
    for (const stmt of qLife.deleteRows) stmt.run(userId);
    qLife.deleteUser.run(userId);
    rememberDeletedUserId(userId);
    return [...touched].map(([projectId, ids]) => ({ projectId, rows: ids.map((id) => getTask(id)) }));
  });
  if (!done) return false;
  for (const { projectId, rows } of done) {
    broadcast(projectId, "project", { project: getProject(projectId) });
    broadcastTaskRows(projectId, rows);
  }
  const wasOnline = (streams.get(userId)?.size ?? 0) > 0;
  for (const s of [...(streams.get(userId) ?? [])]) s.end();
  eventHistory.delete(userId);
  // The streams' own cleanup can't find the peers any more (the memberships are gone).
  if (wasOnline && peers.length > 0) sendTo(peers, "presence", { userId, online: false });
  return true;
}

/** Deletes guests whose latest session use (else their sign-up) is older than GUEST_INACTIVE_DAYS. */
export function cleanupInactiveGuests(now = Date.now()): number {
  const cutoff = now - GUEST_INACTIVE_DAYS * 864e5;
  let deleted = 0;
  for (const { id } of all<{ id: number }>(qLife.inactiveGuests, cutoff)) {
    try {
      if (deleteUser(id)) deleted++;
    } catch (err) {
      logError(`Guest cleanup: couldn't delete user ${id}`, err);
    }
  }
  console.log(`Guest cleanup: deleted ${deleted} inactive guest account${deleted === 1 ? "" : "s"}`);
  return deleted;
}

/** Like readJson, but a missing body (or no JSON Content-Type) reads as {}. */
async function readOptionalJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return (req.headers["content-type"] ?? "").startsWith("application/json") ? readJson(req) : {};
}

sessionRoute("GET", "/api/me/deletion-preview", (_req, res, { user }) => {
  json(res, 200, deletionPreview(user.id));
});

sessionRoute("DELETE", "/api/me", async (req, res, { user }) => {
  // Same budget as changing the password: both check the current password.
  checkRateLimit(`password:user:${user.id}`, 10, 5 * 60_000);
  checkRateLimit(`password-day:user:${user.id}`, 50, 24 * 60 * 60_000);
  const body = await readOptionalJson(req);
  const row = one<UserRow>(q.userById, user.id);
  if (!row) throw new HttpError(401, "Not signed in");
  // 403, not 401: a wrong password must not look like "signed out" to the client.
  if (!row.is_guest && (typeof body["password"] !== "string" || !(await verifyPassword(body["password"], row.password_hash)))) {
    throw new HttpError(403, "Password is wrong");
  }
  // What the person confirmed must still be what happens (e.g. nobody joined a "will be deleted"
  // project through an invite link meanwhile). No await between this check and the deletion.
  if (body["planToken"] !== undefined && body["planToken"] !== planToken(planDeletion(user.id))) {
    throw new HttpError(409, "Your projects changed since you opened this. Review the changes and confirm again.");
  }
  deleteUser(user.id);
  json(res, 204, undefined, { "Set-Cookie": sessionCookie(req, "", 0) });
});

sessionRoute("GET", "/api/me/export", (_req, res, { user }) => {
  checkRateLimit(`export:user:${user.id}`, 10, 10 * 60_000);
  const row = one<UserRow>(q.userById, user.id);
  if (!row) throw new HttpError(401, "Not signed in");
  const now = new Date();
  const body: AccountExport = {
    format: EXPORT_FORMAT,
    exportedAt: now.toISOString(),
    account: { ...getMe(user.id), createdAt: row.created_at },
    projects: all<ProjectRow & { position: number }>(q.stateProjects, user.id).map((l) => ({
      ...toProject(l, l.position, all<ProfileRow>(q.members, l.id).map(toProfile)),
      myPrefs: prefsOf(user.id, l.id),
      tasks: tasksOf(l.id, user.id),
    })),
    notes: all<NoteRow>(qNotes.fullForUser, user.id).map(toNote),
    noteComments: all<NoteCommentRow>(qComments.visibleTo, user.id).map(toNoteComment),
    links: all<LinkRow>(qLinks.visibleTo, user.id).map(toSavedLink),
    images: imagesVisibleTo(user).map(toSavedImage),
    views: viewsOf(user.id),
    apiTokens: tokensForUser(user.id).map((t) => ({ name: t.name, createdAt: t.created_at, lastUsedAt: t.last_used_at })),
  };
  // Usernames match USERNAME_PATTERN (letters, digits, _ . -), so they're safe inside the quoted filename.
  const filename = `a1-todo-export-${row.username}-${body.exportedAt.slice(0, 10)}.json`;
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(body, null, 2));
});

// ---------- personal API tokens & Web Push ----------

const oauthDeps: OAuthDeps = {
  trustProxy: TRUST_PROXY,
  checkRateLimit,
  clientIp,
  parseStoredScopes,
  parseAllowedProjectIds,
  parseStoredAllowedProjectIds,
  endTokenStreamsByIds,
};

registerTokenRoutes(endTokenStreams);
registerOAuthRoutes(oauthDeps);
registerPasswordResetRoutes({
  checkRateLimit,
  clientIp,
  hashPassword,
  endSessionStreams,
  origin: (req) => publicOrigin(req, TRUST_PROXY),
});
registerPushRoutes();

route("GET", "/api/users", (_req, res, { user, query }) => {
  const fragment = (query.get("q") ?? "").trim().replace(/^@/, "").slice(0, 32);
  // Optional: the project being shared. Only honored for projects you're in.
  const projectId = Number(query.get("excludeProject"));
  const exclude = Number.isInteger(projectId) && can(user, projectId, "view") ? projectId : -1;
  type Row = ProfileRow & { sharedProjects: number };
  const rows = fragment
    ? all<Row>(q.searchUsers, user.id, `%${escapeLike(fragment)}%`, `${escapeLike(fragment)}%`, fragment)
    : all<Row>(q.people, user.id, exclude);
  const body: UserSearchResponse = {
    // A stranger's photo is only served to people who share a project with them, so don't point at it.
    users: rows.map((r): UserSearchResult => {
      const profile = toProfile(r);
      return { ...profile, avatarVersion: r.sharedProjects > 0 ? profile.avatarVersion : null, sharedProjects: r.sharedProjects };
    }),
  };
  json(res, 200, body);
}, { scope: "sharing" });

route("GET", "/api/events", (req, res, { user }) => openStream(req, res, user), { scope: "read" });

const projectService = new ProjectService({
  getProject, tasksOf, sendTo, broadcast,
  findUser: (key) => one<UserRow>(typeof key === "number" ? q.userById : q.userByName, key),
});
registerProjectRoutes({ service: projectService, sendTo });
registerSharingRoutes({ currentUser, projectService, getProject, tasksOf, sendTo, broadcast, broadcastTaskRows });

publicRoute("GET", "/api/health", (_req, res) => {
  one(db.prepare("SELECT 1"));
  json(res, 200, { ok: true });
});

const taskService = new TaskService({ broadcastTaskRow, broadcastTaskRows, broadcast, sendTo, rememberNextLine });
registerTaskRoutes({ toTask, broadcastTaskRow, service: taskService, broadcast });
registerSubtaskRoutes({ toTask, broadcastTaskRow, broadcastTaskRows });

// ---------- personal task reminders ----------

route("POST", "/api/tasks/:id/reminders", async (req, res, { user, params }) => {
  const parent = requireTask(user, Number(params["id"]), "view");
  const body = await readJson(req);
  const op: TaskOp = { userId: user.id, taskId: parent.id, kind: "reminder", opKey: clientOpIdOf(body) };
  const replay = recallTaskOp(op);
  if (replay) return json(res, 200, { task: toTask(parent, user.id), reminder: replay.value });
  const [input] = parseReminderInputs([body]);
  const existingCount = all<TaskReminderRow>(q.remindersForTaskUser, parent.id, user.id).length;
  if (existingCount >= 5) throw new HttpError(400, "At most 5 reminders per task");
  if (!input) throw new HttpError(400, "Reminder is required");
  const schedule = { dueDate: parent.due_date, dueTime: parent.due_time, dueTz: parent.due_tz };
  const { offsetMinutes, remindAt } = resolveReminderAt(schedule, user.id, input);
  const now = Date.now();
  const reminder = tx(() => {
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO task_reminders (task_id, user_id, offset_minutes, remind_at, sent_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)",
      )
      .run(parent.id, user.id, offsetMinutes, remindAt, now);
    const added = toReminder(one<TaskReminderRow>(q.reminderById, Number(lastInsertRowid))!);
    rememberTaskOp(op, added, now);
    return added;
  });
  const task = toTask(parent, user.id);
  sendTo([user.id], "task", { task });
  json(res, 201, { task, reminder });
}, { scope: "tasks:write" });

/** One of the user's own reminders and its task, while they can still see it; 404 otherwise, as if it didn't exist. */
function requireReminder(user: SessionUser, id: number): { existing: TaskReminderRow; parent: TaskRow } {
  const existing = one<TaskReminderRow>(q.reminderById, id);
  const parent = existing?.user_id === user.id ? findLiveTask(existing.task_id) : undefined;
  if (!existing || !parent || !can(user, parent.project_id, "view")) throw new HttpError(404, "Reminder not found");
  return { existing, parent };
}

route("DELETE", "/api/reminders/:id", (_req, res, { user, params }) => {
  const { existing, parent } = requireReminder(user, Number(params["id"]));
  db.prepare("DELETE FROM task_reminders WHERE id = ? AND user_id = ?").run(existing.id, user.id);
  const task = toTask(parent, user.id);
  sendTo([user.id], "task", { task });
  json(res, 200, { task });
}, { scope: "tasks:write" });

/** When a snooze request says the reminder fires again: `until` (a time) or `minutes` (from now, 15 by default). */
function snoozeUntil(body: Record<string, unknown>): number {
  if (body["until"] !== undefined) {
    const ts = Number(body["until"]);
    if (!Number.isFinite(ts) || ts <= Date.now() - 60_000) throw new HttpError(400, "until must be a valid future timestamp");
    return Math.round(ts);
  }
  const mins = body["minutes"] === undefined ? 15 : Number(body["minutes"]);
  if (!Number.isFinite(mins) || mins < 1 || mins > 43200) throw new HttpError(400, "minutes must be between 1 and 43200");
  return Date.now() + Math.round(mins * 60_000);
}

route("POST", "/api/reminders/:id/snooze", async (req, res, { user, params }) => {
  const { existing, parent } = requireReminder(user, Number(params["id"]));
  const body = await readJson(req);
  // A snooze sent again with the same client key (its answer was lost) answers the first one's reminder.
  const op: TaskOp = { userId: user.id, taskId: parent.id, kind: "snooze", opKey: clientOpIdOf(body) };
  const replay = recallTaskOp(op);
  if (replay) return json(res, 200, { task: toTask(parent, user.id), reminder: replay.value });
  const nextAt = snoozeUntil(body);
  db.prepare("UPDATE task_reminders SET remind_at = ?, sent_at = NULL, offset_minutes = NULL WHERE id = ? AND user_id = ?")
    .run(nextAt, existing.id, user.id);
  const reminder = toReminder(one<TaskReminderRow>(q.reminderById, existing.id)!);
  rememberTaskOp(op, reminder, Date.now());
  const task = toTask(parent, user.id);
  sendTo([user.id], "task", { task });
  json(res, 200, { task, reminder });
}, { scope: "tasks:write" });

// ---------- notes: Markdown pages in a project, or private (see shared/types.ts) ----------

/** Writes by the same author (and token) closer together than this share one history entry. */
const NOTE_REVISION_MERGE_MS = 10 * 60_000;
const NOTE_REVISIONS_KEPT = 100;

/** The snapshot only needs the start of each body (for the excerpt), never the whole thing. */
const NOTE_META_COLS = `id, project_id, owner_id, parent_id, title, icon, tags, substr(body, 1, 800) AS body, revision, position,
  created_by, updated_by, updated_via_token_id, updated_via_name, created_at, updated_at, deleted_at`;
const NOTES_VISIBLE_TO = `deleted_at IS NULL AND (owner_id = ?1 OR project_id IN (SELECT project_id FROM project_members WHERE user_id = ?1))`;

const qNotes = {
  live: db.prepare("SELECT * FROM notes WHERE id = ? AND deleted_at IS NULL"),
  any: db.prepare("SELECT * FROM notes WHERE id = ?"),
  metaForUser: db.prepare(`SELECT ${NOTE_META_COLS} FROM notes WHERE ${NOTES_VISIBLE_TO} ORDER BY position DESC, id DESC`),
  fullForUser: db.prepare(`SELECT * FROM notes WHERE ${NOTES_VISIBLE_TO} ORDER BY position DESC, id DESC`),
  insert: db.prepare(`
    INSERT INTO notes (project_id, owner_id, parent_id, title, icon, body, revision, position,
      created_by, updated_by, updated_via_token_id, updated_via_name, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`),
  update: db.prepare(`
    UPDATE notes SET project_id = ?, owner_id = ?, parent_id = ?, title = ?, icon = ?, body = ?, revision = ?,
      updated_by = ?, updated_via_token_id = ?, updated_via_name = ?, updated_at = ?
    WHERE id = ?`),
  detachChildren: db.prepare("UPDATE notes SET parent_id = NULL WHERE parent_id = ?"),
  softDelete: db.prepare("UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ?"),
  restore: db.prepare("UPDATE notes SET deleted_at = NULL, updated_at = ? WHERE id = ?"),
  latestRevision: db.prepare("SELECT * FROM note_revisions WHERE note_id = ? ORDER BY revision DESC LIMIT 1"),
  insertRevision: db.prepare(`
    INSERT INTO note_revisions (note_id, revision, title, icon, body, author_id, via_token_id, via_name, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  mergeRevision: db.prepare("UPDATE note_revisions SET revision = ?, title = ?, icon = ?, body = ?, updated_at = ? WHERE id = ?"),
  pruneRevisions: db.prepare(`
    DELETE FROM note_revisions WHERE note_id = ?1 AND id NOT IN (
      SELECT id FROM note_revisions WHERE note_id = ?1 ORDER BY revision DESC LIMIT ?2)`),
  revisions: db.prepare(`
    SELECT revision, title, author_id, via_name, updated_at, length(CAST(body AS BLOB)) AS size
    FROM note_revisions WHERE note_id = ? ORDER BY revision DESC`),
  revision: db.prepare("SELECT * FROM note_revisions WHERE note_id = ? AND revision = ?"),
  setBody: db.prepare("UPDATE notes SET body = ? WHERE id = ?"),
  ownedProject: db.prepare("SELECT id FROM projects WHERE owner_id = ? ORDER BY id LIMIT 1"),
  memberProject: db.prepare("SELECT project_id AS id FROM project_members WHERE user_id = ? ORDER BY position, project_id LIMIT 1"),
  liveTasks: db.prepare("SELECT * FROM tasks WHERE note_id = ? AND deleted_at IS NULL ORDER BY id"),
  allTasks: db.prepare("SELECT * FROM tasks WHERE note_id = ? ORDER BY id"),
  anyLiveTask: db.prepare("SELECT 1 FROM tasks WHERE note_id = ? AND deleted_at IS NULL LIMIT 1"),
  tasksTrashedWith: db.prepare("SELECT * FROM tasks WHERE note_id = ? AND deleted_at = ? ORDER BY id"),
  taskNote: db.prepare("SELECT note_id FROM tasks WHERE id = ?"),
  linkTask: db.prepare("UPDATE tasks SET note_id = ? WHERE id = ?"),
  unlinkTask: db.prepare("UPDATE tasks SET note_id = NULL WHERE id = ?"),
  insertTask: db.prepare(`
    INSERT INTO tasks (project_id, title, done, position, due_date, assigned_to, note_id,
      created_by, completed_by, created_via_token_id, created_via_name, completed_via_token_id, completed_via_name,
      created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  search: db.prepare(`
    SELECT n.*, snippet(notes_fts, 1, '', '', '…', 16) AS snippet
    FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid
    WHERE notes_fts MATCH ?1 AND n.deleted_at IS NULL
      AND (n.owner_id = ?2 OR n.project_id IN (SELECT project_id FROM project_members WHERE user_id = ?2))
    ORDER BY bm25(notes_fts, 5.0, 1.0) LIMIT ?3`),
};

/** Who is reading or writing: a session user, an API token or an MCP principal. */
type NoteActor = {
  id: number;
  allowedProjectIds?: ReadonlySet<number> | null;
  /** Token scopes; null for a signed-in session (which may do everything its permissions allow). */
  scopes: ReadonlySet<TokenScope> | null;
  tokenId: number | null;
  tokenName: string | null;
};

function toNoteMeta(r: NoteRow): NoteMeta {
  return {
    id: r.id,
    projectId: r.project_id,
    ownerId: r.owner_id,
    parentId: r.parent_id,
    title: r.title,
    icon: r.icon,
    revision: r.revision,
    position: r.position,
    excerpt: excerptOf(r.body),
    ...tagFields(r.tags),
    createdBy: r.created_by,
    updatedBy: r.updated_by,
    updatedVia: r.updated_via_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toNote(r: NoteRow): Note {
  return { ...toNoteMeta(r), body: r.body };
}

/**
 * What this person may do with a note. Project notes follow the project's permissions; a private
 * note is its owner's alone, and tokens restricted to some projects never see private notes.
 */
function noteAccess(actor: Pick<NoteActor, "id" | "allowedProjectIds">, r: NoteRow): "edit" | "view" | null {
  if (r.project_id !== null) {
    if (can(actor, r.project_id, "edit-notes")) return "edit";
    return can(actor, r.project_id, "view") ? "view" : null;
  }
  if (r.owner_id !== actor.id || actor.allowedProjectIds) return null;
  return "edit";
}

/** A live note this person can see (404 otherwise), and may edit when `need` is "edit" (403 otherwise). */
function requireNote(actor: NoteActor, id: number, need: "view" | "edit"): NoteRow {
  const row = one<NoteRow>(qNotes.live, id);
  const access = row ? noteAccess(actor, row) : null;
  if (!row || !access) throw new HttpError(404, "Note not found");
  if (need === "edit" && access !== "edit") throw new HttpError(403, "You can't edit this note");
  return row;
}

function noteAudience(r: Pick<NoteRow, "project_id" | "owner_id">): number[] {
  return r.project_id !== null ? memberIds(r.project_id) : [r.owner_id!];
}

/** Tells everyone who can see the note; when it moved, those who lost it get `note-removed`. */
function announceNote(row: NoteRow, before?: Pick<NoteRow, "project_id" | "owner_id">): void {
  const audience = noteAudience(row);
  if (before && (before.project_id !== row.project_id || before.owner_id !== row.owner_id)) {
    const stays = new Set(audience);
    const gone = noteAudience(before).filter((uid) => !stays.has(uid));
    if (gone.length > 0) sendTo(gone, "note-removed", { noteId: row.id, projectId: before.project_id });
  }
  sendTo(audience, "note", { note: toNoteMeta(row) });
}

/** Where a note may be put: a project the actor can edit notes in, or (null) their private notes. */
function requireNoteContainer(actor: NoteActor, projectId: number | null): void {
  if (projectId !== null) {
    requireCan(actor, projectId, "edit-notes");
  } else if (actor.allowedProjectIds) {
    throw new HttpError(403, "This token is limited to specific projects, so it can't use private notes");
  }
}

/** A parent must be a live note in the same place (same project, or the same person's private notes). */
function checkNoteParent(actor: NoteActor, parentId: number | null, container: { project_id: number | null; owner_id: number | null }, selfId?: number): void {
  if (parentId === null) return;
  let parent: NoteRow | undefined = requireNote(actor, parentId, "view");
  if (parent.project_id !== container.project_id || parent.owner_id !== container.owner_id) {
    throw new HttpError(400, "A note and its parent must be in the same project");
  }
  for (let depth = 0; parent && depth < 50; depth++) {
    if (parent.id === selfId) throw new HttpError(400, "A note can't be inside itself");
    parent = parent.parent_id === null ? undefined : one<NoteRow>(qNotes.any, parent.parent_id);
  }
}

/** Saves the note's current state in its history. Consecutive writes by the same author share an entry. */
function recordNoteRevision(row: NoteRow, actor: NoteActor | null, now: number, separate = false): void {
  const last = one<NoteRevisionRow>(qNotes.latestRevision, row.id);
  const authorId = actor?.id ?? null;
  const tokenId = actor?.tokenId ?? null;
  const sameSession =
    !separate &&
    last !== undefined &&
    last.author_id === authorId &&
    last.via_token_id === tokenId &&
    now - last.updated_at < NOTE_REVISION_MERGE_MS;
  if (sameSession) {
    qNotes.mergeRevision.run(row.revision, row.title, row.icon, row.body, now, last.id);
  } else {
    qNotes.insertRevision.run(row.id, row.revision, row.title, row.icon, row.body, authorId, tokenId, actor?.tokenName ?? null, now, now);
    qNotes.pruneRevisions.run(row.id, NOTE_REVISIONS_KEPT);
  }
}

// ---------- tasks inside notes: checkbox lines are real tasks (see shared/types.ts) ----------

/** Who made the current request, so note history credits task changes made anywhere in the app. */
const requestActor = new AsyncLocalStorage<{ actor: NoteActor | null }>();

function setRequestActor(actor: NoteActor | null): void {
  const store = requestActor.getStore();
  if (store) store.actor = actor;
}

/**
 * Where a note's tasks live: its project, or for a private note the owner's first own project
 * (the one Siri adds to). With `create`, a private note's owner who has no project gets "My tasks".
 */
function noteTaskProject(note: Pick<NoteRow, "project_id" | "owner_id">, create: boolean): number | null {
  if (note.project_id !== null) return note.project_id;
  const ownerId = note.owner_id!;
  const found = one<{ id: number }>(qNotes.ownedProject, ownerId) ?? one<{ id: number }>(qNotes.memberProject, ownerId);
  if (found) return found.id;
  return create ? createProject(ownerId, starterProject) : null;
}

/** Changing a note's checkbox lines changes tasks: members may; tokens also need tasks:write. */
function requireNoteTaskWrite(actor: NoteActor, projectId: number): void {
  requireCan(actor, projectId, "edit-tasks");
  if (actor.scopes && !actor.scopes.has("tasks:write")) {
    throw new HttpError(403, "Checkbox lines in notes are tasks, so this also needs the tasks:write scope", {
      "WWW-Authenticate": 'Bearer error="insufficient_scope", scope="tasks:write"',
    });
  }
}

/** Task changes made while saving a note, to announce once the transaction committed. */
type NoteTaskChanges = { projectId: number; created: TaskRow[]; updated: TaskUpdateResult[]; deletedIds: number[] };

function sameTaskTitle(a: string, b: string): boolean {
  return a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();
}

/** The title a line stands for. A trailing @word on an existing task's line is part of its title. */
function lineTitle(line: TaskLine): string {
  return line.assignee ? `${line.title} @${line.assignee}` : line.title;
}

/**
 * Note → tasks, inside the note's write transaction: creates a task for each new checkbox line,
 * updates tasks whose line changed, and trashes tasks whose line is gone. Returns the body with the
 * ids of new lines added (`^t123`), plus what changed.
 */
function reconcileNoteTasks(actor: NoteActor, noteId: number, taskProjectId: number | null, body: string, now: number): { body: string; changes: NoteTaskChanges | null } {
  const lines = parseTaskLines(body);
  const linked = all<TaskRow>(qNotes.liveTasks, noteId);
  if (lines.length === 0 && linked.length === 0) return { body, changes: null };
  if (taskProjectId === null) throw new HttpError(409, "There's no project to put this note's tasks in");

  const byId = new Map(linked.map((t) => [t.id, t]));
  const claimed = new Map<number, TaskLine>();
  const fresh: TaskLine[] = [];
  for (const line of lines) {
    let task = line.id !== null && !claimed.has(line.id) ? byId.get(line.id) : undefined;
    if (!task && line.id !== null && !claimed.has(line.id)) {
      // A loose task of the same project written back into the note (say, restored on its own) is
      // linked again; one of this note's tasks still in the trash (its line went away for a moment:
      // an open code fence, a merge) comes back with its subtasks, reminders and repeat.
      const other = findTaskIncludingDeleted(line.id);
      // A loose one must also match the title: an id purged and handed out again belongs to someone else.
      const loose = other?.deleted_at === null && other.note_id === null && sameTaskTitle(other.title, lineTitle(line));
      const ours = other?.deleted_at != null && other.note_id === noteId;
      if (other && other.project_id === taskProjectId && (loose || ours)) task = other;
    }
    if (task) claimed.set(task.id, line);
    else fresh.push(line);
  }
  const removed = linked.filter((t) => !claimed.has(t.id));
  // A line retyped without its id (an agent rewriting the list) keeps its task when the title
  // matches, and so does one whose line just lost its id while it wasn't a task (the task went to
  // the trash minutes ago; the latest one first).
  const trashed = all<TaskRow>(qNotes.allTasks, noteId)
    .filter((t) => t.deleted_at !== null && t.deleted_at > now - 10 * 60_000 && t.project_id === taskProjectId && !claimed.has(t.id))
    .sort((a, b) => b.deleted_at! - a.deleted_at! || b.id - a.id);
  for (const line of [...fresh]) {
    for (const candidates of [removed, trashed]) {
      const titled = (t: TaskRow) => sameTaskTitle(t.title, lineTitle(line));
      let i = candidates.findIndex((t) => titled(t) && (t.done === 1) === line.done);
      if (i < 0) i = candidates.findIndex(titled);
      if (i < 0) continue;
      claimed.set(candidates[i]!.id, line);
      candidates.splice(i, 1);
      fresh.splice(fresh.indexOf(line), 1);
      break;
    }
  }

  const changes: NoteTaskChanges = { projectId: taskProjectId, created: [], updated: [], deletedIds: [] };
  let allowed = false;
  const allow = () => {
    if (!allowed) requireNoteTaskWrite(actor, taskProjectId);
    allowed = true;
  };
  const lineEdits = new Map<number, string>();

  for (const [taskId, line] of claimed) {
    const task = byId.get(taskId) ?? findTaskIncludingDeleted(taskId)!;
    const title = lineTitle(line);
    const input: TaskUpdateInput = { taskId };
    if (title !== task.title) input.title = title;
    if (line.done !== (task.done === 1)) input.done = line.done;
    if (line.dueDate !== task.due_date) input.dueDate = line.dueDate;
    const relink = task.note_id !== noteId;
    const restore = task.deleted_at !== null;
    if (relink || restore || Object.keys(input).length > 1) {
      allow();
      if (title.length > 500) throw new HttpError(400, `Task title is too long: "${title.slice(0, 40)}…"`);
      if (relink) qNotes.linkTask.run(noteId, taskId);
      if (restore) unmarkTaskDeleted(taskId, now);
      changes.updated.push(applyTaskUpdate(actor, input, "mcp", now));
    }
    if (line.id !== taskId) lineEdits.set(line.index, renderTaskLine({ ...line, title, id: taskId }));
  }

  // New lines become tasks. Created bottom-up, so the first line ends up first in the project.
  for (const line of [...fresh].reverse()) {
    allow();
    let assignee: number | null = null;
    if (line.assignee) {
      const found = one<UserRow>(q.userByName, line.assignee);
      if (found && isProjectMember(taskProjectId, found.id)) assignee = found.id;
    }
    const title = line.assignee && assignee === null ? lineTitle(line) : line.title;
    if (title.length > 500) throw new HttpError(400, `Task title is too long: "${title.slice(0, 40)}…"`);
    const { lastInsertRowid } = qNotes.insertTask.run(
      taskProjectId, title, line.done ? 1 : 0, nextTaskPosition(taskProjectId), line.dueDate, assignee, noteId,
      actor.id, line.done ? actor.id : null, actor.tokenId, actor.tokenName,
      line.done ? actor.tokenId : null, line.done ? actor.tokenName : null, now, now,
    );
    const row = getTask(Number(lastInsertRowid));
    changes.created.push(row);
    lineEdits.set(line.index, renderTaskLine({ ...line, title, id: row.id }));
  }

  for (const t of removed) {
    allow();
    markTaskDeleted(t.id, now);
    changes.deletedIds.push(t.id);
  }

  return { body: lineEdits.size > 0 ? rewriteLines(body, lineEdits) : body, changes };
}

/** Announces the task side of a note write (after commit). */
function announceNoteTaskChanges(changes: NoteTaskChanges | null, actorId: number): void {
  if (!changes) return;
  const { projectId } = changes;
  for (const update of changes.updated) rememberNextLine(update);
  const rows = [...changes.created, ...changes.updated.flatMap((u) => (u.nextRow ? [u.updatedRow, u.nextRow] : [u.updatedRow]))];
  if (rows.length > 0) broadcastTaskRows(projectId, rows);
  if (changes.deletedIds.length > 0) broadcast(projectId, "tasks-removed", { projectId, taskIds: changes.deletedIds });
  const project = one<ProjectRow>(q.project, projectId);
  if (!project) return;
  if (changes.created.length === 1) {
    notifyProjectPush(projectId, actorId, { action: "added to", projectName: project.name, body: changes.created[0]!.title });
  }
  for (const u of changes.updated) {
    if (!u.existing.done && u.updatedRow.done) notifyProjectPush(projectId, actorId, { action: "completed in", projectName: project.name, body: u.updatedRow.title });
  }
}

/** Moves a note's tasks with it (inside the move's transaction); returns them for announcing. */
function moveNoteTasks(actor: NoteActor, noteId: number, toProjectId: number, now: number): TaskUpdateResult[] {
  const tasks = all<TaskRow>(qNotes.liveTasks, noteId).filter((t) => t.project_id !== toProjectId);
  if (tasks.length === 0) return [];
  requireNoteTaskWrite(actor, tasks[0]!.project_id);
  requireNoteTaskWrite(actor, toProjectId);
  return tasks.map((t) => applyTaskUpdate(actor, { taskId: t.id, projectId: toProjectId }, "mcp", now));
}

function announceMovedTasks(moved: TaskUpdateResult[]): void {
  if (moved.length === 0) return;
  const from = moved[0]!.movedFrom!;
  const to = moved[0]!.updatedRow.project_id;
  const newMembers = memberIds(to);
  const stays = new Set(newMembers);
  const removedFor = memberIds(from).filter((uid) => !stays.has(uid));
  if (removedFor.length > 0) sendTo(removedFor, "tasks-removed", { projectId: from, taskIds: moved.map((m) => m.updatedRow.id) });
  broadcastTaskRows(to, moved.map((m) => m.updatedRow), newMembers);
}

/**
 * Where a line goes back when its task reappears: under the task it recurs from, or after the line
 * that preceded it when it was removed (a deleted task restored with Undo). Kept in memory only.
 */
type LinePlace = { noteId: number; afterTaskId?: number; afterLine?: string | null };
const linePlaces = new Map<number, LinePlace>();

/** A rollback must not leave a placement hint for a task id that SQLite may reuse. */
function rememberNextLine({ existing, nextRow }: TaskUpdateResult): void {
  if (nextRow && existing.note_id !== null) {
    rememberLinePlace(nextRow.id, { noteId: existing.note_id, afterTaskId: existing.id });
  }
}

function rememberLinePlace(taskId: number, place: LinePlace): void {
  linePlaces.delete(taskId);
  linePlaces.set(taskId, place);
  if (linePlaces.size > 2000) linePlaces.delete(linePlaces.keys().next().value!);
}

/**
 * Tasks → note: after tasks change anywhere (Today, another device, MCP), rewrites their checkbox
 * lines so the note shows the truth. Tasks that left the note's project are unlinked; trashed ones
 * lose their line. Idempotent: a note already in step isn't written.
 */
function syncNotesForTasks(taskIds: Iterable<number>): void {
  const ids = [...new Set(taskIds)];
  if (ids.length === 0) return;
  const noteIds = new Set<number>();
  for (const id of ids) {
    const row = one<{ note_id: number | null }>(qNotes.taskNote, id);
    if (row?.note_id != null) noteIds.add(row.note_id);
  }
  for (const noteId of noteIds) syncNoteLines(noteId);
}

function syncNoteLines(noteId: number): void {
  const note = one<NoteRow>(qNotes.live, noteId);
  if (!note) return; // a trashed note keeps its lines for when it's restored
  const projectId = noteTaskProject(note, false);
  const bodyLines = note.body.split("\n");
  const lines = parseTaskLines(note.body);
  const lineOf = new Map<number, TaskLine>();
  for (const l of lines) if (l.id !== null && !lineOf.has(l.id)) lineOf.set(l.id, l);

  const changes = new Map<number, string | null>();
  const insertAfter = new Map<number, string[]>();
  const append: string[] = [];
  const unlink: number[] = [];
  for (const t of all<TaskRow>(qNotes.allTasks, noteId)) {
    const line = lineOf.get(t.id);
    if (t.deleted_at !== null || t.project_id !== projectId) {
      if (line) {
        changes.set(line.index, null);
        rememberLinePlace(t.id, { noteId, afterLine: line.index > 0 ? bodyLines[line.index - 1]! : null });
      }
      if (t.deleted_at === null) unlink.push(t.id);
      continue;
    }
    const want = { done: t.done === 1, title: t.title, dueDate: t.due_date };
    if (line) {
      if (line.done !== want.done || lineTitle(line) !== want.title || line.dueDate !== want.dueDate) {
        changes.set(line.index, renderTaskLine({ ...line, ...want, id: t.id }));
      }
      continue;
    }
    const place = linePlaces.get(t.id);
    let at: number | undefined;
    let indent = "";
    let bullet = "-";
    if (place?.noteId === noteId && place.afterTaskId !== undefined) {
      const anchor = lineOf.get(place.afterTaskId);
      if (anchor) ({ index: at, indent, bullet } = anchor);
    } else if (place?.noteId === noteId && place.afterLine !== undefined) {
      at = place.afterLine === null ? -1 : bodyLines.indexOf(place.afterLine);
      if (at === -1 && place.afterLine !== null) at = undefined;
    }
    linePlaces.delete(t.id);
    const rendered = renderTaskLine({ indent, bullet, ...want, id: t.id });
    if (at === undefined) append.push(rendered);
    else insertAfter.set(at, [...(insertAfter.get(at) ?? []), rendered]);
  }
  for (const id of unlink) qNotes.unlinkTask.run(id);
  if (changes.size === 0 && insertAfter.size === 0 && append.length === 0) return;
  saveSyncedNoteBody(note, rewriteLines(note.body, changes, insertAfter, append));
}

/** Writes a body brought in step with its tasks or links, credited to whoever made the request. */
function saveSyncedNoteBody(note: NoteRow, body: string): void {
  const actor = requestActor.getStore()?.actor ?? null;
  const row = tx(() => {
    const now = Date.now();
    qNotes.update.run(
      note.project_id, note.owner_id, note.parent_id, note.title, note.icon, body, note.revision + 1,
      actor?.id ?? null, actor?.tokenId ?? null, actor?.tokenName ?? null, now, note.id,
    );
    const saved = one<NoteRow>(qNotes.any, note.id)!;
    recordNoteRevision(saved, actor, now);
    return saved;
  });
  announceNote(row);
}

function createTaggedNote(actor: NoteActor, input: NoteCreateInput, tags: string[]): NoteRow {
  const created = createNote(actor, input);
  if (!tags.length) return created;
  changeTags(actor, "notes", created.id, { add: tags });
  return one<NoteRow>(qNotes.live, created.id) ?? created;
}

function createNote(actor: NoteActor, input: NoteCreateInput): NoteRow {
  requireNoteContainer(actor, input.projectId);
  const ownerId = input.projectId === null ? actor.id : null;
  checkNoteParent(actor, input.parentId, { project_id: input.projectId, owner_id: ownerId });
  let taskChanges: NoteTaskChanges | null = null;
  let linksChanged = false;
  const row = tx(() => {
    const now = Date.now();
    const { lastInsertRowid } = qNotes.insert.run(
      input.projectId, ownerId, input.parentId, input.title, input.icon, input.body, now,
      actor.id, actor.id, actor.tokenId, actor.tokenName, now, now,
    );
    const id = Number(lastInsertRowid);
    const place = { project_id: input.projectId, owner_id: ownerId };
    const hasTasks = parseTaskLines(input.body).length > 0;
    const taskProject = hasTasks ? noteTaskProject(place, true) : null;
    const reconciled = reconcileNoteTasks(actor, id, taskProject, keepNoteCommentIds(id, input.body), now);
    taskChanges = reconciled.changes;
    const withLinks = reconcileNoteLinks(actor, id, place, reconciled.body, now);
    linksChanged = withLinks.changed;
    if (withLinks.body !== input.body) qNotes.setBody.run(checkNoteSize(withLinks.body), id);
    const created = one<NoteRow>(qNotes.any, id)!;
    recordNoteRevision(created, actor, now, true);
    return created;
  });
  announceNote(row);
  announceNoteTaskChanges(taskChanges, actor.id);
  if (linksChanged) sendTo(noteAudience(row), "links-changed", {});
  return row;
}

/**
 * Applies a change to a note the actor can edit: one body operation at most (replace, edits or
 * append), title, icon, place. A whole-body replace (or any change sent with `baseRevision`) fails
 * with 409 and the current note when someone wrote in between. Checkbox lines are reconciled with
 * their tasks, and a moved note takes its tasks along. Returns the note as saved.
 */
function updateNote(actor: NoteActor, existing: NoteRow, change: NoteChange, opts: { separateRevision?: boolean } = {}): NoteRow {
  const bodyOps = [change.body !== undefined, change.edits !== undefined, change.append !== undefined].filter(Boolean).length;
  if (bodyOps > 1) throw new HttpError(400, "Send only one of body, edits or append");
  if (change.body !== undefined && change.baseRevision === undefined) {
    throw new HttpError(400, "Replacing the whole body needs baseRevision (the revision you started from)");
  }
  if (change.baseRevision !== undefined && change.baseRevision !== existing.revision) {
    throw new HttpError(409, "This note changed since you loaded it", undefined, { note: toNote(existing) });
  }
  let body = existing.body;
  try {
    if (change.body !== undefined) body = change.body;
    else if (change.edits) body = applyEdits(existing.body, change.edits);
    else if (change.append) body = appendMarkdown(existing.body, change.append.markdown, change.append.afterHeading);
  } catch (err) {
    if (err instanceof NoteOpError) throw new HttpError(422, err.message);
    throw err;
  }
  checkNoteSize(body);

  let projectId = existing.project_id;
  let ownerId = existing.owner_id;
  let parentId = change.parentId !== undefined ? change.parentId : existing.parent_id;
  const moving = change.projectId !== undefined && (change.projectId !== existing.project_id || (change.projectId === null && existing.owner_id !== actor.id));
  if (moving) {
    requireNoteContainer(actor, change.projectId!);
    projectId = change.projectId!;
    ownerId = projectId === null ? actor.id : null;
    if (change.parentId === undefined) parentId = null;
  }
  if (parentId !== existing.parent_id || moving) checkNoteParent(actor, parentId, { project_id: projectId, owner_id: ownerId }, existing.id);

  const title = change.title ?? existing.title;
  const icon = change.icon !== undefined ? change.icon : existing.icon;
  const unchanged =
    body === existing.body && title === existing.title && icon === existing.icon &&
    projectId === existing.project_id && ownerId === existing.owner_id && parentId === existing.parent_id;
  if (unchanged) return existing;

  let taskChanges: NoteTaskChanges | null = null;
  let moved: TaskUpdateResult[] = [];
  let linksChanged = false;
  const row = tx(() => {
    const now = Date.now();
    const container = { project_id: projectId, owner_id: ownerId };
    const hasTasks = parseTaskLines(body).length > 0 || one(qNotes.anyLiveTask, existing.id) !== undefined;
    const taskProject = hasTasks ? noteTaskProject(container, true) : null;
    if (moving) {
      qNotes.detachChildren.run(existing.id);
      if (taskProject !== null) moved = moveNoteTasks(actor, existing.id, taskProject, now);
      if (one(qLinks.pinnedTo, existing.id)) {
        requireLinkContainer(actor, existing.project_id);
        requireLinkContainer(actor, projectId);
        qLinks.movePinned.run(projectId, ownerId, existing.id);
        linkPreviews.wake();
        linksChanged = true;
      }
    }
    if (body !== existing.body || moving) {
      const reconciled = reconcileNoteTasks(actor, existing.id, taskProject, keepNoteCommentIds(existing.id, body), now);
      taskChanges = reconciled.changes;
      const withLinks = reconcileNoteLinks(actor, existing.id, container, reconciled.body, now);
      linksChanged ||= withLinks.changed;
      body = checkNoteSize(withLinks.body);
    }
    qNotes.update.run(projectId, ownerId, parentId, title, icon, body, existing.revision + 1, actor.id, actor.tokenId, actor.tokenName, now, existing.id);
    const saved = one<NoteRow>(qNotes.any, existing.id)!;
    recordNoteRevision(saved, actor, now, opts.separateRevision);
    return saved;
  });
  announceNote(row, existing);
  announceMovedTasks(moved);
  announceNoteTaskChanges(taskChanges, actor.id);
  if (linksChanged) sendTo([...new Set([...noteAudience(existing), ...noteAudience(row)])], "links-changed", {});
  return row;
}

/** Trashes a note with the tasks and links in it (and pinned to it), all with the same timestamp so restoring brings back exactly those. */
function deleteNote(actor: NoteActor, id: number): NoteRow {
  const row = requireNote(actor, id, "edit");
  const now = Date.now();
  const tasks = all<TaskRow>(qNotes.liveTasks, row.id);
  const links = [...all<LinkRow>(qLinks.ofNote, row.id), ...all<LinkRow>(qLinks.pinnedTo, row.id)];
  tx(() => {
    if (tasks.length > 0) requireNoteTaskWrite(actor, tasks[0]!.project_id);
    if (links.length > 0) requireLinkContainer(actor, row.project_id);
    qNotes.softDelete.run(now, now, row.id);
    for (const t of tasks) markTaskDeleted(t.id, now);
    for (const l of links) qLinks.trash.run(now, l.id);
  });
  sendTo(noteAudience(row), "note-removed", { noteId: row.id, projectId: row.project_id });
  if (links.length > 0) sendTo(noteAudience(row), "links-changed", {});
  for (const [projectId, ids] of groupBy(tasks, (t) => t.project_id)) {
    broadcast(projectId, "tasks-removed", { projectId, taskIds: ids.map((t) => t.id) });
  }
  return row;
}

function restoreNote(actor: NoteActor, id: number): NoteRow {
  const existing = one<NoteRow>(qNotes.any, id);
  if (!existing || noteAccess(actor, existing) === null) throw new HttpError(404, "Note not found");
  if (noteAccess(actor, existing) !== "edit") throw new HttpError(403, "You can't edit this note");
  if (existing.deleted_at === null) throw new HttpError(409, "Note is not deleted");
  const tasks = all<TaskRow>(qNotes.tasksTrashedWith, existing.id, existing.deleted_at);
  const links = [
    ...all<LinkRow>(qLinks.trashedWith, existing.id, existing.deleted_at),
    ...all<LinkRow>(qLinks.pinnedTrashedWith, existing.id, existing.deleted_at),
  ];
  tx(() => {
    if (tasks.length > 0) requireNoteTaskWrite(actor, tasks[0]!.project_id);
    if (links.length > 0) requireLinkContainer(actor, existing.project_id);
    const now = Date.now();
    qNotes.restore.run(now, existing.id);
    for (const t of tasks) unmarkTaskDeleted(t.id, now);
    for (const l of links) qLinks.untrash.run(l.id);
    linkPreviews.wake();
  });
  const row = one<NoteRow>(qNotes.any, existing.id)!;
  announceNote(row);
  if (links.length > 0) sendTo(noteAudience(row), "links-changed", {});
  for (const [projectId, rows] of groupBy(tasks, (t) => t.project_id)) {
    broadcastTaskRows(projectId, rows.map((t) => getTask(t.id)));
  }
  return row;
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const item of items) map.set(key(item), [...(map.get(key(item)) ?? []), item]);
  return map;
}

/** Every live note this person can see, as metadata (for the snapshot). */
function notesVisibleTo(actor: Pick<NoteActor, "id" | "allowedProjectIds">): NoteRow[] {
  return all<NoteRow>(qNotes.metaForUser, actor.id).filter((r) => noteAccess(actor, r) !== null);
}

function searchNotes(actor: NoteActor, text: string, limit: number): NoteSearchResult[] {
  const match = ftsQuery(text);
  if (!match) return [];
  // Over-fetch a little: rows a restricted token can't see are dropped after the query.
  const rows = all<NoteRow & { snippet: string }>(qNotes.search, match, actor.id, limit * 2);
  return rows
    .filter((r) => noteAccess(actor, r) !== null)
    .slice(0, limit)
    .map((r) => ({ note: toNoteMeta(r), snippet: cleanSnippet(r.snippet) || excerptOf(r.body) }));
}

function noteRevisions(actor: NoteActor, id: number): NoteRevisionInfo[] {
  requireNote(actor, id, "view");
  type Row = { revision: number; title: string; author_id: number | null; via_name: string | null; updated_at: number; size: number };
  return all<Row>(qNotes.revisions, id).map((r) => ({
    revision: r.revision, title: r.title, authorId: r.author_id, via: r.via_name, createdAt: r.updated_at, size: r.size,
  }));
}

function noteRevision(actor: NoteActor, id: number, revision: number): NoteRevision {
  requireNote(actor, id, "view");
  const r = one<NoteRevisionRow>(qNotes.revision, id, revision);
  if (!r) throw new HttpError(404, "Revision not found");
  return {
    revision: r.revision, title: r.title, icon: r.icon, body: r.body, authorId: r.author_id, via: r.via_name,
    createdAt: r.updated_at, size: Buffer.byteLength(r.body, "utf8"),
  };
}

/** Puts an earlier version back as a new revision (so the revert itself can be undone). */
function revertNote(actor: NoteActor, id: number, revision: number): NoteRow {
  const existing = requireNote(actor, id, "edit");
  const r = one<NoteRevisionRow>(qNotes.revision, id, revision);
  if (!r) throw new HttpError(404, "Revision not found");
  return updateNote(actor, existing, { title: r.title, icon: r.icon, body: r.body, baseRevision: existing.revision }, { separateRevision: true });
}

// ---------- note comments: Markdown beside a note, anchored to a line by `^c<id>` (see shared/types.ts) ----------

const qComments = {
  any: db.prepare("SELECT * FROM note_comments WHERE id = ?"),
  liveOfNote: db.prepare("SELECT * FROM note_comments WHERE note_id = ? AND deleted_at IS NULL ORDER BY id"),
  idsOfNote: db.prepare("SELECT id FROM note_comments WHERE note_id = ?"),
  room: db.prepare(`
    SELECT count(*) AS count, coalesce(sum(length(CAST(body AS BLOB))), 0) AS bytes
    FROM note_comments WHERE note_id = ? AND deleted_at IS NULL AND id <> ?`),
  insert: db.prepare(`
    INSERT INTO note_comments (note_id, body, created_by, updated_by, updated_via_token_id, updated_via_name, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`),
  update: db.prepare(`
    UPDATE note_comments SET body = ?, updated_by = ?, updated_via_token_id = ?, updated_via_name = ?, updated_at = ?
    WHERE id = ? RETURNING *`),
  trash: db.prepare("UPDATE note_comments SET deleted_at = ? WHERE id = ?"),
  untrash: db.prepare("UPDATE note_comments SET deleted_at = NULL WHERE id = ? RETURNING *"),
  visibleTo: db.prepare(`
    SELECT c.* FROM note_comments c JOIN notes n ON n.id = c.note_id
    WHERE c.deleted_at IS NULL AND n.deleted_at IS NULL
      AND (n.owner_id = ?1 OR n.project_id IN (SELECT project_id FROM project_members WHERE user_id = ?1))
    ORDER BY c.note_id, c.id`),
};

function toNoteComment(r: NoteCommentRow): NoteComment {
  return {
    id: r.id,
    noteId: r.note_id,
    body: r.body,
    createdBy: r.created_by,
    updatedBy: r.updated_by,
    updatedVia: r.updated_via_name,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/**
 * A comment of a live note this person can see (404 otherwise, as if it didn't exist), editable
 * when `need` is "edit" (403 otherwise). `noteId` pins it to that note; `deleted` asks for one in the trash.
 */
function requireNoteComment(
  actor: NoteActor, id: number, need: "view" | "edit", opts: { noteId?: number; deleted?: boolean } = {},
): { note: NoteRow; comment: NoteCommentRow } {
  const found = visibleNoteComment(actor, id, opts.noteId);
  if (need === "edit" && found.access !== "edit") throw new HttpError(403, "You can't edit this note");
  const trashed = found.comment.deleted_at !== null;
  if (trashed && !opts.deleted) throw new HttpError(404, "Comment not found");
  if (!trashed && opts.deleted) throw new HttpError(409, "Comment is not deleted");
  return found;
}

/** A comment (live or trashed) of a live note this person can see, under `noteId` when given; 404 otherwise. */
function visibleNoteComment(actor: NoteActor, id: number, noteId: number | undefined): { note: NoteRow; comment: NoteCommentRow; access: "edit" | "view" } {
  const comment = one<NoteCommentRow>(qComments.any, id);
  const note = comment && (noteId === undefined || comment.note_id === noteId) ? one<NoteRow>(qNotes.live, comment.note_id) : undefined;
  const access = note ? noteAccess(actor, note) : null;
  if (!comment || !note || !access) throw new HttpError(404, "Comment not found");
  return { note, comment, access };
}

/** Runs an INSERT/UPDATE … RETURNING * on note_comments that must hit its row. */
function writeComment(stmt: StatementSync, ...args: SQLInputValue[]): NoteCommentRow {
  const row = one<NoteCommentRow>(stmt, ...args);
  if (!row) throw new HttpError(404, "Comment not found");
  return row;
}

/** A note keeps at most NOTE_COMMENTS_MAX comments and NOTE_COMMENTS_TOTAL_MAX_BYTES of them, `body` (comment `exceptId`'s new text) included. */
function checkCommentRoom(noteId: number, exceptId: number, body: string): void {
  const { count, bytes } = one<{ count: number; bytes: number }>(qComments.room, noteId, exceptId) ?? { count: 0, bytes: 0 };
  if (exceptId === 0 && count >= NOTE_COMMENTS_MAX) throw new HttpError(422, `A note keeps at most ${NOTE_COMMENTS_MAX} comments`);
  if (bytes + Buffer.byteLength(body, "utf8") > NOTE_COMMENTS_TOTAL_MAX_BYTES) {
    throw new HttpError(413, `A note's comments can take up to ${NOTE_COMMENTS_TOTAL_MAX_BYTES / 1024 / 1024} MB in all`);
  }
}

/** Inside a note's write: the body keeps only the comment ids that are this note's comments (in the trash too), one line each. */
function keepNoteCommentIds(noteId: number, body: string): string {
  if (!body.includes("^c")) return body;
  const ids = new Set(all<{ id: number }>(qComments.idsOfNote, noteId).map((r) => r.id));
  return keepCommentIds(body, (id) => ids.has(id));
}

/** The line (0-based) a comment anchor points at, as a 422 for people and agents when it can't be used. */
function commentLine(body: string, target: CommentAnchorTarget): number {
  try {
    return commentAnchorLine(body, target);
  } catch (err) {
    if (err instanceof NoteOpError) throw new HttpError(422, err.message);
    throw err;
  }
}

function announceNoteComments(note: Pick<NoteRow, "id" | "project_id" | "owner_id">): void {
  sendTo(noteAudience(note), "note-comments-changed", { noteId: note.id, projectId: note.project_id });
}

const isCommentRef = (v: unknown): v is { commentId: number } =>
  typeof v === "object" && v !== null && "commentId" in v && typeof v.commentId === "number";

/**
 * Adds a comment to a note the actor can edit. Without `anchor` it's loose until a line of the
 * note ends in its id (the app's editor puts it there); with one, the line gets the id in the same
 * transaction. A retry with the same `opKey` returns the comment the first try made.
 */
function createNoteComment(
  actor: NoteActor, noteId: number, body: string, opts: { opKey?: string | null; anchor?: CommentAnchorTarget } = {},
): { comment: NoteCommentRow; note: NoteRow; deduplicated: boolean } {
  const note = requireNote(actor, noteId, "edit");
  const seen = opts.opKey ? recallMcpOp(actor.id, opts.opKey) : null;
  const prior = seen && isCommentRef(seen.value) ? one<NoteCommentRow>(qComments.any, seen.value.commentId) : undefined;
  if (prior?.note_id === noteId) return { comment: prior, note, deduplicated: true };
  const line = opts.anchor ? commentLine(note.body, opts.anchor) : null;
  let saved = note;
  // updateNote's own announcements go out synchronously before this COMMIT, in the same tick, so no
  // reader can see them first.
  const comment = tx(() => {
    checkCommentRoom(noteId, 0, body);
    const now = Date.now();
    const row = writeComment(qComments.insert, noteId, body, actor.id, actor.id, actor.tokenId, actor.tokenName, now, now);
    if (opts.opKey) rememberMcpOp(actor.id, opts.opKey, { commentId: row.id }, now);
    if (line !== null) saved = updateNote(actor, note, { body: withCommentId(note.body, line, row.id), baseRevision: note.revision });
    return row;
  });
  announceNoteComments(saved);
  return { comment, note: saved, deduplicated: false };
}

/**
 * Changes a comment's text and/or where it's anchored: `anchor` moves its id to another line of the
 * note (null takes it off, leaving the comment loose). Moving it is a write to the note.
 */
function changeNoteComment(
  actor: NoteActor, id: number, change: { body?: string; anchor?: CommentAnchorTarget | null }, opts: { noteId?: number } = {},
): { comment: NoteCommentRow; note: NoteRow } {
  const { note, comment } = requireNoteComment(actor, id, "edit", opts);
  let nextBody = note.body;
  if (change.anchor !== undefined) {
    const without = keepCommentIds(note.body, (other) => other !== comment.id);
    nextBody = change.anchor === null ? without : withCommentId(without, commentLine(without, change.anchor), comment.id);
  }
  const newText = change.body !== undefined && change.body !== comment.body ? change.body : null;
  if (newText !== null) checkCommentRoom(note.id, comment.id, newText);
  let saved = note;
  const row = tx(() => {
    const updated = newText !== null
      ? writeComment(qComments.update, newText, actor.id, actor.tokenId, actor.tokenName, Date.now(), comment.id)
      : comment;
    if (nextBody !== note.body) saved = updateNote(actor, note, { body: nextBody, baseRevision: note.revision });
    return updated;
  });
  if (newText !== null) announceNoteComments(saved);
  return { comment: row, note: saved };
}

/** Moves a comment to the trash for 24 hours. Its id stays on its line, so restoring it puts it back in place. */
function trashNoteComment(actor: NoteActor, id: number, opts: { noteId?: number } = {}): { comment: NoteCommentRow; note: NoteRow } {
  const { note, comment } = requireNoteComment(actor, id, "edit", opts);
  qComments.trash.run(Date.now(), comment.id);
  announceNoteComments(note);
  return { comment, note };
}

function restoreNoteComment(actor: NoteActor, id: number, opts: { noteId?: number } = {}): { comment: NoteCommentRow; note: NoteRow } {
  const { note, comment } = requireNoteComment(actor, id, "edit", { ...opts, deleted: true });
  const row = tx(() => {
    checkCommentRoom(note.id, 0, comment.body);
    return writeComment(qComments.untrash, comment.id);
  });
  announceNoteComments(note);
  return { comment: row, note };
}

function noteComments(actor: NoteActor, noteId: number): { note: NoteRow; comments: NoteCommentRow[] } {
  const note = requireNote(actor, noteId, "view");
  return { note, comments: all<NoteCommentRow>(qComments.liveOfNote, noteId) };
}

registerNoteCommentRoutes({
  list: (user, noteId) => noteComments(user, noteId).comments.map(toNoteComment),
  create: (user, noteId, { body, clientOpId }) => {
    const result = createNoteComment(user, noteId, body, { opKey: clientOpId ? `note-comment:${noteId}:${clientOpId}` : null });
    return { comment: toNoteComment(result.comment), created: !result.deduplicated };
  },
  change: (user, noteId, id, body) => toNoteComment(changeNoteComment(user, id, { body }, { noteId }).comment),
  trash: (user, noteId, id) => { trashNoteComment(user, id, { noteId }); },
  restore: (user, noteId, id) => toNoteComment(restoreNoteComment(user, id, { noteId }).comment),
});

// ---------- Links: saved URLs, private or in a project. A note's 🔗 lines are links too ----------

type LinkRow = {
  id: number; project_id: number | null; owner_id: number | null; url: string; title: string;
  note_id: number | null; pinned_note_id: number | null; created_at: number; deleted_at: number | null; tags: string;
};

const LINK_TITLE_MAX = 200;

const qLinks = {
  visibleTo: db.prepare(`
    SELECT l.* FROM links l
    WHERE l.deleted_at IS NULL AND (l.owner_id = ?1 OR l.project_id IN (SELECT project_id FROM project_members WHERE user_id = ?1))
    ORDER BY l.created_at DESC, l.id DESC`),
  any: db.prepare("SELECT * FROM links WHERE id = ?"),
  live: db.prepare("SELECT * FROM links WHERE id = ? AND deleted_at IS NULL"),
  /** A live link to this URL in this place, preferring one that isn't a line of some note or pinned to one. */
  sameUrl: db.prepare(`
    SELECT * FROM links WHERE url = ? AND project_id IS ? AND owner_id IS ? AND deleted_at IS NULL
    ORDER BY note_id IS NOT NULL OR pinned_note_id IS NOT NULL, id LIMIT 1`),
  insert: db.prepare(`
    INSERT INTO links (project_id, owner_id, url, title, note_id, pinned_note_id, created_at, tags)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`),
  update: db.prepare("UPDATE links SET project_id = ?, owner_id = ?, url = ?, title = ?, note_id = ?, pinned_note_id = ? WHERE id = ? RETURNING *"),
  trash: db.prepare("UPDATE links SET deleted_at = ? WHERE id = ?"),
  untrash: db.prepare("UPDATE links SET deleted_at = NULL WHERE id = ?"),
  unlink: db.prepare("UPDATE links SET note_id = NULL WHERE id = ?"),
  ofNote: db.prepare("SELECT * FROM links WHERE note_id = ? AND deleted_at IS NULL ORDER BY id"),
  allOfNote: db.prepare("SELECT * FROM links WHERE note_id = ? ORDER BY id"),
  trashedWith: db.prepare("SELECT * FROM links WHERE note_id = ? AND deleted_at = ? ORDER BY id"),
  pinnedTo: db.prepare("SELECT * FROM links WHERE pinned_note_id = ? AND deleted_at IS NULL ORDER BY id"),
  pinnedTrashedWith: db.prepare("SELECT * FROM links WHERE pinned_note_id = ? AND deleted_at = ? ORDER BY id"),
  /** A live link to this URL in the note: one of its 🔗 lines, or pinned to it. */
  inNote: db.prepare("SELECT * FROM links WHERE (note_id = ?1 OR pinned_note_id = ?1) AND url = ?2 AND deleted_at IS NULL ORDER BY id LIMIT 1"),
  /** Another live link (not ?3) to this URL in the note. */
  otherInNote: db.prepare("SELECT 1 FROM links WHERE (note_id = ?1 OR pinned_note_id = ?1) AND url = ?2 AND id <> ?3 AND deleted_at IS NULL LIMIT 1"),
  /** The live link to this URL pinned to the note. */
  pinnedUrl: db.prepare("SELECT * FROM links WHERE pinned_note_id = ? AND url = ? AND deleted_at IS NULL ORDER BY id LIMIT 1"),
  pin: db.prepare("UPDATE links SET pinned_note_id = ? WHERE id = ? RETURNING *"),
  /** Unpins the note's other live links (not ?3) to this URL. */
  unpinUrl: db.prepare("UPDATE links SET pinned_note_id = NULL WHERE pinned_note_id = ? AND url = ? AND id <> ? AND deleted_at IS NULL"),
  movePinned: db.prepare("UPDATE links SET project_id = ?, owner_id = ? WHERE pinned_note_id = ? AND deleted_at IS NULL"),
};

function toSavedLink(link: LinkRow): SavedLink {
  const preview = previewOf(link);
  return {
    id: link.id, projectId: link.project_id, ownerId: link.owner_id, url: link.url, title: link.title,
    noteId: link.note_id, pinnedNoteId: link.pinned_note_id, createdAt: link.created_at, ...tagFields(link.tags),
    ...(preview ? { preview } : {}),
  };
}

/**
 * What this person may do with a link, as with notes: project links follow the project's
 * permissions; a private link is its owner's alone, and tokens restricted to some projects never see it.
 */
function linkAccess(actor: Pick<NoteActor, "id" | "allowedProjectIds">, l: Pick<LinkRow, "project_id" | "owner_id">): "edit" | "view" | null {
  if (l.project_id !== null) {
    if (can(actor, l.project_id, "edit-links")) return "edit";
    return can(actor, l.project_id, "view") ? "view" : null;
  }
  if (l.owner_id !== actor.id || actor.allowedProjectIds) return null;
  return "edit";
}

/** A live link this person can see (404 otherwise), and may edit when `need` is "edit" (403 otherwise). */
function requireLink(actor: NoteActor, id: number, need: "view" | "edit"): LinkRow {
  const row = one<LinkRow>(qLinks.live, id);
  const access = row ? linkAccess(actor, row) : null;
  if (!row || !access) throw new HttpError(404, "Link not found");
  if (need === "edit" && access !== "edit") throw new HttpError(403, DENIED["edit-links"]);
  return row;
}

/** Where a link may be saved: a project the actor can edit links in, or (null) their private links. */
function requireLinkContainer(actor: NoteActor, projectId: number | null): void {
  if (projectId !== null) {
    requireCan(actor, projectId, "edit-links");
  } else if (actor.allowedProjectIds) {
    throw new HttpError(403, "This token is limited to specific projects, so it can't use private links");
  }
}

function linkAudience(link: Pick<LinkRow, "project_id" | "owner_id">): number[] {
  return link.project_id === null ? [link.owner_id!] : memberIds(link.project_id);
}

function linksVisibleTo(actor: Pick<NoteActor, "id" | "allowedProjectIds">): LinkRow[] {
  return all<LinkRow>(qLinks.visibleTo, actor.id).filter((l) => linkAccess(actor, l) !== null);
}

type LinkPlace = Pick<LinkRow, "project_id" | "owner_id">;

/** The note a link stays pinned to once it's in `place`: none when it leaves the note's place. */
function pinIn(link: LinkRow, place: LinkPlace): number | null {
  return link.project_id === place.project_id && link.owner_id === place.owner_id ? link.pinned_note_id : null;
}

/** Neither a line of a note nor pinned to one (other than `noteId`). */
function unclaimedLink(link: LinkRow, noteId: number | null): boolean {
  return link.note_id === null && (link.pinned_note_id === null || link.pinned_note_id === noteId);
}

/** The note a link belongs to: the one it's a 🔗 line of, or pinned to. */
function linkNoteId(link: LinkRow): number | null {
  return link.note_id ?? link.pinned_note_id;
}

/** A picture is ready for whoever can see the links in its place. */
const linkPreviews = new LinkPreviews((link) => {
  sendTo(linkAudience(link), "links-changed", {});
}, (err) => logError("Couldn't save a link's preview", err));

type NewLink = { url: string; title: string; noteId?: number; pinnedNoteId?: number; createdAt: number; tags?: string[] | undefined };

function insertLink(place: LinkPlace, l: NewLink): LinkRow {
  const row = one<LinkRow>(qLinks.insert, place.project_id, place.owner_id, l.url, l.title, l.noteId ?? null, l.pinnedNoteId ?? null, l.createdAt, JSON.stringify(l.tags ?? []));
  if (!row) throw new Error("links insert returned no row");
  linkPreviews.wake();
  return row;
}

function parseSavedUrl(input: unknown): string {
  const url = canonicalUrl(text(input, "url", 4096));
  if (!url) throw new HttpError(400, "Enter an HTTP or HTTPS URL without embedded credentials");
  return url;
}

/** A title to store: what was given, or the site's name when there's none. Long ones are cut. */
function linkTitle(value: unknown, url: string): string {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) return new URL(url).hostname;
  if (typeof value !== "string") throw new HttpError(400, "title must be a string");
  const title = value.trim().replace(/\s+/g, " ");
  return title.length > LINK_TITLE_MAX ? `${title.slice(0, LINK_TITLE_MAX - 1)}…` : title;
}

/** Tells everyone who could see the link before or can now, and brings the notes it's a line of up to date. */
function announceLinkChange(before: LinkRow | null, after: LinkRow | null): void {
  const audience = new Set([...(before ? linkAudience(before) : []), ...(after ? linkAudience(after) : [])]);
  sendTo([...audience], "links-changed", {});
  const notes = new Set([before?.note_id, after?.note_id].filter((id): id is number => id != null));
  for (const noteId of notes) syncNoteLinks(noteId);
}

type LinkSaveInput = { url: unknown; title?: unknown; projectId: number | null; noteId?: number | null; tags?: string[] };

/**
 * Saves a URL privately (projectId null) or in a project. With `reuse`, a live link to the same URL
 * in the same place is returned instead of saving it twice (agents retry; the app doesn't ask).
 * With `noteId` it's pinned to that note's links (see pinNoteLink).
 */
function saveLink(actor: NoteActor, input: LinkSaveInput, opts: { reuse?: boolean } = {}): { link: LinkRow; existed: boolean } {
  if (input.noteId != null) return pinNoteLink(actor, input.noteId, input, opts);
  requireLinkContainer(actor, input.projectId);
  const url = parseSavedUrl(input.url);
  const ownerId = input.projectId === null ? actor.id : null;
  if (opts.reuse) {
    const existing = one<LinkRow>(qLinks.sameUrl, url, input.projectId, ownerId);
    if (existing) return { link: existing, existed: true };
  }
  const link = insertLink({ project_id: input.projectId, owner_id: ownerId }, { url, title: linkTitle(input.title, url), createdAt: Date.now(), tags: input.tags });
  announceLinkChange(null, link);
  return { link, existed: false };
}

/**
 * Saves a URL in a note's links without writing a line in its text: it lives where the note does
 * and needs the right to edit the note. A URL the note already has (a 🔗 line or pinned) is returned
 * as it is. With `reuse`, a saved link to the URL in the note's place that no note claims is pinned
 * instead of saving it twice.
 */
function pinNoteLink(actor: NoteActor, noteId: number, input: LinkSaveInput, opts: { reuse?: boolean }): { link: LinkRow; existed: boolean } {
  const note = requireNote(actor, noteId, "edit");
  if (input.projectId !== null && input.projectId !== note.project_id) {
    throw new HttpError(400, "A note's links live where the note does: leave projectId out");
  }
  requireLinkContainer(actor, note.project_id);
  const url = parseSavedUrl(input.url);
  const existing = one<LinkRow>(qLinks.inNote, note.id, url);
  if (existing && existing.project_id === note.project_id && existing.owner_id === note.owner_id) return { link: existing, existed: true };
  const loose = opts.reuse ? one<LinkRow>(qLinks.sameUrl, url, note.project_id, note.owner_id) : undefined;
  if (loose && unclaimedLink(loose, null)) {
    qLinks.pin.run(note.id, loose.id);
    const pinned = { ...loose, pinned_note_id: note.id };
    announceLinkChange(loose, pinned);
    return { link: pinned, existed: true };
  }
  const link = insertLink(note, { url, title: linkTitle(input.title, url), pinnedNoteId: note.id, createdAt: Date.now(), tags: input.tags });
  announceLinkChange(null, link);
  return { link, existed: false };
}

/**
 * Renames, re-points or moves a link (projectId null: private to the actor). A link that's a line of a
 * note keeps its line in step; moved out of the note's place, it leaves the note (a pinned one too).
 */
function changeLink(actor: NoteActor, id: number, change: LinkChange): LinkRow {
  const before = requireLink(actor, id, "edit");
  let projectId = before.project_id;
  let ownerId = before.owner_id;
  if (change.projectId !== undefined && change.projectId !== before.project_id) {
    requireLinkContainer(actor, change.projectId);
    projectId = change.projectId;
    ownerId = projectId === null ? actor.id : null;
  }
  const url = change.url !== undefined ? parseSavedUrl(change.url) : before.url;
  const title = change.title !== undefined ? linkTitle(change.title, url) : before.title;
  if (projectId === before.project_id && ownerId === before.owner_id && url === before.url && title === before.title) return before;
  const after = one<LinkRow>(qLinks.update, projectId, ownerId, url, title, before.note_id, pinAfterChange(before, { project_id: projectId, owner_id: ownerId }, url), before.id)!;
  unpinLineTwins(after);
  announceLinkChange(before, after);
  linkPreviews.wake(); // the address or the place may be another
  return reread(after);
}

/** A link as its note left it after announceLinkChange (a line moved elsewhere leaves the note). */
function reread(link: LinkRow): LinkRow {
  return one<LinkRow>(qLinks.any, link.id) ?? link;
}

/**
 * One link per URL in a note: when a 🔗 line's link has a URL (edited, re-pointed, restored), a link
 * pinned to the same note with it stops being pinned and stays saved as a plain link.
 */
function unpinLineTwins(link: LinkRow): void {
  if (link.note_id === null || link.deleted_at !== null) return;
  // Only while it stays the note's line: moved out of the note's place, syncNoteLinks takes it out of the note.
  const note = one<NoteRow>(qNotes.live, link.note_id);
  if (note && note.project_id === link.project_id && note.owner_id === link.owner_id) qLinks.unpinUrl.run(note.id, link.url, link.id);
}

/** The note a changed link stays pinned to: none once it's out of the note's place, or its new URL is already the note's. */
function pinAfterChange(before: LinkRow, place: LinkPlace, url: string): number | null {
  const pinned = pinIn(before, place);
  return pinned !== null && !one(qLinks.otherInNote, pinned, url, before.id) ? pinned : null;
}

/**
 * Moves a link to the trash for 24 hours (its note line goes away); restoreLink brings it back. With
 * `pinnedTo` (a note's links panel) only while it's still pinned to that note: by now it may be a line
 * someone wrote, which the panel never meant to take out of the text.
 */
function trashLink(actor: NoteActor, id: number, opts: { pinnedTo?: number | null } = {}): LinkRow {
  const link = requireLink(actor, id, "edit");
  if (opts.pinnedTo != null && link.pinned_note_id !== opts.pinnedTo) throw new HttpError(409, "That link isn't saved in this note's links anymore");
  qLinks.trash.run(Date.now(), link.id);
  announceLinkChange(link, null);
  return link;
}

function restoreLink(actor: NoteActor, id: number): LinkRow {
  const existing = one<LinkRow>(qLinks.any, id);
  const access = existing ? linkAccess(actor, existing) : null;
  if (!existing || !access) throw new HttpError(404, "Link not found");
  if (access !== "edit") throw new HttpError(403, DENIED["edit-links"]);
  if (existing.deleted_at === null) throw new HttpError(409, "Link is not deleted");
  qLinks.untrash.run(existing.id);
  linkPreviews.wake();
  unpinIfAway(existing);
  const row = one<LinkRow>(qLinks.any, existing.id)!;
  unpinLineTwins(row);
  announceLinkChange(null, row);
  return reread(row);
}

/**
 * A link pinned to a note that has moved elsewhere since, is gone or in the trash, or already has this
 * URL again (re-added, or written as a line) comes back as a plain saved link.
 */
function unpinIfAway(link: LinkRow): void {
  if (link.pinned_note_id === null) return;
  const note = one<NoteRow>(qNotes.any, link.pinned_note_id);
  const away = !note || note.deleted_at !== null || pinIn(link, note) === null;
  if (away || one(qLinks.otherInNote, link.pinned_note_id, link.url, link.id)) qLinks.pin.run(null, link.id);
}

/** The saved link a new 🔗 line takes: its URL pinned to this note, else a saved one in the place that no note claims. */
function adoptableLink(noteId: number, url: string, place: LinkPlace): LinkRow | undefined {
  const pinned = one<LinkRow>(qLinks.pinnedUrl, noteId, url);
  if (pinned) return pinned;
  const loose = one<LinkRow>(qLinks.sameUrl, url, place.project_id, place.owner_id);
  return loose && unclaimedLink(loose, null) ? loose : undefined;
}

// ----- 🔗 lines in notes (see shared/note-lines.ts) -----

/**
 * Note → links, inside the note's write transaction: saves a link for each new 🔗 line (or adopts a
 * saved link to the same URL that isn't in a note yet), updates links whose line changed, and trashes
 * links whose line is gone. A note's links live where the note does: its project, or its owner's
 * private links. Returns the body with the ids of new lines added (`^l45`), and whether links changed.
 */
function reconcileNoteLinks(actor: NoteActor, noteId: number, place: Pick<LinkRow, "project_id" | "owner_id">, body: string, now: number): { body: string; changed: boolean } {
  const lines = parseLinkLines(body).flatMap((l) => {
    const url = canonicalUrl(l.url);
    return url ? [{ ...l, url }] : [];
  });
  const linked = all<LinkRow>(qLinks.ofNote, noteId);
  if (lines.length === 0 && linked.length === 0) return { body, changed: false };
  const inPlace = (l: LinkRow) => l.project_id === place.project_id && l.owner_id === place.owner_id;

  const byId = new Map(linked.map((l) => [l.id, l]));
  const claimed = new Map<number, LinkLine>();
  const fresh: LinkLine[] = [];
  for (const line of lines) {
    let link = line.id !== null && !claimed.has(line.id) ? byId.get(line.id) : undefined;
    if (!link && line.id !== null && !claimed.has(line.id)) {
      // A saved link written in by its id (say, from list_links), or one of this note's links still in
      // the trash (its line went away for a moment), is taken back: same URL, same place only.
      const other = one<LinkRow>(qLinks.any, line.id);
      const loose = other?.deleted_at === null && unclaimedLink(other, noteId);
      const ours = other?.deleted_at != null && other.note_id === noteId;
      if (other && inPlace(other) && other.url === line.url && (loose || ours)) link = other;
    }
    if (link) claimed.set(link.id, line);
    else fresh.push(line);
  }
  const removed = linked.filter((l) => !claimed.has(l.id));
  // A line retyped without its id (an agent rewriting the list) keeps its link when the URL matches,
  // and so does one whose link went to the trash with its line minutes ago (the latest one first).
  const trashed = all<LinkRow>(qLinks.allOfNote, noteId)
    .filter((l) => l.deleted_at !== null && l.deleted_at > now - 10 * 60_000 && inPlace(l) && !claimed.has(l.id))
    .sort((a, b) => b.deleted_at! - a.deleted_at! || b.id - a.id);
  for (const line of [...fresh]) {
    // The note's pinned link to this URL becomes the line (adoptableLink), not an older copy.
    if (one(qLinks.pinnedUrl, noteId, line.url)) continue;
    for (const candidates of [removed, trashed]) {
      const i = candidates.findIndex((l) => l.url === line.url);
      if (i < 0) continue;
      claimed.set(candidates[i]!.id, line);
      candidates.splice(i, 1);
      fresh.splice(fresh.indexOf(line), 1);
      break;
    }
  }

  let changed = false;
  let allowed = false;
  const allow = () => {
    if (!allowed) requireLinkContainer(actor, place.project_id);
    allowed = true;
    changed = true;
  };
  const lineEdits = new Map<number, string>();
  for (const [linkId, line] of claimed) {
    const link = byId.get(linkId) ?? one<LinkRow>(qLinks.any, linkId)!;
    const title = line.title === null ? link.title : linkTitle(line.title, line.url);
    // A pinned link taken by its line has no note_id yet, so it's always written here (and loses the pin).
    if (link.url !== line.url || link.title !== title || link.note_id !== noteId || link.deleted_at !== null || !inPlace(link)) {
      allow();
      if (!inPlace(link)) requireLinkContainer(actor, link.project_id); // the note moved and takes it along
      qLinks.update.run(place.project_id, place.owner_id, line.url, title, noteId, null, linkId);
      if (link.deleted_at !== null) qLinks.untrash.run(linkId);
      qLinks.unpinUrl.run(noteId, line.url, linkId); // see unpinLineTwins
      linkPreviews.wake(); // the address or the place may be another
    }
    if (line.id !== linkId || line.title === null) lineEdits.set(line.index, renderLinkLine({ ...line, title, id: linkId }));
  }
  for (const line of fresh) {
    allow();
    const adopted = adoptableLink(noteId, line.url, place);
    let link: LinkRow;
    if (adopted) {
      link = one<LinkRow>(qLinks.update, place.project_id, place.owner_id, adopted.url, line.title === null ? adopted.title : linkTitle(line.title, line.url), noteId, null, adopted.id)!;
    } else {
      link = insertLink(place, { url: line.url, title: linkTitle(line.title, line.url), noteId, createdAt: now });
    }
    lineEdits.set(line.index, renderLinkLine({ ...line, title: link.title, id: link.id }));
  }
  for (const l of removed) {
    allow();
    qLinks.trash.run(now, l.id);
  }
  return { body: lineEdits.size > 0 ? rewriteLines(body, lineEdits) : body, changed };
}

/**
 * Links → note: after links change anywhere (Links, another device, MCP), rewrites their 🔗 lines so
 * the note shows the truth. Links moved out of the note's place are unlinked; trashed ones lose their
 * line; one brought back from the trash gets its line again at the end. A note already in step isn't written.
 */
function syncNoteLinks(noteId: number): void {
  const note = one<NoteRow>(qNotes.any, noteId);
  if (!note) return;
  if (note.deleted_at !== null) return unlinkStrays(note); // it keeps its lines for when it's restored
  const lineOf = new Map<number, LinkLine>();
  for (const l of parseLinkLines(note.body)) if (l.id !== null && !lineOf.has(l.id)) lineOf.set(l.id, l);
  const changes = new Map<number, string | null>();
  const append: string[] = [];
  for (const link of all<LinkRow>(qLinks.allOfNote, noteId)) {
    const line = lineOf.get(link.id);
    const elsewhere = link.project_id !== note.project_id || link.owner_id !== note.owner_id;
    if (link.deleted_at !== null || elsewhere) {
      if (line) changes.set(line.index, null);
      if (link.deleted_at === null) qLinks.unlink.run(link.id);
      continue;
    }
    if (!line) append.push(renderLinkLine({ indent: "", bullet: "-", title: link.title, url: link.url, id: link.id }));
    else if (canonicalUrl(line.url) !== link.url || (line.title ?? link.title) !== link.title) {
      changes.set(line.index, renderLinkLine({ ...line, title: link.title, url: link.url, id: link.id }));
    }
  }
  if (changes.size === 0 && append.length === 0) return;
  saveSyncedNoteBody(note, rewriteLines(note.body, changes, new Map(), append));
}

/** A trashed note lets go of links that went elsewhere meanwhile (restored, then moved), like a live one does. */
function unlinkStrays(note: NoteRow): void {
  for (const link of all<LinkRow>(qLinks.allOfNote, note.id)) {
    if (link.deleted_at === null && (link.project_id !== note.project_id || link.owner_id !== note.owner_id)) qLinks.unlink.run(link.id);
  }
}

registerLinkRoutes({
  list: (user) => linksVisibleTo(user).map(toSavedLink),
  save: (user, input) => toSavedLink(saveLink(user, input).link),
  change: (user, id, change) => toSavedLink(changeLink(user, id, change)),
  trash: (user, id, pinnedTo) => trashLink(user, id, { pinnedTo }),
  restore: (user, id) => toSavedLink(restoreLink(user, id)),
  previewUrl: (user, id, previewId) => {
    const key = previewKey(requireLink(user, id, "view"), previewId);
    if (!key || !storageConfigured()) throw new HttpError(404, "This link has no preview");
    return readUrl(key);
  },
});

const imageService = new ImageService({ sendTo, checkRateLimit });
registerImageRoutes(imageService);
const imageBoard = new ImageBoardService(sendTo);
registerImageBoardRoutes(imageBoard);

registerViewRoutes((userId, views) => sendTo([userId], "views", { views }));

function tagFields(raw: string): { tags?: string[] } {
  const tags = storedTags(raw);
  return tags.length ? { tags } : {};
}

function storedTagColors(raw: string): TagColors {
  return raw === "{}" ? {} : JSON.parse(raw) as TagColors;
}

function tagColorFields(raw: string): { tagColors?: TagColors } {
  return raw === "{}" ? {} : { tagColors: storedTagColors(raw) };
}

function parseTagColor(value: unknown): TagColor | null {
  if (value === null) return null;
  if (typeof value !== "string" || !(TAG_COLORS as readonly string[]).includes(value)) {
    throw new HttpError(400, `color must be one of ${TAG_COLORS.join(", ")}, or null for the default`);
  }
  return value as TagColor;
}

/**
 * Picks a tag's color where it lives: a project (everyone in it sees the color) or, with null, the
 * actor's private notes and links. A null color goes back to the default one.
 */
function setTagColor(actor: NoteActor, projectId: number | null, tag: unknown, color: unknown): TagColors {
  const key = tagKey(parseTag(tag));
  const next = parseTagColor(color);
  let colors: TagColors;
  if (projectId !== null) {
    requireCan(actor, projectId, "edit-settings");
    colors = storedTagColors(one<ProjectRow>(q.project, projectId)!.tag_colors);
  } else {
    if (actor.allowedProjectIds) throw new HttpError(403, "This token is limited to specific projects, so it can't change private tags");
    colors = storedTagColors(one<{ tag_colors: string }>(q.userTagColors, actor.id)!.tag_colors);
  }
  if ((colors[key] ?? null) === next) return colors;
  if (next === null) delete colors[key];
  else colors[key] = next;
  if (Object.keys(colors).length > TAG_COLOR_LIMIT) throw new HttpError(400, `At most ${TAG_COLOR_LIMIT} tag colors per place`);
  if (projectId !== null) {
    q.setProjectTagColors.run(JSON.stringify(colors), projectId);
    broadcast(projectId, "project", { project: getProject(projectId) });
  } else {
    q.setUserTagColors.run(JSON.stringify(colors), actor.id);
    sendTo([actor.id], "me", { me: getMe(actor.id) });
  }
  return colors;
}

const privateTagSources = db.prepare(`
  SELECT tags FROM notes WHERE owner_id = ?1 AND deleted_at IS NULL AND tags != '[]'
  UNION ALL SELECT tags FROM links WHERE owner_id = ?1 AND deleted_at IS NULL AND tags != '[]'`);
const projectTagSources = db.prepare(`
  SELECT tags FROM tasks WHERE project_id = ?1 AND deleted_at IS NULL AND tags != '[]'
  UNION ALL SELECT tags FROM notes WHERE project_id = ?1 AND deleted_at IS NULL AND tags != '[]'
  UNION ALL SELECT tags FROM links WHERE project_id = ?1 AND deleted_at IS NULL AND tags != '[]'`);

/** Tags already used in a project (or, with null, in the actor's private notes and links), for suggestions. */
function tagsInUse(actor: NoteActor, projectId: number | null): string[] {
  if (projectId !== null) requireCan(actor, projectId, "view");
  else if (actor.allowedProjectIds) return [];
  const rows = all<{ tags: string }>(projectId === null ? privateTagSources : projectTagSources, projectId ?? actor.id);
  return uniqueTags(rows.flatMap((row) => storedTags(row.tags)));
}

/**
 * Adds and removes labels on one item, checking the same permission as editing it. Only the labels
 * named change, so two people (or a person and an agent) can tag the same item at once.
 */
function changeTags(actor: NoteActor, entity: TagEntity, id: number, change: { add?: unknown; remove?: unknown }): string[] {
  const { add, remove } = parseTagChange(change);
  let raw: string;
  let announce: () => void;
  switch (entity) {
    case "tasks": {
      const task = requireTask(actor, id, "edit-tasks");
      raw = task.tags;
      announce = () => broadcastTaskRow(task.project_id, getTask(id));
      break;
    }
    case "notes":
      raw = requireNote(actor, id, "edit").tags;
      announce = () => announceNote(requireNote(actor, id, "view"));
      break;
    case "links": {
      const link = requireLink(actor, id, "edit");
      raw = link.tags;
      announce = () => sendTo(linkAudience(link), "links-changed", {});
      break;
    }
  }
  const tags = retag(raw, { add, remove });
  if (tags) {
    setEntityTags[entity].run(JSON.stringify(tags), id);
    announce();
  }
  return tags ?? storedTags(raw);
}

/** The tags in use in one place (a project, or null: the actor's private notes and links) with their colors, A→Z. */
function placeTags(actor: NoteActor, projectId: number | null): { name: string; color: TagColor; projectId: number | null }[] {
  const colors = projectId !== null
    ? storedTagColors(one<ProjectRow>(q.project, projectId)?.tag_colors ?? "{}")
    : storedTagColors(one<{ tag_colors: string }>(q.userTagColors, actor.id)!.tag_colors);
  return tagsInUse(actor, projectId)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ name, color: tagColor(name, colors), projectId }));
}

/** Every place's tags this actor can see: their projects', then their private ones. */
function allTagsInUse(actor: NoteActor): { name: string; color: TagColor; projectId: number | null }[] {
  const projectIds = all<ProjectRow>(q.stateProjects, actor.id).map((p) => p.id).filter((id) => can(actor, id, "view"));
  return [...projectIds.flatMap((id) => placeTags(actor, id)), ...(actor.allowedProjectIds ? [] : placeTags(actor, null))];
}

registerTagRoutes({ tagsInUse, changeTags, setTagColor });
registerNoteRoutes({
  createTaggedNote, searchNotes, requireNote, updateNote, deleteNote, restoreNote, toNote,
  noteRevisions, noteRevision, revertNote,
});

// ---------- MCP endpoint (/mcp) ----------

const MCP_WRITE_LIMIT_PER_MIN = Math.max(1, Number(process.env["MCP_WRITE_LIMIT_PER_MIN"] ?? 60) || 60);

function toMcpPerson(p: Profile): McpPerson {
  return { id: p.id, username: p.username, displayName: p.displayName };
}

function resolvePeopleMap(userIds: Iterable<number>): Map<number, McpPerson> {
  const unique = [...new Set(userIds)];
  const map = new Map<number, McpPerson>();
  if (unique.length === 0) return map;
  const placeholders = unique.map(() => "?").join(",");
  for (const row of all<ProfileRow>(
    db.prepare(`SELECT ${PROFILE_COLS} FROM users u LEFT JOIN avatars a ON a.user_id = u.id WHERE u.id IN (${placeholders})`),
    ...unique,
  )) {
    map.set(row.id, toMcpPerson(toProfile(row)));
  }
  return map;
}

function toMcpTasks(rows: TaskRow[], projectNames: Map<number, string>, forUserId?: number): McpTask[] {
  const ids = new Set<number>();
  for (const r of rows) {
    if (r.created_by !== null) ids.add(r.created_by);
    if (r.completed_by !== null) ids.add(r.completed_by);
    if (r.assigned_to !== null) ids.add(r.assigned_to);
  }
  const people = resolvePeopleMap(ids);
  const noteTitles = new Map<number, string>();
  for (const r of rows) {
    if (r.note_id !== null && !noteTitles.has(r.note_id)) noteTitles.set(r.note_id, one<NoteRow>(qNotes.live, r.note_id)?.title ?? "");
  }
  return rows.map((r) => {
    const subtasks = all<SubtaskRow>(q.subtasksForTask, r.id).map((s) => ({
      id: s.id,
      title: s.title,
      done: s.done === 1,
    }));
    const reminders =
      forUserId !== undefined
        ? all<TaskReminderRow>(q.remindersForTaskUser, r.id, forUserId).map((rem) => ({
            id: rem.id,
            offsetMinutes: rem.offset_minutes,
            remindAt: new Date(rem.remind_at).toISOString(),
            sentAt: rem.sent_at !== null ? new Date(rem.sent_at).toISOString() : null,
          }))
        : [];
    const prio = (TASK_PRIORITIES as readonly number[]).includes(r.priority) ? (r.priority as TaskPriority) : 0;
    return {
      id: r.id,
      projectId: r.project_id,
      projectName: projectNames.get(r.project_id) ?? "",
      title: r.title,
      done: r.done === 1,
      dueDate: r.due_date,
      dueTime: r.due_time ?? null,
      dueTz: r.due_tz ?? null,
      priority: prio,
      recurrence: parseStoredRecurrence(r.recurrence ?? null),
      subtasks,
      reminders,
      createdBy: r.created_by !== null ? (people.get(r.created_by) ?? null) : null,
      completedBy: r.completed_by !== null ? (people.get(r.completed_by) ?? null) : null,
      assignedTo: r.assigned_to !== null ? (people.get(r.assigned_to) ?? null) : null,
      createdVia: r.created_via_name ?? null,
      completedVia: r.completed_via_name ?? null,
      noteId: r.note_id,
      noteTitle: r.note_id !== null ? noteTitles.get(r.note_id) || null : null,
      tags: storedTags(r.tags),
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  });
}

function toMcpNoteSummaries(rows: NoteRow[]): McpNoteSummary[] {
  const people = resolvePeopleMap(rows.flatMap((r) => [r.updated_by, r.created_by]).filter((id): id is number => id !== null));
  const projectNames = new Map<number, string>();
  for (const r of rows) {
    if (r.project_id !== null && !projectNames.has(r.project_id)) projectNames.set(r.project_id, one<ProjectRow>(q.project, r.project_id)?.name ?? "");
  }
  return rows.map((r) => ({
    id: r.id,
    projectId: r.project_id,
    projectName: r.project_id !== null ? projectNames.get(r.project_id) ?? null : null,
    parentId: r.parent_id,
    title: r.title,
    icon: r.icon,
    revision: r.revision,
    excerpt: excerptOf(r.body),
    tags: storedTags(r.tags),
    updatedBy: r.updated_by !== null ? people.get(r.updated_by) ?? null : null,
    updatedVia: r.updated_via_name,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

function toMcpNote(row: NoteRow, opts: { withLineNumbers?: boolean; withTasks?: boolean } = {}): McpNote {
  const summary = toMcpNoteSummaries([row])[0]!;
  const createdBy = row.created_by !== null ? resolvePeopleMap([row.created_by]).get(row.created_by) ?? null : null;
  const tasks = opts.withTasks === false
    ? []
    : all<TaskRow>(qNotes.liveTasks, row.id).map((t) => ({ id: t.id, title: t.title, done: t.done === 1, dueDate: t.due_date }));
  const noteLink = (l: LinkRow) => ({ id: l.id, title: l.title, url: l.url });
  const links = opts.withTasks === false ? [] : all<LinkRow>(qLinks.ofNote, row.id).map(noteLink);
  const pinnedLinks = opts.withTasks === false ? [] : all<LinkRow>(qLinks.pinnedTo, row.id).map(noteLink);
  const comments = opts.withTasks === false
    ? []
    : all<NoteCommentRow>(qComments.liveOfNote, row.id).map((c) => ({
      id: c.id,
      anchor: mcpCommentAnchor(row.body, c.id),
      excerpt: excerptOf(c.body, 120) || c.body.replace(/\s+/g, " ").trim().slice(0, 120),
      size: Buffer.byteLength(c.body, "utf8"),
    }));
  const width = String(row.body.split("\n").length).length;
  return {
    ...summary,
    markdown: row.body,
    ...(opts.withLineNumbers
      ? { numberedMarkdown: row.body.split("\n").map((line, i) => `${String(i + 1).padStart(width)}| ${line}`).join("\n") }
      : {}),
    createdBy,
    tasks,
    links,
    pinnedLinks,
    comments,
  };
}

/** Where comment `id` is anchored in a note's body, for agents. */
function mcpCommentAnchor(body: string, id: number): McpNoteCommentAnchor {
  const anchor = parseCommentAnchors(body).find((a) => a.id === id);
  if (!anchor) return null;
  const text = withoutLineIds(anchor.text).text.trim();
  return { line: anchor.index + 1, text, heading: /^\s{0,3}#{1,6}[ \t]/.test(anchor.text) };
}

/** Comments as agents see them, anchored in their note's current body. */
function toMcpNoteComments(rows: NoteCommentRow[], body: string): McpNoteComment[] {
  const people = resolvePeopleMap(rows.flatMap((r) => [r.created_by, r.updated_by]).filter((id): id is number => id !== null));
  return rows.map((r) => mcpNoteComment(r, body, people));
}

function toMcpNoteComment(comment: NoteCommentRow, note: NoteRow): McpNoteComment {
  const ids = [comment.created_by, comment.updated_by].filter((id): id is number => id !== null);
  return mcpNoteComment(comment, note.body, resolvePeopleMap(ids));
}

function mcpNoteComment(r: NoteCommentRow, body: string, people: Map<number, McpPerson>): McpNoteComment {
  const person = (id: number | null) => (id !== null ? people.get(id) ?? null : null);
  return {
    id: r.id,
    noteId: r.note_id,
    markdown: r.body,
    anchor: mcpCommentAnchor(body, r.id),
    createdBy: person(r.created_by),
    updatedBy: person(r.updated_by),
    updatedVia: r.updated_via_name,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

function toMcpLinks(rows: LinkRow[]): McpLink[] {
  const projectNames = new Map<number, string>();
  const noteTitles = new Map<number, string | null>();
  for (const r of rows) {
    if (r.project_id !== null && !projectNames.has(r.project_id)) projectNames.set(r.project_id, one<ProjectRow>(q.project, r.project_id)?.name ?? "");
    const noteId = linkNoteId(r);
    if (noteId !== null && !noteTitles.has(noteId)) noteTitles.set(noteId, one<NoteRow>(qNotes.live, noteId)?.title ?? null);
  }
  return rows.map((r) => ({
    id: r.id,
    url: r.url,
    title: r.title,
    projectId: r.project_id,
    projectName: r.project_id !== null ? projectNames.get(r.project_id) ?? null : null,
    noteId: r.note_id,
    pinnedNoteId: r.pinned_note_id,
    noteTitle: noteTitles.get(linkNoteId(r) ?? 0) ?? null,
    tags: storedTags(r.tags),
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

function toMcpImage(r: ImageRow): McpImage {
  return {
    id: r.id,
    caption: r.caption,
    sourceUrl: r.source_url,
    projectId: r.project_id,
    projectName: r.project_id !== null ? one<ProjectRow>(q.project, r.project_id)?.name ?? null : null,
    width: r.width,
    height: r.height,
    canvas: { x: r.board_x, y: r.board_y, z: r.board_z },
    createdAt: new Date(r.created_at).toISOString(),
  };
}

/** Lowercase without accents, for matching typed words against titles and URLs. */
function foldForSearch(value: string): string {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/** A clearer conflict for agents: they can't see the 409 body, so the message says what to do. */
function explainNoteConflict<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof HttpError && err.status === 409 && err.extra?.["note"]) {
      const current = err.extra["note"] as Note;
      throw new HttpError(409, `The note changed since you read it (it's now at revision ${current.revision}). Read it again with get_note and apply your change to the new text.`);
    }
    throw err;
  }
}

function buildMcpProjectSummary(userId: number, project: Project): McpProjectSummary {
  const projectId = project.id;
  const access = projectAccess(userId, projectId);
  const pref = prefsOf(userId, projectId);
  const counts = one<{ open_count: number; completed_count: number }>(
    db.prepare(
      "SELECT SUM(CASE WHEN done = 0 THEN 1 ELSE 0 END) AS open_count, SUM(CASE WHEN done = 1 THEN 1 ELSE 0 END) AS completed_count FROM tasks WHERE project_id = ? AND deleted_at IS NULL",
    ),
    projectId,
  );
  return {
    id: project.id,
    name: project.name,
    description: project.description,
    icon: project.icon,
    color: project.color,
    role: access?.role ?? "unknown",
    invitePolicy: project.invitePolicy,
    archived: Boolean(pref.archived),
    muted: Boolean(pref.muted),
    openCount: counts?.open_count ?? 0,
    completedCount: counts?.completed_count ?? 0,
    members: project.members.map(toMcpPerson),
  };
}

function resolveAssignedToFilter(
  user: McpPrincipal,
  value: number | string,
): { kind: "unassigned" } | { kind: "user"; userId: number } | { kind: "none" } {
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 1) throw new HttpError(400, "assignedTo must be a positive integer");
    return { kind: "user", userId: value };
  }
  const cleaned = value.trim().replace(/^@/, "");
  if (!cleaned) throw new HttpError(400, "assignedTo cannot be empty");
  if (cleaned.toLowerCase() === "unassigned") return { kind: "unassigned" };
  if (cleaned.toLowerCase() === "me") return { kind: "user", userId: user.id };
  if (/^\d+$/.test(cleaned)) return { kind: "user", userId: Number(cleaned) };
  const found = one<UserRow>(q.userByName, cleaned);
  if (!found) return { kind: "none" };
  return { kind: "user", userId: found.id };
}

// ---------- MCP-only plumbing ----------

/** A retried MCP write with the same key gets the first call's result (keys expire with the table's sweep). */
function recallMcpOp(userId: number, opKey: string): { value: unknown } | null {
  const row = one<{ response_json: string }>(q.mcpOpRecall, userId, opKey);
  return row ? { value: JSON.parse(row.response_json) } : null;
}

function rememberMcpOp(userId: number, opKey: string, value: unknown, now: number): void {
  q.mcpOpRemember.run(opKey, userId, JSON.stringify(value), now);
}

const isNoteRef = (v: unknown): v is { noteId: number } =>
  typeof v === "object" && v !== null && "noteId" in v && typeof v.noteId === "number";

/** The note an earlier create_note with this key made, if it's still there and visible to `user`. */
function recalledNote(user: McpPrincipal, opKey: string): NoteRow | null {
  const seen = recallMcpOp(user.id, opKey);
  const row = seen && isNoteRef(seen.value) ? one<NoteRow>(qNotes.live, seen.value.noteId) : undefined;
  return row && noteAccess(user, row) ? row : null;
}

/** One page of `rows` plus where the next one starts (null on the last page). */
function pageOf<T>(rows: readonly T[], offset: number, limit: number) {
  const page = rows.slice(offset, offset + limit);
  const end = offset + page.length;
  return { page, total: rows.length, offset, nextOffset: end < rows.length ? end : null };
}

const mcpService: McpService = {
  checkWriteRateLimit(tokenId) {
    checkRateLimit(`mcp:write:token:${tokenId}`, MCP_WRITE_LIMIT_PER_MIN, 60_000);
  },

  whoami(user) {
    const me = getMe(user.id);
    return {
      user: { id: me.id, username: me.username, displayName: me.displayName, guest: me.guest },
      token: {
        id: user.tokenId,
        name: user.tokenName,
        scopes: TOKEN_SCOPES.filter((s) => user.scopes.has(s)),
        allowedProjectIds: user.allowedProjectIds ? [...user.allowedProjectIds] : null,
        readonlyMode: Boolean(user.readonlyMode),
        expiresAt: user.tokenExpiresAt !== null ? new Date(user.tokenExpiresAt).toISOString() : null,
      },
    };
  },

  listProjects(user, { includeArchived }) {
    const projectRows = all<ProjectRow & { position: number; last_seen_at: number }>(q.stateProjects, user.id)
      .filter((l) => isProjectAllowed(user, l.id));
    const prefsByProject = new Map(all<ProjectPrefsRow>(q.prefsForUser, user.id).map((p) => [p.project_id, formatPrefs(p)]));
    const membersByProject = new Map<number, McpPerson[]>();
    for (const m of all<ProfileRow & { project_id: number }>(q.stateMembers, user.id)) {
      if (!isProjectAllowed(user, m.project_id)) continue;
      const arr = membersByProject.get(m.project_id) ?? [];
      arr.push(toMcpPerson(toProfile(m)));
      membersByProject.set(m.project_id, arr);
    }
    const countsByProject = new Map<number, { open: number; done: number }>();
    for (const row of all<{ project_id: number; open_count: number; done_count: number }>(
      db.prepare(`
        SELECT t.project_id,
          SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END) AS open_count,
          SUM(CASE WHEN t.done = 1 THEN 1 ELSE 0 END) AS done_count
        FROM tasks t
        JOIN project_members m ON m.project_id = t.project_id
        WHERE m.user_id = ? AND t.deleted_at IS NULL
        GROUP BY t.project_id`),
      user.id,
    )) {
      countsByProject.set(row.project_id, { open: row.open_count ?? 0, done: row.done_count ?? 0 });
    }
    const out: McpProjectSummary[] = [];
    for (const l of projectRows) {
      const pref = prefsByProject.get(l.id);
      const archived = Boolean(pref?.archived);
      if (!includeArchived && archived) continue;
      const access = projectAccess(user.id, l.id);
      const counts = countsByProject.get(l.id);
      out.push({
        id: l.id,
        name: l.name,
        description: l.description ?? null,
        icon: l.icon,
        color: l.color,
        role: access?.role ?? "unknown",
        invitePolicy: l.invite_policy,
        archived,
        muted: Boolean(pref?.muted),
        openCount: counts?.open ?? 0,
        completedCount: counts?.done ?? 0,
        members: membersByProject.get(l.id) ?? [],
      });
    }
    return out;
  },

  getTask(user, taskId) {
    const row = requireTask(user, taskId, "view");
    const projectRow = one<ProjectRow>(q.project, row.project_id);
    return toMcpTasks([row], new Map([[row.project_id, projectRow?.name ?? ""]]), user.id)[0]!;
  },

  getTasks(user, opts) {
    const today = opts.today === undefined ? new Date().toISOString().slice(0, 10) : parseDueDate(opts.today)!;
    const dueBefore = opts.dueBefore === undefined ? undefined : parseDueDate(opts.dueBefore)!;
    const dueAfter = opts.dueAfter === undefined ? undefined : parseDueDate(opts.dueAfter)!;
    const assigneeFilter = opts.assignedTo === undefined ? null : resolveAssignedToFilter(user, opts.assignedTo);
    const tag = opts.tag === undefined ? null : tagKey(parseTag(opts.tag));
    const projectNames = new Map<number, string>();
    const archivedIds = new Set(
      all<ProjectPrefsRow>(q.prefsForUser, user.id)
        .filter((p) => p.archived === 1)
        .map((p) => p.project_id),
    );
    let rows: TaskRow[];
    if (opts.projectId !== undefined) {
      requireCan(user, opts.projectId, "view");
      const l = one<ProjectRow>(q.project, opts.projectId)!;
      projectNames.set(l.id, l.name);
      rows = all<TaskRow>(q.tasksForProject, opts.projectId);
    } else {
      for (const l of all<ProjectRow>(q.stateProjects, user.id)) {
        if (isProjectAllowed(user, l.id)) projectNames.set(l.id, l.name);
      }
      rows = all<TaskRow>(q.stateTasks, user.id).filter((r) => isProjectAllowed(user, r.project_id));
      if (!opts.includeArchived) rows = rows.filter((r) => !archivedIds.has(r.project_id));
    }

    const filtered = rows.filter((r) => {
      if (opts.status === "open" && r.done === 1) return false;
      if (opts.status === "done" && r.done === 0) return false;
      if (opts.overdue && (r.done === 1 || r.due_date === null || r.due_date >= today)) return false;
      if (opts.dueToday && r.due_date !== today) return false;
      if (opts.hasDueDate === true && r.due_date === null) return false;
      if (opts.hasDueDate === false && r.due_date !== null) return false;
      if (dueBefore !== undefined && (r.due_date === null || r.due_date > dueBefore)) return false;
      if (dueAfter !== undefined && (r.due_date === null || r.due_date < dueAfter)) return false;
      if (opts.priority !== undefined && (r.priority ?? 0) !== opts.priority) return false;
      if (opts.hasRecurrence === true && !r.recurrence) return false;
      if (opts.hasRecurrence === false && Boolean(r.recurrence)) return false;
      if (opts.assignedToMe && r.assigned_to !== user.id) return false;
      if (tag !== null && !matchesTag({ tags: storedTags(r.tags) }, tag)) return false;
      if (assigneeFilter) {
        if (assigneeFilter.kind === "none") return false;
        if (assigneeFilter.kind === "unassigned" && r.assigned_to !== null) return false;
        if (assigneeFilter.kind === "user" && r.assigned_to !== assigneeFilter.userId) return false;
      }
      return true;
    });
    const slice = filtered.slice(opts.offset, opts.offset + opts.limit);
    const nextOffset = opts.offset + slice.length < filtered.length ? opts.offset + slice.length : null;
    return {
      tasks: toMcpTasks(slice, projectNames, user.id),
      total: filtered.length,
      offset: opts.offset,
      nextOffset,
      truncated: nextOffset !== null,
    };
  },

  searchTasks(user, opts) {
    const projectNames = new Map<number, string>();
    const archivedIds = new Set(
      all<ProjectPrefsRow>(q.prefsForUser, user.id)
        .filter((p) => p.archived === 1)
        .map((p) => p.project_id),
    );
    let rows: TaskRow[];
    if (opts.projectId !== undefined) {
      requireCan(user, opts.projectId, "view");
      const l = one<ProjectRow>(q.project, opts.projectId)!;
      projectNames.set(l.id, l.name);
      rows = all<TaskRow>(q.tasksForProject, opts.projectId);
    } else {
      for (const l of all<ProjectRow>(q.stateProjects, user.id)) {
        if (isProjectAllowed(user, l.id)) projectNames.set(l.id, l.name);
      }
      rows = all<TaskRow>(q.stateTasks, user.id).filter((r) => isProjectAllowed(user, r.project_id));
      if (!opts.includeArchived) rows = rows.filter((r) => !archivedIds.has(r.project_id));
    }

    const needle = opts.query.toLowerCase();
    const filtered = rows.filter((r) => {
      if (opts.status === "open" && r.done === 1) return false;
      if (opts.status === "done" && r.done === 0) return false;
      return r.title.toLowerCase().includes(needle);
    });
    const slice = filtered.slice(opts.offset, opts.offset + opts.limit);
    const nextOffset = opts.offset + slice.length < filtered.length ? opts.offset + slice.length : null;
    return {
      query: opts.query,
      tasks: toMcpTasks(slice, projectNames, user.id),
      total: filtered.length,
      offset: opts.offset,
      nextOffset,
      truncated: nextOffset !== null,
    };
  },

  addTasks(user, { projectId, idempotencyKey, tasks: rawTasks }) {
    requireCan(user, projectId, "edit-tasks");
    const seen = idempotencyKey ? recallMcpOp(user.id, idempotencyKey) : null;
    // The stored value is the exact add_tasks response this server wrote for the key.
    if (seen) return { tasks: seen.value as McpTask[], deduplicated: true };
    const parsed = rawTasks.map((item) => parseNewTask(item, projectId, user.id, { surface: "mcp" }));
    const names = new Map([[projectId, one<ProjectRow>(q.project, projectId)?.name ?? ""]]);
    const createdRows = taskService.create(user, projectId, parsed, {
      remember(rows, now) {
        if (idempotencyKey) rememberMcpOp(user.id, idempotencyKey, toMcpTasks(rows, names, user.id), now);
      },
    });
    return { tasks: toMcpTasks(createdRows, names, user.id), deduplicated: false };
  },

  updateTask(user, input) {
    const { updatedRow } = taskService.update(user, input, "mcp");
    const projectId = updatedRow.project_id;
    const projectName = one<ProjectRow>(q.project, projectId)?.name ?? "";
    return toMcpTasks([updatedRow], new Map([[projectId, projectName]]), user.id)[0]!;
  },

  updateTasks(user, updates) {
    const rows = taskService.updateMany(user, updates);
    const projectNames = new Map<number, string>();
    for (const { project_id: id } of rows) {
      if (!projectNames.has(id)) projectNames.set(id, one<ProjectRow>(q.project, id)?.name ?? "");
    }
    return toMcpTasks(rows, projectNames, user.id);
  },

  deleteTask(user, taskId) {
    const existing = taskService.trashTask(user, taskId);
    return {
      deleted: true,
      taskId: existing.id,
      projectId: existing.project_id,
      title: existing.title,
      undo: { tool: "restore_task", arguments: { taskId: existing.id } },
      restoreHint: `Soft-deleted. Call restore_task with taskId ${existing.id} within 24 hours to undo.`,
    };
  },

  deleteTasks(user, taskIds) {
    taskService.trashMany(user, taskIds);
    return {
      deleted: true,
      count: taskIds.length,
      taskIds,
      restoreHint: `Soft-deleted ${taskIds.length} task(s). Call restore_task with any taskId within 24 hours to undo.`,
    };
  },

  restoreTask(user, taskId) {
    const restoredRow = taskService.restoreTrashedTask(user, taskId);
    const projectRow = one<ProjectRow>(q.project, restoredRow.project_id);
    return toMcpTasks([restoredRow], new Map([[restoredRow.project_id, projectRow?.name ?? ""]]), user.id)[0]!;
  },

  uncheckAllTasks(user, projectId) {
    const rows = taskService.uncheckDoneTasks(user, projectId);
    const projectRow = one<ProjectRow>(q.project, projectId);
    const mcpTasks = toMcpTasks(rows, new Map([[projectId, projectRow?.name ?? ""]]), user.id);
    return { projectId, count: mcpTasks.length, tasks: mcpTasks };
  },

  clearCompleted(user, projectId) {
    const taskIds = taskService.clearCompletedTasks(user, projectId);
    return {
      projectId,
      count: taskIds.length,
      taskIds,
      restoreHint:
        taskIds.length > 0
          ? `Soft-deleted ${taskIds.length} completed task(s). Call restore_task with any taskId within 24 hours to undo.`
          : "No completed tasks to clear.",
    };
  },

  createProject(user, input) {
    return buildMcpProjectSummary(user.id, projectService.create(user, input));
  },

  renameProject(user, { projectId, name: rawName }) {
    // Treat a missing name as invalid for rename_project, which requires it.
    const project = projectService.update(user, projectId, { name: rawName ?? null });
    return buildMcpProjectSummary(user.id, project);
  },

  updateProject(user, input) {
    // MCP edits name, description, icon and color (never cover or invitePolicy).
    const fields = { name: input.name, description: input.description, icon: input.icon, color: input.color };
    const project = projectService.update(user, input.projectId, fields);
    if (input.archived !== undefined || input.muted !== undefined) {
      projectService.updatePreferences(user, input.projectId, { archived: input.archived, muted: input.muted });
    }
    return buildMcpProjectSummary(user.id, project);
  },

  listPeople(user, { excludeProjectId }) {
    const exclude = excludeProjectId !== undefined && can(user, excludeProjectId, "view") ? excludeProjectId : -1;
    type Row = ProfileRow & { sharedProjects: number };
    const rows = all<Row>(q.people, user.id, exclude);
    return rows.map((r) => ({
      ...toMcpPerson(toProfile(r)),
      sharedProjects: r.sharedProjects,
    }));
  },

  shareProject(user, input) {
    const project = projectService.share(user, input.projectId, input, "mcp");
    return buildMcpProjectSummary(user.id, project);
  },

  getInviteLink(user, projectId, origin) {
    const token = inviteTokenFor(user, projectId);
    return {
      projectId,
      token,
      inviteUrl: token ? `${origin}/join/${token}` : null,
    };
  },

  listNotes(user, { projectId, private: onlyPrivate, tag: rawTag, limit, offset }) {
    if (projectId !== undefined) requireCan(user, projectId, "view");
    const tag = rawTag === undefined ? null : tagKey(parseTag(rawTag));
    const rows = notesVisibleTo(user).filter(
      (r) =>
        (projectId === undefined || r.project_id === projectId) &&
        (onlyPrivate === undefined || (r.project_id === null) === onlyPrivate) &&
        matchesTag({ tags: storedTags(r.tags) }, tag),
    );
    const { page, ...paging } = pageOf(rows, offset, limit);
    return { notes: toMcpNoteSummaries(page), ...paging };
  },

  getNote(user, noteId, { revision, withLineNumbers }) {
    const row = requireNote(user, noteId, "view");
    if (revision === undefined || revision === row.revision) return toMcpNote(row, { withLineNumbers });
    const old = noteRevision(user, noteId, revision);
    return toMcpNote({ ...row, title: old.title, icon: old.icon, body: old.body, revision: old.revision }, { withLineNumbers, withTasks: false });
  },

  searchNotes(user, query, limit) {
    const results = searchNotes(user, query, limit);
    const summaries = toMcpNoteSummaries(results.map((r) => one<NoteRow>(qNotes.live, r.note.id)!));
    return results.map((r, i) => ({ note: summaries[i]!, snippet: r.snippet }));
  },

  createNote(user, { projectId, title, markdown, icon, parentId, tags: rawTags, idempotencyKey }) {
    const opKey = idempotencyKey ? `create_note:${idempotencyKey}` : null;
    const existing = opKey ? recalledNote(user, opKey) : null;
    if (existing) return { note: toMcpNote(existing), deduplicated: true };
    const tags = parseTags(rawTags);
    const row = createTaggedNote(user, {
      projectId,
      title: parseNoteTitle(title),
      icon: icon === undefined ? null : parseIcon(icon),
      body: markdown === undefined ? "" : parseNoteMarkdown(markdown, "markdown"),
      parentId: parentId ?? null,
    }, tags);
    if (opKey) rememberMcpOp(user.id, opKey, { noteId: row.id }, Date.now());
    return { note: toMcpNote(row), deduplicated: false };
  },

  updateNote(user, input: McpNoteUpdateInput) {
    const existing = requireNote(user, input.noteId, "edit");
    const change: NoteChange = {};
    if (input.title !== undefined) change.title = parseNoteTitle(input.title);
    if (input.icon !== undefined) change.icon = parseIcon(input.icon);
    if (input.body !== undefined) change.body = parseNoteMarkdown(input.body, "markdown");
    if (input.edits !== undefined) change.edits = parseNoteEdits(input.edits);
    if (input.append !== undefined) {
      const afterHeading = input.afterHeading === undefined ? undefined : text(input.afterHeading, "afterHeading", 300);
      change.append = { markdown: parseNoteMarkdown(input.append, "markdown"), ...(afterHeading !== undefined ? { afterHeading } : {}) };
    }
    if (input.baseRevision !== undefined) change.baseRevision = input.baseRevision;
    if (input.projectId !== undefined) change.projectId = input.projectId;
    if (input.parentId !== undefined) change.parentId = input.parentId;
    const tagChange = input.addTags === undefined && input.removeTags === undefined ? null : { add: input.addTags, remove: input.removeTags };
    if (tagChange) parseTagChange(tagChange);
    const updated = Object.keys(change).length > 0 ? explainNoteConflict(() => updateNote(user, existing, change)) : existing;
    if (!tagChange) return toMcpNote(updated);
    changeTags(user, "notes", updated.id, tagChange);
    return toMcpNote(one<NoteRow>(qNotes.live, updated.id)!);
  },

  deleteNote(user, noteId) {
    const row = deleteNote(user, noteId);
    return { deleted: true, noteId: row.id, title: row.title, undo: { tool: "restore_note", arguments: { noteId: row.id } } };
  },

  restoreNote(user, noteId) {
    return toMcpNote(restoreNote(user, noteId));
  },

  noteHistory(user, noteId) {
    const revisions = noteRevisions(user, noteId);
    const people = resolvePeopleMap(revisions.map((r) => r.authorId).filter((id): id is number => id !== null));
    return revisions.map((r) => ({
      revision: r.revision,
      title: r.title,
      author: r.authorId !== null ? people.get(r.authorId) ?? null : null,
      via: r.via,
      savedAt: new Date(r.createdAt).toISOString(),
      size: r.size,
    }));
  },

  revertNote(user, noteId, revision) {
    return toMcpNote(revertNote(user, noteId, revision));
  },

  listNoteComments(user, noteId) {
    const { note, comments } = noteComments(user, noteId);
    return toMcpNoteComments(comments, note.body);
  },

  addNoteComment(user, { noteId, markdown, anchor, idempotencyKey }) {
    const body = parseNoteCommentBody(markdown, "markdown");
    const opKey = idempotencyKey ? `add_note_comment:${idempotencyKey}` : null;
    const result = createNoteComment(user, noteId, body, { opKey, ...(anchor ? { anchor } : {}) });
    const note = one<NoteRow>(qNotes.live, noteId) ?? result.note;
    return { comment: toMcpNoteComment(result.comment, note), revision: note.revision, deduplicated: result.deduplicated };
  },

  updateNoteComment(user, { commentId, markdown, anchor }) {
    const body = markdown === undefined ? undefined : parseNoteCommentBody(markdown, "markdown");
    const { comment, note } = changeNoteComment(user, commentId, {
      ...(body !== undefined ? { body } : {}),
      ...(anchor !== undefined ? { anchor } : {}),
    });
    return { comment: toMcpNoteComment(comment, note), revision: note.revision };
  },

  deleteNoteComment(user, commentId) {
    const { comment } = trashNoteComment(user, commentId);
    return { deleted: true, commentId: comment.id, noteId: comment.note_id, undo: { tool: "restore_note_comment", arguments: { commentId: comment.id } } };
  },

  restoreNoteComment(user, commentId) {
    const { comment, note } = restoreNoteComment(user, commentId);
    return toMcpNoteComment(comment, note);
  },

  listLinks(user, { projectId, noteId, private: onlyPrivate, query, tag: rawTag, limit, offset }) {
    if (projectId !== undefined) requireCan(user, projectId, "view");
    if (noteId !== undefined) requireNote(user, noteId, "view");
    const tag = rawTag === undefined ? null : tagKey(parseTag(rawTag));
    const words = query === undefined ? [] : foldForSearch(query).split(/\s+/).filter(Boolean);
    const rows = linksVisibleTo(user).filter((l) => {
      if (projectId !== undefined && l.project_id !== projectId) return false;
      if (noteId !== undefined && l.note_id !== noteId && l.pinned_note_id !== noteId) return false;
      if (onlyPrivate !== undefined && (l.project_id === null) !== onlyPrivate) return false;
      if (!matchesTag({ tags: storedTags(l.tags) }, tag)) return false;
      const haystack = foldForSearch(`${l.title} ${l.url}`);
      return words.every((w) => haystack.includes(w));
    });
    const { page, ...paging } = pageOf(rows, offset, limit);
    return { links: toMcpLinks(page), ...paging };
  },

  saveLinks(user, { projectId, noteId, links }) {
    const saved = tx(() => links.map((l) => {
      const tags = parseTags(l.tags);
      const result = saveLink(user, { url: l.url, title: l.title, projectId, noteId, tags }, { reuse: true });
      if (!result.existed || tags.length === 0) return result;
      changeTags(user, "links", result.link.id, { add: tags });
      return { ...result, link: one<LinkRow>(qLinks.any, result.link.id)! };
    }));
    return {
      links: toMcpLinks(saved.map((s) => s.link)),
      alreadySavedIds: saved.filter((s) => s.existed).map((s) => s.link.id),
    };
  },

  updateLink(user, { linkId, title, url, projectId, addTags, removeTags }) {
    const change: LinkChange = {};
    if (title !== undefined) change.title = title;
    if (url !== undefined) change.url = url;
    if (projectId !== undefined) change.projectId = projectId;
    const tagChange = addTags === undefined && removeTags === undefined ? null : { add: addTags, remove: removeTags };
    if (tagChange) parseTagChange(tagChange);
    const link = Object.keys(change).length > 0 ? changeLink(user, linkId, change) : requireLink(user, linkId, "edit");
    if (tagChange) changeTags(user, "links", link.id, tagChange);
    return toMcpLinks([one<LinkRow>(qLinks.any, link.id)!])[0]!;
  },

  deleteLink(user, linkId) {
    const link = trashLink(user, linkId);
    return {
      deleted: true,
      linkId: link.id,
      title: link.title,
      url: link.url,
      undo: { tool: "restore_link", arguments: { linkId: link.id } },
      restoreHint: "Deleted links stay in the trash for 24 hours; restore_link brings this one back.",
    };
  },

  restoreLink(user, linkId) {
    return toMcpLinks([restoreLink(user, linkId)])[0]!;
  },

  listImages(user, { projectId, private: onlyPrivate, query, limit, offset }) {
    if (projectId !== undefined) requireCan(user, projectId, "view");
    const words = query === undefined ? [] : foldForSearch(query).split(/\s+/).filter(Boolean);
    const rows = imagesVisibleTo(user).filter((i) => {
      if (projectId !== undefined && i.project_id !== projectId) return false;
      if (onlyPrivate !== undefined && (i.project_id === null) !== onlyPrivate) return false;
      const haystack = foldForSearch(`${i.caption ?? ""} ${i.source_url ?? ""}`);
      return words.every((w) => haystack.includes(w));
    });
    const { page, ...paging } = pageOf(rows, offset, limit);
    return { images: page.map(toMcpImage), ...paging };
  },

  getImage(user, imageId) {
    return toMcpImage(requireImage(user, imageId, "view"));
  },

  readImage(user, imageId) {
    return imageService.read(user, imageId);
  },

  updateImage(user, { imageId, ...change }) {
    return toMcpImage(imageService.change(user, imageId, change));
  },

  arrangeImages(user, { projectId, images, imageIds }) {
    for (const list of [images, imageIds]) {
      if (Array.isArray(list) && list.length > BOARD_AGENT_MOVE_MAX) throw new HttpError(400, `Up to ${BOARD_AGENT_MOVE_MAX} images at a time`);
    }
    const { positions, previous } = images === undefined ? imageBoard.arrange(user, projectId, imageIds) : imageBoard.move(user, projectId, images);
    const undoable = previous.length > 0 && previous.length <= BOARD_AGENT_MOVE_MAX;
    return { projectId, images: positions, undo: undoable ? { tool: "arrange_images", arguments: { projectId, images: previous } } : null };
  },

  deleteImage(user, imageId) {
    imageService.trash(user, imageId);
    return { deleted: true, imageId, undo: { tool: "restore_image", arguments: { imageId } } };
  },

  restoreImage(user, imageId) {
    return toMcpImage(imageService.restore(user, imageId));
  },

  listTags(user, { projectId, private: onlyPrivate }) {
    if (projectId !== undefined) return placeTags(user, projectId);
    if (onlyPrivate) return user.allowedProjectIds ? [] : placeTags(user, null);
    return allTagsInUse(user);
  },

  setTagColor(user, { projectId, tag, color }) {
    const colors = setTagColor(user, projectId, tag, color);
    const name = parseTag(tag);
    return { name, color: tagColor(name, colors), projectId, isDefault: colors[tagKey(name)] === undefined };
  },
};

// ---------- static files (the built web app in dist/) ----------

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json", ".json": "application/json",
};

async function serveStatic(res: ServerResponse, pathname: string): Promise<void> {
  const rel = normalize(pathname === "/" ? "/index.html" : pathname).replace(/^(\.\.[/\\])+/, "");
  const file = join(STATIC_DIR, rel);
  if (!file.startsWith(STATIC_DIR)) return json(res, 404, { error: "Not found" });
  try {
    let body: Buffer | string = await readFile(file);
    if (IS_DEV_DEPLOY && rel === "/index.html") body = devIndexHtml(body.toString("utf8"));
    if (IS_DEV_DEPLOY && rel === "/manifest.webmanifest") body = devManifest(body.toString("utf8"));
    const cacheControl = rel.startsWith("/assets/")
      ? "public, max-age=31536000, immutable"
      : rel === "/version.json" || rel === "/sw.js"
        ? "no-store, no-cache, must-revalidate"
        : "no-cache";
    res.writeHead(200, {
      "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
      // Vite fingerprints files in /assets/, so they never change; version.json & sw.js never cache.
      "Cache-Control": cacheControl,
    });
    res.end(body);
  } catch {
    if (!extname(rel)) return serveStatic(res, "/index.html"); // SPA fallback
    json(res, 404, { error: "Not found" });
  }
}

// ---------- server ----------

const server = createServer((req, res) =>
  requestActor.run({ actor: null }, () =>
    handleRequest(req, res).catch((err: unknown) => {
      // handleRequest answers its own errors; this only keeps a bug there from ending the process.
      // The path only: a query can carry a reset token or OAuth state.
      logError(`${req.method} ${(req.url ?? "").split("?")[0]}:`, err);
      if (!res.headersSent) json(res, 500, { error: "Internal error" });
      else res.destroy();
    }),
  ),
);

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
  // "/path" is read as a path on this server, even "//" (which as a URL would name a host and used to crash
  // the process). A full "http://host/path" (absolute form, which HTTP/1.1 servers must accept) keeps its
  // path and query; anything else ("*", garbage) is refused.
  const target = req.url ?? "/";
  const url = URL.parse(target.startsWith("/") ? `http://x${target}` : target);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return json(res, 400, { error: "Bad request" });
  const { pathname, searchParams } = url;
  try {
    if (!uatAllows(req.method, pathname, req.headers.authorization)) {
      return json(res, 401, { error: "UAT access required" }, {
        "WWW-Authenticate": 'Basic realm="A1 UAT", charset="UTF-8"',
        "Cache-Control": "no-store",
      });
    }
    if (await dispatchPublicOAuth(req, res, pathname, oauthDeps)) return;
    if (pathname === "/mcp" || pathname === "/mcp/readonly") {
      const origin = publicOrigin(req, TRUST_PROXY);
      const rawPrincipal = currentTokenUser(req);
      let principal: McpPrincipal | null = null;
      if (rawPrincipal && isResourceAllowedForMcpPath(rawPrincipal.resource, pathname, origin)) {
        principal =
          pathname === "/mcp/readonly"
            ? { ...rawPrincipal, scopes: new Set<TokenScope>(["read"]), readonlyMode: true }
            : { ...rawPrincipal, readonlyMode: false };
      }
      const resourceMetadataUrl =
        pathname === "/mcp/readonly"
          ? `${origin}/.well-known/oauth-protected-resource/mcp/readonly`
          : `${origin}/.well-known/oauth-protected-resource/mcp`;
      setRequestActor(principal);
      return await dispatchMcpRequest(req, res, principal, mcpService, { origin, resourceMetadataUrl });
    }
    if (!pathname.startsWith("/api/")) return await serveStatic(res, pathname);
    for (const r of routes) {
      const match = r.method === req.method ? r.regex.exec(pathname) : null;
      if (!match) continue;
      if (req.method !== "GET" && req.method !== "HEAD" && (req.headers["content-type"] ?? "").startsWith("application/json")) {
        await prereadJson(req, r.maxBody);
      }
      const user = currentUser(req);
      setRequestActor(user);
      // Sliding sessions: keep the cookie alive as long as the session is being used.
      if (user?.via === "session" && user.renewed) res.setHeader("Set-Cookie", sessionCookie(req, user.token, SESSION_DAYS * 86400));
      const ctx = { params: match.groups ?? {}, query: searchParams };
      if (r.access === "public") return await r.handler(req, res, ctx);
      if (!user) {
        const hasBearer = typeof req.headers.authorization === "string" && /^Bearer\s+/i.test(req.headers.authorization);
        throw new HttpError(
          401,
          hasBearer ? "Invalid or expired token" : "Not signed in",
          hasBearer ? { "WWW-Authenticate": 'Bearer error="invalid_token"' } : undefined,
        );
      }
      return await callRoute(r, req, res, { ...ctx, user });
    }
    throw new HttpError(404, "Not found");
  } catch (err) {
    const status = err instanceof HttpError || err instanceof OAuthError ? err.status : 500;
    if (status === 500 || (err instanceof HttpError && err.cause)) logError(`${req.method} ${pathname}:`, err);
    if (!res.headersSent) {
      const msg = err instanceof HttpError || err instanceof OAuthError ? err.message : "Internal error";
      json(res, status, { error: msg, ...(err instanceof HttpError ? err.extra : undefined) }, err instanceof HttpError ? err.headers : undefined);
    }
  }
}

/** Dev also starts Vite in this process, after the API owns its port. */
export async function listenForRequests(port: number, host: string | undefined): Promise<number> {
  server.listen({ port, host });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP server");
  // Keep this the first stdout line. Test clients discover their ephemeral port here.
  console.log(`Todo server on http://localhost:${address.port}`);
  cleanupInactiveGuests();
  setInterval(cleanupInactiveGuests, 6 * 60 * 60 * 1000).unref();
  // Links saved before there were previews, and sites that didn't answer the last time.
  linkPreviews.wake();
  setInterval(() => linkPreviews.wake(), 10 * 60 * 1000).unref();

  // `docker stop` / a redeploy sends SIGTERM: stop accepting requests, end the live streams (clients
  // reconnect to the new container on their own), then close the database cleanly.
  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, shutting down`);
    server.close(() => {
      db.close();
      process.exit(0);
    });
    for (const set of streams.values()) for (const s of [...set]) s.end();
    server.closeIdleConnections();
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  return address.port;
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await listenForRequests(PORT, process.env["BIND_HOST"]);
}
