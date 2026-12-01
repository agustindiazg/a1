import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { join, normalize, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type BinaryLike } from "node:crypto";
import { promisify } from "node:util";
import { db, tx, one, all, type ApiTokenRow, type ListPrefsRow, type ListRow, type SubtaskRow, type TaskReminderRow, type TaskRow, type UserRow } from "./db.ts";
import {
  dispatchMcpRequest,
  type McpListSummary,
  type McpPerson,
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
import { getVapidPublicKey, notifyListPush, notifyReminderPush } from "./push.ts";
import {
  computeNextOccurrence,
  computeReminderEpochMs,
  isValidDueTime,
  isValidIanaTimezone,
  validateRecurrenceRule,
} from "../shared/recurrence.ts";
import {
  AVATAR_MAX_BYTES, AVATAR_TYPES, DEFAULT_LIST_PREFS, DISPLAY_NAME_MAX, EXPORT_FORMAT, GUEST_INACTIVE_DAYS, GUEST_PREFIX, INVITE_POLICIES,
  DEFAULT_COMPLETED_MODE, LIST_COLORS, LIST_COVERS, LIST_ICON_MAX_UNITS, PASSWORD_MIN, START_VIEWS, TASK_PRIORITIES, TOKEN_SCOPES, TOKEN_SCOPE_PRESETS, USERNAME_MAX, USERNAME_PATTERN,
} from "../shared/types.ts";
import type {
  AccountExport, ApiToken, CompletedMode, DeletionPreview, InvitePolicy, InvitePreview, List, ListColor, ListCover, ListPrefs, Me, Profile,
  RecurrenceRule, ReminderInput, ServerEventName, ServerEvents, SessionInfo, Snapshot, StartView, Subtask, Task, TaskPatchResponse,
  TaskPriority, TaskReminder, TokenScope, UserSearchResponse, UserSearchResult,
} from "../shared/types.ts";

const scrypt = promisify(scryptCb) as (password: BinaryLike, salt: BinaryLike, keylen: number) => Promise<Buffer>;
const PORT = Number(process.env.PORT ?? 3000);
const STATIC_DIR = join(import.meta.dirname, "..", "dist");
const SESSION_DAYS = 30;
const SESSION_TOUCH_MS = 60_000;

/**
 * Authenticated principal.
 * - `via: "session"`: browser cookie session; allowed on all authenticated routes (including session-only account routes).
 * - `via: "token"`: personal API token; only allowed on routes declaring a `scope` included in `scopes`.
 */
type SessionUser =
  | { id: number; username: string; guest: boolean; via: "session"; token: string; scopes: null; allowedListIds: null; resource: null; tokenId: null; tokenName: null; tokenExpiresAt: null; renewed?: boolean }
  | { id: number; username: string; guest: boolean; via: "token"; token: ""; scopes: ReadonlySet<TokenScope>; allowedListIds: ReadonlySet<number> | null; resource: string | null; tokenId: number; tokenName: string; tokenExpiresAt: number | null };
type Ctx = { user: SessionUser; params: Record<string, string>; query: URLSearchParams };
type Handler = (req: IncomingMessage, res: ServerResponse, ctx: Ctx) => unknown;

class HttpError extends Error {
  status: number;
  headers?: Record<string, string>;
  constructor(status: number, message: string, headers?: Record<string, string>) {
    super(message);
    this.status = status;
    this.headers = headers;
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
  const valid = new Set<string>(TOKEN_SCOPES);
  const picked = new Set<TokenScope>(["read"]);
  for (const part of raw.split(/\s+/)) {
    if (valid.has(part)) picked.add(part as TokenScope);
  }
  return TOKEN_SCOPES.filter((s) => picked.has(s));
}

function parseTokenScopes(value: unknown): TokenScope[] {
  if (value === undefined) return [...TOKEN_SCOPE_PRESETS.tasks];
  if (!Array.isArray(value)) throw new HttpError(400, "scopes must be an array");
  const valid = new Set<string>(TOKEN_SCOPES);
  const picked = new Set<TokenScope>(["read"]);
  for (const item of value) {
    if (typeof item !== "string" || !valid.has(item)) {
      throw new HttpError(400, `Unknown scope: ${String(item)}`);
    }
    picked.add(item as TokenScope);
  }
  return TOKEN_SCOPES.filter((s) => picked.has(s));
}

function parseTokenExpiry(value: unknown, now: number): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 3650) {
    throw new HttpError(400, "expiresInDays must be an integer between 1 and 3650, or null");
  }
  return now + value * 86_400_000;
}

function parseStoredAllowedListIds(raw: string | null): number[] | null {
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

function parseAllowedListIds(value: unknown, userId: number): number[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw new HttpError(400, "allowedListIds must be an array of list ids or null");
  if (value.length === 0) throw new HttpError(400, "allowedListIds must contain at least one list id (or null for all lists)");
  if (value.length > 100) throw new HttpError(400, "Too many list ids in allowedListIds");
  const ids: number[] = [];
  const seen = new Set<number>();
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 1) {
      throw new HttpError(400, "allowedListIds must contain positive integer list ids");
    }
    if (!q.isMember.get(item, userId)) {
      throw new HttpError(400, `List ${item} not found`);
    }
    if (!seen.has(item)) {
      seen.add(item);
      ids.push(item);
    }
  }
  return ids;
}

