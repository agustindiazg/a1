import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { join, normalize, extname } from "node:path";
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type BinaryLike } from "node:crypto";
import { promisify } from "node:util";
import { db, tx, one, all, type ApiTokenRow, type ListPrefsRow, type ListRow, type TaskRow, type UserRow } from "./db.ts";
import { getVapidPublicKey, notifyListPush } from "./push.ts";
import { DEFAULT_LIST_PREFS } from "../shared/types.ts";
import type {
  ApiToken, CompletedMode, InvitePreview, List, ListPrefs, ServerEventName, ServerEvents, Snapshot, Task, UserSearchResponse, UserSearchResult,
} from "../shared/types.ts";

const scrypt = promisify(scryptCb) as (password: BinaryLike, salt: BinaryLike, keylen: number) => Promise<Buffer>;
const PORT = Number(process.env.PORT ?? 3000);
const STATIC_DIR = join(import.meta.dirname, "..", "dist");
const SESSION_DAYS = 30;

type SessionUser = { id: number; username: string; guest: boolean; token: string };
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

function clientIp(req: IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) return fwd.split(",")[0]!.trim();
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
  const secure = req.headers["x-forwarded-proto"] === "https" || process.env.NODE_ENV === "production";
  return `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function currentUser(req: IncomingMessage): SessionUser | null {
  const token = parseCookies(req.headers.cookie).sid;
  if (token) {
    const row = one<{ id: number; username: string; is_guest: 0 | 1; created_at: number }>(
      db.prepare("SELECT u.id, u.username, u.is_guest, s.created_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?"),
      token,
    );
    if (row) {
      if (Date.now() - row.created_at > SESSION_DAYS * 864e5) {
        db.prepare("DELETE FROM sessions WHERE token = ?").run(token);
      } else {
        return { id: row.id, username: row.username, guest: row.is_guest === 1, token };
      }
    }
  }
  const authHeader = req.headers.authorization;
  if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const raw = authHeader.slice(7).trim();
    if (!raw) return null;
    const row = one<{ token_id: number; id: number; username: string; is_guest: 0 | 1 }>(
      db.prepare(`
        SELECT t.id AS token_id, u.id, u.username, u.is_guest
        FROM api_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = ?`),
      sha256Hex(raw),
    );
    if (!row) return null;
    db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?").run(Date.now(), row.token_id);
    return { id: row.id, username: row.username, guest: row.is_guest === 1, token: "" };
  }
  return null;
}

// ---------- data access ----------

const q = {
  // Single-query bulk snapshot helpers (no N+1 per list).
  stateLists: db.prepare(`
    SELECT l.id, l.name, l.owner_id, l.created_at, m.position, m.last_seen_at
    FROM lists l JOIN list_members m ON m.list_id = l.id
    WHERE m.user_id = ?
    ORDER BY m.position ASC, l.created_at ASC`),
  stateMembers: db.prepare(`
    SELECT m.list_id, u.id, u.username
    FROM list_members my
    JOIN list_members m ON m.list_id = my.list_id
    JOIN users u ON u.id = m.user_id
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
  members: db.prepare("SELECT u.id, u.username FROM list_members m JOIN users u ON u.id = m.user_id WHERE m.list_id = ? ORDER BY u.username"),
  memberIds: db.prepare("SELECT user_id FROM list_members WHERE list_id = ?"),
  isMember: db.prepare("SELECT 1 FROM list_members WHERE list_id = ? AND user_id = ?"),
  tasksForList: db.prepare("SELECT * FROM tasks WHERE list_id = ? AND deleted_at IS NULL ORDER BY position DESC, created_at DESC"),
  task: db.prepare("SELECT * FROM tasks WHERE id = ? AND deleted_at IS NULL"),
  taskAny: db.prepare("SELECT * FROM tasks WHERE id = ?"),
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
    SELECT u.id, u.username, COUNT(*) AS sharedLists, MAX(MAX(me.joined_at, them.joined_at)) AS recent
    FROM list_members me
    JOIN list_members them ON them.list_id = me.list_id AND them.user_id != me.user_id
    JOIN users u ON u.id = them.user_id
    WHERE me.user_id = ?1
      AND u.id NOT IN (SELECT user_id FROM list_members WHERE list_id = ?2)
    GROUP BY u.id
    ORDER BY recent DESC, u.username
    LIMIT 8`),
  // Username search for ?1: fuzzy substring (?2 = "%frag%", ?3 = "frag%") only on people you already
  // share a list with, plus exact (case-insensitive) match (?4 = "frag") for strangers so nobody can
  // enumerate usernames across the platform.
  searchUsers: db.prepare(`
    SELECT u.id, u.username,
      (SELECT COUNT(*) FROM list_members me JOIN list_members them ON them.list_id = me.list_id
       WHERE me.user_id = ?1 AND them.user_id = u.id) AS sharedLists
    FROM users u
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
  tokensForUser: db.prepare("SELECT * FROM api_tokens WHERE user_id = ? ORDER BY created_at DESC"),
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
    completed: row.completed,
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
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

