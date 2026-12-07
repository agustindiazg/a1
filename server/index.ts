import { AsyncLocalStorage } from "node:async_hooks";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { join, normalize, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type BinaryLike } from "node:crypto";
import { promisify } from "node:util";
import {
  db, tx, one, all,
  type ApiTokenRow, type NoteRevisionRow, type NoteRow, type ProjectPrefsRow, type ProjectRow, type SubtaskRow, type TaskReminderRow, type TaskRow, type UserRow,
} from "./db.ts";
import {
  cleanTag, matchesTag, tagColor, tagKey, TAG_COLOR_LIMIT, TAG_COLORS, TAG_LIMIT, TAG_MAX_LENGTH, uniqueTags, type TagColor, type TagColors,
} from "../shared/tags.ts";
import {
  NoteOpError, appendMarkdown, applyEdits, cleanSnippet, excerptOf, ftsQuery, parseLinkLines, parseTaskLines, renderLinkLine, renderTaskLine,
  rewriteLines, type LinkLine, type TaskLine,
} from "./notes.ts";
import {
  dispatchMcpRequest,
  type McpProjectSummary,
  type McpPerson,
  type McpLink,
  type McpNote,
  type McpNoteSummary,
  type McpNoteUpdateInput,
  type McpPrincipal,
  type McpService,
  type McpTask,
  type McpTaskUpdateInput,
} from "./mcp.ts";
import {
  OAuthError,
  approveOAuthAuthorization,
  dispatchPublicOAuth,
  isResourceAllowedForMcpPath,
  listOAuthApps,
  previewOAuthAuthorization,
  publicOrigin,
  purgeExpiredOAuthArtifacts,
  revokeOAuthApp,
  type OAuthDeps,
} from "./oauth.ts";
import { createUatGate } from "./uat.ts";
import { IS_DEV_DEPLOY, devIndexHtml, devManifest } from "./app-env.ts";
import { getVapidPublicKey, notifyProjectPush, notifyReminderPush } from "./push.ts";
import {
  computeNextOccurrence,
  computeReminderEpochMs,
  isValidDueTime,
  isValidIanaTimezone,
  validateRecurrenceRule,
} from "../shared/recurrence.ts";
import {
  AVATAR_MAX_BYTES, AVATAR_TYPES, DEFAULT_PROJECT_PREFS, DISPLAY_NAME_MAX, EXPORT_FORMAT, GUEST_INACTIVE_DAYS, GUEST_PREFIX, INVITE_POLICIES,
  DEFAULT_COMPLETED_MODE, NOTE_BODY_MAX_BYTES, NOTE_TITLE_MAX, PROJECT_COLORS, PROJECT_COVERS, PROJECT_DESCRIPTION_MAX_LENGTH, PROJECT_ICON_MAX_UNITS, PASSWORD_MIN, START_VIEWS, VIEW_NAME_MAX, VIEW_PROJECTS_MAX, VIEWS_MAX, TASK_PRIORITIES, TOKEN_SCOPES, normalizeScopes, TOKEN_SCOPE_PRESETS, USERNAME_MAX, USERNAME_PATTERN,
} from "../shared/types.ts";
import type {
  AccountExport, AdminAction, AdminAuditEntry, AdminBulkResult, AdminUser, ApiToken, CompletedMode, DeletionPreview, InvitePolicy, InvitePreview, Note, NoteEdit, NoteMeta, NoteRevision, NoteRevisionInfo,
  NoteSearchResult, Project, ProjectColor, ProjectCover, ProjectPrefs, Me, Profile, SavedLink, CustomView,
  RecurrenceRule, ReminderInput, ServerEventName, ServerEvents, SessionInfo, Snapshot, StartView, Subtask, Task, TaskPatchResponse,
  TaskPriority, TaskReminder, TokenScope, UserSearchResponse, UserSearchResult,
} from "../shared/types.ts";

const scrypt = promisify(scryptCb) as (password: BinaryLike, salt: BinaryLike, keylen: number) => Promise<Buffer>;
const PORT = Number(process.env.PORT ?? 3000);
const STATIC_DIR = join(import.meta.dirname, "..", "dist");
const uatAllows = createUatGate(process.env.A1_UAT === "1", process.env.A1_UAT_KEY);
const SESSION_DAYS = 30;
const SESSION_TOUCH_MS = 60_000;

/**
 * Authenticated principal.
 * - `via: "session"`: browser cookie session; allowed on all authenticated routes (including session-only account routes).
 * - `via: "token"`: personal API token; only allowed on routes declaring a `scope` included in `scopes`.
 */
type SessionUser =
  | { id: number; username: string; guest: boolean; via: "session"; token: string; scopes: null; allowedProjectIds: null; resource: null; tokenId: null; tokenName: null; tokenExpiresAt: null; renewed?: boolean }
  | { id: number; username: string; guest: boolean; via: "token"; token: ""; scopes: ReadonlySet<TokenScope>; allowedProjectIds: ReadonlySet<number> | null; resource: string | null; tokenId: number; tokenName: string; tokenExpiresAt: number | null };
type Ctx = { user: SessionUser; params: Record<string, string>; query: URLSearchParams };
type Handler = (req: IncomingMessage, res: ServerResponse, ctx: Ctx) => unknown;

class HttpError extends Error {
  status: number;
  headers?: Record<string, string>;
  /** Extra fields sent next to `error` (e.g. the current note on a 409). */
  extra?: Record<string, unknown>;
  constructor(status: number, message: string, headers?: Record<string, string>, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.headers = headers;
    this.extra = extra;
  }
}

// ---------- rate limiting (in-memory sliding window) ----------

const rateBuckets = new Map<string, number[]>();

// X-Forwarded-For is only trusted when the app runs behind a proxy that sets it (TRUST_PROXY=1).
// Otherwise any client could send a new value per request and dodge every per-IP rate limit.
// TRUST_PROXY=1: one proxy in front that appends the client IP to X-Forwarded-For. Its entry is the
// RIGHTMOST one; anything to the left came from the client and can be forged.
// TRUST_PROXY=cloudflare: Cloudflare in front; it sets CF-Connecting-IP and overwrites client values.
const TRUST_PROXY = process.env.TRUST_PROXY ?? "";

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
  const hits = (rateBuckets.get(key) ?? []).filter((t) => t > cutoff);
  if (hits.length >= max) {
    const retryAfter = Math.max(1, Math.ceil((hits[0]! + windowMs - now) / 1000));
    rateBuckets.set(key, hits);
    throw new HttpError(429, "Too many attempts. Try again shortly.", { "Retry-After": String(retryAfter) });
  }
  hits.push(now);
  rateBuckets.set(key, hits);
}

const SOFT_DELETE_TTL_MS = 24 * 60 * 60 * 1000;
function purgeDeletedTasks(): void {
  const cutoff = Date.now() - SOFT_DELETE_TTL_MS;
  db.prepare("DELETE FROM tasks WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff);
  db.prepare("DELETE FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff);
  db.prepare("DELETE FROM links WHERE deleted_at IS NOT NULL AND deleted_at < ?").run(cutoff);
  db.prepare("DELETE FROM idempotency_keys WHERE created_at < ?").run(cutoff);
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
  const secure = TRUST_PROXY ? forwardedHttps : forwardedHttps || process.env.NODE_ENV === "production";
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

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function parseStoredScopes(raw: string): TokenScope[] {
  return normalizeScopes(raw.split(/\s+/));
}

function parseTokenScopes(value: unknown): TokenScope[] {
  if (value === undefined) return [...TOKEN_SCOPE_PRESETS.tasks];
  if (!Array.isArray(value)) throw new HttpError(400, "scopes must be an array");
  const valid = new Set<string>(TOKEN_SCOPES);
  for (const item of value) {
    if (typeof item !== "string" || !valid.has(item)) {
      throw new HttpError(400, `Unknown scope: ${String(item)}`);
    }
  }
  return normalizeScopes(value);
}

function parseTokenExpiry(value: unknown, now: number): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 3650) {
    throw new HttpError(400, "expiresInDays must be an integer between 1 and 3650, or null");
  }
  return now + value * 86_400_000;
}

function parseStoredAllowedProjectIds(raw: string | null): number[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const ids = [...new Set(parsed.filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1))];
    return ids.length > 0 ? ids : null;
  } catch {
    return null;
  }
}

function parseAllowedProjectIds(value: unknown, userId: number): number[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw new HttpError(400, "allowedProjectIds must be an array of project ids or null");
  if (value.length === 0) throw new HttpError(400, "allowedProjectIds must contain at least one project id (or null for all projects)");
  if (value.length > 100) throw new HttpError(400, "Too many project ids in allowedProjectIds");
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 1) {
      throw new HttpError(400, "allowedProjectIds must contain positive integer project ids");
    }
    if (!q.isMember.get(item, userId)) {
      throw new HttpError(400, `Project ${item} not found`);
    }
    if (!seen.has(item)) {
      seen.add(item);
      ids.push(item);
    }
  }
  return ids;
}

function isProjectAllowed(user: { allowedProjectIds?: ReadonlySet<number> | null }, projectId: number): boolean {
  return !user.allowedProjectIds || user.allowedProjectIds.has(projectId);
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
    token: "",
    scopes: new Set(parseStoredScopes(row.scopes)),
    allowedProjectIds: parsedAllowed ? new Set(parsedAllowed) : null,
    resource: row.resource ?? null,
    tokenId: row.token_id,
    tokenName: row.token_name,
    tokenExpiresAt: row.expires_at,
  };
}

function currentUser(req: IncomingMessage): SessionUser | null {
  const token = parseCookies(req.headers.cookie).sid;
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
  maxProjectPosition: db.prepare("SELECT COALESCE(MAX(position), 0) AS maxPos FROM project_members WHERE user_id = ?"),
  maxTaskPosition: db.prepare("SELECT COALESCE(MAX(position), 0) AS maxPos FROM tasks WHERE project_id = ? AND deleted_at IS NULL"),
  members: db.prepare(`
    SELECT ${PROFILE_COLS} FROM project_members m JOIN users u ON u.id = m.user_id LEFT JOIN avatars a ON a.user_id = u.id
    WHERE m.project_id = ? ORDER BY u.username`),
  memberIds: db.prepare("SELECT user_id FROM project_members WHERE project_id = ?"),
  isMember: db.prepare("SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?"),
  projectAccess: db.prepare(`
    SELECT m.role, l.owner_id, l.invite_policy FROM project_members m JOIN projects l ON l.id = m.project_id
    WHERE m.project_id = ? AND m.user_id = ?`),
  tasksForProject: db.prepare("SELECT * FROM tasks WHERE project_id = ? AND deleted_at IS NULL ORDER BY position DESC, created_at DESC"),
  task: db.prepare("SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL"),
  taskAny: db.prepare("SELECT * FROM tasks WHERE id = ?"),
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
  subtaskById: db.prepare("SELECT * FROM subtasks WHERE id = ?"),
  maxSubtaskPosition: db.prepare("SELECT COALESCE(MAX(position), 0) AS maxPos FROM subtasks WHERE task_id = ?"),
  remindersForTaskUser: db.prepare("SELECT * FROM task_reminders WHERE task_id = ? AND user_id = ? ORDER BY remind_at ASC, id ASC"),
  remindersForTaskAll: db.prepare("SELECT * FROM task_reminders WHERE task_id = ? ORDER BY remind_at ASC, id ASC"),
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
  addMember: db.prepare("INSERT OR IGNORE INTO project_members (project_id, user_id, joined_at, position, last_seen_at) VALUES (?, ?, ?, ?, ?)"),
  markSeen: db.prepare("UPDATE project_members SET last_seen_at = ? WHERE project_id = ? AND user_id = ?"),
  inviteForProject: db.prepare("SELECT token FROM project_invites WHERE project_id = ?"),
  inviteByToken: db.prepare(`
    SELECT i.project_id, i.token, l.name AS project_name, u.username AS owner_username,
      (SELECT COUNT(*) FROM project_members WHERE project_id = l.id) AS member_count
    FROM project_invites i
    JOIN projects l ON l.id = i.project_id
    JOIN users u ON u.id = l.owner_id
    WHERE i.token = ?`),
  upsertInvite: db.prepare(`
    INSERT INTO project_invites (project_id, token, created_by, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (project_id) DO UPDATE SET token = excluded.token, created_by = excluded.created_by, created_at = excluded.created_at`),
  deleteInvite: db.prepare("DELETE FROM project_invites WHERE project_id = ?"),
  idempotency: db.prepare("SELECT task_id FROM idempotency_keys WHERE user_id = ? AND op_key = ?"),
  insertIdempotency: db.prepare("INSERT OR IGNORE INTO idempotency_keys (op_key, user_id, task_id, created_at) VALUES (?, ?, ?, ?)"),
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
  prefs: db.prepare("SELECT * FROM project_prefs WHERE user_id = ? AND project_id = ?"),
  peerIds: db.prepare(`
    SELECT DISTINCT them.user_id
    FROM project_members me
    JOIN project_members them ON them.project_id = me.project_id
    WHERE me.user_id = ? AND them.user_id != ?`),
  tokensForUser: db.prepare("SELECT * FROM api_tokens WHERE user_id = ? AND oauth_client_id IS NULL ORDER BY created_at DESC"),
  upsertPrefs: db.prepare(`
    INSERT INTO project_prefs (user_id, project_id, completed, muted, archived, push) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, project_id) DO UPDATE SET
      completed = excluded.completed,
      muted = excluded.muted,
      archived = excluded.archived,
      push = excluded.push`),
  deletePrefs: db.prepare("DELETE FROM project_prefs WHERE user_id = ? AND project_id = ?"),
};

const COMPLETED_MODES: readonly CompletedMode[] = ["inline", "section", "hide"];

function formatPrefs(row: ProjectPrefsRow): ProjectPrefs {
  return {
    ...(row.completed ? { completed: row.completed } : {}),
    ...(row.muted ? { muted: true } : {}),
    ...(row.archived ? { archived: true } : {}),
    ...(row.push ? { push: true } : {}),
  };
}

function toApiToken(row: ApiTokenRow): ApiToken {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: parseStoredScopes(row.scopes),
    allowedProjectIds: parseStoredAllowedProjectIds(row.allowed_project_ids),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
  };
}

function prefsOf(userId: number, projectId: number): ProjectPrefs {
  const row = one<ProjectPrefsRow>(q.prefs, userId, projectId);
  return row ? formatPrefs(row) : { ...DEFAULT_PROJECT_PREFS };
}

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

function parseStoredRecurrence(raw: string | null): RecurrenceRule | null {
  if (!raw) return null;
  try {
    return validateRecurrenceRule(JSON.parse(raw));
  } catch {
    return null;
  }
}

function toSubtask(r: SubtaskRow): Subtask {
  return { id: r.id, taskId: r.task_id, title: r.title, done: r.done === 1, position: r.position };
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
  preloaded?: { subtasks?: Map<number, Subtask[]>; reminders?: Map<number, TaskReminder[]> },
): Task {
  const subtasks = preloaded?.subtasks
    ? (preloaded.subtasks.get(t.id) ?? [])
    : all<SubtaskRow>(q.subtasksForTask, t.id).map(toSubtask);
  const reminders = preloaded?.reminders
    ? (preloaded.reminders.get(t.id) ?? [])
    : forUserId !== undefined
      ? all<TaskReminderRow>(q.remindersForTaskUser, t.id, forUserId).map(toReminder)
      : [];
  const prio = (TASK_PRIORITIES as readonly number[]).includes(t.priority) ? (t.priority as TaskPriority) : 0;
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
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  };
}

/** The one place a project row becomes a `Project` (snapshot, events, export, responses). */
function toProject(l: ProjectRow, position: number, members: Profile[]): Project {
  return {
    id: l.id, name: l.name, description: l.description ?? null, icon: l.icon, color: l.color, cover: l.cover ?? null, invitePolicy: l.invite_policy,
    ownerId: l.owner_id, position, members, ...tagFields(l.tags), ...tagColorFields(l.tag_colors),
  };
}

function getProject(id: number, forUserId?: number): Project {
  const l = one<ProjectRow>(q.project, id);
  if (!l) throw new HttpError(404, "Project not found");
  const members = all<ProfileRow>(q.members, id).map(toProfile);
  const posRow = forUserId === undefined ? undefined : one<{ position: number }>(q.projectPosition, id, forUserId);
  return toProject(l, posRow?.position ?? l.created_at, members);
}

function nextProjectPosition(userId: number): number {
  const maxPos = one<{ maxPos: number }>(q.maxProjectPosition, userId)?.maxPos ?? 0;
  return Math.max(maxPos + 1024, Date.now());
}

function nextTaskPosition(projectId: number): number {
  const maxPos = one<{ maxPos: number }>(q.maxTaskPosition, projectId)?.maxPos ?? 0;
  return Math.max(maxPos + 1024, Date.now());
}

function tasksOf(projectId: number, forUserId?: number): Task[] {
  const rows = all<TaskRow>(q.tasksForProject, projectId);
  if (rows.length === 0) return [];
  const subtasks = groupSubtasks(all<SubtaskRow>(q.subtasksForProject, projectId));
  const reminders = forUserId !== undefined ? groupReminders(all<TaskReminderRow>(q.remindersForProjectUser, projectId, forUserId)) : undefined;
  return rows.map((r) => toTask(r, forUserId, { subtasks, reminders }));
}

function getTask(id: number): TaskRow {
  const t = one<TaskRow>(q.task, id);
  if (!t) throw new HttpError(404, "Task not found");
  return t;
}

function memberIds(projectId: number): number[] {
  return all<{ user_id: number }>(q.memberIds, projectId).map((r) => r.user_id);
}

// ---------- project permissions: every project-related authorization decision goes through can() ----------

/** Everything a user may do to a project. Routes ask for one of these instead of checking roles themselves. */
type ProjectAction =
  | "view" // see the project, its tasks and its invite link; per-user state (prefs, seen); leave it
  | "edit-tasks" // add, edit, move, delete, restore tasks
  | "edit-notes" // create, edit, move, delete, restore the project's notes
  | "edit-links" // create, move, delete the project's links
  | "edit-settings" // rename, icon, color, cover
  | "invite" // add people by username (POST /members); depends on the project's invitePolicy
  | "manage-invite-links" // create, rotate or disable the invite link
  | "remove-member" // remove someone other than yourself
  | "transfer-ownership"
  | "delete-project"
  | "set-invite-policy";

/**
 * A member's effective role. "owner" comes from projects.owner_id (never stored in project_members.role);
 * everyone else has their stored project_members.role, which is "member" for everyone today.
 *
 * Adding a role (say "viewer"): write it to project_members.role, add it to StoredRole, and give it a
 * line in each action of ROLE_ALLOWS below (e.g. viewer: view only). Routes don't change. A role this
 * server doesn't know (a newer version wrote it) gets UNKNOWN_ROLE: view only, never more.
 */