function isListAllowed(user: { allowedListIds?: ReadonlySet<number> | null }, listId: number): boolean {
  return !user.allowedListIds || user.allowedListIds.has(listId);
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
    allowed_list_ids: string | null;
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
  const parsedAllowed = parseStoredAllowedListIds(row.allowed_list_ids);
  return {
    id: row.id,
    username: row.username,
    guest: row.is_guest === 1,
    via: "token",
    token: "",
    scopes: new Set(parseStoredScopes(row.scopes)),
    allowedListIds: parsedAllowed ? new Set(parsedAllowed) : null,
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
          allowedListIds: null,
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
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`),
  tokenUser: db.prepare(`
    SELECT t.id AS token_id, t.name AS token_name, t.scopes, t.allowed_list_ids, t.resource, t.expires_at, u.id, u.username, u.is_guest
    FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ?`),
  touchToken: db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?"),
  touchSession: db.prepare("UPDATE sessions SET last_used_at = ? WHERE token = ?"),
  deleteSession: db.prepare("DELETE FROM sessions WHERE token = ?"),
  sessionsForUser: db.prepare(`
    SELECT id, token, user_agent, created_at, COALESCE(last_used_at, created_at) AS last_used_at
    FROM sessions WHERE user_id = ? AND created_at > ?
    ORDER BY COALESCE(last_used_at, created_at) DESC, id DESC`),
  sessionById: db.prepare("SELECT token FROM sessions WHERE id = ? AND user_id = ?"),
  otherSessionTokens: db.prepare("SELECT token FROM sessions WHERE user_id = ? AND token != ?"),
  me: db.prepare(`SELECT ${PROFILE_COLS}, u.is_guest, u.email, u.default_completed, u.start_view, u.timezone FROM users u LEFT JOIN avatars a ON a.user_id = u.id WHERE u.id = ?`),
  userById: db.prepare("SELECT * FROM users WHERE id = ?"),
  sharesList: db.prepare(`
    SELECT 1 FROM list_members a JOIN list_members b ON b.list_id = a.list_id
    WHERE a.user_id = ? AND b.user_id = ? LIMIT 1`),
  usernameTaken: db.prepare("SELECT 1 FROM users WHERE username = ? AND id != ?"),
  emailTaken: db.prepare("SELECT 1 FROM users WHERE email = ? AND id != ?"),
  avatar: db.prepare("SELECT image, mime FROM avatars WHERE user_id = ?"),
  upsertAvatar: db.prepare(`
    INSERT INTO avatars (user_id, image, mime, version) VALUES (?1, ?2, ?3, ?4)
    ON CONFLICT (user_id) DO UPDATE SET image = excluded.image, mime = excluded.mime,
      version = MAX(avatars.version + 1, excluded.version)`),
  deleteAvatar: db.prepare("DELETE FROM avatars WHERE user_id = ?"),
  // Single-query bulk snapshot helpers (no N+1 per list).
  stateLists: db.prepare(`
    SELECT l.*, m.position, m.last_seen_at
    FROM lists l JOIN list_members m ON m.list_id = l.id
    WHERE m.user_id = ?
    ORDER BY m.position ASC, l.created_at ASC`),
  stateMembers: db.prepare(`
    SELECT m.list_id, ${PROFILE_COLS}
    FROM list_members my
    JOIN list_members m ON m.list_id = my.list_id
    JOIN users u ON u.id = m.user_id
    LEFT JOIN avatars a ON a.user_id = u.id
    WHERE my.user_id = ?
    ORDER BY u.username`),
  stateTasks: db.prepare(`
    SELECT t.*
    FROM tasks t
    JOIN list_members m ON m.list_id = t.list_id
    WHERE m.user_id = ? AND t.deleted_at IS NULL
    ORDER BY t.position DESC, t.created_at DESC`),
  list: db.prepare("SELECT * FROM lists WHERE id = ?"),
  listPosition: db.prepare("SELECT position FROM list_members WHERE list_id = ? AND user_id = ?"),
  maxListPosition: db.prepare("SELECT COALESCE(MAX(position), 0) AS maxPos FROM list_members WHERE user_id = ?"),
  maxTaskPosition: db.prepare("SELECT COALESCE(MAX(position), 0) AS maxPos FROM tasks WHERE list_id = ? AND deleted_at IS NULL"),
  members: db.prepare(`
    SELECT ${PROFILE_COLS} FROM list_members m JOIN users u ON u.id = m.user_id LEFT JOIN avatars a ON a.user_id = u.id
    WHERE m.list_id = ? ORDER BY u.username`),
  memberIds: db.prepare("SELECT user_id FROM list_members WHERE list_id = ?"),
  isMember: db.prepare("SELECT 1 FROM list_members WHERE list_id = ? AND user_id = ?"),
  listAccess: db.prepare(`
    SELECT m.role, l.owner_id, l.invite_policy FROM list_members m JOIN lists l ON l.id = m.list_id
    WHERE m.list_id = ? AND m.user_id = ?`),
  tasksForList: db.prepare("SELECT * FROM tasks WHERE list_id = ? AND deleted_at IS NULL ORDER BY position DESC, created_at DESC"),
  task: db.prepare("SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL"),
  taskAny: db.prepare("SELECT * FROM tasks WHERE id = ?"),
  subtasksForTask: db.prepare("SELECT * FROM subtasks WHERE task_id = ? ORDER BY position ASC, id ASC"),
  subtasksForList: db.prepare(`
    SELECT s.* FROM subtasks s JOIN tasks t ON t.id = s.task_id
    WHERE t.list_id = ? AND t.deleted_at IS NULL
    ORDER BY s.position ASC, s.id ASC`),
  subtasksForUser: db.prepare(`
    SELECT s.* FROM subtasks s
    JOIN tasks t ON t.id = s.task_id
    JOIN list_members m ON m.list_id = t.list_id
    WHERE m.user_id = ? AND t.deleted_at IS NULL
    ORDER BY s.position ASC, s.id ASC`),
  subtaskById: db.prepare("SELECT * FROM subtasks WHERE id = ?"),
  maxSubtaskPosition: db.prepare("SELECT COALESCE(MAX(position), 0) AS maxPos FROM subtasks WHERE task_id = ?"),
  remindersForTaskUser: db.prepare("SELECT * FROM task_reminders WHERE task_id = ? AND user_id = ? ORDER BY remind_at ASC, id ASC"),
  remindersForTaskAll: db.prepare("SELECT * FROM task_reminders WHERE task_id = ? ORDER BY remind_at ASC, id ASC"),
  remindersForUser: db.prepare(`
    SELECT r.* FROM task_reminders r
    JOIN tasks t ON t.id = r.task_id
    JOIN list_members m ON m.list_id = t.list_id AND m.user_id = r.user_id
    WHERE r.user_id = ? AND t.deleted_at IS NULL
    ORDER BY r.remind_at ASC, r.id ASC`),
  remindersForListUser: db.prepare(`
    SELECT r.* FROM task_reminders r
    JOIN tasks t ON t.id = r.task_id
    WHERE t.list_id = ? AND r.user_id = ? AND t.deleted_at IS NULL
    ORDER BY r.remind_at ASC, r.id ASC`),
  reminderById: db.prepare("SELECT * FROM task_reminders WHERE id = ?"),
  pendingRemindersDue: db.prepare(`
    SELECT r.*, t.list_id, t.title, t.due_date, t.due_time
    FROM task_reminders r
    JOIN tasks t ON t.id = r.task_id
    JOIN list_members m ON m.list_id = t.list_id AND m.user_id = r.user_id
    WHERE r.sent_at IS NULL AND r.remind_at <= ? AND t.done = 0 AND t.deleted_at IS NULL
    ORDER BY r.remind_at ASC
    LIMIT 100`),
  userByName: db.prepare("SELECT * FROM users WHERE username = ?"),
  addMember: db.prepare("INSERT OR IGNORE INTO list_members (list_id, user_id, joined_at, position, last_seen_at) VALUES (?, ?, ?, ?, ?)"),
  markSeen: db.prepare("UPDATE list_members SET last_seen_at = ? WHERE list_id = ? AND user_id = ?"),
  inviteForList: db.prepare("SELECT token FROM list_invites WHERE list_id = ?"),
  inviteByToken: db.prepare(`
    SELECT i.list_id, i.token, l.name AS list_name, u.username AS owner_username,
      (SELECT COUNT(*) FROM list_members WHERE list_id = l.id) AS member_count
    FROM list_invites i
    JOIN lists l ON l.id = i.list_id
    JOIN users u ON u.id = l.owner_id
    WHERE i.token = ?`),
  upsertInvite: db.prepare(`
    INSERT INTO list_invites (list_id, token, created_by, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (list_id) DO UPDATE SET token = excluded.token, created_by = excluded.created_by, created_at = excluded.created_at`),
  deleteInvite: db.prepare("DELETE FROM list_invites WHERE list_id = ?"),
  idempotency: db.prepare("SELECT task_id FROM idempotency_keys WHERE user_id = ? AND op_key = ?"),
  insertIdempotency: db.prepare("INSERT OR IGNORE INTO idempotency_keys (op_key, user_id, task_id, created_at) VALUES (?, ?, ?, ?)"),
  // "Your people": everyone sharing a list with ?1, most recently connected first
  // (the latest joined_at of either side across the lists you share), minus the members of list ?2
  // (the list being shared, so people who already have access don't use up the 8 slots).
  people: db.prepare(`
    SELECT ${PROFILE_COLS}, COUNT(*) AS sharedLists, MAX(MAX(me.joined_at, them.joined_at)) AS recent
    FROM list_members me
    JOIN list_members them ON them.list_id = me.list_id AND them.user_id != me.user_id
    JOIN users u ON u.id = them.user_id
    LEFT JOIN avatars a ON a.user_id = u.id
    WHERE me.user_id = ?1
      AND u.id NOT IN (SELECT user_id FROM list_members WHERE list_id = ?2)
    GROUP BY u.id
    ORDER BY recent DESC, u.username
    LIMIT 8`),
  // Username search for ?1: fuzzy substring (?2 = "%frag%", ?3 = "frag%") only on people you already
  // share a list with, plus exact (case-insensitive) match (?4 = "frag") for strangers so nobody can
  // enumerate usernames across the platform.
  searchUsers: db.prepare(`
    SELECT ${PROFILE_COLS},
      (SELECT COUNT(*) FROM list_members me JOIN list_members them ON them.list_id = me.list_id
       WHERE me.user_id = ?1 AND them.user_id = u.id) AS sharedLists
    FROM users u
    LEFT JOIN avatars a ON a.user_id = u.id
    WHERE u.id != ?1 AND (
      (u.username LIKE ?2 ESCAPE '\\' AND EXISTS (
        SELECT 1 FROM list_members me JOIN list_members them ON them.list_id = me.list_id
        WHERE me.user_id = ?1 AND them.user_id = u.id
      ))
      OR u.username = ?4
    )
    ORDER BY (u.username = ?4) DESC, (u.username LIKE ?3 ESCAPE '\\') DESC, (sharedLists > 0) DESC, u.username
    LIMIT 8`),
  prefsForUser: db.prepare(`
    SELECT p.* FROM list_prefs p
    JOIN list_members m ON m.list_id = p.list_id AND m.user_id = p.user_id
    WHERE p.user_id = ?`),
  prefs: db.prepare("SELECT * FROM list_prefs WHERE user_id = ? AND list_id = ?"),
  peerIds: db.prepare(`
    SELECT DISTINCT them.user_id
    FROM list_members me
    JOIN list_members them ON them.list_id = me.list_id
    WHERE me.user_id = ? AND them.user_id != ?`),
  tokensForUser: db.prepare("SELECT * FROM api_tokens WHERE user_id = ? AND oauth_client_id IS NULL ORDER BY created_at DESC"),
  upsertPrefs: db.prepare(`
    INSERT INTO list_prefs (user_id, list_id, completed, muted, archived, push) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, list_id) DO UPDATE SET
      completed = excluded.completed,
      muted = excluded.muted,
      archived = excluded.archived,
      push = excluded.push`),
  deletePrefs: db.prepare("DELETE FROM list_prefs WHERE user_id = ? AND list_id = ?"),
};

const COMPLETED_MODES: readonly CompletedMode[] = ["inline", "section", "hide"];

function formatPrefs(row: ListPrefsRow): ListPrefs {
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
    allowedListIds: parseStoredAllowedListIds(row.allowed_list_ids),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
  };
}

function prefsOf(userId: number, listId: number): ListPrefs {
  const row = one<ListPrefsRow>(q.prefs, userId, listId);
  return row ? formatPrefs(row) : { ...DEFAULT_LIST_PREFS };
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, "\\$&");
}

function toProfile(r: ProfileRow): Profile {
  return { id: r.id, username: r.username, displayName: r.display_name, avatarVersion: r.avatar_version };
}

function getMe(userId: number): Me {
  const r = one<ProfileRow & { is_guest: 0 | 1; email: string | null; default_completed: CompletedMode; start_view: StartView; timezone: string | null }>(q.me, userId);
  if (!r) throw new HttpError(401, "Not signed in");
  return {
    ...toProfile(r),
    guest: r.is_guest === 1,
    email: r.email,
    defaultCompleted: r.default_completed,
    startView: r.start_view,
    timezone: r.timezone ?? null,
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
    listId: t.list_id,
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
    notes: t.notes,
    createdBy: t.created_by,
    completedBy: t.completed_by,
    createdVia: t.created_via_name ?? null,
    createdAt: t.created_at,
    updatedAt: t.updated_at,
  };
}

/** The one place a list row becomes a `List` (snapshot, events, export, responses). */
function toList(l: ListRow, position: number, members: Profile[]): List {
  return {
    id: l.id, name: l.name, icon: l.icon, color: l.color, cover: l.cover ?? null, invitePolicy: l.invite_policy,
    ownerId: l.owner_id, position, members,
  };
}

function getList(id: number, forUserId?: number): List {
  const l = one<ListRow>(q.list, id);
  if (!l) throw new HttpError(404, "List not found");
  const members = all<ProfileRow>(q.members, id).map(toProfile);
  const posRow = forUserId === undefined ? undefined : one<{ position: number }>(q.listPosition, id, forUserId);
  return toList(l, posRow?.position ?? l.created_at, members);
}

function nextListPosition(userId: number): number {
  const maxPos = one<{ maxPos: number }>(q.maxListPosition, userId)?.maxPos ?? 0;
  return Math.max(maxPos + 1024, Date.now());
}

function nextTaskPosition(listId: number): number {
  const maxPos = one<{ maxPos: number }>(q.maxTaskPosition, listId)?.maxPos ?? 0;
  return Math.max(maxPos + 1024, Date.now());
}

function tasksOf(listId: number, forUserId?: number): Task[] {
  const rows = all<TaskRow>(q.tasksForList, listId);
  if (rows.length === 0) return [];
  const subtasks = groupSubtasks(all<SubtaskRow>(q.subtasksForList, listId));
  const reminders = forUserId !== undefined ? groupReminders(all<TaskReminderRow>(q.remindersForListUser, listId, forUserId)) : undefined;
  return rows.map((r) => toTask(r, forUserId, { subtasks, reminders }));
}

function getTask(id: number): TaskRow {
  const t = one<TaskRow>(q.task, id);
  if (!t) throw new HttpError(404, "Task not found");
  return t;
}

function memberIds(listId: number): number[] {
  return all<{ user_id: number }>(q.memberIds, listId).map((r) => r.user_id);
}

// ---------- list permissions: every list-related authorization decision goes through can() ----------

/** Everything a user may do to a list. Routes ask for one of these instead of checking roles themselves. */
type ListAction =
  | "view" // see the list, its tasks and its invite link; per-user state (prefs, seen); leave it
  | "edit-tasks" // add, edit, move, delete, restore tasks
  | "edit-settings" // rename, icon, color, cover
  | "invite" // add people by username (POST /members); depends on the list's invitePolicy
  | "manage-invite-links" // create, rotate or disable the invite link
  | "remove-member" // remove someone other than yourself
  | "transfer-ownership"
  | "delete-list"
  | "set-invite-policy";

/**
 * A member's effective role. "owner" comes from lists.owner_id (never stored in list_members.role);
 * everyone else has their stored list_members.role, which is "member" for everyone today.
 *
 * Adding a role (say "viewer"): write it to list_members.role, add it to StoredRole, and give it a
 * line in each action of ROLE_ALLOWS below (e.g. viewer: view only). Routes don't change. A role this
 * server doesn't know (a newer version wrote it) gets UNKNOWN_ROLE: view only, never more.
 */
type StoredRole = "member";
type ListRole = "owner" | StoredRole;
const STORED_ROLES: readonly string[] = ["member"] satisfies readonly StoredRole[];

type ListAccess = { role: ListRole | "unknown"; ownerId: number; invitePolicy: InvitePolicy };

const ROLE_ALLOWS: Record<ListAction, (a: ListAccess) => boolean> = {
  "view": () => true,
  "edit-tasks": (a) => a.role === "owner" || a.role === "member",
  "edit-settings": (a) => a.role === "owner" || a.role === "member",
  "invite": (a) => a.role === "owner" || (a.role === "member" && a.invitePolicy === "members"),
  "manage-invite-links": (a) => a.role === "owner",
  "remove-member": (a) => a.role === "owner",
  "transfer-ownership": (a) => a.role === "owner",
  "delete-list": (a) => a.role === "owner",
  "set-invite-policy": (a) => a.role === "owner",
};

/** What a member who lacks the right is told (403). The owner-only ones keep their pre-Phase-3 wording. */
const DENIED: Record<ListAction, string> = {
  "view": "You can't view this list",
  "edit-tasks": "You can't edit tasks in this list",
  "edit-settings": "You can't change this list's settings",
  "invite": "Only the owner can invite people to this list",
  "manage-invite-links": "Only the owner can manage invite links",
  "remove-member": "Only the owner can remove other members",
  "transfer-ownership": "Only the owner can transfer ownership",
  "delete-list": "Only the owner can delete this list",
  "set-invite-policy": "Only the owner can change who can invite",
};

/** The user's access to a list, or null if they aren't a member (or the list doesn't exist). */
function listAccess(userId: number, listId: number): ListAccess | null {
  const row = one<{ role: string; owner_id: number; invite_policy: InvitePolicy }>(q.listAccess, listId, userId);
  if (!row) return null;
  const role: ListAccess["role"] = row.owner_id === userId ? "owner" : STORED_ROLES.includes(row.role) ? (row.role as StoredRole) : "unknown";
  return { role, ownerId: row.owner_id, invitePolicy: row.invite_policy };
}

function can(user: { id: number; allowedListIds?: ReadonlySet<number> | null }, listId: number, action: ListAction): boolean {
  if (!isListAllowed(user, listId)) return false;
  const access = listAccess(user.id, listId);
  return access !== null && ROLE_ALLOWS[action](access);
}

/** Non-members (or tokens restricted away from this list) get 404; members lacking the right get 403. */
function requireCan(user: { id: number; allowedListIds?: ReadonlySet<number> | null }, listId: number, action: ListAction): ListAccess {
  if (!isListAllowed(user, listId)) throw new HttpError(404, "List not found");
  const access = listAccess(user.id, listId);
  if (!access) throw new HttpError(404, "List not found");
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

function addListMember(listId: number, userId: number): void {
  const now = Date.now();
  q.addMember.run(listId, userId, now, nextListPosition(userId), now);
}

/** Makes `nextOwnerId` (already a member) the list's owner. */
function transferOwnership(listId: number, nextOwnerId: number): void {
  db.prepare("UPDATE lists SET owner_id = ? WHERE id = ?").run(nextOwnerId, listId);
}

/**
 * Takes `userId` out of a list: unassigns their tasks there and drops their prefs for it (so a
 * re-invite starts from the defaults). Returns the unassigned tasks. Run it inside a transaction.
 */
function removeMember(listId: number, userId: number): Task[] {
  const ids = all<{ id: number }>(
    db.prepare("SELECT id FROM tasks WHERE list_id = ? AND assigned_to = ? AND deleted_at IS NULL"),
    listId,
    userId,
  ).map((r) => r.id);
  if (ids.length > 0) {
    db.prepare("UPDATE tasks SET assigned_to = NULL, updated_at = ? WHERE list_id = ? AND assigned_to = ? AND deleted_at IS NULL")
      .run(Date.now(), listId, userId);
  }
  db.prepare("DELETE FROM list_members WHERE list_id = ? AND user_id = ?").run(listId, userId);
  q.deletePrefs.run(userId, listId);
  return ids.map((tid) => toTask(getTask(tid)));
}

function createList(userId: number, name: string, icon: string | null = null, color: ListColor | null = null): number {
  return tx(() => {
    const now = Date.now();
    const { lastInsertRowid } = db
      .prepare("INSERT INTO lists (name, icon, color, owner_id, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(name, icon, color, userId, now);
    const id = Number(lastInsertRowid);
    q.addMember.run(id, userId, now, nextListPosition(userId), now);
    return id;
  });
}

// ---------- realtime (Server-Sent Events) ----------
// In-memory fan-out with per-user sequence buffer for Last-Event-ID replay.

/** `end()` unregisters the stream synchronously (so no event is written after it) and closes it. */
type Stream = { res: ServerResponse; token: string; tokenId: number | null; allowedListIds: ReadonlySet<number> | null; end: () => void };
type BufferedEvent = { seq: number; listId: number | null; type: ServerEventName; payload: string };
const streams = new Map<number, Set<Stream>>();
const eventHistory = new Map<number, BufferedEvent[]>();
const HISTORY_LIMIT = 100;
let eventSeq = 0;

function listIdOfEvent<K extends ServerEventName>(type: K, data: ServerEvents[K]): number | null {
  if (type === "task") return (data as ServerEvents["task"]).task.listId;
  if (type === "tasks-batch") return (data as ServerEvents["tasks-batch"]).listId;
  if (type === "task-removed") return (data as ServerEvents["task-removed"]).listId;
  if (type === "tasks-removed") return (data as ServerEvents["tasks-removed"]).listId;
  if (type === "list") return (data as ServerEvents["list"]).list.id;
  if (type === "list-removed") return (data as ServerEvents["list-removed"]).listId;
  if (type === "prefs") return (data as ServerEvents["prefs"]).listId;
  if (type === "list-seen") return (data as ServerEvents["list-seen"]).listId;
  if (type === "reminder") return (data as ServerEvents["reminder"]).listId;
  return null;
}

function eventAllowedForStream(s: { allowedListIds: ReadonlySet<number> | null }, type: ServerEventName, listId: number | null): boolean {
  if (!s.allowedListIds) return true;
  if (type === "lists-order") return false;
  if (listId !== null) return s.allowedListIds.has(listId);
  return true;
}

function sendTo<K extends ServerEventName>(userIds: number[], type: K, data: ServerEvents[K]): void {
  const seq = ++eventSeq;
  const listId = listIdOfEvent(type, data);
  const payload = `id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const uid of userIds) {
    const hist = eventHistory.get(uid) ?? [];
    hist.push({ seq, listId, type, payload });
    if (hist.length > HISTORY_LIMIT) hist.splice(0, hist.length - HISTORY_LIMIT);
    eventHistory.set(uid, hist);
    for (const s of streams.get(uid) ?? []) {
      if (eventAllowedForStream(s, type, listId)) s.res.write(payload);
    }
  }
}