function prefsOf(userId: number, listId: number): ListPrefs {
  const row = one<ListPrefsRow>(q.prefs, userId, listId);
  return row ? formatPrefs(row) : { ...DEFAULT_LIST_PREFS };
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, "\\$&");
}

function toTask(t: TaskRow): Task {
  return {
    id: t.id, listId: t.list_id, title: t.title, done: t.done === 1, position: t.position, dueDate: t.due_date,
    assignedTo: t.assigned_to, notes: t.notes,
    createdBy: t.created_by, completedBy: t.completed_by, createdAt: t.created_at, updatedAt: t.updated_at,
  };
}

function getList(id: number, forUserId?: number): List {
  const l = one<ListRow>(q.list, id);
  if (!l) throw new HttpError(404, "List not found");
  const members = all<{ id: number; username: string }>(q.members, id).map(({ id, username }) => ({ id, username }));
  const posRow = forUserId === undefined ? undefined : one<{ position: number }>(q.listPosition, id, forUserId);
  return { id: l.id, name: l.name, ownerId: l.owner_id, position: posRow?.position ?? l.created_at, members };
}

function nextListPosition(userId: number): number {
  const maxPos = one<{ maxPos: number }>(q.maxListPosition, userId)?.maxPos ?? 0;
  return Math.max(maxPos + 1024, Date.now());
}

function nextTaskPosition(listId: number): number {
  const maxPos = one<{ maxPos: number }>(q.maxTaskPosition, listId)?.maxPos ?? 0;
  return Math.max(maxPos + 1024, Date.now());
}

function tasksOf(listId: number): Task[] {
  return all<TaskRow>(q.tasksForList, listId).map(toTask);
}

function getTask(id: number): TaskRow {
  const t = one<TaskRow>(q.task, id);
  if (!t) throw new HttpError(404, "Task not found");
  return t;
}

function memberIds(listId: number): number[] {
  return all<{ user_id: number }>(q.memberIds, listId).map((r) => r.user_id);
}

function requireMember(listId: number, user: SessionUser): void {
  if (!q.isMember.get(listId, user.id)) throw new HttpError(404, "List not found");
}

function addListMember(listId: number, userId: number): void {
  const now = Date.now();
  q.addMember.run(listId, userId, now, nextListPosition(userId), now);
}

function createList(userId: number, name: string): number {
  return tx(() => {
    const now = Date.now();
    const { lastInsertRowid } = db.prepare("INSERT INTO lists (name, owner_id, created_at) VALUES (?, ?, ?)").run(name, userId, now);
    const id = Number(lastInsertRowid);
    q.addMember.run(id, userId, now, nextListPosition(userId), now);
    return id;
  });
}

// ---------- realtime (Server-Sent Events) ----------
// In-memory fan-out with per-user sequence buffer for Last-Event-ID replay.

type Stream = { res: ServerResponse; token: string };
type BufferedEvent = { seq: number; payload: string };
const streams = new Map<number, Set<Stream>>();
const eventHistory = new Map<number, BufferedEvent[]>();
const HISTORY_LIMIT = 100;
let eventSeq = 0;

