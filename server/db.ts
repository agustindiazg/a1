import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { CompletedMode } from "../shared/types.ts";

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
  CREATE TABLE IF NOT EXISTS list_prefs (
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    list_id   INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    completed TEXT NOT NULL CHECK (completed IN ('inline', 'section', 'hide')),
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

// list_members.last_seen_at: per-user timestamp for subtle unread activity dot on shared lists.
if (!hasColumn("list_members", "last_seen_at")) {
  tx(() => {
    db.exec("ALTER TABLE list_members ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0");
    db.prepare("UPDATE list_members SET last_seen_at = ?").run(Date.now());
  });
}

// Personal API tokens, Web Push subscriptions, and server-level config (e.g. generated VAPID keys).
db.exec(`
  CREATE TABLE IF NOT EXISTS api_tokens (
    id           INTEGER PRIMARY KEY,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    prefix       TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER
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

// ---------- row types (snake_case, as stored) ----------

export type UserRow = { id: number; username: string; password_hash: string; is_guest: 0 | 1; created_at: number };
export type ListRow = { id: number; name: string; owner_id: number; created_at: number };
export type ListPrefsRow = {
  user_id: number;
  list_id: number;
  completed: CompletedMode;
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
  created_at: number;
  last_used_at: number | null;
};
export type PushSubscriptionRow = {
  endpoint: string;
  user_id: number;
  p256dh: string;
  auth: string;
  created_at: number;
};
export type TaskRow = {
  id: number;
  list_id: number;
  title: string;
  done: 0 | 1;
  position: number;
  due_date: string | null;
  assigned_to: number | null;
  notes: string | null;
  created_by: number | null;
  completed_by: number | null;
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