function broadcast<K extends ServerEventName>(listId: number, type: K, data: ServerEvents[K]): void {
  sendTo(memberIds(listId), type, data);
}

/** Sends a task event to every list member, attaching only each member's own personal reminders. */
function broadcastTaskRow(listId: number, row: TaskRow, recipients = memberIds(listId)): void {
  const subtasks = groupSubtasks(all<SubtaskRow>(q.subtasksForTask, row.id));
  for (const uid of recipients) {
    sendTo([uid], "task", { task: toTask(row, uid, { subtasks }) });
  }
}

/** Sends a tasks-batch event to every list member, attaching only each member's own personal reminders. */
function broadcastTaskRows(listId: number, rows: TaskRow[], recipients = memberIds(listId)): void {
  if (rows.length === 0) return;
  const subtasks = groupSubtasks(all<SubtaskRow>(q.subtasksForList, listId));
  for (const uid of recipients) {
    const reminders = groupReminders(all<TaskReminderRow>(q.remindersForListUser, listId, uid));
    sendTo([uid], "tasks-batch", { listId, tasks: rows.map((r) => toTask(r, uid, { subtasks, reminders })) });
  }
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

/** A profile changed: tell everyone who shares a list with this user, and their own devices. */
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
      if (ev.seq > lastId && eventAllowedForStream(user, ev.type, ev.listId)) res.write(ev.payload);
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
  const entry: Stream = { res, token: user.token, tokenId: user.tokenId, allowedListIds: user.allowedListIds, end: () => { cleanup(); res.end(); } };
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

async function parseJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "Expected JSON");
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 64_000) throw new HttpError(413, "Body too large");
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

function parseNotes(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw new HttpError(400, "notes must be a string or null");
  if (value.length > 4000) throw new HttpError(400, "Notes are too long (max 4000 characters)");
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function parseAssignee(value: unknown, listId: number): number | null {
  if (value === null || value === "") return null;
  const uid = Number(value);
  if (!Number.isInteger(uid) || !q.isMember.get(listId, uid)) {
    throw new HttpError(400, "Assignee must be a member of this list");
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

  const nextPos = nextTaskPosition(completedRow.list_id);
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO tasks
        (list_id, title, done, position, due_date, due_time, due_tz, priority, recurrence, assigned_to, notes,
         created_by, completed_by, created_via_token_id, created_via_name, created_at, updated_at)
       VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
    )
    .run(
      completedRow.list_id,
      completedRow.title,
      nextPos,
      next.nextDueDate,
      completedRow.due_time,
      completedRow.due_tz,
      completedRow.priority,
      JSON.stringify(next.nextRule),
      completedRow.assigned_to,
      completedRow.notes,
      completedRow.created_by,
      completedRow.created_via_token_id,
      completedRow.created_via_name,
      now,
      now,
    );
  const nextId = Number(lastInsertRowid);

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
  list_id: number;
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
      listId: r.list_id,
      title: r.title,
      dueDate: r.due_date,
      dueTime: r.due_time,
      remindAt: r.remind_at,
    });
    const listRow = one<ListRow>(q.list, r.list_id);
    const body = r.due_time ? `${r.title} (${r.due_time})` : r.title;
    notifyReminderPush(r.user_id, {
      title: listRow ? `Reminder · ${listRow.name}` : "Reminder · A1 Todo",
      body,
      listId: r.list_id,
    });
  }
}
setInterval(processDueReminders, 15_000).unref();

// ---------- list settings validation (rules in shared/types.ts) ----------


/** One emoji (a single grapheme with an emoji in it), or null to clear. */
// Exactly one emoji from Unicode's RGI list (flags, keycaps, skin tones, standard ZWJ sequences).
// Built with `new RegExp` because the `v` flag is newer than the TypeScript target.
const SINGLE_EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v");

/** The icon to store, or a 400. Text-style symbols (☺, ©) get the emoji variation selector added. */
function parseIcon(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") throw new HttpError(400, "icon must be a string or null");
  const icon = value.trim();
  if (icon.length === 0) throw new HttpError(400, "Icon can't be empty (send null to remove it)");
  if (icon.length > LIST_ICON_MAX_UNITS) throw new HttpError(400, "Icon is too long");
  if (SINGLE_EMOJI.test(icon)) return icon;
  if (SINGLE_EMOJI.test(icon + "\uFE0F")) return icon + "\uFE0F";
  throw new HttpError(400, "Icon must be a single emoji");
}

function parseCover(value: unknown): ListCover | null {
  if (value === null) return null;
  if (!(LIST_COVERS as readonly unknown[]).includes(value)) {
    throw new HttpError(400, `cover must be one of: ${LIST_COVERS.join(", ")}, or null`);
  }
  return value as ListCover;
}

function parseColor(value: unknown): ListColor | null {
  if (value === null) return null;
  if (!(LIST_COLORS as readonly unknown[]).includes(value)) {
    throw new HttpError(400, `color must be one of: ${LIST_COLORS.join(", ")}, or null`);
  }
  return value as ListColor;
}

function parseInvitePolicy(value: unknown): InvitePolicy {
  if (!(INVITE_POLICIES as readonly unknown[]).includes(value)) {
    throw new HttpError(400, `invitePolicy must be one of: ${INVITE_POLICIES.join(", ")}`);
  }
  return value as InvitePolicy;
}

// ---------- routes ----------

export type Route = { method: string; pattern: string; regex: RegExp; handler: Handler; auth: boolean; scope?: TokenScope };
export const routes: Route[] = [];

/**
 * Registers an API route. Safe by default: omitting `scope` makes an authenticated route
 * session-only (API tokens receive 403). Declaring `scope` allows tokens carrying that scope.
 */