function sendTo<K extends ServerEventName>(userIds: number[], type: K, data: ServerEvents[K]): void {
  const seq = ++eventSeq;
  const payload = `id: ${seq}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const uid of userIds) {
    const hist = eventHistory.get(uid) ?? [];
    hist.push({ seq, payload });
    if (hist.length > HISTORY_LIMIT) hist.splice(0, hist.length - HISTORY_LIMIT);
    eventHistory.set(uid, hist);
    for (const s of streams.get(uid) ?? []) s.res.write(payload);
  }
}

function broadcast<K extends ServerEventName>(listId: number, type: K, data: ServerEvents[K]): void {
  sendTo(memberIds(listId), type, data);
}

function peersOf(userId: number): number[] {
  return all<{ user_id: number }>(q.peerIds, userId, userId).map((r) => r.user_id);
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
    for (const ev of hist) if (ev.seq > lastId) res.write(ev.payload);
  }
  const entry: Stream = { res, token: user.token };
  const wasOnline = (streams.get(user.id)?.size ?? 0) > 0;
  const set = streams.get(user.id) ?? new Set<Stream>();
  streams.set(user.id, set.add(entry));
  if (!wasOnline) {
    const peers = peersOf(user.id);
    if (peers.length > 0) sendTo(peers, "presence", { userId: user.id, online: true });
  }
  const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
  req.on("close", () => {
    clearInterval(ping);
    set.delete(entry);
    if (set.size === 0) {
      streams.delete(user.id);
      const peers = peersOf(user.id);
      if (peers.length > 0) sendTo(peers, "presence", { userId: user.id, online: false });
    }
  });
}

// ---------- http plumbing ----------

function json(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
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

// ---------- routes ----------

type Route = { method: string; regex: RegExp; handler: Handler; auth: boolean };
const routes: Route[] = [];

function route(method: string, pattern: string, handler: Handler, { auth = true } = {}): void {
  const regex = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, name: string) => `(?<${name}>${name === "token" ? "[a-zA-Z0-9_-]+" : "\\d+"})`)}$`);
  routes.push({ method, regex, handler, auth });
}

function startSession(req: IncomingMessage, res: ServerResponse, userId: number): void {
  const token = randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES (?, ?, ?)").run(token, userId, Date.now());
  json(res, 200, { ok: true }, { "Set-Cookie": sessionCookie(req, token, SESSION_DAYS * 86400) });
}

route("POST", "/api/signup", async (req, res) => {
  checkRateLimit(`signup:ip:${clientIp(req)}`, 50, 15 * 60_000);
  const body = await readJson(req);
  const username = text(body.username, "Username", 32);
  if (!/^[a-zA-Z0-9_.-]+$/.test(username)) throw new HttpError(400, "Username may only contain letters, numbers, _ . -");
  if (username.toLowerCase().startsWith(GUEST_PREFIX)) throw new HttpError(400, `Usernames starting with "${GUEST_PREFIX}" are reserved for guests`);
  if (typeof body.password !== "string" || body.password.length < 8) throw new HttpError(400, "Password must be at least 8 characters");
  if (q.userByName.get(username)) throw new HttpError(409, "Username is taken");
  const hash = await hashPassword(body.password);
  const { lastInsertRowid } = db.prepare("INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)").run(username, hash, Date.now());
  const userId = Number(lastInsertRowid);
  createList(userId, "My tasks");
  startSession(req, res, userId);
}, { auth: false });

// One-click guest account: a random guest_xxxxxxxx user with no password, signed in right away.
// It's a normal user otherwise (can share, be invited), so it can be upgraded later in place.
const GUEST_PREFIX = "guest_";
const WELCOME_TASKS = [
  "Check me off ✓",
  "Right-click (or long-press) a list in the sidebar for options",
  "Share a list: open it and press Share",
];