type StoredRole = "member";
type ProjectRole = "owner" | StoredRole;
const STORED_ROLES: readonly string[] = ["member"] satisfies readonly StoredRole[];

type ProjectAccess = { role: ProjectRole | "unknown"; ownerId: number; invitePolicy: InvitePolicy };

const ROLE_ALLOWS: Record<ProjectAction, (a: ProjectAccess) => boolean> = {
  "view": () => true,
  "edit-tasks": (a) => a.role === "owner" || a.role === "member",
  "edit-notes": (a) => a.role === "owner" || a.role === "member",
  "edit-links": (a) => a.role === "owner" || a.role === "member",
  "edit-settings": (a) => a.role === "owner" || a.role === "member",
  "invite": (a) => a.role === "owner" || (a.role === "member" && a.invitePolicy === "members"),
  "manage-invite-links": (a) => a.role === "owner",
  "remove-member": (a) => a.role === "owner",
  "transfer-ownership": (a) => a.role === "owner",
  "delete-project": (a) => a.role === "owner",
  "set-invite-policy": (a) => a.role === "owner",
};

/** What a member who lacks the right is told (403). The owner-only ones keep their pre-Phase-3 wording. */
const DENIED: Record<ProjectAction, string> = {
  "view": "You can't view this project",
  "edit-tasks": "You can't edit tasks in this project",
  "edit-notes": "You can't edit notes in this project",
  "edit-links": "You can't edit links in this project",
  "edit-settings": "You can't change this project's settings",
  "invite": "Only the owner can invite people to this project",
  "manage-invite-links": "Only the owner can manage invite links",
  "remove-member": "Only the owner can remove other members",
  "transfer-ownership": "Only the owner can transfer ownership",
  "delete-project": "Only the owner can delete this project",
  "set-invite-policy": "Only the owner can change who can invite",
};

/** The user's access to a project, or null if they aren't a member (or the project doesn't exist). */
function projectAccess(userId: number, projectId: number): ProjectAccess | null {
  const row = one<{ role: string; owner_id: number; invite_policy: InvitePolicy }>(q.projectAccess, projectId, userId);
  if (!row) return null;
  const role: ProjectAccess["role"] = row.owner_id === userId ? "owner" : STORED_ROLES.includes(row.role) ? (row.role as StoredRole) : "unknown";
  return { role, ownerId: row.owner_id, invitePolicy: row.invite_policy };
}

function can(user: { id: number; allowedProjectIds?: ReadonlySet<number> | null }, projectId: number, action: ProjectAction): boolean {
  if (!isProjectAllowed(user, projectId)) return false;
  const access = projectAccess(user.id, projectId);
  return access !== null && ROLE_ALLOWS[action](access);
}

/** Non-members (or tokens restricted away from this project) get 404; members lacking the right get 403. */
function requireCan(user: { id: number; allowedProjectIds?: ReadonlySet<number> | null }, projectId: number, action: ProjectAction): ProjectAccess {
  if (!isProjectAllowed(user, projectId)) throw new HttpError(404, "Project not found");
  const access = projectAccess(user.id, projectId);
  if (!access) throw new HttpError(404, "Project not found");
  if (!ROLE_ALLOWS[action](access)) throw new HttpError(403, DENIED[action]);
  return access;
}