function route(
  method: string,
  pattern: string,
  handler: Handler,
  { auth = true, scope }: { auth?: boolean; scope?: TokenScope } = {},
): void {
  const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, name: string) => `(?<${name}>${name === "token" || name === "familyId" ? "[a-zA-Z0-9_-]+" : "\\d+"})`)}$`);
  routes.push({ method, pattern, regex, handler, auth, ...(scope ? { scope } : {}) });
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
  createList(userId, "My tasks");
  startSession(req, res, userId);
}, { auth: false });

// One-click guest account: a random guest_xxxxxxxx user with no password, signed in right away.
// It's a normal user otherwise (can share, be invited), so it can be upgraded in place (POST /api/me/upgrade).
const WELCOME_TASKS = [
  "Check me off ✓",
  "Right-click (or long-press) a list in the sidebar for options",
  "Share a list: open it and press Share",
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
  const listId = createList(userId, "My tasks");
  const insert = db.prepare("INSERT INTO tasks (list_id, title, position, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)");
  const base = Date.now();
  WELCOME_TASKS.forEach((title, i) => {
    const ts = base - i;
    insert.run(listId, title, ts, userId, ts, ts);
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
  startSession(req, res, row.id);
}, { auth: false });

route("POST", "/api/logout", (req, res, { user }) => {
  // A guest has no password, so once signed out nobody can get back in: delete the account now
  // (lists shared with others pass to them, like any account deletion) instead of leaving it for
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
  const listRows = all<ListRow & { position: number; last_seen_at: number }>(q.stateLists, user.id)
    .filter((l) => isListAllowed(user, l.id));
  const me = getMe(user.id);
  const membersByList = new Map<number, Profile[]>();
  const users: Record<number, Profile> = { [me.id]: profileOf(me) };
  for (const m of all<ProfileRow & { list_id: number }>(q.stateMembers, user.id)) {
    if (!isListAllowed(user, m.list_id)) continue;
    const profile = users[m.id] ?? toProfile(m);
    const arr = membersByList.get(m.list_id) ?? [];
    arr.push(profile);
    membersByList.set(m.list_id, arr);
    users[m.id] = profile;
  }
  const lists: List[] = listRows.map((l) => toList(l, l.position, membersByList.get(l.id) ?? []));
  const subtasksByTask = groupSubtasks(all<SubtaskRow>(q.subtasksForUser, user.id));
  const remindersByTask = groupReminders(all<TaskReminderRow>(q.remindersForUser, user.id));
  const tasks = all<TaskRow>(q.stateTasks, user.id)
    .filter((t) => isListAllowed(user, t.list_id))
    .map((t) => toTask(t, user.id, { subtasks: subtasksByTask, reminders: remindersByTask }));
  // Resolve historical usernames (e.g. former members referenced by createdBy/completedBy/assignedTo).
  const missingIds = new Set<number>();
  for (const t of tasks) {
    for (const uid of [t.createdBy, t.completedBy, t.assignedTo]) {
      if (uid !== null && !(uid in users)) missingIds.add(uid);
    }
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
  const lastSeen: Record<number, number> = Object.fromEntries(listRows.map((l) => [l.id, l.last_seen_at]));
  const onlineUserIds = peersOf(user.id).filter((uid) => (streams.get(uid)?.size ?? 0) > 0);
  const snapshot: Snapshot = {
    user: me,
    lists,
    tasks,
    prefs: Object.fromEntries(
      all<ListPrefsRow>(q.prefsForUser, user.id)
        .filter((p) => isListAllowed(user, p.list_id))
        .map((p) => [p.list_id, formatPrefs(p)]),
    ),
    users,
    lastSeen,
    onlineUserIds,
  };
  json(res, 200, snapshot);
}, { scope: "read" });

// ---------- account: profile, avatar, password, guest upgrade, sessions ----------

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
  // Only you and people you share a list with (the people who see your profile) get your photo.
  // Others get the same 404 as "no photo", so ids can't be probed.
  const visible = ownerId === user.id || q.sharesList.get(user.id, ownerId);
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
  // Every list the user is in, plus (defensively) any list they own without being a member:
  // lists.owner_id is ON DELETE CASCADE, so an owned list missed here would vanish with the user.
  lists: db.prepare(`
    SELECT l.id, l.name, l.owner_id,
      (SELECT COUNT(*) FROM list_members o WHERE o.list_id = l.id AND o.user_id != ?1) AS others,
      (SELECT COUNT(*) FROM tasks t WHERE t.list_id = l.id AND t.deleted_at IS NULL) AS task_count
    FROM lists l LEFT JOIN list_members m ON m.list_id = l.id AND m.user_id = ?1
    WHERE m.user_id IS NOT NULL OR l.owner_id = ?1
    ORDER BY m.position, l.created_at, l.id`),
  // Who inherits a list: the other member who joined first; ties go to the lowest user id.
  heir: db.prepare("SELECT user_id FROM list_members WHERE list_id = ? AND user_id != ? ORDER BY joined_at ASC, user_id ASC LIMIT 1"),
  profile: db.prepare(`SELECT ${PROFILE_COLS} FROM users u LEFT JOIN avatars a ON a.user_id = u.id WHERE u.id = ?`),
  // Every live task that mentions the user, in any list (including lists they already left).
  tasksMentioning: db.prepare(`
    SELECT id, list_id FROM tasks WHERE deleted_at IS NULL AND ?1 IN (created_by, completed_by, assigned_to)`),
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
  deleteList: db.prepare("DELETE FROM lists WHERE id = ?"),
  // A link the deleted user handed out shouldn't keep admitting people to a list someone else now owns.
  deleteInvitesBy: db.prepare("DELETE FROM list_invites WHERE created_by = ?"),
  deleteRows: [
    "DELETE FROM sessions WHERE user_id = ?",
    "DELETE FROM api_tokens WHERE user_id = ?",
    "DELETE FROM push_subscriptions WHERE user_id = ?",
    "DELETE FROM task_reminders WHERE user_id = ?",
    "DELETE FROM list_prefs WHERE user_id = ?",
    "DELETE FROM avatars WHERE user_id = ?",
    "DELETE FROM idempotency_keys WHERE user_id = ?",
    "DELETE FROM list_members WHERE user_id = ?",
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
  transfers: { listId: number; listName: string; toId: number }[];
  deletes: { listId: number; listName: string; taskCount: number }[];
  leaves: { listId: number; listName: string }[];
};

/** What deleting this user does to each of their lists. Shared by the preview and deleteUser so they can't drift. */
function planDeletion(userId: number): DeletionPlan {
  const plan: DeletionPlan = { transfers: [], deletes: [], leaves: [] };
  type Row = { id: number; name: string; owner_id: number; others: number; task_count: number };
  for (const l of all<Row>(qLife.lists, userId)) {
    if (l.others === 0) {
      plan.deletes.push({ listId: l.id, listName: l.name, taskCount: l.task_count });
    } else if (l.owner_id === userId) {
      const heir = one<{ user_id: number }>(qLife.heir, l.id, userId)!;
      plan.transfers.push({ listId: l.id, listName: l.name, toId: heir.user_id });
    } else {
      plan.leaves.push({ listId: l.id, listName: l.name });
    }
  }
  return plan;
}

/** Identifies a plan: if lists change between the preview and the confirmation, the token changes. */
function planToken(plan: DeletionPlan): string {
  return sha256Hex(JSON.stringify(plan)).slice(0, 32);
}

function deletionPreview(userId: number): DeletionPreview {
  const plan = planDeletion(userId);
  return {
    planToken: planToken(plan),
    transfers: plan.transfers.map(({ listId, listName, toId }) => ({
      listId, listName, to: toProfile(one<ProfileRow>(qLife.profile, toId)!),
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
export function deleteUser(userId: number): boolean {
  const peers = peersOf(userId);
  const done = tx(() => {
    if (!q.userById.get(userId)) return null;
    const plan = planDeletion(userId);
    const kept = [...plan.transfers, ...plan.leaves].map((l) => l.listId);
    // Lists that stay and show something "by" this user, so their members see "Deleted user" live.
    const doomed = new Set(plan.deletes.map((d) => d.listId));
    const touched = new Map<number, number[]>(kept.map((listId) => [listId, []]));
    for (const r of all<{ id: number; list_id: number }>(qLife.tasksMentioning, userId)) {
      if (doomed.has(r.list_id)) continue;
      touched.set(r.list_id, [...(touched.get(r.list_id) ?? []), r.id]);
    }
    qLife.forgetInTasks.run(userId, Date.now());
    for (const t of plan.transfers) transferOwnership(t.listId, t.toId);
    for (const listId of kept) removeMember(listId, userId);
    for (const d of plan.deletes) qLife.deleteList.run(d.listId);
    qLife.deleteInvitesBy.run(userId);
    for (const stmt of qLife.deleteRows) stmt.run(userId);
    qLife.deleteUser.run(userId);
    rememberDeletedUserId(userId);
    return [...touched].map(([listId, ids]) => ({ listId, tasks: ids.map((id) => toTask(getTask(id))) }));
  });
  if (!done) return false;
  for (const { listId, tasks } of done) {
    broadcast(listId, "list", { list: getList(listId) });
    if (tasks.length > 0) broadcast(listId, "tasks-batch", { listId, tasks });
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
  // list through an invite link meanwhile). No await between this check and the deletion.
  if (body.planToken !== undefined && body.planToken !== planToken(planDeletion(user.id))) {
    throw new HttpError(409, "Your lists changed since you opened this. Review the changes and confirm again.");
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
    lists: all<ListRow & { position: number }>(q.stateLists, user.id).map((l) => ({
      ...toList(l, l.position, all<ProfileRow>(q.members, l.id).map(toProfile)),
      myPrefs: prefsOf(user.id, l.id),
      tasks: tasksOf(l.id, user.id),
    })),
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
  parseAllowedListIds,
  parseStoredAllowedListIds,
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
  const allowedListIds = parseAllowedListIds(body.allowedListIds, user.id);
  const now = Date.now();
  const expiresAt = parseTokenExpiry(body.expiresInDays, now);
  const secret = `a1_${randomBytes(24).toString("base64url")}`;
  const prefix = secret.slice(0, 11);
  const { lastInsertRowid } = db
    .prepare("INSERT INTO api_tokens (user_id, name, prefix, token_hash, scopes, allowed_list_ids, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(user.id, name, prefix, sha256Hex(secret), scopes.join(" "), allowedListIds ? JSON.stringify(allowedListIds) : null, now, expiresAt);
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
  // Optional: the list being shared. Only honored for lists you're in.
  const listId = Number(query.get("excludeList"));
  const exclude = Number.isInteger(listId) && can(user, listId, "view") ? listId : -1;
  type Row = ProfileRow & { sharedLists: number };
  const rows = fragment
    ? all<Row>(q.searchUsers, user.id, `%${escapeLike(fragment)}%`, `${escapeLike(fragment)}%`, fragment)
    : all<Row>(q.people, user.id, exclude);
  const body: UserSearchResponse = {
    // A stranger's photo is only served to people who share a list with them, so don't point at it.
    users: rows.map((r): UserSearchResult => {
      const profile = toProfile(r);
      return { ...profile, avatarVersion: r.sharedLists > 0 ? profile.avatarVersion : null, sharedLists: r.sharedLists };
    }),
  };
  json(res, 200, body);
}, { scope: "sharing" });

route("GET", "/api/events", (req, res, { user }) => openStream(req, res, user), { scope: "read" });

route("POST", "/api/lists", async (req, res, { user }) => {
  if (user.allowedListIds !== null) {
    throw new HttpError(403, "This token is restricted to specific lists and cannot create new lists");
  }
  const name = text((await readJson(req)).name, "Name", 100);
  const list = getList(createList(user.id, name), user.id);
  broadcast(list.id, "list", { list, tasks: [] });
  json(res, 201, list);
}, { scope: "lists:write" });

route("PATCH", "/api/lists/order", async (req, res, { user }) => {
  const body = await readJson(req);
  if (!Array.isArray(body.listIds) || body.listIds.length === 0) throw new HttpError(400, "listIds array is required");
  const ids = body.listIds.map(Number);
  if (ids.some((id) => !Number.isInteger(id))) throw new HttpError(400, "Invalid listId");
  if (user.allowedListIds !== null && ids.some((id) => !user.allowedListIds!.has(id))) {
    throw new HttpError(403, "This token is restricted to specific lists");
  }
  const update = db.prepare("UPDATE list_members SET position = ? WHERE list_id = ? AND user_id = ?");
  tx(() => {
    ids.forEach((id, i) => {
      update.run((i + 1) * 1024, id, user.id);
    });
  });
  sendTo([user.id], "lists-order", { listIds: ids });
  json(res, 200, { ok: true });
}, { scope: "lists:write" });

// ListUpdate: every field optional. Permissions first, then every value is validated, then one write.
route("PATCH", "/api/lists/:id", async (req, res, { user, params }) => {
  const id = Number(params.id);
  const body = await readJson(req);
  const styled = body.name !== undefined || body.icon !== undefined || body.color !== undefined || body.cover !== undefined;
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
    rotateInvite = policy === "owner" && getList(id).invitePolicy !== "owner";
  }
  if (sets.length > 0) {
    tx(() => {
      db.prepare(`UPDATE lists SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
      if (rotateInvite && one(q.inviteForList, id)) q.upsertInvite.run(id, randomBytes(18).toString("base64url"), user.id, Date.now());
    });
  }
  const list = getList(id, user.id);
  if (sets.length > 0) broadcast(id, "list", { list: getList(id) });
  json(res, 200, list);
}, { scope: "lists:write" });