route("POST", "/api/guest", (req, res) => {
  const userId = tx(() => {
    let username = "";
    do username = GUEST_PREFIX + randomBytes(4).toString("hex");
    while (q.userByName.get(username));
    const now = Date.now();
    const { lastInsertRowid } = db
      .prepare("INSERT INTO users (username, password_hash, is_guest, created_at) VALUES (?, '', 1, ?)")
      .run(username, now);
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
  const row = one<UserRow>(q.userByName, rawUsername);
  if (!row || !(await verifyPassword(String(body.password ?? ""), row.password_hash))) {
    throw new HttpError(401, "Wrong username or password");
  }
  startSession(req, res, row.id);
}, { auth: false });

route("POST", "/api/logout", (req, res, { user }) => {
  db.prepare("DELETE FROM sessions WHERE token = ?").run(user.token);
  for (const s of streams.get(user.id) ?? []) if (s.token === user.token) s.res.end();
  json(res, 200, { ok: true }, { "Set-Cookie": sessionCookie(req, "", 0) });
});

// Full snapshot: loaded on start and after reconnect using 3 JOIN queries (no N+1).
route("GET", "/api/state", (_req, res, { user }) => {
  const listRows = all<ListRow & { position: number; last_seen_at: number }>(q.stateLists, user.id);
  const membersByList = new Map<number, { id: number; username: string }[]>();
  const users: Record<number, string> = { [user.id]: user.username };
  for (const m of all<{ list_id: number; id: number; username: string }>(q.stateMembers, user.id)) {
    const arr = membersByList.get(m.list_id) ?? [];
    arr.push({ id: m.id, username: m.username });
    membersByList.set(m.list_id, arr);
    users[m.id] = m.username;
  }
  const lists: List[] = listRows.map((l) => ({
    id: l.id,
    name: l.name,
    ownerId: l.owner_id,
    position: l.position,
    members: membersByList.get(l.id) ?? [],
  }));
  const tasks = all<TaskRow>(q.stateTasks, user.id).map(toTask);
  // Resolve historical usernames (e.g. former members referenced by createdBy/completedBy/assignedTo).
  const missingIds = new Set<number>();
  for (const t of tasks) {
    for (const uid of [t.createdBy, t.completedBy, t.assignedTo]) {
      if (uid !== null && !(uid in users)) missingIds.add(uid);
    }
  }
  if (missingIds.size > 0) {
    const placeholders = [...missingIds].map(() => "?").join(",");
    for (const u of all<{ id: number; username: string }>(
      db.prepare(`SELECT id, username FROM users WHERE id IN (${placeholders})`),
      ...missingIds,
    )) {
      users[u.id] = u.username;
    }
  }
  const lastSeen: Record<number, number> = Object.fromEntries(listRows.map((l) => [l.id, l.last_seen_at]));
  const onlineUserIds = peersOf(user.id).filter((uid) => (streams.get(uid)?.size ?? 0) > 0);
  const snapshot: Snapshot = {
    user: { id: user.id, username: user.username, guest: user.guest },
    lists,
    tasks,
    prefs: Object.fromEntries(all<ListPrefsRow>(q.prefsForUser, user.id).map((p) => [p.list_id, formatPrefs(p)])),
    users,
    lastSeen,
    onlineUserIds,
  };
  json(res, 200, snapshot);
});

// ---------- personal API tokens & Web Push ----------

route("GET", "/api/tokens", (_req, res, { user }) => {
  const tokens = all<ApiTokenRow>(q.tokensForUser, user.id).map(toApiToken);
  json(res, 200, { tokens });
});

route("POST", "/api/tokens", async (req, res, { user }) => {
  const existingCount = all<ApiTokenRow>(q.tokensForUser, user.id).length;
  if (existingCount >= 20) throw new HttpError(400, "Maximum of 20 API tokens per account");
  const name = text((await readJson(req)).name, "Name", 64);
  const secret = `a1_${randomBytes(24).toString("base64url")}`;
  const prefix = secret.slice(0, 11);
  const now = Date.now();
  const { lastInsertRowid } = db
    .prepare("INSERT INTO api_tokens (user_id, name, prefix, token_hash, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(user.id, name, prefix, sha256Hex(secret), now);
  const row = one<ApiTokenRow>(db.prepare("SELECT * FROM api_tokens WHERE id = ?"), Number(lastInsertRowid))!;
  json(res, 201, { token: toApiToken(row), secret });
});

route("DELETE", "/api/tokens/:id", (_req, res, { user, params }) => {
  const id = Number(params.id);
  const resDel = db.prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ?").run(id, user.id);
  if (resDel.changes === 0) throw new HttpError(404, "Token not found");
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
  const exclude = Number.isInteger(listId) && q.isMember.get(listId, user.id) ? listId : -1;
  const rows = fragment
    ? all<UserSearchResult>(q.searchUsers, user.id, `%${escapeLike(fragment)}%`, `${escapeLike(fragment)}%`, fragment)
    : all<UserSearchResult>(q.people, user.id, exclude);
  const body: UserSearchResponse = { users: rows.map(({ id, username, sharedLists }) => ({ id, username, sharedLists })) };
  json(res, 200, body);
});

route("GET", "/api/events", (req, res, { user }) => openStream(req, res, user));

route("POST", "/api/lists", async (req, res, { user }) => {
  const name = text((await readJson(req)).name, "Name", 100);
  const list = getList(createList(user.id, name), user.id);
  broadcast(list.id, "list", { list, tasks: [] });
  json(res, 201, list);
});

route("PATCH", "/api/lists/order", async (req, res, { user }) => {
  const body = await readJson(req);
  if (!Array.isArray(body.listIds) || body.listIds.length === 0) throw new HttpError(400, "listIds array is required");
  const ids = body.listIds.map(Number);
  if (ids.some((id) => !Number.isInteger(id))) throw new HttpError(400, "Invalid listId");
  const update = db.prepare("UPDATE list_members SET position = ? WHERE list_id = ? AND user_id = ?");
  tx(() => {
    ids.forEach((id, i) => {
      update.run((i + 1) * 1024, id, user.id);
    });
  });
  sendTo([user.id], "lists-order", { listIds: ids });
  json(res, 200, { ok: true });
});

route("PATCH", "/api/lists/:id", async (req, res, { user, params }) => {
  const id = Number(params.id);
  requireMember(id, user);
  const name = text((await readJson(req)).name, "Name", 100);
  db.prepare("UPDATE lists SET name = ? WHERE id = ?").run(name, id);
  const list = getList(id);
  broadcast(id, "list", { list });
  json(res, 200, list);
});

route("DELETE", "/api/lists/:id", (_req, res, { user, params }) => {
  const id = Number(params.id);
  requireMember(id, user);
  if (getList(id).ownerId !== user.id) throw new HttpError(403, "Only the owner can delete this list");
  const members = memberIds(id);
  db.prepare("DELETE FROM lists WHERE id = ?").run(id);
  sendTo(members, "list-removed", { listId: id });
  json(res, 204);
});

route("POST", "/api/lists/:id/members", async (req, res, { user, params }) => {
  const id = Number(params.id);
  requireMember(id, user);
  const username = text((await readJson(req)).username, "Username", 32);
  const invitee = one<UserRow>(q.userByName, username);
  if (!invitee) throw new HttpError(404, `No user named "${username}"`);
  addListMember(id, invitee.id);
  const list = getList(id, user.id);
  broadcast(id, "list", { list });
  // The new member also needs the list's existing tasks.
  sendTo([invitee.id], "list", { list: getList(id, invitee.id), tasks: tasksOf(id) });
  json(res, 200, list);
});

route("GET", "/api/lists/:id/invite", (_req, res, { user, params }) => {
  const id = Number(params.id);
  requireMember(id, user);
  const row = one<{ token: string }>(q.inviteForList, id);
  json(res, 200, { token: row?.token ?? null });
});

route("POST", "/api/lists/:id/invite", (_req, res, { user, params }) => {
  const id = Number(params.id);
  requireMember(id, user);
  if (getList(id).ownerId !== user.id) throw new HttpError(403, "Only the owner can manage invite links");
  const token = randomBytes(18).toString("base64url");
  q.upsertInvite.run(id, token, user.id, Date.now());
  json(res, 200, { token });
});

route("DELETE", "/api/lists/:id/invite", (_req, res, { user, params }) => {
  const id = Number(params.id);
  requireMember(id, user);
  if (getList(id).ownerId !== user.id) throw new HttpError(403, "Only the owner can manage invite links");
  q.deleteInvite.run(id);
  json(res, 204);
});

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
});

route("PATCH", "/api/lists/:id/owner", async (req, res, { user, params }) => {
  const id = Number(params.id);
  requireMember(id, user);
  const current = getList(id);
  if (current.ownerId !== user.id) throw new HttpError(403, "Only the owner can transfer ownership");
  const nextOwnerId = Number((await readJson(req)).userId);
  if (!Number.isInteger(nextOwnerId) || nextOwnerId === user.id || !q.isMember.get(id, nextOwnerId)) {
    throw new HttpError(400, "New owner must be another member of this list");
  }
  db.prepare("UPDATE lists SET owner_id = ? WHERE id = ?").run(nextOwnerId, id);
  const list = getList(id);
  broadcast(id, "list", { list });
  json(res, 200, list);
});

route("DELETE", "/api/lists/:id/members/:userId", (_req, res, { user, params, query }) => {
  const id = Number(params.id);
  const target = Number(params.userId);
  requireMember(id, user);
  const { ownerId } = getList(id);
  const transferParam = query.get("transferTo");
  if (target === ownerId) {
    if (user.id !== ownerId || !transferParam) {
      throw new HttpError(400, "The owner can't leave their own list without transferring ownership");
    }
    const nextOwnerId = Number(transferParam);
    if (!Number.isInteger(nextOwnerId) || nextOwnerId === ownerId || !q.isMember.get(id, nextOwnerId)) {
      throw new HttpError(400, "New owner must be another member of this list");
    }
    const cleared = tx(() => {
      const ids = all<{ id: number }>(
        db.prepare("SELECT id FROM tasks WHERE list_id = ? AND assigned_to = ? AND deleted_at IS NULL"),
        id,
        target,
      ).map((r) => r.id);
      if (ids.length > 0) {
        db.prepare("UPDATE tasks SET assigned_to = NULL, updated_at = ? WHERE list_id = ? AND assigned_to = ? AND deleted_at IS NULL")
          .run(Date.now(), id, target);
      }
      db.prepare("UPDATE lists SET owner_id = ? WHERE id = ?").run(nextOwnerId, id);
      db.prepare("DELETE FROM list_members WHERE list_id = ? AND user_id = ?").run(id, target);
      q.deletePrefs.run(target, id);
      return ids.map((tid) => toTask(getTask(tid)));
    });
    sendTo([target], "list-removed", { listId: id });
    broadcast(id, "list", { list: getList(id) });
    if (cleared.length > 0) broadcast(id, "tasks-batch", { listId: id, tasks: cleared });
    return json(res, 204);
  }
  if (target !== user.id && ownerId !== user.id) throw new HttpError(403, "Only the owner can remove other members");
  const clearedTasks = tx(() => {
    const ids = all<{ id: number }>(
      db.prepare("SELECT id FROM tasks WHERE list_id = ? AND assigned_to = ? AND deleted_at IS NULL"),
      id,
      target,
    ).map((r) => r.id);
    if (ids.length > 0) {
      db.prepare("UPDATE tasks SET assigned_to = NULL, updated_at = ? WHERE list_id = ? AND assigned_to = ? AND deleted_at IS NULL")
        .run(Date.now(), id, target);
    }
    db.prepare("DELETE FROM list_members WHERE list_id = ? AND user_id = ?").run(id, target);
    q.deletePrefs.run(target, id); // Prefs are dropped on leave/removal, so a re-invite starts from the defaults.
    return ids.map((tid) => toTask(getTask(tid)));
  });
  sendTo([target], "list-removed", { listId: id });
  broadcast(id, "list", { list: getList(id) });
  if (clearedTasks.length > 0) broadcast(id, "tasks-batch", { listId: id, tasks: clearedTasks });
  json(res, 204);
});

route("POST", "/api/lists/:id/seen", (_req, res, { user, params }) => {
  const listId = Number(params.id);
  requireMember(listId, user);
  const lastSeenAt = Date.now();
  q.markSeen.run(lastSeenAt, listId, user.id);
  sendTo([user.id], "list-seen", { listId, lastSeenAt });
  json(res, 200, { lastSeenAt });
});

route("PATCH", "/api/lists/:id/prefs", async (req, res, { user, params }) => {
  const listId = Number(params.id);
  requireMember(listId, user);
  const body = await readJson(req);
  const current = prefsOf(user.id, listId);
  let changed = false;
  let completed = current.completed;
  let muted = Boolean(current.muted);
  let archived = Boolean(current.archived);
  let push = Boolean(current.push);
  if (body.completed !== undefined) {
    if (!COMPLETED_MODES.includes(body.completed as CompletedMode)) {
      throw new HttpError(400, `completed must be one of: ${COMPLETED_MODES.join(", ")}`);
    }
    completed = body.completed as CompletedMode;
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
    completed,
    ...(muted ? { muted: true } : {}),
    ...(archived ? { archived: true } : {}),
    ...(push ? { push: true } : {}),
  };
  if (changed) {
    q.upsertPrefs.run(user.id, listId, completed, muted ? 1 : 0, archived ? 1 : 0, push ? 1 : 0);
    sendTo([user.id], "prefs", { listId, prefs: next });
  }
  json(res, 200, next);
});

route("POST", "/api/lists/:id/tasks", async (req, res, { user, params }) => {
  const listId = Number(params.id);
  requireMember(listId, user);
  const body = await readJson(req);
  const clientOpId = typeof body.clientOpId === "string" && body.clientOpId.trim() ? body.clientOpId.trim().slice(0, 64) : null;
  if (clientOpId) {
    const seen = one<{ task_id: number }>(q.idempotency, user.id, clientOpId);
    if (seen) {
      const existing = one<TaskRow>(q.taskAny, seen.task_id);
      if (existing) return json(res, 200, toTask(existing));
    }
  }
  const title = text(body.title, "Title");
  const dueDate = body.dueDate === undefined ? null : parseDueDate(body.dueDate);
  const assignedTo = body.assignedTo === undefined ? null : parseAssignee(body.assignedTo, listId);
  const notes = body.notes === undefined ? null : parseNotes(body.notes);
  const now = Date.now();
  const task = tx(() => {
    const position = nextTaskPosition(listId);
    const { lastInsertRowid } = db
      .prepare("INSERT INTO tasks (list_id, title, position, due_date, assigned_to, notes, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(listId, title, position, dueDate, assignedTo, notes, user.id, now, now);
    const id = Number(lastInsertRowid);
    if (clientOpId) q.insertIdempotency.run(clientOpId, user.id, id, now);
    return toTask(getTask(id));
  });
  broadcast(listId, "task", { task });
  const listRow = one<ListRow>(q.list, listId);
  if (listRow) {
    notifyListPush(listId, user.id, {
      title: `@${user.username} added to ${listRow.name}`,
      body: task.title,
      listId,
    });
  }
  json(res, 201, task);
});

route("POST", "/api/lists/:id/tasks/bulk", async (req, res, { user, params }) => {
  const listId = Number(params.id);
  requireMember(listId, user);
  const body = await readJson(req);
  if (!Array.isArray(body.titles) || body.titles.length === 0) throw new HttpError(400, "At least one title is required");
  if (body.titles.length > 50) throw new HttpError(400, "At most 50 tasks can be added at once");
  const titles = body.titles.map((raw) => text(raw, "Title"));
  const base = Date.now();
  const insert = db.prepare("INSERT INTO tasks (list_id, title, position, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)");
  const tasks = tx(() => {
    const basePos = nextTaskPosition(listId);
    return titles.map((title, i) => {
      // Preserve pasted top-to-bottom order under position DESC / createdAt DESC sorting.
      const ts = base + (titles.length - 1 - i);
      const pos = basePos + (titles.length - 1 - i) * 1024;
      const { lastInsertRowid } = insert.run(listId, title, pos, user.id, ts, ts);
      return toTask(getTask(Number(lastInsertRowid)));
    });
  });
  broadcast(listId, "tasks-batch", { listId, tasks });
  json(res, 201, { tasks });
});

route("DELETE", "/api/lists/:id/tasks", (_req, res, { user, params, query }) => {
  const listId = Number(params.id);
  requireMember(listId, user);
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
});

route("POST", "/api/lists/:id/uncheck-all", (_req, res, { user, params }) => {
  const listId = Number(params.id);
  requireMember(listId, user);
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
});

route("PATCH", "/api/tasks/:id", async (req, res, { user, params }) => {
  const existing = getTask(Number(params.id));
  requireMember(existing.list_id, user);
  const body = await readJson(req);
  const title = body.title === undefined ? existing.title : text(body.title, "Title");
  const done = body.done === undefined ? existing.done === 1 : body.done === true;
  const completedBy = done ? (existing.done ? existing.completed_by : user.id) : null;
  const dueDate = body.dueDate === undefined ? existing.due_date : parseDueDate(body.dueDate);
  const notes = body.notes === undefined ? existing.notes : parseNotes(body.notes);
  let nextListId = existing.list_id;
  if (body.listId !== undefined) {
    const parsed = Number(body.listId);
    if (!Number.isInteger(parsed)) throw new HttpError(400, "Invalid listId");
    requireMember(parsed, user);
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
  db.prepare(
    "UPDATE tasks SET list_id = ?, title = ?, done = ?, position = ?, due_date = ?, assigned_to = ?, notes = ?, completed_by = ?, updated_at = ? WHERE id = ?",
  ).run(nextListId, title, done ? 1 : 0, position, dueDate, assignedTo, notes, completedBy, now, existing.id);
  const task = toTask(getTask(existing.id));
  if (nextListId !== existing.list_id) {
    const oldMembers = memberIds(existing.list_id);
    const newMembers = memberIds(nextListId);
    const newSet = new Set(newMembers);
    const removedFor = oldMembers.filter((uid) => !newSet.has(uid));
    if (removedFor.length > 0) sendTo(removedFor, "task-removed", { taskId: task.id, listId: existing.list_id });
    sendTo(newMembers, "task", { task });
  } else {
    broadcast(task.listId, "task", { task });
  }
  if (!existing.done && task.done) {
    const listRow = one<ListRow>(q.list, task.listId);
    if (listRow) {
      notifyListPush(task.listId, user.id, {
        title: `@${user.username} completed in ${listRow.name}`,
        body: task.title,
        listId: task.listId,
      });
    }
  }
  json(res, 200, task);
});

route("DELETE", "/api/tasks/:id", (_req, res, { user, params }) => {
  const existing = getTask(Number(params.id));
  requireMember(existing.list_id, user);
  const now = Date.now();
  db.prepare("UPDATE tasks SET deleted_at = ?, updated_at = ? WHERE id = ?").run(now, now, existing.id);
  broadcast(existing.list_id, "task-removed", { taskId: existing.id, listId: existing.list_id });
  json(res, 204);
});

route("POST", "/api/tasks/:id/restore", (_req, res, { user, params }) => {
  const existing = one<TaskRow>(q.taskAny, Number(params.id));
  if (!existing) throw new HttpError(404, "Task not found");
  requireMember(existing.list_id, user);
  if (existing.deleted_at === null) throw new HttpError(409, "Task is not deleted");
  const now = Date.now();
  db.prepare("UPDATE tasks SET deleted_at = NULL, updated_at = ? WHERE id = ?").run(now, existing.id);
  const task = toTask(getTask(existing.id));
  broadcast(task.listId, "task", { task });
  json(res, 200, task);
});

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
    res.writeHead(200, {
      "Content-Type": MIME[extname(file)] ?? "application/octet-stream",
      // Vite fingerprints files in /assets/, so they never change; everything else revalidates.
      "Cache-Control": rel.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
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
    if (!pathname.startsWith("/api/")) return await serveStatic(res, pathname);
    for (const r of routes) {
      const match = r.method === req.method ? r.regex.exec(pathname) : null;
      if (!match) continue;
      const user = currentUser(req);
      if (r.auth && !user) throw new HttpError(401, "Not signed in");
      return await r.handler(req, res, { user: user as SessionUser, params: match.groups ?? {}, query: searchParams });
    }
    throw new HttpError(404, "Not found");
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status === 500) console.error(err);
    if (!res.headersSent) {
      json(res, status, { error: err instanceof HttpError ? err.message : "Internal error" }, err instanceof HttpError ? err.headers : undefined);
    }
  }
});

server.listen(PORT, () => console.log(`Todo server on http://localhost:${PORT}`));
