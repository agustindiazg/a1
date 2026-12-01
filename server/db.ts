import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { TOKEN_SCOPES, type CompletedMode, type InvitePolicy, type ListColor, type ListCover, type StartView } from "../shared/types.ts";

const file = process.env.DATABASE_PATH ?? "data/todo.db";
if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });

export const db = new DatabaseSync(file);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS lists (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS list_members (
    list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (list_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id           INTEGER PRIMARY KEY,
    list_id      INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    title        TEXT NOT NULL,
    done         INTEGER NOT NULL DEFAULT 0,
    created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );

  -- One row per (user, list) the user customized; absent means DEFAULT_LIST_PREFS.
  -- completed IS NULL inherits users.default_completed.
  CREATE TABLE IF NOT EXISTS list_prefs (
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    list_id   INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    completed TEXT CHECK (completed IS NULL OR completed IN ('inline', 'section', 'hide')),
    PRIMARY KEY (user_id, list_id)
  );

  CREATE INDEX IF NOT EXISTS tasks_list ON tasks(list_id);
  CREATE INDEX IF NOT EXISTS members_user ON list_members(user_id);
`);

// ---------- migrations for databases created before a column existed ----------

function hasColumn(table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
}

// list_members.joined_at: when the user joined the list (orders "your people" by recency).
// Existing memberships are backfilled with the list's creation time, the best estimate available.
if (!hasColumn("list_members", "joined_at")) {
  tx(() => {
    db.exec("ALTER TABLE list_members ADD COLUMN joined_at INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE list_members SET joined_at = (SELECT created_at FROM lists WHERE lists.id = list_members.list_id)");
  });
}

// users.is_guest: guest accounts are created with one click and have no password yet
// (password_hash is ""). Upgrading one later keeps the same id, so its lists and tasks stay.
if (!hasColumn("users", "is_guest")) {
  db.exec("ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0");
}

// tasks.deleted_at: soft-delete timestamp so recently deleted tasks can be restored via Undo.
if (!hasColumn("tasks", "deleted_at")) {
  db.exec("ALTER TABLE tasks ADD COLUMN deleted_at INTEGER");
}

// tasks.position: manual ordering within a list (higher appears first, matching created_at DESC).
if (!hasColumn("tasks", "position")) {
  tx(() => {
    db.exec("ALTER TABLE tasks ADD COLUMN position REAL NOT NULL DEFAULT 0");
    db.exec("UPDATE tasks SET position = created_at");
  });
}

// tasks.due_date: optional local date string YYYY-MM-DD (no timezone complexity).
if (!hasColumn("tasks", "due_date")) {
  db.exec("ALTER TABLE tasks ADD COLUMN due_date TEXT");
}
db.exec("CREATE INDEX IF NOT EXISTS tasks_due ON tasks(due_date) WHERE due_date IS NOT NULL AND deleted_at IS NULL");

// list_members.position: per-user sidebar ordering of lists (lower appears first, matching created_at ASC).
if (!hasColumn("list_members", "position")) {
  tx(() => {
    db.exec("ALTER TABLE list_members ADD COLUMN position REAL NOT NULL DEFAULT 0");
    db.exec("UPDATE list_members SET position = (SELECT created_at FROM lists WHERE lists.id = list_members.list_id)");
  });
}

// tasks.assigned_to: optional member responsible for the task in a shared list.
if (!hasColumn("tasks", "assigned_to")) {
  db.exec("ALTER TABLE tasks ADD COLUMN assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL");
}

// tasks.notes: optional multi-line notes/links attached to a task.
if (!hasColumn("tasks", "notes")) {
  db.exec("ALTER TABLE tasks ADD COLUMN notes TEXT");
}

// list_prefs.muted & list_prefs.archived: per-user per-list notification mute and archive flags.
if (!hasColumn("list_prefs", "muted")) {
  db.exec("ALTER TABLE list_prefs ADD COLUMN muted INTEGER NOT NULL DEFAULT 0");
}
if (!hasColumn("list_prefs", "archived")) {
  db.exec("ALTER TABLE list_prefs ADD COLUMN archived INTEGER NOT NULL DEFAULT 0");
}
if (!hasColumn("list_prefs", "push")) {
  db.exec("ALTER TABLE list_prefs ADD COLUMN push INTEGER NOT NULL DEFAULT 0");
}

// list_prefs.completed: make nullable so NULL inherits users.default_completed.
// Older DBs had NOT NULL and wrote 'section' even when only muted/archived/push changed.
const completedCol = (db.prepare("PRAGMA table_info(list_prefs)").all() as { name: string; notnull: number }[]).find(
  (c) => c.name === "completed",
);
if (completedCol && completedCol.notnull === 1) {
  tx(() => {
    db.exec(`
      CREATE TABLE list_prefs_new (
        user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        list_id   INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
        completed TEXT CHECK (completed IS NULL OR completed IN ('inline', 'section', 'hide')),
        muted     INTEGER NOT NULL DEFAULT 0,
        archived  INTEGER NOT NULL DEFAULT 0,
        push      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, list_id)
      );
      INSERT INTO list_prefs_new (user_id, list_id, completed, muted, archived, push)
      SELECT user_id, list_id, CASE WHEN completed = 'section' THEN NULL ELSE completed END, muted, archived, push
      FROM list_prefs;
      DROP TABLE list_prefs;
      ALTER TABLE list_prefs_new RENAME TO list_prefs;
      DELETE FROM list_prefs WHERE completed IS NULL AND muted = 0 AND archived = 0 AND push = 0;
    `);
  });
}

// list_members.last_seen_at: per-user timestamp for subtle unread activity dot on shared lists.
if (!hasColumn("list_members", "last_seen_at")) {
  tx(() => {
    db.exec("ALTER TABLE list_members ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0");
    db.prepare("UPDATE list_members SET last_seen_at = ?").run(Date.now());
  });
}

// Personal API tokens, Web Push subscriptions, and server-level config (e.g. generated VAPID keys).
const ALL_TOKEN_SCOPES = TOKEN_SCOPES.join(" ");
db.exec(`
  CREATE TABLE IF NOT EXISTS api_tokens (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    prefix       TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    scopes       TEXT NOT NULL DEFAULT '${ALL_TOKEN_SCOPES}',
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER,
    expires_at   INTEGER
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint   TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS server_config (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// api_tokens.scopes & expires_at: space-separated OAuth-style scopes and optional expiration.
// Existing tokens created before scopes existed keep full data access (session-only account routes are always blocked).
if (!hasColumn("api_tokens", "scopes")) {
  db.exec(`ALTER TABLE api_tokens ADD COLUMN scopes TEXT NOT NULL DEFAULT '${ALL_TOKEN_SCOPES}'`);
}
if (!hasColumn("api_tokens", "expires_at")) {
  db.exec("ALTER TABLE api_tokens ADD COLUMN expires_at INTEGER");
}
// api_tokens.allowed_list_ids, oauth_client_id, oauth_family_id, resource:
// Per-list restriction (JSON number[] or NULL for all lists) and OAuth 2.1 grant linkage.
if (!hasColumn("api_tokens", "allowed_list_ids")) {
  db.exec("ALTER TABLE api_tokens ADD COLUMN allowed_list_ids TEXT");
}
if (!hasColumn("api_tokens", "oauth_client_id")) {
  db.exec("ALTER TABLE api_tokens ADD COLUMN oauth_client_id TEXT");
}
if (!hasColumn("api_tokens", "oauth_family_id")) {
  db.exec("ALTER TABLE api_tokens ADD COLUMN oauth_family_id TEXT");
}
if (!hasColumn("api_tokens", "resource")) {
  db.exec("ALTER TABLE api_tokens ADD COLUMN resource TEXT");
}
db.exec("CREATE INDEX IF NOT EXISTS api_tokens_oauth_family ON api_tokens(oauth_family_id) WHERE oauth_family_id IS NOT NULL");

// OAuth 2.1 (PKCE + DCR / CIMD + rotating refresh tokens) and MCP batch idempotency.
db.exec(`
  CREATE TABLE IF NOT EXISTS oauth_clients (
    client_id     TEXT PRIMARY KEY,
    client_name   TEXT NOT NULL,
    redirect_uris TEXT NOT NULL,
    client_uri    TEXT,
    source        TEXT NOT NULL DEFAULT 'dcr',
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS oauth_codes (
    code_hash        TEXT PRIMARY KEY,
    client_id        TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    redirect_uri     TEXT NOT NULL,
    scopes           TEXT NOT NULL,
    allowed_list_ids TEXT,
    resource         TEXT,
    code_challenge   TEXT NOT NULL,
    expires_at       INTEGER NOT NULL,
    used_at          INTEGER
  );

  CREATE TABLE IF NOT EXISTS oauth_refresh_tokens (
    id               INTEGER PRIMARY KEY,
    family_id        TEXT NOT NULL,
    token_hash       TEXT NOT NULL UNIQUE,
    client_id        TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
    client_name      TEXT NOT NULL,
    user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scopes           TEXT NOT NULL,
    allowed_list_ids TEXT,
    resource         TEXT,
    created_at       INTEGER NOT NULL,
    last_used_at     INTEGER,
    expires_at       INTEGER NOT NULL,
    revoked_at       INTEGER,
    replaced_by_id   INTEGER REFERENCES oauth_refresh_tokens(id) ON DELETE SET NULL
  );

  CREATE TABLE IF NOT EXISTS mcp_idempotency_keys (
    op_key        TEXT NOT NULL,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    response_json TEXT NOT NULL,
    created_at    INTEGER NOT NULL,
    PRIMARY KEY (user_id, op_key)
  );

  CREATE INDEX IF NOT EXISTS oauth_refresh_user ON oauth_refresh_tokens(user_id);
  CREATE INDEX IF NOT EXISTS oauth_refresh_family ON oauth_refresh_tokens(family_id);
`);

// Shareable revocable invite link per list, and idempotency keys for safe offline retries.
db.exec(`
  CREATE TABLE IF NOT EXISTS list_invites (
    list_id    INTEGER PRIMARY KEY REFERENCES lists(id) ON DELETE CASCADE,
    token      TEXT NOT NULL UNIQUE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS idempotency_keys (
    op_key     TEXT NOT NULL,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, op_key)
  );
`);

// ---------- accounts (Phase 1): profiles, email, avatars, session management ----------

// users.display_name: optional friendly name (null = show the username).
if (!hasColumn("users", "display_name")) {
  db.exec("ALTER TABLE users ADD COLUMN display_name TEXT");
}
// users.email: optional, private, stored trimmed + lower-cased. Unique when set.
if (!hasColumn("users", "email")) {
  db.exec("ALTER TABLE users ADD COLUMN email TEXT");
}
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email COLLATE NOCASE) WHERE email IS NOT NULL");
if (!hasColumn("users", "password_changed_at")) {
  db.exec("ALTER TABLE users ADD COLUMN password_changed_at INTEGER");
}
// users.default_completed: per-user default completed-tasks mode across lists (lists can override in list_prefs).
if (!hasColumn("users", "default_completed")) {
  db.exec("ALTER TABLE users ADD COLUMN default_completed TEXT NOT NULL DEFAULT 'section' CHECK (default_completed IN ('inline', 'section', 'hide'))");
}

// One photo per user. `version` only ever grows (it's part of the immutable-cached URL).
db.exec(`
  CREATE TABLE IF NOT EXISTS avatars (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    image   BLOB NOT NULL,
    mime    TEXT NOT NULL,
    version INTEGER NOT NULL
  );
`);

// sessions.user_agent / last_used_at: shown in "Where you're signed in". Sessions are exposed to
// clients by their numeric `id` (never by token).
if (!hasColumn("sessions", "user_agent")) {
  db.exec("ALTER TABLE sessions ADD COLUMN user_agent TEXT");
}
if (!hasColumn("sessions", "last_used_at")) {
  tx(() => {
    db.exec("ALTER TABLE sessions ADD COLUMN last_used_at INTEGER");
    db.exec("UPDATE sessions SET last_used_at = created_at");
  });
}
// sessions.id: a stable INTEGER PRIMARY KEY. An implicit rowid can be renumbered by VACUUM or
// reused after a delete, so a stale "Devices" row could revoke a different session.
// SQLite can't add a primary key in place, so the table is rebuilt once (keeping every session).
if (!hasColumn("sessions", "id")) {
  tx(() => {
    db.exec(`
      CREATE TABLE sessions_new (
        id           INTEGER PRIMARY KEY,
        token        TEXT NOT NULL UNIQUE,
        user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at   INTEGER NOT NULL,
        user_agent   TEXT,
        last_used_at INTEGER
      );
      INSERT INTO sessions_new (id, token, user_id, created_at, user_agent, last_used_at)
        SELECT rowid, token, user_id, created_at, user_agent, last_used_at FROM sessions;
      DROP TABLE sessions;
      ALTER TABLE sessions_new RENAME TO sessions;
    `);
  });
}
db.exec("CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)");

// ---------- list settings (Phase 3) ----------

// lists.icon / color / cover / invite_policy: shared list settings (validated in server/index.ts against
// shared/types.ts, so new colors or policies don't need a table rebuild).
if (!hasColumn("lists", "icon")) {
  db.exec("ALTER TABLE lists ADD COLUMN icon TEXT");
}
if (!hasColumn("lists", "color")) {
  db.exec("ALTER TABLE lists ADD COLUMN color TEXT");
}
if (!hasColumn("lists", "cover")) {
  db.exec("ALTER TABLE lists ADD COLUMN cover TEXT");
}
if (!hasColumn("lists", "invite_policy")) {
  db.exec("ALTER TABLE lists ADD COLUMN invite_policy TEXT NOT NULL DEFAULT 'members'");
}
// list_members.role: the member's role in the list ("member" for everyone today; the owner is
// lists.owner_id, not a role). Read by can() in server/index.ts.
if (!hasColumn("list_members", "role")) {
  db.exec("ALTER TABLE list_members ADD COLUMN role TEXT NOT NULL DEFAULT 'member'");
}
// users.start_view: what the app opens on start (one of START_VIEWS).
if (!hasColumn("users", "start_view")) {
  db.exec("ALTER TABLE users ADD COLUMN start_view TEXT NOT NULL DEFAULT 'last'");
}

// ---------- MCP / API token attribution (Phase 2) ----------

// tasks.created_via_token_id & created_via_name: records which API token created a task (e.g. "Claude").
// Storing the name snapshot keeps attribution visible even after a token is rotated; account deletion clears both.
if (!hasColumn("tasks", "created_via_token_id")) {
  db.exec("ALTER TABLE tasks ADD COLUMN created_via_token_id INTEGER REFERENCES api_tokens(id) ON DELETE SET NULL");
}
if (!hasColumn("tasks", "created_via_name")) {
  db.exec("ALTER TABLE tasks ADD COLUMN created_via_name TEXT");
}

// ---------- Power features: priorities, subtasks, due_time/reminders, recurrence ----------

if (!hasColumn("tasks", "priority")) {
  db.exec("ALTER TABLE tasks ADD COLUMN priority INTEGER NOT NULL DEFAULT 0");
}
db.exec("CREATE INDEX IF NOT EXISTS tasks_priority ON tasks(priority) WHERE priority > 0 AND deleted_at IS NULL");

if (!hasColumn("tasks", "due_time")) {
  db.exec("ALTER TABLE tasks ADD COLUMN due_time TEXT");
}
if (!hasColumn("tasks", "due_tz")) {
  db.exec("ALTER TABLE tasks ADD COLUMN due_tz TEXT");
}
if (!hasColumn("tasks", "recurrence")) {
  db.exec("ALTER TABLE tasks ADD COLUMN recurrence TEXT");
}
if (!hasColumn("users", "timezone")) {
  db.exec("ALTER TABLE users ADD COLUMN timezone TEXT");
}

db.exec(`
  CREATE TABLE IF NOT EXISTS subtasks (
    id         INTEGER PRIMARY KEY,
    task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    title      TEXT NOT NULL,
    done       INTEGER NOT NULL DEFAULT 0,
    position   REAL NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS subtasks_task ON subtasks(task_id);

  CREATE TABLE IF NOT EXISTS task_reminders (
    id             INTEGER PRIMARY KEY,
    task_id        INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    offset_minutes INTEGER,
    remind_at      INTEGER NOT NULL,
    sent_at        INTEGER,
    created_at     INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS reminders_pending ON task_reminders(remind_at) WHERE sent_at IS NULL;
  CREATE INDEX IF NOT EXISTS reminders_task_user ON task_reminders(task_id, user_id);
`);

// ---------- row types (snake_case, as stored) ----------

export type UserRow = {
  id: number;
  username: string;
  password_hash: string;
  is_guest: 0 | 1;
  created_at: number;
  display_name: string | null;
  email: string | null;
  password_changed_at: number | null;
  default_completed: CompletedMode;
  start_view: StartView;
  timezone: string | null;
};
export type ListRow = {
  id: number;
  name: string;
  icon: string | null;
  color: ListColor | null;
  cover: ListCover | null;
  invite_policy: InvitePolicy;
  owner_id: number;
  created_at: number;
};
export type ListPrefsRow = {
  user_id: number;
  list_id: number;
  completed: CompletedMode | null;
  muted: 0 | 1;
  archived: 0 | 1;
  push: 0 | 1;
};
export type ApiTokenRow = {
  id: number;
  user_id: number;
  name: string;
  prefix: string;
  token_hash: string;
  scopes: string;
  allowed_list_ids: string | null;
  oauth_client_id: string | null;
  oauth_family_id: string | null;
  resource: string | null;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
};
export type OAuthClientRow = {
  client_id: string;
  client_name: string;
  redirect_uris: string;
  client_uri: string | null;
  source: string;
  created_at: number;
  updated_at: number;
};
export type OAuthCodeRow = {
  code_hash: string;
  client_id: string;
  user_id: number;
  redirect_uri: string;
  scopes: string;
  allowed_list_ids: string | null;
  resource: string | null;
  code_challenge: string;
  expires_at: number;
  used_at: number | null;
};
export type OAuthRefreshTokenRow = {
  id: number;
  family_id: string;
  token_hash: string;
  client_id: string;
  client_name: string;
  user_id: number;
  scopes: string;
  allowed_list_ids: string | null;
  resource: string | null;
  created_at: number;
  last_used_at: number | null;
  expires_at: number;
  revoked_at: number | null;
  replaced_by_id: number | null;
};
export type PushSubscriptionRow = {
  endpoint: string;
  user_id: number;
  p256dh: string;
  auth: string;
  created_at: number;
};
export type SubtaskRow = {
  id: number;
  task_id: number;
  title: string;
  done: 0 | 1;
  position: number;
  created_at: number;
  updated_at: number;
};
export type TaskReminderRow = {
  id: number;
  task_id: number;
  user_id: number;
  offset_minutes: number | null;
  remind_at: number;
  sent_at: number | null;
  created_at: number;
};
export type TaskRow = {
  id: number;
  list_id: number;
  title: string;
  done: 0 | 1;
  position: number;
  due_date: string | null;
  due_time: string | null;
  due_tz: string | null;
  priority: number;
  recurrence: string | null;
  assigned_to: number | null;
  notes: string | null;
  created_by: number | null;
  completed_by: number | null;
  created_via_token_id: number | null;
  created_via_name: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
};

// node:sqlite returns loosely typed rows; these helpers attach the row type at one place.
export function one<T>(stmt: StatementSync, ...params: SQLInputValue[]): T | undefined {
  return stmt.get(...params) as T | undefined;
}

export function all<T>(stmt: StatementSync, ...params: SQLInputValue[]): T[] {
  return stmt.all(...params) as T[];
}

export function tx<T>(fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

// Short-lived recovery credentials are scoped to the session that requested them.
db.exec(`CREATE TABLE IF NOT EXISTS temporary_passwords (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  session_token TEXT NOT NULL REFERENCES sessions(token) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
)`);