route("DELETE", "/api/lists/:id", (_req, res, { user, params }) => {
  const id = Number(params.id);
  requireCan(user, id, "delete-list");
  const members = memberIds(id);
  db.prepare("DELETE FROM lists WHERE id = ?").run(id);
  sendTo(members, "list-removed", { listId: id });
  json(res, 204);
}, { scope: "lists:write" });

route("POST", "/api/lists/:id/members", async (req, res, { user, params }) => {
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
  addListMember(id, invitee.id);
  const list = getList(id, user.id);
  broadcast(id, "list", { list });
  // The new member also needs the list's existing tasks.
  sendTo([invitee.id], "list", { list: getList(id, invitee.id), tasks: tasksOf(id) });
  json(res, 200, list);
}, { scope: "sharing" });

route("GET", "/api/lists/:id/invite", (_req, res, { user, params }) => {
  const id = Number(params.id);
  // Seeing the link is inviting: with invitePolicy "owner", members can't read it to pass it on.
  requireCan(user, id, "invite");
  const row = one<{ token: string }>(q.inviteForList, id);
  json(res, 200, { token: row?.token ?? null });
}, { scope: "sharing" });

route("POST", "/api/lists/:id/invite", (_req, res, { user, params }) => {
  const id = Number(params.id);
  requireCan(user, id, "manage-invite-links");
  const token = randomBytes(18).toString("base64url");
  q.upsertInvite.run(id, token, user.id, Date.now());
  json(res, 200, { token });
}, { scope: "sharing" });

route("DELETE", "/api/lists/:id/invite", (_req, res, { user, params }) => {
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
  const row = one<{ list_id: number; token: string; list_name: string; owner_username: string; member_count: number }>(
    q.inviteByToken,
    params.token!,
  );
  if (!row) throw new HttpError(404, "This invite link is invalid or has been disabled");
  const user = currentUser(req);
  const alreadyMember = user ? Boolean(q.isMember.get(row.list_id, user.id)) : false;
  const preview: InvitePreview = {
    token: row.token,
    listName: row.list_name,
    ownerUsername: row.owner_username,
    memberCount: row.member_count,
    alreadyMember,
    ...(alreadyMember ? { listId: row.list_id } : {}),
  };
  json(res, 200, preview);
}, { auth: false });

route("POST", "/api/invites/:token/join", (_req, res, { user, params }) => {
  if (user.allowedListIds !== null) {
    throw new HttpError(403, "This token is restricted to specific lists");
  }
  const row = one<{ list_id: number }>(q.inviteByToken, params.token!);
  if (!row) throw new HttpError(404, "This invite link is invalid or has been disabled");
  const already = Boolean(q.isMember.get(row.list_id, user.id));
  if (!already) addListMember(row.list_id, user.id);
  const list = getList(row.list_id, user.id);
  if (!already) {
    broadcast(row.list_id, "list", { list });
    sendTo([user.id], "list", { list, tasks: tasksOf(row.list_id) });
  }
  json(res, 200, { list });
}, { scope: "sharing" });

route("PATCH", "/api/lists/:id/owner", async (req, res, { user, params }) => {
  const id = Number(params.id);
  requireCan(user, id, "transfer-ownership");
  const nextOwnerId = Number((await readJson(req)).userId);
  if (!Number.isInteger(nextOwnerId) || nextOwnerId === user.id || !q.isMember.get(id, nextOwnerId)) {
    throw new HttpError(400, "New owner must be another member of this list");
  }
  transferOwnership(id, nextOwnerId);
  const list = getList(id);
  broadcast(id, "list", { list });
  json(res, 200, list);
}, { scope: "sharing" });

route("DELETE", "/api/lists/:id/members/:userId", (_req, res, { user, params, query }) => {
  const id = Number(params.id);
  const target = Number(params.userId);
  const { ownerId } = requireCan(user, id, "view");
  const transferParam = query.get("transferTo");
  if (target === ownerId) {
    // Only the owner can leave, and only by handing the list on (400 otherwise, as before).
    if (!transferParam || !can(user, id, "transfer-ownership")) {
      throw new HttpError(400, "The owner can't leave their own list without transferring ownership");
    }
    const nextOwnerId = Number(transferParam);
    if (!Number.isInteger(nextOwnerId) || nextOwnerId === ownerId || !q.isMember.get(id, nextOwnerId)) {
      throw new HttpError(400, "New owner must be another member of this list");
    }
    const cleared = tx(() => {
      transferOwnership(id, nextOwnerId);
      return removeMember(id, target);
    });
    sendTo([target], "list-removed", { listId: id });
    broadcast(id, "list", { list: getList(id) });
    if (cleared.length > 0) broadcast(id, "tasks-batch", { listId: id, tasks: cleared });
    return json(res, 204);
  }
  if (target !== user.id) requireCan(user, id, "remove-member");
  const clearedTasks = tx(() => removeMember(id, target));
  sendTo([target], "list-removed", { listId: id });
  broadcast(id, "list", { list: getList(id) });
  if (clearedTasks.length > 0) broadcast(id, "tasks-batch", { listId: id, tasks: clearedTasks });
  json(res, 204);
}, { scope: "sharing" });

route("POST", "/api/lists/:id/seen", (_req, res, { user, params }) => {
  const listId = Number(params.id);
  requireCan(user, listId, "view");
  const lastSeenAt = Date.now();
  q.markSeen.run(lastSeenAt, listId, user.id);
  sendTo([user.id], "list-seen", { listId, lastSeenAt });
  json(res, 200, { lastSeenAt });
}, { scope: "lists:write" });

route("PATCH", "/api/lists/:id/prefs", async (req, res, { user, params }) => {
  const listId = Number(params.id);
  requireCan(user, listId, "view");
  const body = await readJson(req);
  const current = prefsOf(user.id, listId);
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
  const next: ListPrefs = {
    ...(completed ? { completed } : {}),
    ...(muted ? { muted: true } : {}),
    ...(archived ? { archived: true } : {}),
    ...(push ? { push: true } : {}),
  };
  if (changed) {
    if (completed === null && !muted && !archived && !push) {
      q.deletePrefs.run(user.id, listId);
    } else {
      q.upsertPrefs.run(user.id, listId, completed, muted ? 1 : 0, archived ? 1 : 0, push ? 1 : 0);
    }
    sendTo([user.id], "prefs", { listId, prefs: next });
  }
  json(res, 200, next);
}, { scope: "lists:write" });

route("POST", "/api/lists/:id/tasks", async (req, res, { user, params }) => {
  const listId = Number(params.id);
  requireCan(user, listId, "edit-tasks");
  const body = await readJson(req);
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
  const assignedTo = body.assignedTo === undefined ? null : parseAssignee(body.assignedTo, listId);
  const notes = body.notes === undefined ? null : parseNotes(body.notes);
  const viaTokenId = user.via === "token" ? user.tokenId : null;
  const viaTokenName = user.via === "token" ? user.tokenName : null;
  const now = Date.now();
  const row = tx(() => {
    const position = nextTaskPosition(listId);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO tasks
          (list_id, title, position, due_date, due_time, due_tz, priority, recurrence, assigned_to, notes,
           created_by, created_via_token_id, created_via_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        listId,
        title,
        position,
        dueDate,
        dueTime,
        dueTz,
        priority,
        recurrence ? JSON.stringify(recurrence) : null,
        assignedTo,
        notes,
        user.id,
        viaTokenId,
        viaTokenName,
        now,
        now,
      );
    const id = Number(lastInsertRowid);
    if (subtasks.length > 0) replaceSubtasksForTask(id, subtasks, now);
    if (reminders.length > 0) replaceRemindersForTask(id, user.id, dueDate, dueTime, dueTz, reminders, now);
    if (clientOpId) q.insertIdempotency.run(clientOpId, user.id, id, now);
    return getTask(id);
  });
  const task = toTask(row, user.id);
  broadcastTaskRow(listId, row);
  const listRow = one<ListRow>(q.list, listId);
  if (listRow) {
    notifyListPush(listId, user.id, { action: "added to", listName: listRow.name, body: task.title });
  }
  json(res, 201, task);
}, { scope: "tasks:write" });

route("POST", "/api/lists/:id/tasks/bulk", async (req, res, { user, params }) => {
  const listId = Number(params.id);
  requireCan(user, listId, "edit-tasks");
  const body = await readJson(req);
  if (!Array.isArray(body.titles) || body.titles.length === 0) throw new HttpError(400, "At least one title is required");
  if (body.titles.length > 50) throw new HttpError(400, "At most 50 tasks can be added at once");
  const titles = body.titles.map((raw) => text(raw, "Title"));
  const viaTokenId = user.via === "token" ? user.tokenId : null;
  const viaTokenName = user.via === "token" ? user.tokenName : null;
  const base = Date.now();
  const insert = db.prepare(
    "INSERT INTO tasks (list_id, title, position, created_by, created_via_token_id, created_via_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const tasks = tx(() => {
    const basePos = nextTaskPosition(listId);
    return titles.map((title, i) => {
      // Preserve pasted top-to-bottom order under position DESC / createdAt DESC sorting.
      const ts = base + (titles.length - 1 - i);
      const pos = basePos + (titles.length - 1 - i) * 1024;
      const { lastInsertRowid } = insert.run(listId, title, pos, user.id, viaTokenId, viaTokenName, ts, ts);
      return toTask(getTask(Number(lastInsertRowid)));
    });
  });
  broadcast(listId, "tasks-batch", { listId, tasks });
  json(res, 201, { tasks });
}, { scope: "tasks:write" });