/** For a field that needs more than the route's own scope (the router checks that one). */
function requireScope(user: SessionUser, scope: TokenScope): void {
  if (user.via === "token" && !user.scopes.has(scope)) {
    throw new HttpError(403, `Missing required scope: ${scope}`, {
      "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${scope}"`,
    });
  }
}

function addProjectMember(projectId: number, userId: number): void {
  const now = Date.now();
  q.addMember.run(projectId, userId, now, nextProjectPosition(userId), now);
}

/** Makes `nextOwnerId` (already a member) the project's owner. */
function transferOwnership(projectId: number, nextOwnerId: number): void {
  db.prepare("UPDATE projects SET owner_id = ? WHERE id = ?").run(nextOwnerId, projectId);
}

/**
 * Takes `userId` out of a project: unassigns their tasks there and drops their prefs for it (so a
 * re-invite starts from the defaults). Returns the unassigned tasks. Run it inside a transaction.
 */
function removeMember(projectId: number, userId: number): Task[] {
  const ids = all<{ id: number }>(
    db.prepare("SELECT id FROM tasks WHERE project_id = ? AND assigned_to = ? AND deleted_at IS NULL"),
    projectId,
    userId,
  ).map((r) => r.id);
  if (ids.length > 0) {
    db.prepare("UPDATE tasks SET assigned_to = NULL, updated_at = ? WHERE project_id = ? AND assigned_to = ? AND deleted_at IS NULL")
      .run(Date.now(), projectId, userId);
  }
  db.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").run(projectId, userId);
  q.deletePrefs.run(userId, projectId);
  return ids.map((tid) => toTask(getTask(tid)));
}

function createProject(
  userId: number,
  name: string,
  icon: string | null = null,
  color: ProjectColor | null = null,
  description: string | null = null,
  tags: string[] = [],
): number {
  return tx(() => {
    const now = Date.now();
    const { lastInsertRowid } = db
      .prepare("INSERT INTO projects (name, description, icon, color, owner_id, created_at, tags) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(name, description, icon, color, userId, now, JSON.stringify(tags));
    const id = Number(lastInsertRowid);
    q.addMember.run(id, userId, now, nextProjectPosition(userId), now);
    return id;
  });
}

// ---------- realtime (Server-Sent Events) ----------
// In-memory fan-out with per-user sequence buffer for Last-Event-ID replay.

/** `end()` unregisters the stream synchronously (so no event is written after it) and closes it. */
type Stream = { res: ServerResponse; token: string; tokenId: number | null; allowedProjectIds: ReadonlySet<number> | null; end: () => void };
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
  if (type === "note-removed") return (data as ServerEvents["note-removed"]).projectId;
  return null;
}

function eventAllowedForStream(s: { allowedProjectIds: ReadonlySet<number> | null; tokenId: number | null }, type: ServerEventName, projectId: number | null): boolean {
  if (type === "views") return s.tokenId === null;
  if (!s.allowedProjectIds) return true;
  if (type === "projects-order") return false;
  // Private notes belong to no project, so a token restricted to some projects never sees them.
  if ((type === "note" || type === "note-removed") && projectId === null) return false;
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
      if (eventAllowedForStream(s, type, projectId)) s.res.write(payload);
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
  for (const s of [...(streams.get(userId) ?? [])]) if (set.has(s.token)) s.end();
}

/** Ends any open SSE streams authenticated with a revoked API token. */
function endTokenStreams(userId: number, tokenId: number): void {
  for (const s of [...(streams.get(userId) ?? [])]) if (s.tokenId === tokenId) s.end();
}

function endTokenStreamsByIds(userId: number, tokenIds: number[]): void {
  const set = new Set(tokenIds);
  for (const s of [...(streams.get(userId) ?? [])]) if (s.tokenId !== null && set.has(s.tokenId)) s.end();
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
  const entry: Stream = { res, token: user.token, tokenId: user.tokenId, allowedProjectIds: user.allowedProjectIds, end: () => { cleanup(); res.end(); } };
  res.on("close", cleanup);
  streams.set(user.id, set.add(entry));
  if (!wasOnline) {
    const peers = peersOf(user.id);
    if (peers.length > 0) sendTo(peers, "presence", { userId: user.id, online: true });
  }
}

// ---------- http plumbing ----------

function json(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

/**
 * JSON bodies are read by the router BEFORE it authorizes the request (see createServer), so a
 * route's permission checks run against the database as it is once the whole request has arrived.
 * Otherwise a slow body could land after the account was deleted (or lost access) and still write.
 */
const prereadBodies = new WeakMap<IncomingMessage, Record<string, unknown>>();

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const preread = prereadBodies.get(req);
  if (preread) return preread;
  return parseJsonBody(req);
}

async function parseJsonBody(req: IncomingMessage, maxChars = 64_000): Promise<Record<string, unknown>> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "Expected JSON");
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > maxChars) throw new HttpError(413, "Body too large");
  }
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error();
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "Invalid JSON");
  }
}

function text(value: unknown, field: string, max = 500): string {
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, `${field} is required`);
  if (value.length > max) throw new HttpError(400, `${field} is too long`);
  return value.trim();
}

// ---------- account validation (rules live in shared/types.ts so the client can mirror them) ----------

function parseUsername(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new HttpError(400, "Username is required");
  const username = value.trim();
  if (username.length > USERNAME_MAX) throw new HttpError(400, `Username must be at most ${USERNAME_MAX} characters`);
  if (!USERNAME_PATTERN.test(username)) throw new HttpError(400, "Username may only contain letters, numbers, _ . -");
  // guest_, guest. and guest- all read as guest accounts.
  if (/^guest[_.-]/i.test(username)) {
    throw new HttpError(400, `Usernames starting with "${GUEST_PREFIX}" are reserved for guests`);
  }
  if (!/[a-z0-9]/i.test(username)) throw new HttpError(400, "Username needs at least one letter or number");
  return username;
}

function parsePassword(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length < PASSWORD_MIN) {
    throw new HttpError(400, `${field} must be at least ${PASSWORD_MIN} characters`);
  }
  if (value.length > 1024) throw new HttpError(400, `${field} is too long`);
  return value;
}

function parseDisplayName(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "displayName must be a string or null");
  const name = value.trim();
  if (!name) return null;
  if ([...name].length > DISPLAY_NAME_MAX) throw new HttpError(400, `Display name must be at most ${DISPLAY_NAME_MAX} characters`);
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new HttpError(400, "Display name can't contain control characters");
  // Format characters (right-to-left overrides, zero-width spaces, bidi isolates) can make one name
  // look like another or hide text; a leading @ would read as someone's username.
  if (/\p{Cf}/u.test(name)) throw new HttpError(400, "Display name can't contain invisible or direction characters");
  if (name.startsWith("@")) throw new HttpError(400, "Display name can't start with @");
  return name;
}

function parseEmail(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new HttpError(400, "email must be a string or null");
  const email = value.trim().toLowerCase();
  if (!email) return null;
  const at = email.indexOf("@");
  const domain = email.slice(at + 1);
  const ok = email.length <= 254 && at > 0 && at === email.lastIndexOf("@") && !/\s/.test(email)
    && domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
  if (!ok) throw new HttpError(400, "That doesn't look like an email address");
  return email;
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

/** Reads a raw (non-JSON) body, refusing anything past `max` bytes with 413. */
async function readRaw(req: IncomingMessage, max: number): Promise<Buffer> {
  const tooBig = () => new HttpError(413, `Body too large (max ${max} bytes)`, { Connection: "close" });
  if (Number(req.headers["content-length"] ?? 0) > max) throw tooBig();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > max) throw tooBig();
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

type AvatarType = (typeof AVATAR_TYPES)[number];

function matchesMagic(type: AvatarType, b: Buffer): boolean {
  switch (type) {
    case "image/png":
      return b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/jpeg":
      return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case "image/webp":
      return b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP";
  }
}

function parseDueDate(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, "dueDate must be YYYY-MM-DD or null");
  }
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
    throw new HttpError(400, "Invalid calendar date");
  }
  return value;
}

/** Tasks lost their descriptions: context lives in a note, with the task as one of its checkbox lines. */
function rejectTaskNotes(value: unknown): void {
  if (value !== undefined) {
    throw new HttpError(400, "Tasks don't have notes anymore: write the context in a note, with the task as a checkbox line in it");
  }
}

function parseAssignee(value: unknown, projectId: number): number | null {
  if (value === null || value === "") return null;
  const uid = Number(value);
  if (!Number.isInteger(uid) || !q.isMember.get(projectId, uid)) {
    throw new HttpError(400, "Assignee must be a member of this project");
  }
  return uid;
}

function parsePriority(value: unknown): TaskPriority {
  if (value === null || value === undefined) return 0;
  const n = Number(value);
  if (!Number.isInteger(n) || !(TASK_PRIORITIES as readonly number[]).includes(n)) {
    throw new HttpError(400, "priority must be 0, 1, 2, or 3");
  }
  return n as TaskPriority;
}

function parseDueTime(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !isValidDueTime(value)) {
    throw new HttpError(400, "dueTime must be HH:MM (24h) or null");
  }
  return value;
}

function parseDueTz(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string" || !isValidIanaTimezone(value.trim())) {
    throw new HttpError(400, "dueTz must be a valid IANA timezone or null");
  }
  return value.trim();
}

function parseRecurrence(value: unknown): RecurrenceRule | null {
  try {
    return validateRecurrenceRule(value);
  } catch (err) {
    throw new HttpError(400, err instanceof Error ? err.message : "Invalid recurrence rule");
  }
}

function parseSubtaskInputs(value: unknown): { title: string; done: boolean }[] {
  if (!Array.isArray(value)) throw new HttpError(400, "subtasks must be an array");
  if (value.length > 50) throw new HttpError(400, "At most 50 subtasks per task");
  return value.map((item) => {
    if (typeof item === "string") return { title: text(item, "Subtask title"), done: false };
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const obj = item as Record<string, unknown>;
      return { title: text(obj.title, "Subtask title"), done: obj.done === true };
    }
    throw new HttpError(400, "Each subtask must be a string or { title, done? }");
  });
}

function parseReminderInputs(value: unknown): ReminderInput[] {
  if (!Array.isArray(value)) throw new HttpError(400, "reminders must be an array");
  if (value.length > 5) throw new HttpError(400, "At most 5 reminders per task");
  return value.map((item) => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new HttpError(400, "Each reminder must be an object");
    }
    const obj = item as Record<string, unknown>;
    const out: ReminderInput = {};
    if (obj.offsetMinutes !== undefined && obj.offsetMinutes !== null) {
      const n = Number(obj.offsetMinutes);
      if (!Number.isInteger(n) || n < 0 || n > 43200) {
        throw new HttpError(400, "reminder.offsetMinutes must be an integer between 0 and 43200");
      }
      out.offsetMinutes = n;
    } else if (obj.offsetMinutes === null) {
      out.offsetMinutes = null;
    }
    if (obj.remindAt !== undefined) {
      const ts = Number(obj.remindAt);
      if (!Number.isFinite(ts) || ts <= 0) throw new HttpError(400, "reminder.remindAt must be a positive timestamp");
      out.remindAt = Math.round(ts);
    }
    if (out.offsetMinutes === undefined && out.remindAt === undefined) {
      out.offsetMinutes = 0;
    }
    return out;
  });
}

function userTimezone(userId: number): string | null {
  const row = one<{ timezone: string | null }>(db.prepare("SELECT timezone FROM users WHERE id = ?"), userId);
  return row?.timezone ?? null;
}

function localTodayInTz(tz: string | null): string {
  const safeTz = tz && isValidIanaTimezone(tz) ? tz : "UTC";
  return new Intl.DateTimeFormat("en-CA", { timeZone: safeTz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function resolveReminderAt(
  dueDate: string | null,
  dueTime: string | null,
  dueTz: string | null,
  userId: number,
  input: ReminderInput,
): { offsetMinutes: number | null; remindAt: number } {
  if (input.offsetMinutes !== undefined && input.offsetMinutes !== null) {
    if (!dueDate) throw new HttpError(400, "A due date is required for offset-based reminders");
    const tz = dueTz ?? userTimezone(userId) ?? "UTC";
    return {
      offsetMinutes: input.offsetMinutes,
      remindAt: computeReminderEpochMs(dueDate, dueTime, tz, input.offsetMinutes),
    };
  }
  if (input.remindAt !== undefined) {
    return { offsetMinutes: null, remindAt: input.remindAt };
  }
  throw new HttpError(400, "Reminder requires offsetMinutes or remindAt");
}

function replaceSubtasksForTask(taskId: number, items: { title: string; done: boolean }[], now: number): void {
  db.prepare("DELETE FROM subtasks WHERE task_id = ?").run(taskId);
  const ins = db.prepare(
    "INSERT INTO subtasks (task_id, title, done, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  items.forEach((s, i) => {
    ins.run(taskId, s.title, s.done ? 1 : 0, (i + 1) * 1024, now, now);
  });
}

function replaceRemindersForTask(
  taskId: number,
  userId: number,
  dueDate: string | null,
  dueTime: string | null,
  dueTz: string | null,
  inputs: ReminderInput[],
  now: number,
): void {
  db.prepare("DELETE FROM task_reminders WHERE task_id = ? AND user_id = ?").run(taskId, userId);
  const ins = db.prepare(
    "INSERT INTO task_reminders (task_id, user_id, offset_minutes, remind_at, sent_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)",
  );
  for (const input of inputs) {
    const { offsetMinutes, remindAt } = resolveReminderAt(dueDate, dueTime, dueTz, userId, input);
    ins.run(taskId, userId, offsetMinutes, remindAt, now);
  }
}

function recalculateOffsetReminders(taskId: number, dueDate: string | null, dueTime: string | null, dueTz: string | null): void {
  const rows = all<TaskReminderRow>(q.remindersForTaskAll, taskId);
  if (rows.length === 0) return;
  if (!dueDate) {
    db.prepare("DELETE FROM task_reminders WHERE task_id = ? AND offset_minutes IS NOT NULL").run(taskId);
    return;
  }
  const upd = db.prepare("UPDATE task_reminders SET remind_at = ?, sent_at = NULL WHERE id = ?");
  for (const r of rows) {
    if (r.offset_minutes === null) continue;
    const tz = dueTz ?? userTimezone(r.user_id) ?? "UTC";
    const nextAt = computeReminderEpochMs(dueDate, dueTime, tz, r.offset_minutes);
    upd.run(nextAt, r.id);
  }
}

function spawnNextRecurrence(
  completedRow: TaskRow,
  rule: RecurrenceRule,
  actorId: number,
  now: number,
): TaskRow | null {
  const tz = completedRow.due_tz ?? userTimezone(actorId) ?? "UTC";
  const completedIso = localTodayInTz(tz);
  const next = computeNextOccurrence(rule, completedRow.due_date, completedIso);
  // Clear recurrence from the completed historical row so it stays cleanly in Completed.
  db.prepare("UPDATE tasks SET recurrence = NULL, updated_at = ? WHERE id = ?").run(now, completedRow.id);
  if (!next) return null;

  const nextPos = nextTaskPosition(completedRow.project_id);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO tasks
        (project_id, title, done, position, due_date, due_time, due_tz, priority, recurrence, assigned_to, note_id,
         created_by, completed_by, created_via_token_id, created_via_name, created_at, updated_at)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
    )
    .run(
      completedRow.project_id,
      completedRow.title,
      nextPos,
      next.nextDueDate,
      completedRow.due_time,
      completedRow.due_tz,
      completedRow.priority,
      JSON.stringify(next.nextRule),
      completedRow.assigned_to,
      completedRow.note_id,
      completedRow.created_by,
      completedRow.created_via_token_id,
      completedRow.created_via_name,
      now,
      now,
    );
  const nextId = Number(lastInsertRowid);
  // In a note, the next occurrence's line goes right under the one just completed.
  if (completedRow.note_id !== null) rememberLinePlace(nextId, { noteId: completedRow.note_id, afterTaskId: completedRow.id });

  // Clone checklist subtasks reset to undone.
  const subs = all<SubtaskRow>(q.subtasksForTask, completedRow.id);
  if (subs.length > 0) {
    const insSub = db.prepare(
      "INSERT INTO subtasks (task_id, title, done, position, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?)",
    );
    for (const s of subs) insSub.run(nextId, s.title, s.position, now, now);
  }

  // Clone offset-based personal reminders for the next occurrence's due date.
  const rems = all<TaskReminderRow>(q.remindersForTaskAll, completedRow.id);
  if (rems.length > 0) {
    const insRem = db.prepare(
      "INSERT INTO task_reminders (task_id, user_id, offset_minutes, remind_at, sent_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)",
    );
    for (const r of rems) {
      if (r.offset_minutes === null) continue;
      const rTz = completedRow.due_tz ?? userTimezone(r.user_id) ?? "UTC";
      const nextRemindAt = computeReminderEpochMs(next.nextDueDate, completedRow.due_time, rTz, r.offset_minutes);
      insRem.run(nextId, r.user_id, r.offset_minutes, nextRemindAt, now);
    }
  }

  return getTask(nextId);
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
setInterval(processDueReminders, 15_000).unref();

// ---------- project settings validation (rules in shared/types.ts) ----------


/** One emoji (a single grapheme with an emoji in it), or null to clear. */
// Exactly one emoji from Unicode's RGI project (flags, keycaps, skin tones, standard ZWJ sequences).
// Built with `new RegExp` because the `v` flag is newer than the TypeScript target.
const SINGLE_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");

/** The icon to store, or a 400. Text-style symbols (☺, ©) get the emoji variation selector added. */
function parseIcon(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "icon must be a string or null");
  const icon = value.trim();
  if (icon.length === 0) throw new HttpError(400, "Icon can't be empty (send null to remove it)");
  if (icon.length > PROJECT_ICON_MAX_UNITS) throw new HttpError(400, "Icon is too long");
  if (SINGLE_EMOJI.test(icon)) return icon;
  if (SINGLE_EMOJI.test(icon + "\uFE0F")) return icon + "\uFE0F";
  throw new HttpError(400, "Icon must be a single emoji");
}

function parseDescription(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "description must be a string or null");
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > PROJECT_DESCRIPTION_MAX_LENGTH) {
    throw new HttpError(400, `Description must be at most ${PROJECT_DESCRIPTION_MAX_LENGTH} characters`);
  }
  return trimmed;
}

function parseCover(value: unknown): ProjectCover | null {
  if (value === null) return null;
  if (!(PROJECT_COVERS as readonly unknown[]).includes(value)) {
    throw new HttpError(400, `cover must be one of: ${PROJECT_COVERS.join(", ")}, or null`);
  }
  return value as ProjectCover;
}

function parseColor(value: unknown): ProjectColor | null {
  if (value === null) return null;
  if (!(PROJECT_COLORS as readonly unknown[]).includes(value)) {
    throw new HttpError(400, `color must be one of: ${PROJECT_COLORS.join(", ")}, or null`);
  }
  return value as ProjectColor;
}

function parseInvitePolicy(value: unknown): InvitePolicy {
  if (!(INVITE_POLICIES as readonly unknown[]).includes(value)) {
    throw new HttpError(400, `invitePolicy must be one of: ${INVITE_POLICIES.join(", ")}`);
  }
  return value as InvitePolicy;
}

// ---------- routes ----------

export type Route = { method: string; pattern: string; regex: RegExp; handler: Handler; auth: boolean; scope?: TokenScope; maxBody?: number };
export const routes: Route[] = [];

/**
 * Registers an API route. Safe by default: omitting `scope` makes an authenticated route
 * session-only (API tokens receive 403). Declaring `scope` allows tokens carrying that scope.
 */
function route(
  method: string,
  pattern: string,
  handler: Handler,
  { auth = true, scope, maxBody }: { auth?: boolean; scope?: TokenScope; maxBody?: number } = {},
): void {
  const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, name: string) => `(?<${name}>${name === "token" || name === "familyId" ? "[a-zA-Z0-9_-]+" : "\\d+"})`)}$`);
  routes.push({ method, pattern, regex, handler, auth, ...(scope ? { scope } : {}), ...(maxBody ? { maxBody } : {}) });
}

function startSession(req: IncomingMessage, res: ServerResponse, userId: number): void {
  const token = randomBytes(32).toString("base64url");
  const userAgent = (req.headers["user-agent"] ?? "").slice(0, 300) || null;
  const now = Date.now();
  db.prepare("INSERT INTO sessions (token, user_id, created_at, user_agent, last_used_at) VALUES (?, ?, ?, ?, ?)")
    .run(token, userId, now, userAgent, now);
  json(res, 200, { ok: true }, { "Set-Cookie": sessionCookie(req, token, SESSION_DAYS * 86400) });
}

route("POST", "/api/signup", async (req, res) => {
  checkRateLimit(`signup:ip:${clientIp(req)}`, 50, 15 * 60_000);
  const body = await readJson(req);
  const username = parseUsername(body.username);
  const password = parsePassword(body.password, "Password");
  if (q.userByName.get(username)) throw new HttpError(409, "Username is taken");
  const hash = await hashPassword(password);
  const userId = uniqueWrite(() =>
    tx(() => Number(db.prepare("INSERT INTO users (id, username, password_hash, default_completed, created_at) VALUES (?, ?, ?, ?, ?)").run(nextUserId(), username, hash, DEFAULT_COMPLETED_MODE, Date.now()).lastInsertRowid)));
  createProject(userId, "My tasks");
  startSession(req, res, userId);
}, { auth: false });

// One-click guest account: a random guest_xxxxxxxx user with no password, signed in right away.
// It's a normal user otherwise (can share, be invited), so it can be upgraded in place (POST /api/me/upgrade).
const WELCOME_TASKS = [
  "Check me off ✓",
  "Right-click (or long-press) a project in the sidebar for options",
  "Share a project: open it and press Share",
];

route("POST", "/api/guest", (req, res) => {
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
  const projectId = createProject(userId, "My tasks");
  const insert = db.prepare("INSERT INTO tasks (project_id, title, position, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)");
  const base = Date.now();
  WELCOME_TASKS.forEach((title, i) => {
    const ts = base - i;
    insert.run(projectId, title, ts, userId, ts, ts);
  });
  startSession(req, res, userId);
}, { auth: false });

route("POST", "/api/login", async (req, res) => {
  const ip = clientIp(req);
  checkRateLimit(`login:ip:${ip}`, 60, 5 * 60_000);
  const body = await readJson(req);
  const rawUsername = String(body.username ?? "").trim();
  checkRateLimit(`login:user:${ip}:${rawUsername.toLowerCase()}`, 10, 5 * 60_000);
  // Also per account across all IPs, so rotating addresses doesn't allow unlimited guesses.
  checkRateLimit(`login:account:${rawUsername.toLowerCase()}`, 30, 15 * 60_000);
  const row = one<UserRow>(q.userByName, rawUsername);
  if (!row || !(await verifyPassword(String(body.password ?? ""), row.password_hash))) {
    throw new HttpError(401, "Wrong username or password");
  }
  if (!db.prepare("SELECT 1 FROM users WHERE id = ? AND suspended = 0").get(row.id)) throw new HttpError(403, "Account suspended");
  startSession(req, res, row.id);
}, { auth: false });

route("POST", "/api/logout", (req, res, { user }) => {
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

route("GET", "/api/admin/audit", (_req, res, { user, query }) => {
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

route("GET", "/api/admin/summary", (_req, res, { user, query }) => {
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
  json(res, 200, { totals, breakdown, history, metricsStarted: Number(config?.value) }, { "Cache-Control": "no-store" });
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

route("GET", "/api/admin/users", (_req, res, { user, query }) => {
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
  if (!(ADMIN_ACTIONS as readonly unknown[]).includes(value)) throw new HttpError(400, "Unknown action");
  return value as AdminAction;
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
    if (target.is_guest) throw new HttpError(409, "Guest accounts must be upgraded first");
    if (action === "suspend" || action === "demote") protectLastAdmin(id);
    switch (action) {
      case "promote":
        if (target.suspended) throw new HttpError(409, "Account suspended");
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
      if (action === "suspend" || stream.tokenId === null) stream.end();
    }
  }
}

route("POST", "/api/admin/users/:id", async (req, res, { user, params }) => {
  const body = await readJson(req);
  requireAdmin(user);
  applyAdminAction(user.id, Number(params.id), parseAdminAction(body.action));
  json(res, 200, { ok: true });
});

// Each account succeeds or fails on its own (e.g. the last administrator stays protected), so one refusal doesn't block the rest.
route("POST", "/api/admin/bulk", async (req, res, { user }) => {
  const body = await readJson(req);
  requireAdmin(user);
  const action = parseAdminAction(body.action);
  const ids = body.ids;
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

route("PATCH", "/api/me", async (req, res, { user }) => {
  const body = await readJson(req);
  const before = getMe(user.id);
  const sets: string[] = [];
  const values: (string | null)[] = [];
  if (body.username !== undefined) {
    if (before.guest) throw new HttpError(400, "Guests need to create an account (upgrade) before choosing a username");
    const username = parseUsername(body.username);
    if (q.usernameTaken.get(username, user.id)) throw new HttpError(409, "Username is taken");
    sets.push("username = ?");
    values.push(username);
  }
  if (body.displayName !== undefined) {
    sets.push("display_name = ?");
    values.push(parseDisplayName(body.displayName));
  }
  if (body.email !== undefined) {
    if (before.guest) throw new HttpError(400, "Guests need to create an account (upgrade) before adding an email");
    const email = parseEmail(body.email);
    if (email !== null && q.emailTaken.get(email, user.id)) throw new HttpError(409, "Email is already in use");
    sets.push("email = ?");
    values.push(email);
  }
  if (body.defaultCompleted !== undefined) {
    if (!COMPLETED_MODES.includes(body.defaultCompleted as CompletedMode)) {
      throw new HttpError(400, `defaultCompleted must be one of: ${COMPLETED_MODES.join(", ")}`);
    }
    sets.push("default_completed = ?");
    values.push(body.defaultCompleted as CompletedMode);
  }
  if (body.startView !== undefined) {
    if (!(START_VIEWS as readonly unknown[]).includes(body.startView)) {
      throw new HttpError(400, `startView must be one of: ${START_VIEWS.join(", ")}`);
    }
    sets.push("start_view = ?");
    values.push(body.startView as StartView);
  }
  if (body.timezone !== undefined) {
    sets.push("timezone = ?");
    values.push(parseDueTz(body.timezone));
  }
  if (sets.length > 0) {
    uniqueWrite(() => db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).run(...values, user.id));
  }
  const after = getMe(user.id);
  announceAccountChange(before, after);
  json(res, 200, after);
});

route("PUT", "/api/me/avatar", async (req, res, { user }) => {
  const type = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (!(AVATAR_TYPES as readonly string[]).includes(type)) {
    throw new HttpError(415, `Photo must be one of: ${AVATAR_TYPES.join(", ")}`);
  }
  const image = await readRaw(req, AVATAR_MAX_BYTES);
  if (!matchesMagic(type as AvatarType, image)) throw new HttpError(415, `The file isn't a valid ${type} image`);
  const before = getMe(user.id);
  // Versions only grow, even across delete + re-upload, so an old immutable-cached URL never shows a new photo.
  q.upsertAvatar.run(user.id, image, type, Math.max(Date.now(), (before.avatarVersion ?? 0) + 1));
  const after = getMe(user.id);
  announceAccountChange(before, after);
  json(res, 200, after);
});

route("DELETE", "/api/me/avatar", (_req, res, { user }) => {
  const before = getMe(user.id);
  q.deleteAvatar.run(user.id);
  const after = getMe(user.id);
  announceAccountChange(before, after);
  json(res, 200, after);
});

route("GET", "/api/users/:id/avatar", (_req, res, { user, params }) => {
  const ownerId = Number(params.id);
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

route("POST", "/api/me/temporary-password", (req, res, { user }) => {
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

route("POST", "/api/me/password", async (req, res, { user }) => {
  checkRateLimit(`password:user:${user.id}`, 10, 5 * 60_000);
  checkRateLimit(`password-day:user:${user.id}`, 50, 24 * 60 * 60_000);
  const body = await readJson(req);
  const row = one<UserRow>(q.userById, user.id)!;
  if (row.is_guest) throw new HttpError(400, "Guests don't have a password yet: create an account instead");
  const newPassword = parsePassword(body.newPassword, "New password");
  const temporary = one<{ password_hash: string; expires_at: number }>(
    db.prepare("SELECT password_hash, expires_at FROM temporary_passwords WHERE user_id = ? AND session_token = ?"), user.id, user.token);
  const usesTemporary = typeof body.currentPassword === "string" && temporary !== undefined && temporary !== null
    && temporary.expires_at > Date.now() && sha256Hex(body.currentPassword) === temporary.password_hash;
  if (typeof body.currentPassword !== "string" || (!usesTemporary && !(await verifyPassword(body.currentPassword, row.password_hash)))) {
    throw new HttpError(401, "Current password is wrong or temporary password expired");
  }
  if (newPassword === body.currentPassword) throw new HttpError(400, "Choose a different new password");
  const hash = await hashPassword(newPassword);
  const revoked = tx(() => {
    // Revalidate after asynchronous hashing: concurrent changes must not reuse a credential.
    if (one<UserRow>(q.userById, user.id)?.password_hash !== row.password_hash) throw new HttpError(409, "Password changed. Try again");
    if (usesTemporary) {
      const consumed = db.prepare("DELETE FROM temporary_passwords WHERE user_id = ? AND session_token = ? AND password_hash = ? AND expires_at > ?")
        .run(user.id, user.token, temporary!.password_hash, Date.now());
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

route("POST", "/api/me/upgrade", async (req, res, { user }) => {
  const body = await readJson(req);
  const before = getMe(user.id);
  if (!before.guest) throw new HttpError(400, "This account already has a password");
  const username = parseUsername(body.username);
  const password = parsePassword(body.password, "Password");
  const email = parseEmail(body.email);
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

route("GET", "/api/me/sessions", (_req, res, { user }) => {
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

route("DELETE", "/api/me/sessions/:id", (_req, res, { user, params }) => {
  const row = one<{ token: string }>(q.sessionById, Number(params.id), user.id);
  if (!row) throw new HttpError(404, "Session not found");
  if (row.token === user.token) throw new HttpError(400, "That's this device: sign out instead");
  q.deleteSession.run(row.token);
  endSessionStreams(user.id, [row.token]);
  json(res, 200, { ok: true });
});

route("DELETE", "/api/me/sessions", (_req, res, { user }) => {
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
    return [...touched].map(([projectId, ids]) => ({ projectId, tasks: ids.map((id) => toTask(getTask(id))) }));
  });
  if (!done) return false;
  for (const { projectId, tasks } of done) {
    broadcast(projectId, "project", { project: getProject(projectId) });
    if (tasks.length > 0) broadcast(projectId, "tasks-batch", { projectId, tasks });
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
      console.error(`Guest cleanup: couldn't delete user ${id}`, err);
    }
  }
  console.log(`Guest cleanup: deleted ${deleted} inactive guest account${deleted === 1 ? "" : "s"}`);
  return deleted;
}

/** Like readJson, but a missing body (or no JSON Content-Type) reads as {}. */
async function readOptionalJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return (req.headers["content-type"] ?? "").startsWith("application/json") ? readJson(req) : {};
}

route("GET", "/api/me/deletion-preview", (_req, res, { user }) => {
  json(res, 200, deletionPreview(user.id));
});

route("DELETE", "/api/me", async (req, res, { user }) => {
  // Same budget as changing the password: both check the current password.
  checkRateLimit(`password:user:${user.id}`, 10, 5 * 60_000);
  checkRateLimit(`password-day:user:${user.id}`, 50, 24 * 60 * 60_000);
  const body = await readOptionalJson(req);
  const row = one<UserRow>(q.userById, user.id);
  if (!row) throw new HttpError(401, "Not signed in");
  // 403, not 401: a wrong password must not look like "signed out" to the client.
  if (!row.is_guest && (typeof body.password !== "string" || !(await verifyPassword(body.password, row.password_hash)))) {
    throw new HttpError(403, "Password is wrong");
  }
  // What the person confirmed must still be what happens (e.g. nobody joined a "will be deleted"
  // project through an invite link meanwhile). No await between this check and the deletion.
  if (body.planToken !== undefined && body.planToken !== planToken(planDeletion(user.id))) {
    throw new HttpError(409, "Your projects changed since you opened this. Review the changes and confirm again.");
  }
  deleteUser(user.id);
  json(res, 204, undefined, { "Set-Cookie": sessionCookie(req, "", 0) });
});

route("GET", "/api/me/export", (_req, res, { user }) => {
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
    links: all<LinkRow>(qLinks.visibleTo, user.id).map(toSavedLink),
    views: viewsOf(user.id),
    apiTokens: all<ApiTokenRow>(q.tokensForUser, user.id).map((t) => ({ name: t.name, createdAt: t.created_at, lastUsedAt: t.last_used_at })),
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

route("GET", "/api/tokens", (_req, res, { user }) => {
  const tokens = all<ApiTokenRow>(q.tokensForUser, user.id).map(toApiToken);
  json(res, 200, { tokens });
});

route("POST", "/api/tokens", async (req, res, { user }) => {
  const existingCount = all<ApiTokenRow>(q.tokensForUser, user.id).length;
  if (existingCount >= 20) throw new HttpError(400, "Maximum of 20 API tokens per account");
  const body = await readJson(req);
  const name = text(body.name, "Name", 64);
  const scopes = parseTokenScopes(body.scopes);
  const allowedProjectIds = parseAllowedProjectIds(body.allowedProjectIds, user.id);
  const now = Date.now();
  const expiresAt = parseTokenExpiry(body.expiresInDays, now);
  const secret = `a1_${randomBytes(24).toString("base64url")}`;
  const prefix = secret.slice(0, 11);
  const { lastInsertRowid } = db
    .prepare("INSERT INTO api_tokens (user_id, name, prefix, token_hash, scopes, allowed_project_ids, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(user.id, name, prefix, sha256Hex(secret), scopes.join(" "), allowedProjectIds ? JSON.stringify(allowedProjectIds) : null, now, expiresAt);
  const row = one<ApiTokenRow>(db.prepare("SELECT * FROM api_tokens WHERE id = ?"), Number(lastInsertRowid))!;
  json(res, 201, { token: toApiToken(row), secret });
});

route("DELETE", "/api/tokens/:id", (_req, res, { user, params }) => {
  const id = Number(params.id);
  const resDel = db.prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ? AND oauth_client_id IS NULL").run(id, user.id);
  if (resDel.changes === 0) throw new HttpError(404, "Token not found");
  endTokenStreams(user.id, id);
  json(res, 204);
});

route("GET", "/api/oauth/authorize/preview", async (req, res, { query }) => {
  const preview = await previewOAuthAuthorization(req, query, oauthDeps);
  json(res, 200, preview);
});

route("POST", "/api/oauth/authorize", async (req, res, { user }) => {
  const body = await readJson(req);
  const result = await approveOAuthAuthorization(req, user.id, body, oauthDeps);
  json(res, 200, result);
});

route("GET", "/api/oauth/apps", (_req, res, { user }) => {
  json(res, 200, { apps: listOAuthApps(user.id, oauthDeps) });
});

route("DELETE", "/api/oauth/apps/:familyId", (_req, res, { user, params }) => {
  if (!revokeOAuthApp(user.id, params.familyId!, oauthDeps)) {
    throw new HttpError(404, "Connected app not found");
  }
  json(res, 204);
});

route("GET", "/api/push/public-key", (_req, res) => {
  json(res, 200, { publicKey: getVapidPublicKey() });
});

route("POST", "/api/push/subscribe", async (req, res, { user }) => {
  const body = await readJson(req);
  const endpoint = text(body.endpoint, "Endpoint", 2048);
  if (!/^https?:\/\//.test(endpoint)) throw new HttpError(400, "Invalid endpoint URL");
  const keys = typeof body.keys === "object" && body.keys !== null ? (body.keys as Record<string, unknown>) : {};
  const p256dh = text(keys.p256dh, "p256dh", 256);
  const auth = text(keys.auth, "auth", 128);
  db.prepare(`
    INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth
  `).run(endpoint, user.id, p256dh, auth, Date.now());
  json(res, 201, { ok: true });
});

route("DELETE", "/api/push/subscribe", async (req, res, { user }) => {
  const body = await readJson(req);
  const endpoint = text(body.endpoint, "Endpoint", 2048);
  db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").run(endpoint, user.id);
  json(res, 204);
});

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

route("POST", "/api/projects", async (req, res, { user }) => {
  if (user.allowedProjectIds !== null) {
    throw new HttpError(403, "This token is restricted to specific projects and cannot create new projects");
  }
  const body = await readJson(req);
  const name = text(body.name, "Name", 100);
  const description = body.description === undefined ? null : parseDescription(body.description);
  const project = getProject(createProject(user.id, name, null, null, description, parseTags(body.tags)), user.id);
  broadcast(project.id, "project", { project, tasks: [] });
  json(res, 201, project);
}, { scope: "projects:write" });

route("PATCH", "/api/projects/order", async (req, res, { user }) => {
  const body = await readJson(req);
  if (!Array.isArray(body.projectIds) || body.projectIds.length === 0) throw new HttpError(400, "projectIds array is required");
  const ids = body.projectIds.map(Number);
  if (ids.some((id) => !Number.isInteger(id))) throw new HttpError(400, "Invalid projectId");
  if (user.allowedProjectIds !== null && ids.some((id) => !user.allowedProjectIds!.has(id))) {
    throw new HttpError(403, "This token is restricted to specific projects");
  }
  const update = db.prepare("UPDATE project_members SET position = ? WHERE project_id = ? AND user_id = ?");
  tx(() => {
    ids.forEach((id, i) => {
      update.run((i + 1) * 1024, id, user.id);
    });
  });
  sendTo([user.id], "projects-order", { projectIds: ids });
  json(res, 200, { ok: true });
}, { scope: "projects:write" });

// ProjectUpdate: every field optional. Permissions first, then every value is validated, then one write.
route("PATCH", "/api/projects/:id", async (req, res, { user, params }) => {
  const id = Number(params.id);
  const body = await readJson(req);
  const styled =
    body.name !== undefined ||
    body.description !== undefined ||
    body.icon !== undefined ||
    body.color !== undefined ||
    body.cover !== undefined;
  requireCan(user, id, styled ? "edit-settings" : "view");
  if (body.invitePolicy !== undefined) {
    requireScope(user, "sharing");
    requireCan(user, id, "set-invite-policy");
  }
  const sets: string[] = [];
  const values: (string | null)[] = [];
  if (body.name !== undefined) {
    sets.push("name = ?");
    values.push(text(body.name, "Name", 100));
  }
  if (body.description !== undefined) {
    sets.push("description = ?");
    values.push(parseDescription(body.description));
  }
  if (body.icon !== undefined) {
    sets.push("icon = ?");
    values.push(parseIcon(body.icon));
  }
  if (body.color !== undefined) {
    sets.push("color = ?");
    values.push(parseColor(body.color));
  }
  if (body.cover !== undefined) {
    sets.push("cover = ?");
    values.push(parseCover(body.cover));
  }
  let rotateInvite = false;
  if (body.invitePolicy !== undefined) {
    const policy = parseInvitePolicy(body.invitePolicy);
    sets.push("invite_policy = ?");
    values.push(policy);
    // Members could read the link until now; a new one makes the old copies stop working.
    rotateInvite = policy === "owner" && getProject(id).invitePolicy !== "owner";
  }
  if (sets.length > 0) {
    tx(() => {
      db.prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
      if (rotateInvite && one(q.inviteForProject, id)) q.upsertInvite.run(id, randomBytes(18).toString("base64url"), user.id, Date.now());
    });
  }
  const project = getProject(id, user.id);
  if (sets.length > 0) broadcast(id, "project", { project: getProject(id) });
  json(res, 200, project);
}, { scope: "projects:write" });

route("DELETE", "/api/projects/:id", (_req, res, { user, params }) => {
  const id = Number(params.id);
  requireCan(user, id, "delete-project");
  const members = memberIds(id);
  db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  sendTo(members, "project-removed", { projectId: id });
  json(res, 204);
}, { scope: "projects:write" });

route("POST", "/api/projects/:id/members", async (req, res, { user, params }) => {
  const id = Number(params.id);
  requireCan(user, id, "invite");
  // Prefer `userId`: usernames can change, so a name picked from search a moment ago could
  // belong to someone else by now. `username` stays for typed names and API clients.
  const body = await readJson(req);
  let invitee: UserRow | undefined;
  if (body.userId !== undefined) {
    if (!Number.isInteger(body.userId)) throw new HttpError(400, "userId must be an integer");
    invitee = one<UserRow>(q.userById, body.userId as number);
    if (!invitee) throw new HttpError(404, "That person no longer exists");
  } else {
    const username = text(body.username, "Username", 32);
    invitee = one<UserRow>(q.userByName, username);
    if (!invitee) throw new HttpError(404, `No user named "${username}"`);
  }
  addProjectMember(id, invitee.id);
  const project = getProject(id, user.id);
  broadcast(id, "project", { project });
  // The new member also needs the project's existing tasks.
  sendTo([invitee.id], "project", { project: getProject(id, invitee.id), tasks: tasksOf(id) });
  json(res, 200, project);
}, { scope: "sharing" });

route("GET", "/api/projects/:id/invite", (_req, res, { user, params }) => {
  const id = Number(params.id);
  // Seeing the link is inviting: with invitePolicy "owner", members can't read it to pass it on.
  requireCan(user, id, "invite");
  const row = one<{ token: string }>(q.inviteForProject, id);
  json(res, 200, { token: row?.token ?? null });
}, { scope: "sharing" });

route("POST", "/api/projects/:id/invite", (_req, res, { user, params }) => {
  const id = Number(params.id);
  requireCan(user, id, "manage-invite-links");
  const token = randomBytes(18).toString("base64url");
  q.upsertInvite.run(id, token, user.id, Date.now());
  json(res, 200, { token });
}, { scope: "sharing" });

route("DELETE", "/api/projects/:id/invite", (_req, res, { user, params }) => {
  const id = Number(params.id);
  requireCan(user, id, "manage-invite-links");
  q.deleteInvite.run(id);
  json(res, 204);
}, { scope: "sharing" });

route("GET", "/api/health", (_req, res) => {
  one(db.prepare("SELECT 1"));
  json(res, 200, { ok: true });
}, { auth: false });

route("GET", "/api/invites/:token", (req, res, { params }) => {
  const row = one<{ project_id: number; token: string; project_name: string; owner_username: string; member_count: number }>(
    q.inviteByToken,
    params.token!,
  );
  if (!row) throw new HttpError(404, "This invite link is invalid or has been disabled");
  const user = currentUser(req);
  const alreadyMember = user ? Boolean(q.isMember.get(row.project_id, user.id)) : false;
  const preview: InvitePreview = {
    token: row.token,
    projectName: row.project_name,
    ownerUsername: row.owner_username,
    memberCount: row.member_count,
    alreadyMember,
    ...(alreadyMember ? { projectId: row.project_id } : {}),
  };
  json(res, 200, preview);
}, { auth: false });

route("POST", "/api/invites/:token/join", (_req, res, { user, params }) => {
  if (user.allowedProjectIds !== null) {
    throw new HttpError(403, "This token is restricted to specific projects");
  }
  const row = one<{ project_id: number }>(q.inviteByToken, params.token!);
  if (!row) throw new HttpError(404, "This invite link is invalid or has been disabled");
  const already = Boolean(q.isMember.get(row.project_id, user.id));
  if (!already) addProjectMember(row.project_id, user.id);
  const project = getProject(row.project_id, user.id);
  if (!already) {
    broadcast(row.project_id, "project", { project });
    sendTo([user.id], "project", { project, tasks: tasksOf(row.project_id) });
  }
  json(res, 200, { project });
}, { scope: "sharing" });

route("PATCH", "/api/projects/:id/owner", async (req, res, { user, params }) => {
  const id = Number(params.id);
  requireCan(user, id, "transfer-ownership");
  const nextOwnerId = Number((await readJson(req)).userId);
  if (!Number.isInteger(nextOwnerId) || nextOwnerId === user.id || !q.isMember.get(id, nextOwnerId)) {
    throw new HttpError(400, "New owner must be another member of this project");
  }
  transferOwnership(id, nextOwnerId);
  const project = getProject(id);
  broadcast(id, "project", { project });
  json(res, 200, project);
}, { scope: "sharing" });

route("DELETE", "/api/projects/:id/members/:userId", (_req, res, { user, params, query }) => {
  const id = Number(params.id);
  const target = Number(params.userId);
  const { ownerId } = requireCan(user, id, "view");
  const transferParam = query.get("transferTo");
  if (target === ownerId) {
    // Only the owner can leave, and only by handing the project on (400 otherwise, as before).
    if (!transferParam || !can(user, id, "transfer-ownership")) {
      throw new HttpError(400, "The owner can't leave their own project without transferring ownership");
    }
    const nextOwnerId = Number(transferParam);
    if (!Number.isInteger(nextOwnerId) || nextOwnerId === ownerId || !q.isMember.get(id, nextOwnerId)) {
      throw new HttpError(400, "New owner must be another member of this project");
    }
    const cleared = tx(() => {
      transferOwnership(id, nextOwnerId);
      return removeMember(id, target);
    });
    sendTo([target], "project-removed", { projectId: id });
    broadcast(id, "project", { project: getProject(id) });
    if (cleared.length > 0) broadcast(id, "tasks-batch", { projectId: id, tasks: cleared });
    return json(res, 204);
  }
  if (target !== user.id) requireCan(user, id, "remove-member");
  const clearedTasks = tx(() => removeMember(id, target));
  sendTo([target], "project-removed", { projectId: id });
  broadcast(id, "project", { project: getProject(id) });
  if (clearedTasks.length > 0) broadcast(id, "tasks-batch", { projectId: id, tasks: clearedTasks });
  json(res, 204);
}, { scope: "sharing" });

route("POST", "/api/projects/:id/seen", (_req, res, { user, params }) => {
  const projectId = Number(params.id);
  requireCan(user, projectId, "view");
  const lastSeenAt = Date.now();
  q.markSeen.run(lastSeenAt, projectId, user.id);
  sendTo([user.id], "project-seen", { projectId, lastSeenAt });
  json(res, 200, { lastSeenAt });
}, { scope: "projects:write" });

route("PATCH", "/api/projects/:id/prefs", async (req, res, { user, params }) => {
  const projectId = Number(params.id);
  requireCan(user, projectId, "view");
  const body = await readJson(req);
  const current = prefsOf(user.id, projectId);
  let changed = false;
  let completed: CompletedMode | null = current.completed ?? null;
  let muted = Boolean(current.muted);
  let archived = Boolean(current.archived);
  let push = Boolean(current.push);
  if (body.completed !== undefined) {
    if (body.completed !== null && !COMPLETED_MODES.includes(body.completed as CompletedMode)) {
      throw new HttpError(400, `completed must be one of: ${COMPLETED_MODES.join(", ")}, or null`);
    }
    completed = body.completed as CompletedMode | null;
    changed = true;
  }
  if (body.muted !== undefined) {
    if (typeof body.muted !== "boolean") throw new HttpError(400, "muted must be a boolean");
    muted = body.muted;
    changed = true;
  }
  if (body.archived !== undefined) {
    if (typeof body.archived !== "boolean") throw new HttpError(400, "archived must be a boolean");
    archived = body.archived;
    changed = true;
  }
  if (body.push !== undefined) {
    if (typeof body.push !== "boolean") throw new HttpError(400, "push must be a boolean");
    push = body.push;
    changed = true;
  }
  const next: ProjectPrefs = {
    ...(completed ? { completed } : {}),
    ...(muted ? { muted: true } : {}),
    ...(archived ? { archived: true } : {}),
    ...(push ? { push: true } : {}),
  };
  if (changed) {
    if (completed === null && !muted && !archived && !push) {
      q.deletePrefs.run(user.id, projectId);
    } else {
      q.upsertPrefs.run(user.id, projectId, completed, muted ? 1 : 0, archived ? 1 : 0, push ? 1 : 0);
    }
    sendTo([user.id], "prefs", { projectId, prefs: next });
  }
  json(res, 200, next);
}, { scope: "projects:write" });

route("POST", "/api/projects/:id/tasks", async (req, res, { user, params }) => {
  const projectId = Number(params.id);
  requireCan(user, projectId, "edit-tasks");
  const body = await readJson(req);
  const tags = parseTags(body.tags);
  const clientOpId = typeof body.clientOpId === "string" && body.clientOpId.trim() ? body.clientOpId.trim().slice(0, 64) : null;
  if (clientOpId) {
    const seen = one<{ task_id: number }>(q.idempotency, user.id, clientOpId);
    if (seen) {
      const existing = one<TaskRow>(q.taskAny, seen.task_id);
      if (existing) return json(res, 200, toTask(existing, user.id));
    }
  }
  const title = text(body.title, "Title");
  const dueDate = body.dueDate === undefined ? null : parseDueDate(body.dueDate);
  const dueTime = body.dueTime === undefined ? null : parseDueTime(body.dueTime);
  const dueTz = body.dueTz === undefined ? (dueTime ? userTimezone(user.id) : null) : parseDueTz(body.dueTz);
  if (dueTime && !dueDate) throw new HttpError(400, "dueDate is required when dueTime is set");
  const priority = body.priority === undefined ? 0 : parsePriority(body.priority);
  const recurrence = body.recurrence === undefined ? null : parseRecurrence(body.recurrence);
  const subtasks = body.subtasks === undefined ? [] : parseSubtaskInputs(body.subtasks);
  const reminders = body.reminders === undefined ? [] : parseReminderInputs(body.reminders);
  const assignedTo = body.assignedTo === undefined ? null : parseAssignee(body.assignedTo, projectId);
  rejectTaskNotes(body.notes);
  const viaTokenId = user.via === "token" ? user.tokenId : null;
  const viaTokenName = user.via === "token" ? user.tokenName : null;
  const now = Date.now();
  const row = tx(() => {
    const position = nextTaskPosition(projectId);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO tasks
          (project_id, title, position, due_date, due_time, due_tz, priority, recurrence, assigned_to,
           created_by, created_via_token_id, created_via_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        projectId,
        title,
        position,
        dueDate,
        dueTime,
        dueTz,
        priority,
        recurrence ? JSON.stringify(recurrence) : null,
        assignedTo,
        user.id,
        viaTokenId,
        viaTokenName,
        now,
        now,
      );
    const id = Number(lastInsertRowid);
    if (subtasks.length > 0) replaceSubtasksForTask(id, subtasks, now);
    if (reminders.length > 0) replaceRemindersForTask(id, user.id, dueDate, dueTime, dueTz, reminders, now);
    if (tags.length) setEntityTags.tasks.run(JSON.stringify(tags), id);
    if (clientOpId) q.insertIdempotency.run(clientOpId, user.id, id, now);
    return getTask(id);
  });
  const task = toTask(row, user.id);
  broadcastTaskRow(projectId, row);
  const projectRow = one<ProjectRow>(q.project, projectId);
  if (projectRow) {
    notifyProjectPush(projectId, user.id, { action: "added to", projectName: projectRow.name, body: task.title });
  }
  json(res, 201, task);
}, { scope: "tasks:write" });

route("POST", "/api/projects/:id/tasks/bulk", async (req, res, { user, params }) => {
  const projectId = Number(params.id);
  requireCan(user, projectId, "edit-tasks");
  const body = await readJson(req);
  if (!Array.isArray(body.titles) || body.titles.length === 0) throw new HttpError(400, "At least one title is required");
  if (body.titles.length > 50) throw new HttpError(400, "At most 50 tasks can be added at once");
  const titles = body.titles.map((raw) => text(raw, "Title"));
  const viaTokenId = user.via === "token" ? user.tokenId : null;
  const viaTokenName = user.via === "token" ? user.tokenName : null;
  const base = Date.now();
  const insert = db.prepare(
    "INSERT INTO tasks (project_id, title, position, created_by, created_via_token_id, created_via_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const tasks = tx(() => {
    const basePos = nextTaskPosition(projectId);
    return titles.map((title, i) => {
      // Preserve pasted top-to-bottom order under position DESC / createdAt DESC sorting.
      const ts = base + (titles.length - 1 - i);
      const pos = basePos + (titles.length - 1 - i) * 1024;
      const { lastInsertRowid } = insert.run(projectId, title, pos, user.id, viaTokenId, viaTokenName, ts, ts);
      return toTask(getTask(Number(lastInsertRowid)));
    });
  });
  broadcast(projectId, "tasks-batch", { projectId, tasks });
  json(res, 201, { tasks });
}, { scope: "tasks:write" });

route("DELETE", "/api/projects/:id/tasks", (_req, res, { user, params, query }) => {
  const projectId = Number(params.id);
  requireCan(user, projectId, "edit-tasks");
  if (query.get("done") !== "1") throw new HttpError(400, "Only done=1 bulk deletion is supported");
  const now = Date.now();
  const taskIds = tx(() => {
    const rows = all<{ id: number }>(
      db.prepare("SELECT id FROM tasks WHERE project_id = ? AND done = 1 AND deleted_at IS NULL AND note_id IS NULL"),
      projectId,
    );
    if (rows.length > 0) {
      db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE project_id = ? AND done = 1 AND deleted_at IS NULL AND note_id IS NULL")
        .run(now, now, projectId);
    }
    return rows.map((r) => r.id);
  });
  if (taskIds.length > 0) broadcast(projectId, "tasks-removed", { projectId, taskIds });
  json(res, 200, { taskIds });
}, { scope: "tasks:write" });

route("POST", "/api/projects/:id/uncheck-all", (_req, res, { user, params }) => {
  const projectId = Number(params.id);
  requireCan(user, projectId, "edit-tasks");
  const now = Date.now();
  const tasks = tx(() => {
    const ids = all<{ id: number }>(
      db.prepare("SELECT id FROM tasks WHERE project_id = ? AND done = 1 AND deleted_at IS NULL"),
      projectId,
    ).map((r) => r.id);
    if (ids.length === 0) return [];
    db.prepare("UPDATE tasks SET done = 0, completed_by = NULL, updated_at = ? WHERE project_id = ? AND done = 1 AND deleted_at IS NULL")
      .run(now, projectId);
    return ids.map((id) => toTask(getTask(id)));
  });
  if (tasks.length > 0) broadcast(projectId, "tasks-batch", { projectId, tasks });
  json(res, 200, { tasks });
}, { scope: "tasks:write" });

route("PATCH", "/api/tasks/:id", async (req, res, { user, params }) => {
  const existing = getTask(Number(params.id));
  requireCan(user, existing.project_id, "edit-tasks");
  const body = await readJson(req);
  const title = body.title === undefined ? existing.title : text(body.title, "Title");
  const done = body.done === undefined ? existing.done === 1 : body.done === true;
  const completedBy = done ? (existing.done ? existing.completed_by : user.id) : null;
  const dueDate = body.dueDate === undefined ? existing.due_date : parseDueDate(body.dueDate);
  let dueTime = body.dueTime === undefined ? (existing.due_time ?? null) : parseDueTime(body.dueTime);
  if (dueDate === null) dueTime = null;
  let dueTz = body.dueTz === undefined ? (existing.due_tz ?? null) : parseDueTz(body.dueTz);
  if (dueTime && !dueTz) dueTz = userTimezone(user.id);
  const priority = body.priority === undefined ? parsePriority(existing.priority) : parsePriority(body.priority);
  const recurrence =
    body.recurrence === undefined ? parseStoredRecurrence(existing.recurrence ?? null) : parseRecurrence(body.recurrence);
  const subtasksInput = body.subtasks === undefined ? undefined : parseSubtaskInputs(body.subtasks);
  const remindersInput = body.reminders === undefined ? undefined : parseReminderInputs(body.reminders);
  rejectTaskNotes(body.notes);
  let nextProjectId = existing.project_id;
  if (body.projectId !== undefined) {
    const parsed = Number(body.projectId);
    if (!Number.isInteger(parsed)) throw new HttpError(400, "Invalid projectId");
    requireCan(user, parsed, "edit-tasks");
    nextProjectId = parsed;
  }
  let assignedTo: number | null;
  if (body.assignedTo !== undefined) {
    assignedTo = parseAssignee(body.assignedTo, nextProjectId);
  } else if (nextProjectId !== existing.project_id && existing.assigned_to !== null && !q.isMember.get(nextProjectId, existing.assigned_to)) {
    assignedTo = null;
  } else {
    assignedTo = existing.assigned_to;
  }
  let position = existing.position;
  if (body.position !== undefined) {
    if (typeof body.position !== "number" || !Number.isFinite(body.position)) {
      throw new HttpError(400, "position must be a finite number");
    }
    position = body.position;
  } else if (nextProjectId !== existing.project_id) {
    position = nextTaskPosition(nextProjectId);
  }
  const now = Date.now();
  const dueChanged = dueDate !== existing.due_date || dueTime !== (existing.due_time ?? null) || dueTz !== (existing.due_tz ?? null);

  const { updatedRow, nextRow } = tx(() => {
    db.prepare(
      `UPDATE tasks SET project_id = ?, title = ?, done = ?, position = ?, due_date = ?, due_time = ?, due_tz = ?,
         priority = ?, recurrence = ?, assigned_to = ?, completed_by = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      nextProjectId,
      title,
      done ? 1 : 0,
      position,
      dueDate,
      dueTime,
      dueTz,
      priority,
      recurrence ? JSON.stringify(recurrence) : null,
      assignedTo,
      completedBy,
      now,
      existing.id,
    );
    if (subtasksInput !== undefined) replaceSubtasksForTask(existing.id, subtasksInput, now);
    if (remindersInput !== undefined) {
      replaceRemindersForTask(existing.id, user.id, dueDate, dueTime, dueTz, remindersInput, now);
    } else if (dueChanged) {
      recalculateOffsetReminders(existing.id, dueDate, dueTime, dueTz);
    }

    let spawned: TaskRow | null = null;
    if (!existing.done && done && recurrence) {
      spawned = spawnNextRecurrence(getTask(existing.id), recurrence, user.id, now);
    }
    return { updatedRow: getTask(existing.id), nextRow: spawned };
  });

  const task = toTask(updatedRow, user.id);
  const nextTask = nextRow ? toTask(nextRow, user.id) : undefined;
  const rowsToSend = nextRow ? [updatedRow, nextRow] : [updatedRow];

  if (nextProjectId !== existing.project_id) {
    const oldMembers = memberIds(existing.project_id);
    const newMembers = memberIds(nextProjectId);
    const newSet = new Set(newMembers);
    const removedFor = oldMembers.filter((uid) => !newSet.has(uid));
    if (removedFor.length > 0) sendTo(removedFor, "task-removed", { taskId: task.id, projectId: existing.project_id });
    if (rowsToSend.length === 1) broadcastTaskRow(nextProjectId, updatedRow, newMembers);
    else broadcastTaskRows(nextProjectId, rowsToSend, newMembers);
  } else {
    if (rowsToSend.length === 1) broadcastTaskRow(task.projectId, updatedRow);
    else broadcastTaskRows(task.projectId, rowsToSend);
  }
  if (!existing.done && task.done) {
    const projectRow = one<ProjectRow>(q.project, task.projectId);
    if (projectRow) {
      notifyProjectPush(task.projectId, user.id, { action: "completed in", projectName: projectRow.name, body: task.title });
    }
  }
  const response: TaskPatchResponse = nextTask ? { ...task, nextTask } : task;
  json(res, 200, response);
}, { scope: "tasks:write" });

route("POST", "/api/tasks/:id/undo-recurrence", async (req, res, { user, params }) => {
  const existing = getTask(Number(params.id));
  requireCan(user, existing.project_id, "edit-tasks");
  const body = await readJson(req);
  const recurrence = parseRecurrence(body.recurrence);
  if (!recurrence) throw new HttpError(400, "recurrence is required to undo recurring completion");
  const nextTaskId = body.nextTaskId === undefined || body.nextTaskId === null ? null : Number(body.nextTaskId);
  if (nextTaskId !== null && (!Number.isInteger(nextTaskId) || nextTaskId < 1)) {
    throw new HttpError(400, "Invalid nextTaskId");
  }
  const now = Date.now();
  const { restoredRow, removedNextId } = tx(() => {
    let removedId: number | null = null;
    if (nextTaskId !== null) {
      const spawned = one<TaskRow>(q.task, nextTaskId);
      if (spawned && spawned.project_id === existing.project_id) {
        // Trashed, not deleted: a note showing it drops its line, and its id isn't handed to a new task.
        db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?").run(now, now, spawned.id);
        removedId = spawned.id;
      }
    }
    db.prepare("UPDATE tasks SET done = 0, completed_by = NULL, recurrence = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(recurrence), now, existing.id);
    return { restoredRow: getTask(existing.id), removedNextId: removedId };
  });
  if (removedNextId !== null) broadcast(existing.project_id, "task-removed", { taskId: removedNextId, projectId: existing.project_id });
  broadcastTaskRow(existing.project_id, restoredRow);
  json(res, 200, { task: toTask(restoredRow, user.id), removedTaskId: removedNextId });
}, { scope: "tasks:write" });

// ---------- subtasks (lightweight 1-level checklist) ----------

route("POST", "/api/tasks/:id/subtasks", async (req, res, { user, params }) => {
  const parent = getTask(Number(params.id));
  requireCan(user, parent.project_id, "edit-tasks");
  const body = await readJson(req);
  const titles: string[] = Array.isArray(body.titles)
    ? body.titles.map((t) => text(t, "Subtask title"))
    : [text(body.title, "Subtask title")];
  if (titles.length === 0) throw new HttpError(400, "At least one subtask title is required");
  const existingCount = all<SubtaskRow>(q.subtasksForTask, parent.id).length;
  if (existingCount + titles.length > 50) throw new HttpError(400, "At most 50 subtasks per task");
  const now = Date.now();
  const { updatedParent, created } = tx(() => {
    const basePos = one<{ maxPos: number }>(q.maxSubtaskPosition, parent.id)?.maxPos ?? 0;
    const ins = db.prepare(
      "INSERT INTO subtasks (task_id, title, done, position, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?)",
    );
    const added: Subtask[] = titles.map((t, i) => {
      const pos = basePos + (i + 1) * 1024;
      const { lastInsertRowid } = ins.run(parent.id, t, pos, now, now);
      return toSubtask(one<SubtaskRow>(q.subtaskById, Number(lastInsertRowid))!);
    });
    db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, parent.id);
    return { updatedParent: getTask(parent.id), created: added };
  });
  broadcastTaskRow(parent.project_id, updatedParent);
  json(res, 201, { task: toTask(updatedParent, user.id), subtasks: created });
}, { scope: "tasks:write" });

route("PATCH", "/api/subtasks/:id", async (req, res, { user, params }) => {
  const existing = one<SubtaskRow>(q.subtaskById, Number(params.id));
  if (!existing) throw new HttpError(404, "Subtask not found");
  const parent = getTask(existing.task_id);
  requireCan(user, parent.project_id, "edit-tasks");
  const body = await readJson(req);
  const title = body.title === undefined ? existing.title : text(body.title, "Subtask title");
  const done = body.done === undefined ? existing.done === 1 : body.done === true;
  let position = existing.position;
  if (body.position !== undefined) {
    if (typeof body.position !== "number" || !Number.isFinite(body.position)) {
      throw new HttpError(400, "position must be a finite number");
    }
    position = body.position;
  }
  const now = Date.now();
  const { updatedParent, updatedSub } = tx(() => {
    db.prepare("UPDATE subtasks SET title = ?, done = ?, position = ?, updated_at = ? WHERE id = ?")
      .run(title, done ? 1 : 0, position, now, existing.id);
    db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, parent.id);
    return { updatedParent: getTask(parent.id), updatedSub: toSubtask(one<SubtaskRow>(q.subtaskById, existing.id)!) };
  });
  broadcastTaskRow(parent.project_id, updatedParent);
  json(res, 200, { task: toTask(updatedParent, user.id), subtask: updatedSub });
}, { scope: "tasks:write" });

route("DELETE", "/api/subtasks/:id", (_req, res, { user, params }) => {
  const existing = one<SubtaskRow>(q.subtaskById, Number(params.id));
  if (!existing) throw new HttpError(404, "Subtask not found");
  const parent = getTask(existing.task_id);
  requireCan(user, parent.project_id, "edit-tasks");
  const now = Date.now();
  const updatedParent = tx(() => {
    db.prepare("DELETE FROM subtasks WHERE id = ?").run(existing.id);
    db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, parent.id);
    return getTask(parent.id);
  });
  broadcastTaskRow(parent.project_id, updatedParent);
  json(res, 200, { task: toTask(updatedParent, user.id) });
}, { scope: "tasks:write" });

route("POST", "/api/subtasks/:id/promote", (_req, res, { user, params }) => {
  const existing = one<SubtaskRow>(q.subtaskById, Number(params.id));
  if (!existing) throw new HttpError(404, "Subtask not found");
  const parent = getTask(existing.task_id);
  requireCan(user, parent.project_id, "edit-tasks");
  const now = Date.now();
  const { updatedParent, promotedRow } = tx(() => {
    const pos = nextTaskPosition(parent.project_id);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO tasks (project_id, title, done, position, created_by, completed_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(parent.project_id, existing.title, existing.done, pos, user.id, existing.done ? user.id : null, now, now);
    db.prepare("DELETE FROM subtasks WHERE id = ?").run(existing.id);
    db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, parent.id);
    return { updatedParent: getTask(parent.id), promotedRow: getTask(Number(lastInsertRowid)) };
  });
  broadcastTaskRows(parent.project_id, [updatedParent, promotedRow]);
  json(res, 201, { parentTask: toTask(updatedParent, user.id), task: toTask(promotedRow, user.id) });
}, { scope: "tasks:write" });

// ---------- personal task reminders ----------

route("POST", "/api/tasks/:id/reminders", async (req, res, { user, params }) => {
  const parent = getTask(Number(params.id));
  requireCan(user, parent.project_id, "view");
  const body = await readJson(req);
  const [input] = parseReminderInputs([body]);
  const existingCount = all<TaskReminderRow>(q.remindersForTaskUser, parent.id, user.id).length;
  if (existingCount >= 5) throw new HttpError(400, "At most 5 reminders per task");
  const { offsetMinutes, remindAt } = resolveReminderAt(parent.due_date, parent.due_time, parent.due_tz, user.id, input!);
  const now = Date.now();
  const reminder = tx(() => {
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO task_reminders (task_id, user_id, offset_minutes, remind_at, sent_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)",
      )
      .run(parent.id, user.id, offsetMinutes, remindAt, now);
    return toReminder(one<TaskReminderRow>(q.reminderById, Number(lastInsertRowid))!);
  });
  const task = toTask(parent, user.id);
  sendTo([user.id], "task", { task });
  json(res, 201, { task, reminder });
}, { scope: "tasks:write" });

route("DELETE", "/api/reminders/:id", (_req, res, { user, params }) => {
  const existing = one<TaskReminderRow>(q.reminderById, Number(params.id));
  if (!existing || existing.user_id !== user.id) throw new HttpError(404, "Reminder not found");
  const parent = getTask(existing.task_id);
  requireCan(user, parent.project_id, "view");
  db.prepare("DELETE FROM task_reminders WHERE id = ? AND user_id = ?").run(existing.id, user.id);
  const task = toTask(parent, user.id);
  sendTo([user.id], "task", { task });
  json(res, 200, { task });
}, { scope: "tasks:write" });

route("POST", "/api/reminders/:id/snooze", async (req, res, { user, params }) => {
  const existing = one<TaskReminderRow>(q.reminderById, Number(params.id));
  if (!existing || existing.user_id !== user.id) throw new HttpError(404, "Reminder not found");
  const parent = getTask(existing.task_id);
  requireCan(user, parent.project_id, "view");
  const body = await readJson(req);
  let nextAt: number;
  if (body.until !== undefined) {
    const ts = Number(body.until);
    if (!Number.isFinite(ts) || ts <= Date.now() - 60_000) throw new HttpError(400, "until must be a valid future timestamp");
    nextAt = Math.round(ts);
  } else {
    const mins = body.minutes === undefined ? 15 : Number(body.minutes);
    if (!Number.isFinite(mins) || mins < 1 || mins > 43200) throw new HttpError(400, "minutes must be between 1 and 43200");
    nextAt = Date.now() + Math.round(mins * 60_000);
  }
  db.prepare("UPDATE task_reminders SET remind_at = ?, sent_at = NULL, offset_minutes = NULL WHERE id = ? AND user_id = ?")
    .run(nextAt, existing.id, user.id);
  const reminder = toReminder(one<TaskReminderRow>(q.reminderById, existing.id)!);
  const task = toTask(parent, user.id);
  sendTo([user.id], "task", { task });
  json(res, 200, { task, reminder });
}, { scope: "tasks:write" });

route("DELETE", "/api/tasks/:id", (_req, res, { user, params }) => {
  const existing = getTask(Number(params.id));
  requireCan(user, existing.project_id, "edit-tasks");
  const now = Date.now();
  db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?").run(now, now, existing.id);
  broadcast(existing.project_id, "task-removed", { taskId: existing.id, projectId: existing.project_id });
  json(res, 204);
}, { scope: "tasks:write" });

route("POST", "/api/tasks/:id/restore", (_req, res, { user, params }) => {
  const existing = one<TaskRow>(q.taskAny, Number(params.id));
  if (!existing) throw new HttpError(404, "Task not found");
  requireCan(user, existing.project_id, "edit-tasks");
  if (existing.deleted_at === null) throw new HttpError(409, "Task is not deleted");
  const now = Date.now();
  db.prepare("UPDATE tasks SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, existing.id);
  const row = getTask(existing.id);
  const task = toTask(row, user.id);
  broadcastTaskRow(task.projectId, row);
  json(res, 200, task);
}, { scope: "tasks:write" });

// ---------- notes: Markdown pages in a project, or private (see shared/types.ts) ----------

/** JSON requests that carry a whole note body (256 KB of UTF-8 can take a lot more once escaped). */
const NOTE_REQUEST_MAX_CHARS = 1_200_000;
/** Writes by the same author (and token) closer together than this share one history entry. */
const NOTE_REVISION_MERGE_MS = 10 * 60_000;
const NOTE_REVISIONS_KEPT = 100;
const NOTE_EDITS_MAX = 50;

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
  trashTask: db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?"),
  untrashTask: db.prepare("UPDATE tasks SET deleted_at = NULL, updated_at = ? WHERE id = ?"),
  insertTask: db.prepare(`
    INSERT INTO tasks (project_id, title, done, position, due_date, assigned_to, note_id,
      created_by, completed_by, created_via_token_id, created_via_name, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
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

function parseNoteTitle(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "title must be a string");
  const title = value.trim();
  if (!title) throw new HttpError(400, "Title can't be empty");
  if (title.length > NOTE_TITLE_MAX) throw new HttpError(400, `Title is too long (max ${NOTE_TITLE_MAX} characters)`);
  return title;
}

function checkNoteSize(body: string): string {
  if (Buffer.byteLength(body, "utf8") > NOTE_BODY_MAX_BYTES) {
    throw new HttpError(413, `The note is too long (max ${NOTE_BODY_MAX_BYTES / 1024} KB)`);
  }
  return body;
}

function parseNoteMarkdown(value: unknown, field: string): string {
  if (typeof value !== "string") throw new HttpError(400, `${field} must be a string`);
  return checkNoteSize(value.replace(/\r\n?/g, "\n"));
}

function parseNoteEdits(value: unknown): NoteEdit[] {
  if (!Array.isArray(value) || value.length === 0) throw new HttpError(400, "edits must be a non-empty array");
  if (value.length > NOTE_EDITS_MAX) throw new HttpError(400, `At most ${NOTE_EDITS_MAX} edits per request`);
  return value.map((e, i) => {
    if (typeof e !== "object" || e === null) throw new HttpError(400, `edits[${i}] must be an object`);
    const { oldText, newText } = e as Record<string, unknown>;
    if (typeof oldText !== "string" || typeof newText !== "string") {
      throw new HttpError(400, `edits[${i}] needs oldText and newText strings`);
    }
    return { oldText: oldText.replace(/\r\n?/g, "\n"), newText: newText.replace(/\r\n?/g, "\n") };
  });
}

function parseOptionalId(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) throw new HttpError(400, `${field} must be an id or null`);
  return value;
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
  return create ? createProject(ownerId, "My tasks") : null;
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

type NoteTaskUpdate = ReturnType<typeof applySingleTaskUpdate>;
/** Task changes made while saving a note, to announce once the transaction committed. */
type NoteTaskChanges = { projectId: number; created: TaskRow[]; updated: NoteTaskUpdate[]; deletedIds: number[] };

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
      const other = one<TaskRow>(q.taskAny, line.id);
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
    const task = byId.get(taskId) ?? one<TaskRow>(q.taskAny, taskId)!;
    const title = lineTitle(line);
    const input: McpTaskUpdateInput = { taskId };
    if (title !== task.title) input.title = title;
    if (line.done !== (task.done === 1)) input.done = line.done;
    if (line.dueDate !== task.due_date) input.dueDate = line.dueDate;
    const relink = task.note_id !== noteId;
    const restore = task.deleted_at !== null;
    if (relink || restore || Object.keys(input).length > 1) {
      allow();
      if (title.length > 500) throw new HttpError(400, `Task title is too long: "${title.slice(0, 40)}…"`);
      if (relink) qNotes.linkTask.run(noteId, taskId);
      if (restore) qNotes.untrashTask.run(now, taskId);
      changes.updated.push(applySingleTaskUpdate(actor, input, now));
    }
    if (line.id !== taskId) lineEdits.set(line.index, renderTaskLine({ ...line, title, id: taskId }));
  }

  // New lines become tasks. Created bottom-up, so the first line ends up first in the project.
  for (const line of [...fresh].reverse()) {
    allow();
    let assignee: number | null = null;
    if (line.assignee) {
      const found = one<UserRow>(q.userByName, line.assignee);
      if (found && q.isMember.get(taskProjectId, found.id)) assignee = found.id;
    }
    const title = line.assignee && assignee === null ? lineTitle(line) : line.title;
    if (title.length > 500) throw new HttpError(400, `Task title is too long: "${title.slice(0, 40)}…"`);
    const { lastInsertRowid } = qNotes.insertTask.run(
      taskProjectId, title, line.done ? 1 : 0, nextTaskPosition(taskProjectId), line.dueDate, assignee, noteId,
      actor.id, line.done ? actor.id : null, actor.tokenId, actor.tokenName, now, now,
    );
    const row = getTask(Number(lastInsertRowid));
    changes.created.push(row);
    lineEdits.set(line.index, renderTaskLine({ ...line, title, id: row.id }));
  }

  for (const t of removed) {
    allow();
    qNotes.trashTask.run(now, now, t.id);
    changes.deletedIds.push(t.id);
  }

  return { body: lineEdits.size > 0 ? rewriteLines(body, lineEdits) : body, changes };
}

/** Announces the task side of a note write (after commit). */
function announceNoteTaskChanges(changes: NoteTaskChanges | null, actorId: number): void {
  if (!changes) return;
  const { projectId } = changes;
  const rows = [...changes.created, ...changes.updated.flatMap((u) => (u.nextRow ? [u.updatedRow, u.nextRow] : [u.updatedRow]))];
  if (rows.length > 0) broadcastTaskRows(projectId, rows);
  if (changes.deletedIds.length > 0) broadcast(projectId, "tasks-removed", { projectId, taskIds: changes.deletedIds });
  const project = one<ProjectRow>(q.project, projectId);
  if (!project) return;
  if (changes.created.length === 1) {
    notifyProjectPush(projectId, actorId, { action: "added to", projectName: project.name, body: changes.created[0]!.title });
  }
  for (const u of changes.updated) {
    if (!u.existing.done && u.task.done) notifyProjectPush(projectId, actorId, { action: "completed in", projectName: project.name, body: u.task.title });
  }
}

/** Moves a note's tasks with it (inside the move's transaction); returns them for announcing. */
function moveNoteTasks(actor: NoteActor, noteId: number, toProjectId: number, now: number): NoteTaskUpdate[] {
  const tasks = all<TaskRow>(qNotes.liveTasks, noteId).filter((t) => t.project_id !== toProjectId);
  if (tasks.length === 0) return [];
  requireNoteTaskWrite(actor, tasks[0]!.project_id);
  requireNoteTaskWrite(actor, toProjectId);
  return tasks.map((t) => applySingleTaskUpdate(actor, { taskId: t.id, projectId: toProjectId }, now));
}

function announceMovedTasks(moved: NoteTaskUpdate[]): void {
  if (moved.length === 0) return;
  const from = moved[0]!.movedFrom!;
  const to = moved[0]!.task.projectId;
  const newMembers = memberIds(to);
  const stays = new Set(newMembers);
  const removedFor = memberIds(from).filter((uid) => !stays.has(uid));
  if (removedFor.length > 0) sendTo(removedFor, "tasks-removed", { projectId: from, taskIds: moved.map((m) => m.task.id) });
  broadcastTaskRows(to, moved.map((m) => m.updatedRow), newMembers);
}

/**
 * Where a line goes back when its task reappears: under the task it recurs from, or after the line
 * that preceded it when it was removed (a deleted task restored with Undo). Kept in memory only.
 */
type LinePlace = { noteId: number; afterTaskId?: number; afterLine?: string | null };
const linePlaces = new Map<number, LinePlace>();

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

type NoteCreateInput = { projectId: number | null; title: string; icon: string | null; body: string; parentId: number | null };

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
    const reconciled = reconcileNoteTasks(actor, id, taskProject, input.body, now);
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

type NoteChange = {
  title?: string;
  icon?: string | null;
  body?: string;
  edits?: NoteEdit[];
  append?: { markdown: string; afterHeading?: string };
  baseRevision?: number;
  /** undefined: stays; null: private to the actor; a number: that project. */
  projectId?: number | null;
  parentId?: number | null;
};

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
  let moved: NoteTaskUpdate[] = [];
  let linksChanged = false;
  const row = tx(() => {
    const now = Date.now();
    const container = { project_id: projectId, owner_id: ownerId };
    const hasTasks = parseTaskLines(body).length > 0 || one(qNotes.anyLiveTask, existing.id) !== undefined;
    const taskProject = hasTasks ? noteTaskProject(container, true) : null;
    if (moving) {
      qNotes.detachChildren.run(existing.id);
      if (taskProject !== null) moved = moveNoteTasks(actor, existing.id, taskProject, now);
    }
    if (body !== existing.body || moving) {
      const reconciled = reconcileNoteTasks(actor, existing.id, taskProject, body, now);
      taskChanges = reconciled.changes;
      const withLinks = reconcileNoteLinks(actor, existing.id, container, reconciled.body, now);
      linksChanged = withLinks.changed;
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

/** Trashes a note with the tasks and links in it, all with the same timestamp so restoring brings back exactly those. */
function deleteNote(actor: NoteActor, id: number): NoteRow {
  const row = requireNote(actor, id, "edit");
  const now = Date.now();
  const tasks = all<TaskRow>(qNotes.liveTasks, row.id);
  const links = all<LinkRow>(qLinks.ofNote, row.id);
  tx(() => {
    if (tasks.length > 0) requireNoteTaskWrite(actor, tasks[0]!.project_id);
    if (links.length > 0) requireLinkContainer(actor, row.project_id);
    qNotes.softDelete.run(now, now, row.id);
    for (const t of tasks) qNotes.trashTask.run(now, now, t.id);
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
  const links = all<LinkRow>(qLinks.trashedWith, existing.id, existing.deleted_at);
  tx(() => {
    if (tasks.length > 0) requireNoteTaskWrite(actor, tasks[0]!.project_id);
    if (links.length > 0) requireLinkContainer(actor, existing.project_id);
    const now = Date.now();
    qNotes.restore.run(now, existing.id);
    for (const t of tasks) qNotes.untrashTask.run(now, t.id);
    for (const l of links) qLinks.untrash.run(l.id);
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

// ---------- Links: saved URLs, private or in a project. A note's 🔗 lines are links too ----------

type LinkRow = {
  id: number; project_id: number | null; owner_id: number | null; url: string; title: string;
  note_id: number | null; created_at: number; deleted_at: number | null; tags: string;
};

const LINK_TITLE_MAX = 200;

const qLinks = {
  visibleTo: db.prepare(`
    SELECT l.* FROM links l
    WHERE l.deleted_at IS NULL AND (l.owner_id = ?1 OR l.project_id IN (SELECT project_id FROM project_members WHERE user_id = ?1))
    ORDER BY l.created_at DESC, l.id DESC`),
  any: db.prepare("SELECT * FROM links WHERE id = ?"),
  live: db.prepare("SELECT * FROM links WHERE id = ? AND deleted_at IS NULL"),
  /** A live link to this URL in this place, preferring one that isn't a line of some note. */
  sameUrl: db.prepare(`
    SELECT * FROM links WHERE url = ? AND project_id IS ? AND owner_id IS ? AND deleted_at IS NULL
    ORDER BY note_id IS NOT NULL, id LIMIT 1`),
  insert: db.prepare("INSERT INTO links (project_id, owner_id, url, title, note_id, created_at, tags) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *"),
  update: db.prepare("UPDATE links SET project_id = ?, owner_id = ?, url = ?, title = ?, note_id = ? WHERE id = ? RETURNING *"),
  trash: db.prepare("UPDATE links SET deleted_at = ? WHERE id = ?"),
  untrash: db.prepare("UPDATE links SET deleted_at = NULL WHERE id = ?"),
  unlink: db.prepare("UPDATE links SET note_id = NULL WHERE id = ?"),
  ofNote: db.prepare("SELECT * FROM links WHERE note_id = ? AND deleted_at IS NULL ORDER BY id"),
  allOfNote: db.prepare("SELECT * FROM links WHERE note_id = ? ORDER BY id"),
  trashedWith: db.prepare("SELECT * FROM links WHERE note_id = ? AND deleted_at = ? ORDER BY id"),
};

function toSavedLink(link: LinkRow): SavedLink {
  return {
    id: link.id, projectId: link.project_id, ownerId: link.owner_id, url: link.url, title: link.title,
    noteId: link.note_id, createdAt: link.created_at, ...tagFields(link.tags),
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

/** The URL as stored (normalized by the URL parser), or null if it isn't an HTTP(S) URL without credentials. */
function canonicalUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
  return url.href.length > 4096 ? null : url.href;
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

/**
 * Saves a URL privately (projectId null) or in a project. With `reuse`, a live link to the same URL
 * in the same place is returned instead of saving it twice (agents retry; the app doesn't ask).
 */
function saveLink(actor: NoteActor, input: { url: unknown; title?: unknown; projectId: number | null; tags?: string[] }, opts: { reuse?: boolean } = {}): { link: LinkRow; existed: boolean } {
  requireLinkContainer(actor, input.projectId);
  const url = parseSavedUrl(input.url);
  const ownerId = input.projectId === null ? actor.id : null;
  if (opts.reuse) {
    const existing = one<LinkRow>(qLinks.sameUrl, url, input.projectId, ownerId);
    if (existing) return { link: existing, existed: true };
  }
  const link = one<LinkRow>(qLinks.insert, input.projectId, ownerId, url, linkTitle(input.title, url), null, Date.now(), JSON.stringify(input.tags ?? []))!;
  announceLinkChange(null, link);
  return { link, existed: false };
}

type LinkChange = { projectId?: number | null; title?: unknown; url?: unknown };

/**
 * Renames, re-points or moves a link (projectId null: private to the actor). A link that's a line of a
 * note keeps its line in step; moved out of the note's place, it leaves the note.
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
  const after = one<LinkRow>(qLinks.update, projectId, ownerId, url, title, before.note_id, before.id)!;
  announceLinkChange(before, after);
  return after;
}

/** Moves a link to the trash for 24 hours (its note line goes away); restoreLink brings it back. */
function trashLink(actor: NoteActor, id: number): LinkRow {
  const link = requireLink(actor, id, "edit");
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
  const row = one<LinkRow>(qLinks.any, existing.id)!;
  announceLinkChange(null, row);
  return row;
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
      const loose = other?.deleted_at === null && other.note_id === null;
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
    if (link.url !== line.url || link.title !== title || link.note_id !== noteId || link.deleted_at !== null || !inPlace(link)) {
      allow();
      if (!inPlace(link)) requireLinkContainer(actor, link.project_id); // the note moved and takes it along
      qLinks.update.run(place.project_id, place.owner_id, line.url, title, noteId, linkId);
      if (link.deleted_at !== null) qLinks.untrash.run(linkId);
    }
    if (line.id !== linkId || line.title === null) lineEdits.set(line.index, renderLinkLine({ ...line, title, id: linkId }));
  }
  for (const line of fresh) {
    allow();
    const adopted = one<LinkRow>(qLinks.sameUrl, line.url, place.project_id, place.owner_id);
    let link: LinkRow;
    if (adopted && adopted.note_id === null) {
      link = one<LinkRow>(qLinks.update, place.project_id, place.owner_id, adopted.url, line.title === null ? adopted.title : linkTitle(line.title, line.url), noteId, adopted.id)!;
    } else {
      link = one<LinkRow>(qLinks.insert, place.project_id, place.owner_id, line.url, linkTitle(line.title, line.url), noteId, now, "[]")!;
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
  const note = one<NoteRow>(qNotes.live, noteId);
  if (!note) return; // a trashed note keeps its lines for when it's restored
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

route("GET", "/api/links", (_req, res, { user }) => {
  json(res, 200, linksVisibleTo(user).map(toSavedLink), { "Cache-Control": "no-store" });
}, { scope: "read" });

route("POST", "/api/links", async (req, res, { user }) => {
  const body = await readJson(req);
  const { link } = saveLink(user, { url: body.url, title: body.title, projectId: parseOptionalId(body.projectId, "projectId"), tags: parseTags(body.tags) });
  json(res, 201, toSavedLink(link));
}, { scope: "notes:write" });

route("PATCH", "/api/links/:id", async (req, res, { user, params }) => {
  const body = await readJson(req);
  const change: LinkChange = {};
  if (body.projectId !== undefined) change.projectId = parseOptionalId(body.projectId, "projectId");
  if (body.title !== undefined) change.title = body.title;
  if (body.url !== undefined) change.url = body.url;
  if (Object.keys(change).length === 0) throw new HttpError(400, "Send projectId, title or url");
  json(res, 200, toSavedLink(changeLink(user, Number(params.id), change)));
}, { scope: "notes:write" });

route("DELETE", "/api/links/:id", (_req, res, { user, params }) => {
  trashLink(user, Number(params.id));
  json(res, 200, { ok: true });
}, { scope: "notes:write" });

route("POST", "/api/links/:id/restore", (_req, res, { user, params }) => {
  json(res, 200, toSavedLink(restoreLink(user, Number(params.id))));
}, { scope: "notes:write" });

// ---------- Custom views: one person's page joining several projects (web/app sessions only) ----------

type ViewRow = { id: number; user_id: number; name: string; icon: string | null; cover: ProjectCover | null; project_ids: string; position: number; created_at: number };

const qViews = {
  byUser: db.prepare("SELECT * FROM views WHERE user_id = ? ORDER BY position, id"),
  byId: db.prepare("SELECT * FROM views WHERE id = ? AND user_id = ?"),
  count: db.prepare("SELECT COUNT(*) AS n FROM views WHERE user_id = ?"),
  lastPosition: db.prepare("SELECT MAX(position) AS p FROM views WHERE user_id = ?"),
  insert: db.prepare(
    "INSERT INTO views (user_id, name, icon, cover, project_ids, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *",
  ),
  update: db.prepare("UPDATE views SET name = ?, icon = ?, cover = ?, project_ids = ? WHERE id = ? RETURNING *"),
  setPosition: db.prepare("UPDATE views SET position = ? WHERE id = ? AND user_id = ?"),
  remove: db.prepare("DELETE FROM views WHERE id = ?"),
};

/** A view as its owner sees it: only the projects they still belong to. */
function toCustomView(row: ViewRow): CustomView {
  const ids = (JSON.parse(row.project_ids) as number[]).filter((id) => q.isMember.get(id, row.user_id));
  return { id: row.id, name: row.name, icon: row.icon, cover: row.cover ?? null, projectIds: ids, position: row.position, createdAt: row.created_at };
}

function viewsOf(userId: number): CustomView[] {
  return all<ViewRow>(qViews.byUser, userId).map(toCustomView);
}

function requireView(user: SessionUser, id: number): ViewRow {
  const row = one<ViewRow>(qViews.byId, id, user.id);
  if (!row) throw new HttpError(404, "View not found");
  return row;
}

/** 1–VIEW_PROJECTS_MAX distinct projects the user belongs to, in the order given. */
function parseViewProjects(user: SessionUser, value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0) throw new HttpError(400, "Choose at least one project");
  const ids = [...new Set(value)];
  if (ids.length > VIEW_PROJECTS_MAX) throw new HttpError(400, `A view can join at most ${VIEW_PROJECTS_MAX} projects`);
  for (const id of ids) {
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) throw new HttpError(400, "projectIds must be project ids");
    if (!q.isMember.get(id, user.id)) throw new HttpError(404, "Project not found");
  }
  return ids as number[];
}

function sendViews(userId: number): void {
  sendTo([userId], "views", { views: viewsOf(userId) });
}

route("GET", "/api/views", (_req, res, { user }) => {
  json(res, 200, viewsOf(user.id), { "Cache-Control": "no-store" });
});

route("POST", "/api/views", async (req, res, { user }) => {
  const body = await readJson(req);
  const name = text(body.name, "name", VIEW_NAME_MAX);
  const icon = body.icon === undefined ? null : parseIcon(body.icon);
  const cover = body.cover === undefined ? null : parseCover(body.cover);
  const projectIds = parseViewProjects(user, body.projectIds);
  if ((one<{ n: number }>(qViews.count, user.id)?.n ?? 0) >= VIEWS_MAX) throw new HttpError(400, `You can have at most ${VIEWS_MAX} views`);
  const position = (one<{ p: number | null }>(qViews.lastPosition, user.id)?.p ?? 0) + 1;
  const row = one<ViewRow>(qViews.insert, user.id, name, icon, cover, JSON.stringify(projectIds), position, Date.now())!;
  sendViews(user.id);
  json(res, 201, toCustomView(row));
});

route("PATCH", "/api/views/:id", async (req, res, { user, params }) => {
  const body = await readJson(req);
  const before = requireView(user, Number(params.id));
  const name = body.name === undefined ? before.name : text(body.name, "name", VIEW_NAME_MAX);
  const icon = body.icon === undefined ? before.icon : parseIcon(body.icon);
  const cover = body.cover === undefined ? before.cover : parseCover(body.cover);
  const projectIds = body.projectIds === undefined ? null : parseViewProjects(user, body.projectIds);
  const row = one<ViewRow>(qViews.update, name, icon, cover, projectIds ? JSON.stringify(projectIds) : before.project_ids, before.id)!;
  sendViews(user.id);
  json(res, 200, toCustomView(row));
});

/** body: { viewIds: number[] } — the user's views in their new order. */
route("PATCH", "/api/views/order", async (req, res, { user }) => {
  const body = await readJson(req);
  if (!Array.isArray(body.viewIds)) throw new HttpError(400, "viewIds is required");
  const ids = body.viewIds.map(Number);
  if (ids.some((id) => !Number.isInteger(id))) throw new HttpError(400, "Invalid viewId");
  tx(() => ids.forEach((id, i) => qViews.setPosition.run(i + 1, id, user.id)));
  sendViews(user.id);
  json(res, 200, viewsOf(user.id));
});

route("DELETE", "/api/views/:id", (_req, res, { user, params }) => {
  const row = requireView(user, Number(params.id));
  qViews.remove.run(row.id);
  sendViews(user.id);
  json(res, 200, { ok: true });
});

function parseTag(value: unknown): string {
  if (typeof value !== "string") throw new HttpError(400, "Tag must be text");
  const label = cleanTag(value);
  if (!label || label.length > TAG_MAX_LENGTH || /\p{Cc}/u.test(label)) {
    throw new HttpError(400, `Tag must be 1–${TAG_MAX_LENGTH} characters`);
  }
  return label;
}

function parseTags(input: unknown): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > TAG_LIMIT) throw new HttpError(400, "Invalid tags");
  return uniqueTags(input.map(parseTag));
}

function storedTags(raw: string): string[] {
  return raw === "[]" ? [] : JSON.parse(raw) as string[];
}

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

const setEntityTags = {
  projects: db.prepare("UPDATE projects SET tags = ? WHERE id = ?"),
  tasks: db.prepare("UPDATE tasks SET tags = ? WHERE id = ?"),
  notes: db.prepare("UPDATE notes SET tags = ? WHERE id = ?"),
  links: db.prepare("UPDATE links SET tags = ? WHERE id = ?"),
};

const privateTagSources = db.prepare(`
  SELECT tags FROM notes WHERE owner_id = ?1 AND deleted_at IS NULL AND tags != '[]'
  UNION ALL SELECT tags FROM links WHERE owner_id = ?1 AND deleted_at IS NULL AND tags != '[]'`);
const projectTagSources = db.prepare(`
  SELECT tags FROM projects WHERE id = ?1 AND tags != '[]'
  UNION ALL SELECT tags FROM tasks WHERE project_id = ?1 AND deleted_at IS NULL AND tags != '[]'
  UNION ALL SELECT tags FROM notes WHERE project_id = ?1 AND deleted_at IS NULL AND tags != '[]'
  UNION ALL SELECT tags FROM links WHERE project_id = ?1 AND deleted_at IS NULL AND tags != '[]'`);

/** Tags already used in a project (or, with null, in the actor's private notes and links), for suggestions. */
function tagsInUse(actor: NoteActor, projectId: number | null): string[] {
  if (projectId !== null) requireCan(actor, projectId, "view");
  else if (actor.allowedProjectIds) return [];
  const rows = all<{ tags: string }>(projectId === null ? privateTagSources : projectTagSources, projectId ?? actor.id);
  return uniqueTags(rows.flatMap((row) => storedTags(row.tags)));
}

type TagEntity = "projects" | "tasks" | "notes" | "links";

/**
 * Adds and removes labels on one item, checking the same permission as editing it. Only the labels
 * named change, so two people (or a person and an agent) can tag the same item at once.
 */
function changeTags(actor: NoteActor, entity: TagEntity, id: number, change: { add?: unknown; remove?: unknown }): string[] {
  const { add, remove } = parseTagChange(change);
  let raw: string;
  let announce: () => void;
  switch (entity) {
    case "projects":
      requireCan(actor, id, "edit-settings");
      raw = one<ProjectRow>(q.project, id)!.tags;
      announce = () => broadcast(id, "project", { project: getProject(id) });
      break;
    case "tasks": {
      const task = getTask(id);
      requireCan(actor, task.project_id, "edit-tasks");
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

/** The stored tags with these added and removed, or null when nothing changes. */
function retag(raw: string, change: { add: string[]; remove: ReadonlySet<string> }): string[] | null {
  const tags = uniqueTags([...storedTags(raw).filter((tag) => !change.remove.has(tagKey(tag))), ...change.add]);
  if (tags.length > TAG_LIMIT) throw new HttpError(400, `At most ${TAG_LIMIT} tags`);
  return JSON.stringify(tags) === raw ? null : tags;
}

/** Parses an { add, remove } pair of tag lists (either may be missing). */
function parseTagChange(change: { add?: unknown; remove?: unknown }): { add: string[]; remove: ReadonlySet<string> } {
  return {
    add: change.add === undefined ? [] : parseTags(change.add),
    remove: new Set((change.remove === undefined ? [] : parseTags(change.remove)).map(tagKey)),
  };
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

route("GET", "/api/tag-suggestions", (_req, res, { user, query }) => {
  const projectId = parseOptionalId(query.has("projectId") ? Number(query.get("projectId")) : null, "projectId");
  json(res, 200, tagsInUse(user, projectId), { "Cache-Control": "no-store" });
}, { scope: "read" });

// One label at a time from the apps ({ tag, action }); several at once with { add, remove }.
const TAG_ROUTE_SCOPES = { projects: "projects:write", tasks: "tasks:write", notes: "notes:write", links: "notes:write" } as const;
for (const entity of ["projects", "tasks", "notes", "links"] as const) {
  route("PATCH", `/api/${entity}/:id/tags`, async (req, res, { user, params }) => {
    const body = await readJson(req);
    let change: { add?: unknown; remove?: unknown };
    if (body.action !== undefined) {
      if (body.action !== "add" && body.action !== "remove") throw new HttpError(400, "Invalid tag action");
      change = { [body.action]: [body.tag] };
    } else {
      change = { add: body.add, remove: body.remove };
    }
    json(res, 200, { tags: changeTags(user, entity, Number(params.id), change) });
  }, { scope: TAG_ROUTE_SCOPES[entity] });
}

// A tag's color, like a project's, is a setting of the place it's used in.
route("PATCH", "/api/projects/:id/tag-colors", async (req, res, { user, params }) => {
  const body = await readJson(req);
  json(res, 200, { tagColors: setTagColor(user, Number(params.id), body.tag, body.color) });
}, { scope: "projects:write" });

route("PATCH", "/api/me/tag-colors", async (req, res, { user }) => {
  const body = await readJson(req);
  json(res, 200, { tagColors: setTagColor(user, null, body.tag, body.color) });
}, { scope: "projects:write" });

route("POST", "/api/notes", async (req, res, { user }) => {
  const body = await readJson(req);
  const tags = parseTags(body.tags);
  const created = createNote(user, {
    projectId: parseOptionalId(body.projectId, "projectId"),
    title: parseNoteTitle(body.title),
    icon: body.icon === undefined ? null : parseIcon(body.icon),
    body: body.body === undefined ? "" : parseNoteMarkdown(body.body, "body"),
    parentId: parseOptionalId(body.parentId, "parentId"),
  });
  if (tags.length > 0) changeTags(user, "notes", created.id, { add: tags });
  const row = tags.length > 0 ? one<NoteRow>(qNotes.live, created.id)! : created;
  json(res, 201, toNote(row));
}, { scope: "notes:write", maxBody: NOTE_REQUEST_MAX_CHARS });

route("GET", "/api/notes/search", (_req, res, { user, query }) => {
  const limit = Math.min(50, Math.max(1, Number(query.get("limit")) || 20));
  json(res, 200, searchNotes(user, query.get("q") ?? "", limit));
}, { scope: "read" });

route("GET", "/api/notes/:id", (_req, res, { user, params }) => {
  json(res, 200, toNote(requireNote(user, Number(params.id), "view")));
}, { scope: "read" });

route("PATCH", "/api/notes/:id", async (req, res, { user, params }) => {
  const body = await readJson(req);
  const existing = requireNote(user, Number(params.id), "edit");
  const change: NoteChange = {};
  if (body.title !== undefined) change.title = parseNoteTitle(body.title);
  if (body.icon !== undefined) change.icon = parseIcon(body.icon);
  if (body.body !== undefined) change.body = parseNoteMarkdown(body.body, "body");
  if (body.edits !== undefined) change.edits = parseNoteEdits(body.edits);
  if (body.append !== undefined) {
    const afterHeading = body.afterHeading === undefined ? undefined : text(body.afterHeading, "afterHeading", 300);
    change.append = { markdown: parseNoteMarkdown(body.append, "append"), ...(afterHeading !== undefined ? { afterHeading } : {}) };
  }
  if (body.baseRevision !== undefined) {
    if (typeof body.baseRevision !== "number" || !Number.isInteger(body.baseRevision)) throw new HttpError(400, "baseRevision must be an integer");
    change.baseRevision = body.baseRevision;
  }
  if (body.projectId !== undefined) change.projectId = parseOptionalId(body.projectId, "projectId");
  if (body.parentId !== undefined) change.parentId = parseOptionalId(body.parentId, "parentId");
  json(res, 200, toNote(updateNote(user, existing, change)));
}, { scope: "notes:write", maxBody: NOTE_REQUEST_MAX_CHARS });

route("DELETE", "/api/notes/:id", (_req, res, { user, params }) => {
  deleteNote(user, Number(params.id));
  json(res, 204);
}, { scope: "notes:write" });

route("POST", "/api/notes/:id/restore", (_req, res, { user, params }) => {
  json(res, 200, toNote(restoreNote(user, Number(params.id))));
}, { scope: "notes:write" });

route("GET", "/api/notes/:id/revisions", (_req, res, { user, params }) => {
  json(res, 200, noteRevisions(user, Number(params.id)));
}, { scope: "read" });

route("GET", "/api/notes/:id/revisions/:revision", (_req, res, { user, params }) => {
  json(res, 200, noteRevision(user, Number(params.id), Number(params.revision)));
}, { scope: "read" });

route("POST", "/api/notes/:id/revert", async (req, res, { user, params }) => {
  const body = await readJson(req);
  if (typeof body.revision !== "number" || !Number.isInteger(body.revision)) throw new HttpError(400, "revision must be an integer");
  json(res, 200, toNote(revertNote(user, Number(params.id), body.revision)));
}, { scope: "notes:write" });

// ---------- MCP endpoint (/mcp) ----------

const MCP_WRITE_LIMIT_PER_MIN = Math.max(1, Number(process.env.MCP_WRITE_LIMIT_PER_MIN ?? 60) || 60);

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
  const links = opts.withTasks === false ? [] : all<LinkRow>(qLinks.ofNote, row.id).map((l) => ({ id: l.id, title: l.title, url: l.url }));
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
  };
}

function toMcpLinks(rows: LinkRow[]): McpLink[] {
  const projectNames = new Map<number, string>();
  const noteTitles = new Map<number, string | null>();
  for (const r of rows) {
    if (r.project_id !== null && !projectNames.has(r.project_id)) projectNames.set(r.project_id, one<ProjectRow>(q.project, r.project_id)?.name ?? "");
    if (r.note_id !== null && !noteTitles.has(r.note_id)) noteTitles.set(r.note_id, one<NoteRow>(qNotes.live, r.note_id)?.title ?? null);
  }
  return rows.map((r) => ({
    id: r.id,
    url: r.url,
    title: r.title,
    projectId: r.project_id,
    projectName: r.project_id !== null ? projectNames.get(r.project_id) ?? null : null,
    noteId: r.note_id,
    noteTitle: r.note_id !== null ? noteTitles.get(r.note_id) ?? null : null,
    tags: storedTags(r.tags),
    createdAt: new Date(r.created_at).toISOString(),
  }));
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
    if (err instanceof HttpError && err.status === 409 && err.extra?.note) {
      const current = err.extra.note as Note;
      throw new HttpError(409, `The note changed since you read it (it's now at revision ${current.revision}). Read it again with get_note and apply your change to the new text.`);
    }
    throw err;
  }
}

function buildMcpProjectSummary(userId: number, projectId: number): McpProjectSummary {
  const project = getProject(projectId, userId);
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
    tags: project.tags ?? [],
  };
}

function parseMcpAssignee(value: unknown, projectId: number): number | null {
  if (value === null || value === "") return null;
  if (typeof value === "number") return parseAssignee(value, projectId);
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/^@/, "");
    if (!cleaned) return null;
    if (/^\d+$/.test(cleaned)) {
      const asNum = Number(cleaned);
      if (q.isMember.get(projectId, asNum)) return asNum;
    }
    const found = one<UserRow>(q.userByName, cleaned);
    if (found && q.isMember.get(projectId, found.id)) return found.id;
    throw new HttpError(400, "Assignee must be a member of this project");
  }
  throw new HttpError(400, "assignedTo must be a member user id, username, or null");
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

function applySingleTaskUpdate(user: { id: number; allowedProjectIds?: ReadonlySet<number> | null }, input: McpTaskUpdateInput, now: number) {
  const existing = getTask(input.taskId);
  requireCan(user, existing.project_id, "edit-tasks");
  const title = input.title === undefined ? existing.title : text(input.title, "Title");
  const done = input.done === undefined ? existing.done === 1 : input.done === true;
  const completedBy = done ? (existing.done ? existing.completed_by : user.id) : null;
  const dueDate = input.dueDate === undefined ? existing.due_date : parseDueDate(input.dueDate);
  let dueTime = input.dueTime === undefined ? (existing.due_time ?? null) : parseDueTime(input.dueTime);
  if (dueDate === null) dueTime = null;
  let dueTz = input.dueTz === undefined ? (existing.due_tz ?? null) : parseDueTz(input.dueTz);
  if (dueTime && !dueTz) dueTz = userTimezone(user.id);
  const priority = input.priority === undefined ? parsePriority(existing.priority) : parsePriority(input.priority);
  const recurrence =
    input.recurrence === undefined ? parseStoredRecurrence(existing.recurrence ?? null) : parseRecurrence(input.recurrence);
  const subtasksInput = input.subtasks === undefined ? undefined : parseSubtaskInputs(input.subtasks);
  const remindersInput = input.reminders === undefined ? undefined : parseReminderInputs(input.reminders);
  rejectTaskNotes(input.notes);
  const tagChange = input.addTags === undefined && input.removeTags === undefined ? null : parseTagChange({ add: input.addTags, remove: input.removeTags });
  let nextProjectId = existing.project_id;
  if (input.projectId !== undefined) {
    const parsed = Number(input.projectId);
    if (!Number.isInteger(parsed) || parsed < 1) throw new HttpError(400, "Invalid projectId");
    requireCan(user, parsed, "edit-tasks");
    nextProjectId = parsed;
  }
  let assignedTo: number | null;
  if (input.assignedTo !== undefined) {
    assignedTo = parseMcpAssignee(input.assignedTo, nextProjectId);
  } else if (nextProjectId !== existing.project_id && existing.assigned_to !== null && !q.isMember.get(nextProjectId, existing.assigned_to)) {
    assignedTo = null;
  } else {
    assignedTo = existing.assigned_to;
  }
  const position = nextProjectId !== existing.project_id ? nextTaskPosition(nextProjectId) : existing.position;
  const dueChanged = dueDate !== existing.due_date || dueTime !== (existing.due_time ?? null) || dueTz !== (existing.due_tz ?? null);

  db.prepare(
    `UPDATE tasks SET project_id = ?, title = ?, done = ?, position = ?, due_date = ?, due_time = ?, due_tz = ?,
       priority = ?, recurrence = ?, assigned_to = ?, completed_by = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    nextProjectId,
    title,
    done ? 1 : 0,
    position,
    dueDate,
    dueTime,
    dueTz,
    priority,
    recurrence ? JSON.stringify(recurrence) : null,
    assignedTo,
    completedBy,
    now,
    existing.id,
  );
  if (subtasksInput !== undefined) replaceSubtasksForTask(existing.id, subtasksInput, now);
  const tags = tagChange ? retag(existing.tags, tagChange) : null;
  if (tags) setEntityTags.tasks.run(JSON.stringify(tags), existing.id);
  if (remindersInput !== undefined) {
    replaceRemindersForTask(existing.id, user.id, dueDate, dueTime, dueTz, remindersInput, now);
  } else if (dueChanged) {
    recalculateOffsetReminders(existing.id, dueDate, dueTime, dueTz);
  }

  let nextRow: TaskRow | null = null;
  if (!existing.done && done && recurrence) {
    nextRow = spawnNextRecurrence(getTask(existing.id), recurrence, user.id, now);
  }
  const updatedRow = getTask(existing.id);
  return {
    existing,
    updatedRow,
    nextRow,
    task: toTask(updatedRow, user.id),
    movedFrom: nextProjectId !== existing.project_id ? existing.project_id : null,
  };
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

  listProjects(user, { includeArchived, tag: rawTag }) {
    const tag = rawTag === undefined ? null : tagKey(parseTag(rawTag));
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
      if (!matchesTag({ tags: storedTags(l.tags) }, tag)) continue;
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
        tags: storedTags(l.tags),
      });
    }
    return out;
  },

  getTask(user, taskId) {
    const row = getTask(taskId);
    requireCan(user, row.project_id, "view");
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
    if (idempotencyKey) {
      const seen = one<{ response_json: string }>(
        db.prepare("SELECT response_json FROM mcp_idempotency_keys WHERE user_id = ? AND op_key = ?"),
        user.id,
        idempotencyKey,
      );
      if (seen) {
        const cachedTasks = JSON.parse(seen.response_json) as McpTask[];
        return { tasks: cachedTasks, deduplicated: true };
      }
    }
    const parsed = rawTasks.map((item) => {
      const dueDate = item.dueDate === undefined ? null : parseDueDate(item.dueDate);
      const dueTime = item.dueTime === undefined ? null : parseDueTime(item.dueTime);
      if (dueTime && !dueDate) throw new HttpError(400, "dueDate is required when dueTime is set");
      const dueTz = item.dueTz === undefined ? (dueTime ? userTimezone(user.id) : null) : parseDueTz(item.dueTz);
      rejectTaskNotes(item.notes);
      return {
        title: text(item.title, "Title"),
        dueDate,
        dueTime,
        dueTz,
        priority: item.priority === undefined ? 0 : parsePriority(item.priority),
        recurrence: item.recurrence === undefined ? null : parseRecurrence(item.recurrence),
        subtasks: item.subtasks === undefined ? [] : parseSubtaskInputs(item.subtasks),
        reminders: item.reminders === undefined ? [] : parseReminderInputs(item.reminders),
        assignedTo: item.assignedTo === undefined ? null : parseMcpAssignee(item.assignedTo, projectId),
        tags: parseTags(item.tags),
      };
    });
    const base = Date.now();
    const insert = db.prepare(
      `INSERT INTO tasks
        (project_id, title, position, due_date, due_time, due_tz, priority, recurrence, assigned_to,
         created_by, created_via_token_id, created_via_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const projectRow = one<ProjectRow>(q.project, projectId);
    const createdRows = tx(() => {
      const basePos = nextTaskPosition(projectId);
      const rows = parsed.map((item, i) => {
        const ts = base + (parsed.length - 1 - i);
        const pos = basePos + (parsed.length - 1 - i) * 1024;
        const { lastInsertRowid } = insert.run(
          projectId,
          item.title,
          pos,
          item.dueDate,
          item.dueTime,
          item.dueTz,
          item.priority,
          item.recurrence ? JSON.stringify(item.recurrence) : null,
          item.assignedTo,
          user.id,
          user.tokenId,
          user.tokenName,
          ts,
          ts,
        );
        const taskId = Number(lastInsertRowid);
        if (item.subtasks.length > 0) replaceSubtasksForTask(taskId, item.subtasks, ts);
        if (item.reminders.length > 0) replaceRemindersForTask(taskId, user.id, item.dueDate, item.dueTime, item.dueTz, item.reminders, ts);
        if (item.tags.length > 0) setEntityTags.tasks.run(JSON.stringify(item.tags), taskId);
        return getTask(taskId);
      });
      if (idempotencyKey) {
        const mcpResult = toMcpTasks(rows, new Map([[projectId, projectRow?.name ?? ""]]), user.id);
        db.prepare("INSERT OR IGNORE INTO mcp_idempotency_keys (op_key, user_id, response_json, created_at) VALUES (?, ?, ?, ?)")
          .run(idempotencyKey, user.id, JSON.stringify(mcpResult), base);
      }
      return rows;
    });
    if (createdRows.length === 1) {
      broadcastTaskRow(projectId, createdRows[0]!);
    } else {
      broadcastTaskRows(projectId, createdRows);
    }
    if (projectRow && createdRows.length === 1) {
      notifyProjectPush(projectId, user.id, { action: "added to", projectName: projectRow.name, body: createdRows[0]!.title });
    }
    return { tasks: toMcpTasks(createdRows, new Map([[projectId, projectRow?.name ?? ""]]), user.id), deduplicated: false };
  },

  updateTask(user, input) {
    const now = Date.now();
    const { existing, updatedRow, nextRow, task, movedFrom } = tx(() => applySingleTaskUpdate(user, input, now));
    const rowsToSend = nextRow ? [updatedRow, nextRow] : [updatedRow];
    if (movedFrom !== null) {
      const oldMembers = memberIds(movedFrom);
      const newMembers = memberIds(task.projectId);
      const newSet = new Set(newMembers);
      const removedFor = oldMembers.filter((uid) => !newSet.has(uid));
      if (removedFor.length > 0) sendTo(removedFor, "task-removed", { taskId: task.id, projectId: movedFrom });
      if (rowsToSend.length === 1) broadcastTaskRow(task.projectId, updatedRow, newMembers);
      else broadcastTaskRows(task.projectId, rowsToSend, newMembers);
    } else {
      if (rowsToSend.length === 1) broadcastTaskRow(task.projectId, updatedRow);
      else broadcastTaskRows(task.projectId, rowsToSend);
    }
    const projectRow = one<ProjectRow>(q.project, task.projectId);
    if (!existing.done && task.done && projectRow) {
      notifyProjectPush(task.projectId, user.id, { action: "completed in", projectName: projectRow.name, body: task.title });
    }
    return toMcpTasks([updatedRow], new Map([[task.projectId, projectRow?.name ?? ""]]), user.id)[0]!;
  },

  updateTasks(user, updates) {
    const now = Date.now();
    const applied = tx(() => updates.map((u, i) => applySingleTaskUpdate(user, u, now + i)));
    const projectNames = new Map<number, string>();
    const byProject = new Map<number, TaskRow[]>();
    for (const item of applied) {
      if (!projectNames.has(item.task.projectId)) {
        projectNames.set(item.task.projectId, one<ProjectRow>(q.project, item.task.projectId)?.name ?? "");
      }
      const rowsForItem = item.nextRow ? [item.updatedRow, item.nextRow] : [item.updatedRow];
      if (item.movedFrom !== null) {
        const oldMembers = memberIds(item.movedFrom);
        const newMembers = memberIds(item.task.projectId);
        const newSet = new Set(newMembers);
        const removedFor = oldMembers.filter((uid) => !newSet.has(uid));
        if (removedFor.length > 0) sendTo(removedFor, "task-removed", { taskId: item.task.id, projectId: item.movedFrom });
        if (rowsForItem.length === 1) broadcastTaskRow(item.task.projectId, item.updatedRow, newMembers);
        else broadcastTaskRows(item.task.projectId, rowsForItem, newMembers);
      } else {
        const arr = byProject.get(item.task.projectId) ?? [];
        arr.push(...rowsForItem);
        byProject.set(item.task.projectId, arr);
      }
    }
    for (const [lid, projectRows] of byProject) {
      if (projectRows.length === 1) broadcastTaskRow(lid, projectRows[0]!);
      else broadcastTaskRows(lid, projectRows);
    }
    return toMcpTasks(applied.map((a) => a.updatedRow), projectNames, user.id);
  },

  deleteTask(user, taskId) {
    const existing = getTask(taskId);
    requireCan(user, existing.project_id, "edit-tasks");
    const now = Date.now();
    db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?").run(now, now, existing.id);
    broadcast(existing.project_id, "task-removed", { taskId: existing.id, projectId: existing.project_id });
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
    const now = Date.now();
    const byProject = tx(() => {
      const grouped = new Map<number, number[]>();
      const stmt = db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?");
      for (const id of taskIds) {
        const existing = getTask(id);
        requireCan(user, existing.project_id, "edit-tasks");
        stmt.run(now, now, existing.id);
        const arr = grouped.get(existing.project_id) ?? [];
        arr.push(existing.id);
        grouped.set(existing.project_id, arr);
      }
      return grouped;
    });
    for (const [projectId, ids] of byProject) {
      if (ids.length === 1) broadcast(projectId, "task-removed", { taskId: ids[0]!, projectId });
      else broadcast(projectId, "tasks-removed", { projectId, taskIds: ids });
    }
    return {
      deleted: true,
      count: taskIds.length,
      taskIds,
      restoreHint: `Soft-deleted ${taskIds.length} task(s). Call restore_task with any taskId within 24 hours to undo.`,
    };
  },

  restoreTask(user, taskId) {
    const existing = one<TaskRow>(q.taskAny, taskId);
    if (!existing) throw new HttpError(404, "Task not found");
    requireCan(user, existing.project_id, "edit-tasks");
    if (existing.deleted_at === null) throw new HttpError(409, "Task is not deleted");
    const now = Date.now();
    db.prepare("UPDATE tasks SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, existing.id);
    const restoredRow = getTask(existing.id);
    broadcastTaskRow(restoredRow.project_id, restoredRow);
    const projectRow = one<ProjectRow>(q.project, restoredRow.project_id);
    return toMcpTasks([restoredRow], new Map([[restoredRow.project_id, projectRow?.name ?? ""]]), user.id)[0]!;
  },

  uncheckAllTasks(user, projectId) {
    requireCan(user, projectId, "edit-tasks");
    const now = Date.now();
    const rows = tx(() => {
      const ids = all<{ id: number }>(
        db.prepare("SELECT id FROM tasks WHERE project_id = ? AND done = 1 AND deleted_at IS NULL"),
        projectId,
      ).map((r) => r.id);
      if (ids.length === 0) return [];
      db.prepare("UPDATE tasks SET done = 0, completed_by = NULL, updated_at = ? WHERE project_id = ? AND done = 1 AND deleted_at IS NULL")
        .run(now, projectId);
      return ids.map((id) => getTask(id));
    });
    if (rows.length > 0) broadcastTaskRows(projectId, rows);
    const projectRow = one<ProjectRow>(q.project, projectId);
    const mcpTasks = toMcpTasks(rows, new Map([[projectId, projectRow?.name ?? ""]]), user.id);
    return { projectId, count: mcpTasks.length, tasks: mcpTasks };
  },

  clearCompleted(user, projectId) {
    requireCan(user, projectId, "edit-tasks");
    const now = Date.now();
    const taskIds = tx(() => {
      const rows = all<{ id: number }>(
        db.prepare("SELECT id FROM tasks WHERE project_id = ? AND done = 1 AND deleted_at IS NULL AND note_id IS NULL"),
        projectId,
      );
      if (rows.length > 0) {
        db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE project_id = ? AND done = 1 AND deleted_at IS NULL AND note_id IS NULL")
          .run(now, now, projectId);
      }
      return rows.map((r) => r.id);
    });
    if (taskIds.length > 0) broadcast(projectId, "tasks-removed", { projectId, taskIds });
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
    if (user.allowedProjectIds !== null) {
      throw new HttpError(403, "This token is restricted to specific projects and cannot create new projects");
    }
    const name = text(input.name, "Name", 100);
    const description = input.description === undefined ? null : parseDescription(input.description);
    const icon = input.icon === undefined ? null : parseIcon(input.icon);
    const color = input.color === undefined ? null : parseColor(input.color);
    const id = createProject(user.id, name, icon, color, description, parseTags(input.tags));
    const project = getProject(id, user.id);
    broadcast(project.id, "project", { project, tasks: [] });
    return buildMcpProjectSummary(user.id, project.id);
  },

  renameProject(user, { projectId, name: rawName }) {
    requireCan(user, projectId, "edit-settings");
    const name = text(rawName, "Name", 100);
    db.prepare("UPDATE projects SET name = ? WHERE id = ?").run(name, projectId);
    broadcast(projectId, "project", { project: getProject(projectId) });
    return buildMcpProjectSummary(user.id, projectId);
  },

  updateProject(user, input) {
    const tagChange = input.addTags === undefined && input.removeTags === undefined ? null : { add: input.addTags, remove: input.removeTags };
    const sharedEdit =
      input.name !== undefined ||
      input.description !== undefined ||
      input.icon !== undefined ||
      input.color !== undefined ||
      tagChange !== null;
    requireCan(user, input.projectId, sharedEdit ? "edit-settings" : "view");
    if (tagChange) parseTagChange(tagChange);
    const sets: string[] = [];
    const values: (string | null)[] = [];
    if (input.name !== undefined) {
      sets.push("name = ?");
      values.push(text(input.name, "Name", 100));
    }
    if (input.description !== undefined) {
      sets.push("description = ?");
      values.push(parseDescription(input.description));
    }
    if (input.icon !== undefined) {
      sets.push("icon = ?");
      values.push(parseIcon(input.icon));
    }
    if (input.color !== undefined) {
      sets.push("color = ?");
      values.push(parseColor(input.color));
    }
    if (sets.length > 0) {
      db.prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`).run(...values, input.projectId);
      broadcast(input.projectId, "project", { project: getProject(input.projectId) });
    }
    if (tagChange) changeTags(user, "projects", input.projectId, tagChange);
    if (input.archived !== undefined || input.muted !== undefined) {
      const current = prefsOf(user.id, input.projectId);
      const completed: CompletedMode | null = current.completed ?? null;
      const muted = input.muted !== undefined ? input.muted : Boolean(current.muted);
      const archived = input.archived !== undefined ? input.archived : Boolean(current.archived);
      const push = Boolean(current.push);
      const next: ProjectPrefs = {
        ...(completed ? { completed } : {}),
        ...(muted ? { muted: true } : {}),
        ...(archived ? { archived: true } : {}),
        ...(push ? { push: true } : {}),
      };
      if (completed === null && !muted && !archived && !push) {
        q.deletePrefs.run(user.id, input.projectId);
      } else {
        q.upsertPrefs.run(user.id, input.projectId, completed, muted ? 1 : 0, archived ? 1 : 0, push ? 1 : 0);
      }
      sendTo([user.id], "prefs", { projectId: input.projectId, prefs: next });
    }
    return buildMcpProjectSummary(user.id, input.projectId);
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
    requireCan(user, input.projectId, "invite");
    let invitee: UserRow | undefined;
    if (input.userId !== undefined) {
      invitee = one<UserRow>(q.userById, input.userId);
      if (!invitee) throw new HttpError(404, "That person no longer exists");
    } else {
      const cleaned = text(input.username, "Username", 33).replace(/^@/, "");
      if (!cleaned) throw new HttpError(400, "Username is required");
      invitee = one<UserRow>(q.userByName, cleaned);
      if (!invitee) throw new HttpError(404, `No user named "${cleaned}"`);
    }
    addProjectMember(input.projectId, invitee.id);
    const project = getProject(input.projectId, user.id);
    broadcast(input.projectId, "project", { project });
    sendTo([invitee.id], "project", { project: getProject(input.projectId, invitee.id), tasks: tasksOf(input.projectId) });
    return buildMcpProjectSummary(user.id, input.projectId);
  },

  getInviteLink(user, projectId, origin) {
    requireCan(user, projectId, "invite");
    const row = one<{ token: string }>(q.inviteForProject, projectId);
    const token = row?.token ?? null;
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
    const page = rows.slice(offset, offset + limit);
    return {
      notes: toMcpNoteSummaries(page),
      total: rows.length,
      offset,
      nextOffset: offset + page.length < rows.length ? offset + page.length : null,
    };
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
    if (opKey) {
      const seen = one<{ response_json: string }>(db.prepare("SELECT response_json FROM mcp_idempotency_keys WHERE user_id = ? AND op_key = ?"), user.id, opKey);
      if (seen) {
        const { noteId } = JSON.parse(seen.response_json) as { noteId: number };
        const existing = one<NoteRow>(qNotes.live, noteId);
        if (existing && noteAccess(user, existing)) return { note: toMcpNote(existing), deduplicated: true };
      }
    }
    const tags = parseTags(rawTags);
    const created = createNote(user, {
      projectId,
      title: parseNoteTitle(title),
      icon: icon === undefined ? null : parseIcon(icon),
      body: markdown === undefined ? "" : parseNoteMarkdown(markdown, "markdown"),
      parentId: parentId ?? null,
    });
    if (tags.length > 0) changeTags(user, "notes", created.id, { add: tags });
    const row = tags.length > 0 ? one<NoteRow>(qNotes.live, created.id)! : created;
    if (opKey) {
      db.prepare("INSERT OR IGNORE INTO mcp_idempotency_keys (op_key, user_id, response_json, created_at) VALUES (?, ?, ?, ?)")
        .run(opKey, user.id, JSON.stringify({ noteId: row.id }), Date.now());
    }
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

  listLinks(user, { projectId, private: onlyPrivate, query, tag: rawTag, limit, offset }) {
    if (projectId !== undefined) requireCan(user, projectId, "view");
    const tag = rawTag === undefined ? null : tagKey(parseTag(rawTag));
    const words = query === undefined ? [] : foldForSearch(query).split(/\s+/).filter(Boolean);
    const rows = linksVisibleTo(user).filter((l) => {
      if (projectId !== undefined && l.project_id !== projectId) return false;
      if (onlyPrivate !== undefined && (l.project_id === null) !== onlyPrivate) return false;
      if (!matchesTag({ tags: storedTags(l.tags) }, tag)) return false;
      const haystack = foldForSearch(`${l.title} ${l.url}`);
      return words.every((w) => haystack.includes(w));
    });
    const page = rows.slice(offset, offset + limit);
    return {
      links: toMcpLinks(page),
      total: rows.length,
      offset,
      nextOffset: offset + page.length < rows.length ? offset + page.length : null,
    };
  },

  saveLinks(user, { projectId, links }) {
    const saved = tx(() => links.map((l) => {
      const tags = parseTags(l.tags);
      const result = saveLink(user, { url: l.url, title: l.title, projectId, tags }, { reuse: true });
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
  ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2",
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

const server = createServer((req, res) => requestActor.run({ actor: null }, () => handleRequest(req, res)));

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<unknown> {
  const { pathname, searchParams } = new URL(req.url ?? "/", "http://x");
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
        prereadBodies.set(req, await parseJsonBody(req, r.maxBody));
      }
      const user = currentUser(req);
      setRequestActor(user);
      // Sliding sessions: keep the cookie alive as long as the session is being used.
      if (user?.via === "session" && user.renewed) res.setHeader("Set-Cookie", sessionCookie(req, user.token, SESSION_DAYS * 86400));
      if (r.auth && !user) {
        const hasBearer = typeof req.headers.authorization === "string" && /^Bearer\s+/i.test(req.headers.authorization);
        throw new HttpError(
          401,
          hasBearer ? "Invalid or expired token" : "Not signed in",
          hasBearer ? { "WWW-Authenticate": 'Bearer error="invalid_token"' } : undefined,
        );
      }
      if (r.auth && user?.via === "token") {
        if (!r.scope) {
          throw new HttpError(403, "This endpoint requires a browser session");
        }
        if (!user.scopes.has(r.scope)) {
          throw new HttpError(403, `Missing required scope: ${r.scope}`, {
            "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${r.scope}"`,
          });
        }
      }
      return await r.handler(req, res, { user: user as SessionUser, params: match.groups ?? {}, query: searchParams });
    }
    throw new HttpError(404, "Not found");
  } catch (err) {
    const status = err instanceof HttpError || err instanceof OAuthError ? err.status : 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) {
      const msg = err instanceof HttpError || err instanceof OAuthError ? err.message : "Internal error";
      json(res, status, { error: msg, ...(err instanceof HttpError ? err.extra : undefined) }, err instanceof HttpError ? err.headers : undefined);
    }
  }
}

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  server.listen({ port: PORT, host: process.env.BIND_HOST }, () => {
    // The actual port (PORT=0 picks a free one; the tests read it from this line).
    const { port } = server.address() as AddressInfo;
    console.log(`Todo server on http://localhost:${port}`);
    // After the ready line (tests wait for the first stdout output), before any request is handled.
    cleanupInactiveGuests();
    setInterval(cleanupInactiveGuests, 6 * 60 * 60 * 1000).unref();
  });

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
}