route("DELETE", "/api/lists/:id/tasks", (_req, res, { user, params, query }) => {
  const listId = Number(params.id);
  requireCan(user, listId, "edit-tasks");
  if (query.get("done") !== "1") throw new HttpError(400, "Only done=1 bulk deletion is supported");
  const now = Date.now();
  const taskIds = tx(() => {
    const rows = all<{ id: number }>(
      db.prepare("SELECT id FROM tasks WHERE list_id = ? AND done = 1 AND deleted_at IS NULL"),
      listId,
    );
    if (rows.length > 0) {
      db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE list_id = ? AND done = 1 AND deleted_at IS NULL")
        .run(now, now, listId);
    }
    return rows.map((r) => r.id);
  });
  if (taskIds.length > 0) broadcast(listId, "tasks-removed", { listId, taskIds });
  json(res, 200, { taskIds });
}, { scope: "tasks:write" });

route("POST", "/api/lists/:id/uncheck-all", (_req, res, { user, params }) => {
  const listId = Number(params.id);
  requireCan(user, listId, "edit-tasks");
  const now = Date.now();
  const tasks = tx(() => {
    const ids = all<{ id: number }>(
      db.prepare("SELECT id FROM tasks WHERE list_id = ? AND done = 1 AND deleted_at IS NULL"),
      listId,
    ).map((r) => r.id);
    if (ids.length === 0) return [];
    db.prepare("UPDATE tasks SET done = 0, completed_by = NULL, updated_at = ? WHERE list_id = ? AND done = 1 AND deleted_at IS NULL")
      .run(now, listId);
    return ids.map((id) => toTask(getTask(id)));
  });
  if (tasks.length > 0) broadcast(listId, "tasks-batch", { listId, tasks });
  json(res, 200, { tasks });
}, { scope: "tasks:write" });

route("PATCH", "/api/tasks/:id", async (req, res, { user, params }) => {
  const existing = getTask(Number(params.id));
  requireCan(user, existing.list_id, "edit-tasks");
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
  const notes = body.notes === undefined ? existing.notes : parseNotes(body.notes);
  let nextListId = existing.list_id;
  if (body.listId !== undefined) {
    const parsed = Number(body.listId);
    if (!Number.isInteger(parsed)) throw new HttpError(400, "Invalid listId");
    requireCan(user, parsed, "edit-tasks");
    nextListId = parsed;
  }
  let assignedTo: number | null;
  if (body.assignedTo !== undefined) {
    assignedTo = parseAssignee(body.assignedTo, nextListId);
  } else if (nextListId !== existing.list_id && existing.assigned_to !== null && !q.isMember.get(nextListId, existing.assigned_to)) {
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
  } else if (nextListId !== existing.list_id) {
    position = nextTaskPosition(nextListId);
  }
  const now = Date.now();
  const dueChanged = dueDate !== existing.due_date || dueTime !== (existing.due_time ?? null) || dueTz !== (existing.due_tz ?? null);

  const { updatedRow, nextRow } = tx(() => {
    db.prepare(
      `UPDATE tasks SET list_id = ?, title = ?, done = ?, position = ?, due_date = ?, due_time = ?, due_tz = ?,
         priority = ?, recurrence = ?, assigned_to = ?, notes = ?, completed_by = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      nextListId,
      title,
      done ? 1 : 0,
      position,
      dueDate,
      dueTime,
      dueTz,
      priority,
      recurrence ? JSON.stringify(recurrence) : null,
      assignedTo,
      notes,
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

  if (nextListId !== existing.list_id) {
    const oldMembers = memberIds(existing.list_id);
    const newMembers = memberIds(nextListId);
    const newSet = new Set(newMembers);
    const removedFor = oldMembers.filter((uid) => !newSet.has(uid));
    if (removedFor.length > 0) sendTo(removedFor, "task-removed", { taskId: task.id, listId: existing.list_id });
    if (rowsToSend.length === 1) broadcastTaskRow(nextListId, updatedRow, newMembers);
    else broadcastTaskRows(nextListId, rowsToSend, newMembers);
  } else {
    if (rowsToSend.length === 1) broadcastTaskRow(task.listId, updatedRow);
    else broadcastTaskRows(task.listId, rowsToSend);
  }
  if (!existing.done && task.done) {
    const listRow = one<ListRow>(q.list, task.listId);
    if (listRow) {
      notifyListPush(task.listId, user.id, { action: "completed in", listName: listRow.name, body: task.title });
    }
  }
  const response: TaskPatchResponse = nextTask ? { ...task, nextTask } : task;
  json(res, 200, response);
}, { scope: "tasks:write" });

route("POST", "/api/tasks/:id/undo-recurrence", async (req, res, { user, params }) => {
  const existing = getTask(Number(params.id));
  requireCan(user, existing.list_id, "edit-tasks");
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
      if (spawned && spawned.list_id === existing.list_id) {
        db.prepare("DELETE FROM tasks WHERE id = ?").run(spawned.id);
        removedId = spawned.id;
      }
    }
    db.prepare("UPDATE tasks SET done = 0, completed_by = NULL, recurrence = ?, updated_at = ? WHERE id = ?")
      .run(JSON.stringify(recurrence), now, existing.id);
    return { restoredRow: getTask(existing.id), removedNextId: removedId };
  });
  if (removedNextId !== null) broadcast(existing.list_id, "task-removed", { taskId: removedNextId, listId: existing.list_id });
  broadcastTaskRow(existing.list_id, restoredRow);
  json(res, 200, { task: toTask(restoredRow, user.id), removedTaskId: removedNextId });
}, { scope: "tasks:write" });

// ---------- subtasks (lightweight 1-level checklist) ----------

route("POST", "/api/tasks/:id/subtasks", async (req, res, { user, params }) => {
  const parent = getTask(Number(params.id));
  requireCan(user, parent.list_id, "edit-tasks");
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
  broadcastTaskRow(parent.list_id, updatedParent);
  json(res, 201, { task: toTask(updatedParent, user.id), subtasks: created });
}, { scope: "tasks:write" });

route("PATCH", "/api/subtasks/:id", async (req, res, { user, params }) => {
  const existing = one<SubtaskRow>(q.subtaskById, Number(params.id));
  if (!existing) throw new HttpError(404, "Subtask not found");
  const parent = getTask(existing.task_id);
  requireCan(user, parent.list_id, "edit-tasks");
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
  broadcastTaskRow(parent.list_id, updatedParent);
  json(res, 200, { task: toTask(updatedParent, user.id), subtask: updatedSub });
}, { scope: "tasks:write" });

route("DELETE", "/api/subtasks/:id", (_req, res, { user, params }) => {
  const existing = one<SubtaskRow>(q.subtaskById, Number(params.id));
  if (!existing) throw new HttpError(404, "Subtask not found");
  const parent = getTask(existing.task_id);
  requireCan(user, parent.list_id, "edit-tasks");
  const now = Date.now();
  const updatedParent = tx(() => {
    db.prepare("DELETE FROM subtasks WHERE id = ?").run(existing.id);
    db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, parent.id);
    return getTask(parent.id);
  });
  broadcastTaskRow(parent.list_id, updatedParent);
  json(res, 200, { task: toTask(updatedParent, user.id) });
}, { scope: "tasks:write" });

route("POST", "/api/subtasks/:id/promote", (_req, res, { user, params }) => {
  const existing = one<SubtaskRow>(q.subtaskById, Number(params.id));
  if (!existing) throw new HttpError(404, "Subtask not found");
  const parent = getTask(existing.task_id);
  requireCan(user, parent.list_id, "edit-tasks");
  const now = Date.now();
  const { updatedParent, promotedRow } = tx(() => {
    const pos = nextTaskPosition(parent.list_id);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO tasks (list_id, title, done, position, created_by, completed_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(parent.list_id, existing.title, existing.done, pos, user.id, existing.done ? user.id : null, now, now);
    db.prepare("DELETE FROM subtasks WHERE id = ?").run(existing.id);
    db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(now, parent.id);
    return { updatedParent: getTask(parent.id), promotedRow: getTask(Number(lastInsertRowid)) };
  });
  broadcastTaskRows(parent.list_id, [updatedParent, promotedRow]);
  json(res, 201, { parentTask: toTask(updatedParent, user.id), task: toTask(promotedRow, user.id) });
}, { scope: "tasks:write" });

// ---------- personal task reminders ----------

route("POST", "/api/tasks/:id/reminders", async (req, res, { user, params }) => {
  const parent = getTask(Number(params.id));
  requireCan(user, parent.list_id, "view");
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
  requireCan(user, parent.list_id, "view");
  db.prepare("DELETE FROM task_reminders WHERE id = ? AND user_id = ?").run(existing.id, user.id);
  const task = toTask(parent, user.id);
  sendTo([user.id], "task", { task });
  json(res, 200, { task });
}, { scope: "tasks:write" });

route("POST", "/api/reminders/:id/snooze", async (req, res, { user, params }) => {
  const existing = one<TaskReminderRow>(q.reminderById, Number(params.id));
  if (!existing || existing.user_id !== user.id) throw new HttpError(404, "Reminder not found");
  const parent = getTask(existing.task_id);
  requireCan(user, parent.list_id, "view");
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
  requireCan(user, existing.list_id, "edit-tasks");
  const now = Date.now();
  db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?").run(now, now, existing.id);
  broadcast(existing.list_id, "task-removed", { taskId: existing.id, listId: existing.list_id });
  json(res, 204);
}, { scope: "tasks:write" });

route("POST", "/api/tasks/:id/restore", (_req, res, { user, params }) => {
  const existing = one<TaskRow>(q.taskAny, Number(params.id));
  if (!existing) throw new HttpError(404, "Task not found");
  requireCan(user, existing.list_id, "edit-tasks");
  if (existing.deleted_at === null) throw new HttpError(409, "Task is not deleted");
  const now = Date.now();
  db.prepare("UPDATE tasks SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, existing.id);
  const row = getTask(existing.id);
  const task = toTask(row, user.id);
  broadcastTaskRow(task.listId, row);
  json(res, 200, task);
}, { scope: "tasks:write" });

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

function toMcpTasks(rows: TaskRow[], listNames: Map<number, string>, forUserId?: number): McpTask[] {
  const ids = new Set<number>();
  for (const r of rows) {
    if (r.created_by !== null) ids.add(r.created_by);
    if (r.completed_by !== null) ids.add(r.completed_by);
    if (r.assigned_to !== null) ids.add(r.assigned_to);
  }
  const people = resolvePeopleMap(ids);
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
      listId: r.list_id,
      listName: listNames.get(r.list_id) ?? "",
      title: r.title,
      done: r.done === 1,
      dueDate: r.due_date,
      dueTime: r.due_time ?? null,
      dueTz: r.due_tz ?? null,
      priority: prio,
      recurrence: parseStoredRecurrence(r.recurrence ?? null),
      subtasks,
      reminders,
      notes: r.notes,
      createdBy: r.created_by !== null ? (people.get(r.created_by) ?? null) : null,
      completedBy: r.completed_by !== null ? (people.get(r.completed_by) ?? null) : null,
      assignedTo: r.assigned_to !== null ? (people.get(r.assigned_to) ?? null) : null,
      createdVia: r.created_via_name ?? null,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  });
}

function buildMcpListSummary(userId: number, listId: number): McpListSummary {
  const list = getList(listId, userId);
  const access = listAccess(userId, listId);
  const pref = prefsOf(userId, listId);
  const counts = one<{ open_count: number; completed_count: number }>(
    db.prepare(
      "SELECT SUM(CASE WHEN done = 0 THEN 1 ELSE 0 END) AS open_count, SUM(CASE WHEN done = 1 THEN 1 ELSE 0 END) AS completed_count FROM tasks WHERE list_id = ? AND deleted_at IS NULL",
    ),
    listId,
  );
  return {
    id: list.id,
    name: list.name,
    icon: list.icon,
    color: list.color,
    role: access?.role ?? "unknown",
    invitePolicy: list.invitePolicy,
    archived: Boolean(pref.archived),
    muted: Boolean(pref.muted),
    openCount: counts?.open_count ?? 0,
    completedCount: counts?.completed_count ?? 0,
    members: list.members.map(toMcpPerson),
  };
}

function parseMcpAssignee(value: unknown, listId: number): number | null {
  if (value === null || value === "") return null;
  if (typeof value === "number") return parseAssignee(value, listId);
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/^@/, "");
    if (!cleaned) return null;
    if (/^\d+$/.test(cleaned)) {
      const asNum = Number(cleaned);
      if (q.isMember.get(listId, asNum)) return asNum;
    }
    const found = one<UserRow>(q.userByName, cleaned);
    if (found && q.isMember.get(listId, found.id)) return found.id;
    throw new HttpError(400, "Assignee must be a member of this list");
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

function applySingleTaskUpdate(user: McpPrincipal, input: McpTaskUpdateInput, now: number) {
  const existing = getTask(input.taskId);
  requireCan(user, existing.list_id, "edit-tasks");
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
  const notes = input.notes === undefined ? existing.notes : parseNotes(input.notes);
  let nextListId = existing.list_id;
  if (input.listId !== undefined) {
    const parsed = Number(input.listId);
    if (!Number.isInteger(parsed) || parsed < 1) throw new HttpError(400, "Invalid listId");
    requireCan(user, parsed, "edit-tasks");
    nextListId = parsed;
  }
  let assignedTo: number | null;
  if (input.assignedTo !== undefined) {
    assignedTo = parseMcpAssignee(input.assignedTo, nextListId);
  } else if (nextListId !== existing.list_id && existing.assigned_to !== null && !q.isMember.get(nextListId, existing.assigned_to)) {
    assignedTo = null;
  } else {
    assignedTo = existing.assigned_to;
  }
  const position = nextListId !== existing.list_id ? nextTaskPosition(nextListId) : existing.position;
  const dueChanged = dueDate !== existing.due_date || dueTime !== (existing.due_time ?? null) || dueTz !== (existing.due_tz ?? null);

  db.prepare(
    `UPDATE tasks SET list_id = ?, title = ?, done = ?, position = ?, due_date = ?, due_time = ?, due_tz = ?,
       priority = ?, recurrence = ?, assigned_to = ?, notes = ?, completed_by = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    nextListId,
    title,
    done ? 1 : 0,
    position,
    dueDate,
    dueTime,
    dueTz,
    priority,
    recurrence ? JSON.stringify(recurrence) : null,
    assignedTo,
    notes,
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
    movedFrom: nextListId !== existing.list_id ? existing.list_id : null,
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
        allowedListIds: user.allowedListIds ? [...user.allowedListIds] : null,
        readonlyMode: Boolean(user.readonlyMode),
        expiresAt: user.tokenExpiresAt !== null ? new Date(user.tokenExpiresAt).toISOString() : null,
      },
    };
  },

  listLists(user, { includeArchived }) {
    const listRows = all<ListRow & { position: number; last_seen_at: number }>(q.stateLists, user.id)
      .filter((l) => isListAllowed(user, l.id));
    const prefsByList = new Map(all<ListPrefsRow>(q.prefsForUser, user.id).map((p) => [p.list_id, formatPrefs(p)]));
    const membersByList = new Map<number, McpPerson[]>();
    for (const m of all<ProfileRow & { list_id: number }>(q.stateMembers, user.id)) {
      if (!isListAllowed(user, m.list_id)) continue;
      const arr = membersByList.get(m.list_id) ?? [];
      arr.push(toMcpPerson(toProfile(m)));
      membersByList.set(m.list_id, arr);
    }
    const countsByList = new Map<number, { open: number; done: number }>();
    for (const row of all<{ list_id: number; open_count: number; done_count: number }>(
      db.prepare(`
        SELECT t.list_id,
          SUM(CASE WHEN t.done = 0 THEN 1 ELSE 0 END) AS open_count,
          SUM(CASE WHEN t.done = 1 THEN 1 ELSE 0 END) AS done_count
        FROM tasks t
        JOIN list_members m ON m.list_id = t.list_id
        WHERE m.user_id = ? AND t.deleted_at IS NULL
        GROUP BY t.list_id`),
      user.id,
    )) {
      countsByList.set(row.list_id, { open: row.open_count ?? 0, done: row.done_count ?? 0 });
    }
    const out: McpListSummary[] = [];
    for (const l of listRows) {
      const pref = prefsByList.get(l.id);
      const archived = Boolean(pref?.archived);
      if (!includeArchived && archived) continue;
      const access = listAccess(user.id, l.id);
      const counts = countsByList.get(l.id);
      out.push({
        id: l.id,
        name: l.name,
        icon: l.icon,
        color: l.color,
        role: access?.role ?? "unknown",
        invitePolicy: l.invite_policy,
        archived,
        muted: Boolean(pref?.muted),
        openCount: counts?.open ?? 0,
        completedCount: counts?.done ?? 0,
        members: membersByList.get(l.id) ?? [],
      });
    }
    return out;
  },

  getTask(user, taskId) {
    const row = getTask(taskId);
    requireCan(user, row.list_id, "view");
    const listRow = one<ListRow>(q.list, row.list_id);
    return toMcpTasks([row], new Map([[row.list_id, listRow?.name ?? ""]]), user.id)[0]!;
  },

  getTasks(user, opts) {
    const today = opts.today === undefined ? new Date().toISOString().slice(0, 10) : parseDueDate(opts.today)!;
    const dueBefore = opts.dueBefore === undefined ? undefined : parseDueDate(opts.dueBefore)!;
    const dueAfter = opts.dueAfter === undefined ? undefined : parseDueDate(opts.dueAfter)!;
    const assigneeFilter = opts.assignedTo === undefined ? null : resolveAssignedToFilter(user, opts.assignedTo);
    const listNames = new Map<number, string>();
    const archivedIds = new Set(
      all<ListPrefsRow>(q.prefsForUser, user.id)
        .filter((p) => p.archived === 1)
        .map((p) => p.list_id),
    );
    let rows: TaskRow[];
    if (opts.listId !== undefined) {
      requireCan(user, opts.listId, "view");
      const l = one<ListRow>(q.list, opts.listId)!;
      listNames.set(l.id, l.name);
      rows = all<TaskRow>(q.tasksForList, opts.listId);
    } else {
      for (const l of all<ListRow>(q.stateLists, user.id)) {
        if (isListAllowed(user, l.id)) listNames.set(l.id, l.name);
      }
      rows = all<TaskRow>(q.stateTasks, user.id).filter((r) => isListAllowed(user, r.list_id));
      if (!opts.includeArchived) rows = rows.filter((r) => !archivedIds.has(r.list_id));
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
      tasks: toMcpTasks(slice, listNames, user.id),
      total: filtered.length,
      offset: opts.offset,
      nextOffset,
      truncated: nextOffset !== null,
    };
  },

  searchTasks(user, opts) {
    const listNames = new Map<number, string>();
    const archivedIds = new Set(
      all<ListPrefsRow>(q.prefsForUser, user.id)
        .filter((p) => p.archived === 1)
        .map((p) => p.list_id),
    );
    let rows: TaskRow[];
    if (opts.listId !== undefined) {
      requireCan(user, opts.listId, "view");
      const l = one<ListRow>(q.list, opts.listId)!;
      listNames.set(l.id, l.name);
      rows = all<TaskRow>(q.tasksForList, opts.listId);
    } else {
      for (const l of all<ListRow>(q.stateLists, user.id)) {
        if (isListAllowed(user, l.id)) listNames.set(l.id, l.name);
      }
      rows = all<TaskRow>(q.stateTasks, user.id).filter((r) => isListAllowed(user, r.list_id));
      if (!opts.includeArchived) rows = rows.filter((r) => !archivedIds.has(r.list_id));
    }

    const needle = opts.query.toLowerCase();
    const filtered = rows.filter((r) => {
      if (opts.status === "open" && r.done === 1) return false;
      if (opts.status === "done" && r.done === 0) return false;
      return r.title.toLowerCase().includes(needle) || (r.notes !== null && r.notes.toLowerCase().includes(needle));
    });
    const slice = filtered.slice(opts.offset, opts.offset + opts.limit);
    const nextOffset = opts.offset + slice.length < filtered.length ? opts.offset + slice.length : null;
    return {
      query: opts.query,
      tasks: toMcpTasks(slice, listNames, user.id),
      total: filtered.length,
      offset: opts.offset,
      nextOffset,
      truncated: nextOffset !== null,
    };
  },

  addTasks(user, { listId, idempotencyKey, tasks: rawTasks }) {
    requireCan(user, listId, "edit-tasks");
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
      return {
        title: text(item.title, "Title"),
        dueDate,
        dueTime,
        dueTz,
        priority: item.priority === undefined ? 0 : parsePriority(item.priority),
        recurrence: item.recurrence === undefined ? null : parseRecurrence(item.recurrence),
        subtasks: item.subtasks === undefined ? [] : parseSubtaskInputs(item.subtasks),
        reminders: item.reminders === undefined ? [] : parseReminderInputs(item.reminders),
        notes: item.notes === undefined ? null : parseNotes(item.notes),
        assignedTo: item.assignedTo === undefined ? null : parseMcpAssignee(item.assignedTo, listId),
      };
    });
    const base = Date.now();
    const insert = db.prepare(
      `INSERT INTO tasks
        (list_id, title, position, due_date, due_time, due_tz, priority, recurrence, assigned_to, notes,
         created_by, created_via_token_id, created_via_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const listRow = one<ListRow>(q.list, listId);
    const createdRows = tx(() => {
      const basePos = nextTaskPosition(listId);
      const rows = parsed.map((item, i) => {
        const ts = base + (parsed.length - 1 - i);
        const pos = basePos + (parsed.length - 1 - i) * 1024;
        const { lastInsertRowid } = insert.run(
          listId,
          item.title,
          pos,
          item.dueDate,
          item.dueTime,
          item.dueTz,
          item.priority,
          item.recurrence ? JSON.stringify(item.recurrence) : null,
          item.assignedTo,
          item.notes,
          user.id,
          user.tokenId,
          user.tokenName,
          ts,
          ts,
        );
        const taskId = Number(lastInsertRowid);
        if (item.subtasks.length > 0) replaceSubtasksForTask(taskId, item.subtasks, ts);
        if (item.reminders.length > 0) replaceRemindersForTask(taskId, user.id, item.dueDate, item.dueTime, item.dueTz, item.reminders, ts);
        return getTask(taskId);
      });
      if (idempotencyKey) {
        const mcpResult = toMcpTasks(rows, new Map([[listId, listRow?.name ?? ""]]), user.id);
        db.prepare("INSERT OR IGNORE INTO mcp_idempotency_keys (op_key, user_id, response_json, created_at) VALUES (?, ?, ?, ?)")
          .run(idempotencyKey, user.id, JSON.stringify(mcpResult), base);
      }
      return rows;
    });
    if (createdRows.length === 1) {
      broadcastTaskRow(listId, createdRows[0]!);
    } else {
      broadcastTaskRows(listId, createdRows);
    }
    if (listRow && createdRows.length === 1) {
      notifyListPush(listId, user.id, { action: "added to", listName: listRow.name, body: createdRows[0]!.title });
    }
    return { tasks: toMcpTasks(createdRows, new Map([[listId, listRow?.name ?? ""]]), user.id), deduplicated: false };
  },

  updateTask(user, input) {
    const now = Date.now();
    const { existing, updatedRow, nextRow, task, movedFrom } = tx(() => applySingleTaskUpdate(user, input, now));
    const rowsToSend = nextRow ? [updatedRow, nextRow] : [updatedRow];
    if (movedFrom !== null) {
      const oldMembers = memberIds(movedFrom);
      const newMembers = memberIds(task.listId);
      const newSet = new Set(newMembers);
      const removedFor = oldMembers.filter((uid) => !newSet.has(uid));
      if (removedFor.length > 0) sendTo(removedFor, "task-removed", { taskId: task.id, listId: movedFrom });
      if (rowsToSend.length === 1) broadcastTaskRow(task.listId, updatedRow, newMembers);
      else broadcastTaskRows(task.listId, rowsToSend, newMembers);
    } else {
      if (rowsToSend.length === 1) broadcastTaskRow(task.listId, updatedRow);
      else broadcastTaskRows(task.listId, rowsToSend);
    }
    const listRow = one<ListRow>(q.list, task.listId);
    if (!existing.done && task.done && listRow) {
      notifyListPush(task.listId, user.id, { action: "completed in", listName: listRow.name, body: task.title });
    }
    return toMcpTasks([updatedRow], new Map([[task.listId, listRow?.name ?? ""]]), user.id)[0]!;
  },

  updateTasks(user, updates) {
    const now = Date.now();
    const applied = tx(() => updates.map((u, i) => applySingleTaskUpdate(user, u, now + i)));
    const listNames = new Map<number, string>();
    const byList = new Map<number, TaskRow[]>();
    for (const item of applied) {
      if (!listNames.has(item.task.listId)) {
        listNames.set(item.task.listId, one<ListRow>(q.list, item.task.listId)?.name ?? "");
      }
      const rowsForItem = item.nextRow ? [item.updatedRow, item.nextRow] : [item.updatedRow];
      if (item.movedFrom !== null) {
        const oldMembers = memberIds(item.movedFrom);
        const newMembers = memberIds(item.task.listId);
        const newSet = new Set(newMembers);
        const removedFor = oldMembers.filter((uid) => !newSet.has(uid));
        if (removedFor.length > 0) sendTo(removedFor, "task-removed", { taskId: item.task.id, listId: item.movedFrom });
        if (rowsForItem.length === 1) broadcastTaskRow(item.task.listId, item.updatedRow, newMembers);
        else broadcastTaskRows(item.task.listId, rowsForItem, newMembers);
      } else {
        const arr = byList.get(item.task.listId) ?? [];
        arr.push(...rowsForItem);
        byList.set(item.task.listId, arr);
      }
    }
    for (const [lid, listRows] of byList) {
      if (listRows.length === 1) broadcastTaskRow(lid, listRows[0]!);
      else broadcastTaskRows(lid, listRows);
    }
    return toMcpTasks(applied.map((a) => a.updatedRow), listNames, user.id);
  },

  deleteTask(user, taskId) {
    const existing = getTask(taskId);
    requireCan(user, existing.list_id, "edit-tasks");
    const now = Date.now();
    db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?").run(now, now, existing.id);
    broadcast(existing.list_id, "task-removed", { taskId: existing.id, listId: existing.list_id });
    return {
      deleted: true,
      taskId: existing.id,
      listId: existing.list_id,
      title: existing.title,
      undo: { tool: "restore_task", arguments: { taskId: existing.id } },
      restoreHint: `Soft-deleted. Call restore_task with taskId ${existing.id} within 24 hours to undo.`,
    };
  },

  deleteTasks(user, taskIds) {
    const now = Date.now();
    const byList = tx(() => {
      const grouped = new Map<number, number[]>();
      const stmt = db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?");
      for (const id of taskIds) {
        const existing = getTask(id);
        requireCan(user, existing.list_id, "edit-tasks");
        stmt.run(now, now, existing.id);
        const arr = grouped.get(existing.list_id) ?? [];
        arr.push(existing.id);
        grouped.set(existing.list_id, arr);
      }
      return grouped;
    });
    for (const [listId, ids] of byList) {
      if (ids.length === 1) broadcast(listId, "task-removed", { taskId: ids[0]!, listId });
      else broadcast(listId, "tasks-removed", { listId, taskIds: ids });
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
    requireCan(user, existing.list_id, "edit-tasks");
    if (existing.deleted_at === null) throw new HttpError(409, "Task is not deleted");
    const now = Date.now();
    db.prepare("UPDATE tasks SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, existing.id);
    const restoredRow = getTask(existing.id);
    broadcastTaskRow(restoredRow.list_id, restoredRow);
    const listRow = one<ListRow>(q.list, restoredRow.list_id);
    return toMcpTasks([restoredRow], new Map([[restoredRow.list_id, listRow?.name ?? ""]]), user.id)[0]!;
  },

  uncheckAllTasks(user, listId) {
    requireCan(user, listId, "edit-tasks");
    const now = Date.now();
    const rows = tx(() => {
      const ids = all<{ id: number }>(
        db.prepare("SELECT id FROM tasks WHERE list_id = ? AND done = 1 AND deleted_at IS NULL"),
        listId,
      ).map((r) => r.id);
      if (ids.length === 0) return [];
      db.prepare("UPDATE tasks SET done = 0, completed_by = NULL, updated_at = ? WHERE list_id = ? AND done = 1 AND deleted_at IS NULL")
        .run(now, listId);
      return ids.map((id) => getTask(id));
    });
    if (rows.length > 0) broadcastTaskRows(listId, rows);
    const listRow = one<ListRow>(q.list, listId);
    const mcpTasks = toMcpTasks(rows, new Map([[listId, listRow?.name ?? ""]]), user.id);
    return { listId, count: mcpTasks.length, tasks: mcpTasks };
  },

  clearCompleted(user, listId) {
    requireCan(user, listId, "edit-tasks");
    const now = Date.now();
    const taskIds = tx(() => {
      const rows = all<{ id: number }>(
        db.prepare("SELECT id FROM tasks WHERE list_id = ? AND done = 1 AND deleted_at IS NULL"),
        listId,
      );
      if (rows.length > 0) {
        db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE list_id = ? AND done = 1 AND deleted_at IS NULL")
          .run(now, now, listId);
      }
      return rows.map((r) => r.id);
    });
    if (taskIds.length > 0) broadcast(listId, "tasks-removed", { listId, taskIds });
    return {
      listId,
      count: taskIds.length,
      taskIds,
      restoreHint:
        taskIds.length > 0
          ? `Soft-deleted ${taskIds.length} completed task(s). Call restore_task with any taskId within 24 hours to undo.`
          : "No completed tasks to clear.",
    };
  },

  createList(user, input) {
    if (user.allowedListIds !== null) {
      throw new HttpError(403, "This token is restricted to specific lists and cannot create new lists");
    }
    const name = text(input.name, "Name", 100);
    const icon = input.icon === undefined ? null : parseIcon(input.icon);
    const color = input.color === undefined ? null : parseColor(input.color);
    const id = createList(user.id, name, icon, color);
    const list = getList(id, user.id);
    broadcast(list.id, "list", { list, tasks: [] });
    return buildMcpListSummary(user.id, list.id);
  },

  renameList(user, { listId, name: rawName }) {
    requireCan(user, listId, "edit-settings");
    const name = text(rawName, "Name", 100);
    db.prepare("UPDATE lists SET name = ? WHERE id = ?").run(name, listId);
    broadcast(listId, "list", { list: getList(listId) });
    return buildMcpListSummary(user.id, listId);
  },

  updateList(user, input) {
    const sharedEdit = input.name !== undefined || input.icon !== undefined || input.color !== undefined;
    requireCan(user, input.listId, sharedEdit ? "edit-settings" : "view");
    const sets: string[] = [];
    const values: (string | null)[] = [];
    if (input.name !== undefined) {
      sets.push("name = ?");
      values.push(text(input.name, "Name", 100));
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
      db.prepare(`UPDATE lists SET ${sets.join(", ")} WHERE id = ?`).run(...values, input.listId);
      broadcast(input.listId, "list", { list: getList(input.listId) });
    }
    if (input.archived !== undefined || input.muted !== undefined) {
      const current = prefsOf(user.id, input.listId);
      const completed: CompletedMode | null = current.completed ?? null;
      const muted = input.muted !== undefined ? input.muted : Boolean(current.muted);
      const archived = input.archived !== undefined ? input.archived : Boolean(current.archived);
      const push = Boolean(current.push);
      const next: ListPrefs = {
        ...(completed ? { completed } : {}),
        ...(muted ? { muted: true } : {}),
        ...(archived ? { archived: true } : {}),
        ...(push ? { push: true } : {}),
      };
      if (completed === null && !muted && !archived && !push) {
        q.deletePrefs.run(user.id, input.listId);
      } else {
        q.upsertPrefs.run(user.id, input.listId, completed, muted ? 1 : 0, archived ? 1 : 0, push ? 1 : 0);
      }
      sendTo([user.id], "prefs", { listId: input.listId, prefs: next });
    }
    return buildMcpListSummary(user.id, input.listId);
  },

  listPeople(user, { excludeListId }) {
    const exclude = excludeListId !== undefined && can(user, excludeListId, "view") ? excludeListId : -1;
    type Row = ProfileRow & { sharedLists: number };
    const rows = all<Row>(q.people, user.id, exclude);
    return rows.map((r) => ({
      ...toMcpPerson(toProfile(r)),
      sharedLists: r.sharedLists,
    }));
  },

  shareList(user, input) {
    requireCan(user, input.listId, "invite");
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
    addListMember(input.listId, invitee.id);
    const list = getList(input.listId, user.id);
    broadcast(input.listId, "list", { list });
    sendTo([invitee.id], "list", { list: getList(input.listId, invitee.id), tasks: tasksOf(input.listId) });
    return buildMcpListSummary(user.id, input.listId);
  },

  getInviteLink(user, listId, origin) {
    requireCan(user, listId, "invite");
    const row = one<{ token: string }>(q.inviteForList, listId);
    const token = row?.token ?? null;
    return {
      listId,
      token,
      inviteUrl: token ? `${origin}/join/${token}` : null,
    };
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
    const body = await readFile(file);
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

const server = createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url ?? "/", "http://x");
  try {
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
      return await dispatchMcpRequest(req, res, principal, mcpService, { origin, resourceMetadataUrl });
    }
    if (!pathname.startsWith("/api/")) return await serveStatic(res, pathname);
    for (const r of routes) {
      const match = r.method === req.method ? r.regex.exec(pathname) : null;
      if (!match) continue;
      if (req.method !== "GET" && req.method !== "HEAD" && (req.headers["content-type"] ?? "").startsWith("application/json")) {
        prereadBodies.set(req, await parseJsonBody(req));
      }
      const user = currentUser(req);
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
      json(res, status, { error: msg }, err instanceof HttpError ? err.headers : undefined);
    }
  }
});

const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isMain) {
  server.listen(PORT, () => {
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
