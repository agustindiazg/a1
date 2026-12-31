import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { renderTaskLine } from "../shared/note-lines.ts";
import { TOKEN_SCOPES, type CompletedMode, type InvitePolicy, type ProjectColor, type ProjectCover, type StartView } from "../shared/types.ts";

const file = process.env["DATABASE_PATH"] ?? "data/todo.db";
if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });

export const db = new DatabaseSync(file);
/** Open transactions (see tx() at the bottom; declared here because migrations below use it). */
let txDepth = 0;

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  -- A maintenance command (image-thumbnails.ts) may be writing at the same time.
  PRAGMA busy_timeout = 2000;
`);

function hasTable(name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

function hasColumn(table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === column);
}

// ---------- lists → projects (December 2026) ----------
// Lists were renamed to projects everywhere. Databases created before that are renamed in place:
// ALTER TABLE … RENAME keeps every row and rewrites foreign keys and indexes that point at the old names.
// It runs before the CREATE TABLE IF NOT EXISTS below, which would otherwise add empty `projects` tables.
if (hasTable("lists") && !hasTable("projects")) {
  tx(() => {
    db.exec(`
      ALTER TABLE lists RENAME TO projects;
      ALTER TABLE list_members RENAME TO project_members;
      ALTER TABLE project_members RENAME COLUMN list_id TO project_id;
      ALTER TABLE list_prefs RENAME TO project_prefs;
      ALTER TABLE project_prefs RENAME COLUMN list_id TO project_id;
      ALTER TABLE tasks RENAME COLUMN list_id TO project_id;
      DROP INDEX IF EXISTS tasks_list;
    `);
    if (hasTable("list_invites")) {
      db.exec(`
        ALTER TABLE list_invites RENAME TO project_invites;
        ALTER TABLE project_invites RENAME COLUMN list_id TO project_id;
      `);
    }
    // Token restrictions and scopes: allowed_list_ids → allowed_project_ids, "lists:write" → "projects:write".
    for (const table of ["api_tokens", "oauth_codes", "oauth_refresh_tokens"]) {
      if (!hasTable(table)) continue;
      if (hasColumn(table, "allowed_list_ids")) {
        db.exec(`ALTER TABLE ${table} RENAME COLUMN allowed_list_ids TO allowed_project_ids`);
      }
      db.exec(`UPDATE ${table} SET scopes = replace(scopes, 'lists:write', 'projects:write') WHERE scopes LIKE '%lists:write%'`);
    }
    // Cached MCP responses use the old field names; they are only replay protection, so drop them.
    if (hasTable("mcp_idempotency_keys")) db.exec("DELETE FROM mcp_idempotency_keys");
  });
}

db.exec(`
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

  CREATE TABLE IF NOT EXISTS projects (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    owner_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id           INTEGER PRIMARY KEY,
    project_id      INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title        TEXT NOT NULL,
    done         INTEGER NOT NULL DEFAULT 0,
    created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
    completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );

  -- One row per (user, project) the user customized; absent means DEFAULT_PROJECT_PREFS.
  -- completed IS NULL inherits users.default_completed.
  CREATE TABLE IF NOT EXISTS project_prefs (
    user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    completed TEXT CHECK (completed IS NULL OR completed IN ('inline', 'section', 'hide')),
    PRIMARY KEY (user_id, project_id)
  );

  CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project_id);
  CREATE INDEX IF NOT EXISTS members_user ON project_members(user_id);
`);

// ---------- migrations for databases created before a column existed ----------

// project_members.joined_at: when the user joined the project (orders "your people" by recency).
// Existing memberships are backfilled with the project's creation time, the best estimate available.
if (!hasColumn("project_members", "joined_at")) {
  tx(() => {
    db.exec("ALTER TABLE project_members ADD COLUMN joined_at INTEGER NOT NULL DEFAULT 0");
    db.exec("UPDATE project_members SET joined_at = (SELECT created_at FROM projects WHERE projects.id = project_members.project_id)");
  });
}

// users.is_guest: guest accounts are created with one click and have no password yet
// (password_hash is ""). Upgrading one later keeps the same id, so its projects and tasks stay.
if (!hasColumn("users", "is_guest")) {
  db.exec("ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0");
}

// tasks.deleted_at: soft-delete timestamp so recently deleted tasks can be restored via Undo.
if (!hasColumn("tasks", "deleted_at")) {
  db.exec("ALTER TABLE tasks ADD COLUMN deleted_at INTEGER");
}

// tasks.position: manual ordering within a project (higher appears first, matching created_at DESC).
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

// project_members.position: per-user sidebar ordering of projects (lower appears first, matching created_at ASC).
if (!hasColumn("project_members", "position")) {
  tx(() => {
    db.exec("ALTER TABLE project_members ADD COLUMN position REAL NOT NULL DEFAULT 0");
    db.exec("UPDATE project_members SET position = (SELECT created_at FROM projects WHERE projects.id = project_members.project_id)");
  });
}

// tasks.assigned_to: optional member responsible for the task in a shared project.
if (!hasColumn("tasks", "assigned_to")) {
  db.exec("ALTER TABLE tasks ADD COLUMN assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL");
}


// project_prefs.muted & project_prefs.archived: per-user per-project notification mute and archive flags.
if (!hasColumn("project_prefs", "muted")) {
  db.exec("ALTER TABLE project_prefs ADD COLUMN muted INTEGER NOT NULL DEFAULT 0");
}
if (!hasColumn("project_prefs", "archived")) {
  db.exec("ALTER TABLE project_prefs ADD COLUMN archived INTEGER NOT NULL DEFAULT 0");
}
if (!hasColumn("project_prefs", "push")) {
  db.exec("ALTER TABLE project_prefs ADD COLUMN push INTEGER NOT NULL DEFAULT 0");
}

// project_prefs.completed: make nullable so NULL inherits users.default_completed.
// Older DBs had NOT NULL and wrote 'section' even when only muted/archived/push changed.
const completedCol = (db.prepare("PRAGMA table_info(project_prefs)").all() as { name: string; notnull: number }[]).find(
  (c) => c.name === "completed",
);
if (completedCol && completedCol.notnull === 1) {
  tx(() => {
    db.exec(`
      CREATE TABLE project_prefs_new (
        user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        completed TEXT CHECK (completed IS NULL OR completed IN ('inline', 'section', 'hide')),
        muted     INTEGER NOT NULL DEFAULT 0,
        archived  INTEGER NOT NULL DEFAULT 0,
        push      INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, project_id)
      );
      INSERT INTO project_prefs_new (user_id, project_id, completed, muted, archived, push)
      SELECT user_id, project_id, CASE WHEN completed = 'section' THEN NULL ELSE completed END, muted, archived, push
      FROM project_prefs;
      DROP TABLE project_prefs;
      ALTER TABLE project_prefs_new RENAME TO project_prefs;
      DELETE FROM project_prefs WHERE completed IS NULL AND muted = 0 AND archived = 0 AND push = 0;
    `);
  });
}

// project_members.last_seen_at: per-user timestamp for subtle unread activity dot on shared projects.
if (!hasColumn("project_members", "last_seen_at")) {
  tx(() => {
    db.exec("ALTER TABLE project_members ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0");
    db.prepare("UPDATE project_members SET last_seen_at = ?").run(Date.now());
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
// api_tokens.allowed_project_ids, oauth_client_id, oauth_family_id, resource:
// Per-project restriction (JSON number[] or NULL for all projects) and OAuth 2.1 grant linkage.
if (!hasColumn("api_tokens", "allowed_project_ids")) {
  db.exec("ALTER TABLE api_tokens ADD COLUMN allowed_project_ids TEXT");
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
    allowed_project_ids TEXT,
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
    allowed_project_ids TEXT,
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

// Shareable revocable invite link per project, and idempotency keys for safe offline retries.
db.exec(`
  CREATE TABLE IF NOT EXISTS project_invites (
    project_id    INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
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

  -- Optional client keys on subtask and reminder adds and on snoozes (the PWA's outbox sends one, so a request it sends
  -- again after losing the answer gets the first answer instead of adding twice); kept a day, like the above.
  CREATE TABLE IF NOT EXISTS task_op_keys (
    op_key      TEXT NOT NULL,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (user_id, task_id, kind, op_key)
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
// users.default_completed: per-user default completed-tasks mode across projects (projects can override in project_prefs).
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

// ---------- project settings (Phase 3) ----------

// projects.icon / color / cover / invite_policy: shared project settings (validated in server/index.ts against
// shared/types.ts, so new colors or policies don't need a table rebuild).
if (!hasColumn("projects", "icon")) {
  db.exec("ALTER TABLE projects ADD COLUMN icon TEXT");
}
if (!hasColumn("projects", "color")) {
  db.exec("ALTER TABLE projects ADD COLUMN color TEXT");
}
if (!hasColumn("projects", "cover")) {
  db.exec("ALTER TABLE projects ADD COLUMN cover TEXT");
}
if (!hasColumn("projects", "description")) {
  db.exec("ALTER TABLE projects ADD COLUMN description TEXT");
}
if (!hasColumn("projects", "invite_policy")) {
  db.exec("ALTER TABLE projects ADD COLUMN invite_policy TEXT NOT NULL DEFAULT 'members'");
}
// project_members.role: the member's role in the project ("member" for everyone today; the owner is
// projects.owner_id, not a role). Read by can() in server/index.ts.
if (!hasColumn("project_members", "role")) {
  db.exec("ALTER TABLE project_members ADD COLUMN role TEXT NOT NULL DEFAULT 'member'");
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
// tasks.completed_via_token_id & completed_via_name: the same, for the token that completed a task, so you can
// see which agent checked something off. Cleared when the task is reopened.
if (!hasColumn("tasks", "completed_via_token_id")) {
  db.exec("ALTER TABLE tasks ADD COLUMN completed_via_token_id INTEGER REFERENCES api_tokens(id) ON DELETE SET NULL");
}
if (!hasColumn("tasks", "completed_via_name")) {
  db.exec("ALTER TABLE tasks ADD COLUMN completed_via_name TEXT");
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

// Links follow the same ownership invariant as notes.
db.exec(`
  CREATE TABLE IF NOT EXISTS links (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    owner_id   INTEGER REFERENCES users(id) ON DELETE CASCADE,
    url        TEXT NOT NULL,
    title      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    CHECK ((project_id IS NULL) <> (owner_id IS NULL))
  );
  CREATE INDEX IF NOT EXISTS links_project ON links(project_id);
  CREATE INDEX IF NOT EXISTS links_owner ON links(owner_id);
`);

// Saved images follow the same ownership invariant. The bytes live in object storage under storage_key
// (see images.ts); `ready` turns 1 once they've arrived. uploaded_by is whose storage allowance they use.
// Rows can go in many ways (trash, a deleted project or account), so a trigger, which cascades fire too,
// queues every one's bytes for deletion.
db.exec(`
  CREATE TABLE IF NOT EXISTS images (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    owner_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    storage_key TEXT NOT NULL UNIQUE,
    mime        TEXT NOT NULL,
    bytes       INTEGER NOT NULL,
    width       INTEGER NOT NULL,
    height      INTEGER NOT NULL,
    caption     TEXT,
    source_url  TEXT,
    ready       INTEGER NOT NULL DEFAULT 0 CHECK (ready IN (0, 1)),
    created_at  INTEGER NOT NULL,
    deleted_at  INTEGER,
    CHECK ((project_id IS NULL) <> (owner_id IS NULL))
  );
  CREATE INDEX IF NOT EXISTS images_project ON images(project_id);
  CREATE INDEX IF NOT EXISTS images_owner ON images(owner_id);
  CREATE INDEX IF NOT EXISTS images_uploader ON images(uploaded_by);
  CREATE TABLE IF NOT EXISTS image_deletions (
    storage_key TEXT PRIMARY KEY,
    bytes       INTEGER NOT NULL,
    queued_at   INTEGER NOT NULL
  );
`);
// images.thumb_key: a smaller copy for grids, NULL without one (thumb_bytes 0). The trigger from before it
// only knew about storage_key, so it's made again.
if (!hasColumn("images", "thumb_key")) {
  tx(() => {
    db.exec(`
      ALTER TABLE images ADD COLUMN thumb_key TEXT;
      ALTER TABLE images ADD COLUMN thumb_bytes INTEGER NOT NULL DEFAULT 0;
      DROP TRIGGER IF EXISTS images_deleted;
    `);
  });
}
// images.board_*: its place on the Canvas. board_z is 0 until image-board.ts gives it one.
if (!hasColumn("images", "board_z")) {
  tx(() => {
    db.exec(`
      ALTER TABLE images ADD COLUMN board_x INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE images ADD COLUMN board_y INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE images ADD COLUMN board_z INTEGER NOT NULL DEFAULT 0;
    `);
  });
}
db.exec(`
  CREATE TRIGGER IF NOT EXISTS images_deleted AFTER DELETE ON images BEGIN
    INSERT OR IGNORE INTO image_deletions (storage_key, bytes, queued_at)
      VALUES (OLD.storage_key, OLD.bytes, unixepoch() * 1000);
    INSERT OR IGNORE INTO image_deletions (storage_key, bytes, queued_at)
      SELECT OLD.thumb_key, OLD.thumb_bytes, unixepoch() * 1000 WHERE OLD.thumb_key IS NOT NULL;
  END;
`);

// Link previews (link-previews.ts): the picture on a saved link's card, one per address and place (a project, or
// somebody's private links). storage_key is NULL while the address has no picture: next_try_at says when to ask again,
// NULL for never. Goes with the place's last link to the address.
db.exec(`
  CREATE TABLE IF NOT EXISTS link_previews (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    owner_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,
    url         TEXT NOT NULL,
    storage_key TEXT UNIQUE,
    bytes       INTEGER NOT NULL,
    width       INTEGER,
    height      INTEGER,
    attempts    INTEGER NOT NULL,
    next_try_at INTEGER,
    updated_at  INTEGER NOT NULL,
    CHECK ((project_id IS NULL) <> (owner_id IS NULL))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS link_previews_place ON link_previews(url, IFNULL(project_id, 0), IFNULL(owner_id, 0));
  CREATE INDEX IF NOT EXISTS link_previews_project ON link_previews(project_id);
  CREATE INDEX IF NOT EXISTS link_previews_owner ON link_previews(owner_id);
  CREATE INDEX IF NOT EXISTS links_url ON links(url);
  CREATE TRIGGER IF NOT EXISTS link_previews_deleted AFTER DELETE ON link_previews WHEN OLD.storage_key IS NOT NULL BEGIN
    INSERT OR IGNORE INTO image_deletions (storage_key, bytes, queued_at)
      VALUES (OLD.storage_key, OLD.bytes, unixepoch() * 1000);
  END;
`);

// Custom views: one person's own page that joins several projects (e.g. "Compras" = Súper + Verdulería).
// Personal: other members never see them. project_ids is a JSON array of ids, in the order chosen; ids of
// projects the person left or that were deleted stay stored and are filtered out when read.
db.exec(`
  CREATE TABLE IF NOT EXISTS views (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    icon        TEXT,
    project_ids TEXT NOT NULL,
    position    REAL NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS views_user ON views(user_id, position);
`);
// views.cover: a header cover from PROJECT_COVERS, like a project's.
if (!hasColumn("views", "cover")) {
  db.exec("ALTER TABLE views ADD COLUMN cover TEXT");
}

// ---------- notes: Markdown pages in a project, or private to one person ----------

// Exactly one of project_id / owner_id is set: a project note belongs to the project (deleted with it),
// a private note to its owner (deleted with the account). The body is plain Markdown, the only source
// of truth. `revision` grows on every write and guards whole-body replaces.
db.exec(`
  CREATE TABLE IF NOT EXISTS notes (
    id                   INTEGER PRIMARY KEY,
    project_id           INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    owner_id             INTEGER REFERENCES users(id) ON DELETE CASCADE,
    parent_id            INTEGER REFERENCES notes(id) ON DELETE SET NULL,
    title                TEXT NOT NULL,
    icon                 TEXT,
    body                 TEXT NOT NULL DEFAULT '',
    revision             INTEGER NOT NULL DEFAULT 1,
    position             REAL NOT NULL,
    created_by           INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by           INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_via_token_id INTEGER REFERENCES api_tokens(id) ON DELETE SET NULL,
    updated_via_name     TEXT,
    created_at           INTEGER NOT NULL,
    updated_at           INTEGER NOT NULL,
    deleted_at           INTEGER,
    CHECK ((project_id IS NULL) <> (owner_id IS NULL))
  );
  CREATE INDEX IF NOT EXISTS notes_project ON notes(project_id) WHERE project_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS notes_owner ON notes(owner_id) WHERE owner_id IS NOT NULL;

  -- One row per editing session (consecutive writes by the same author within a few minutes share a row).
  CREATE TABLE IF NOT EXISTS note_revisions (
    id           INTEGER PRIMARY KEY,
    note_id      INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    revision     INTEGER NOT NULL,
    title        TEXT NOT NULL,
    icon         TEXT,
    body         TEXT NOT NULL,
    author_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    via_token_id INTEGER REFERENCES api_tokens(id) ON DELETE SET NULL,
    via_name     TEXT,
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL,
    UNIQUE (note_id, revision)
  );

  -- Full-text search over titles and bodies, kept in sync by triggers. remove_diacritics finds
  -- "cafe" in "café".
  CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
    title, body, content = 'notes', content_rowid = 'id', tokenize = 'unicode61 remove_diacritics 2'
  );
  CREATE TRIGGER IF NOT EXISTS notes_fts_insert AFTER INSERT ON notes BEGIN
    INSERT INTO notes_fts (rowid, title, body) VALUES (new.id, new.title, new.body);
  END;
  CREATE TRIGGER IF NOT EXISTS notes_fts_delete AFTER DELETE ON notes BEGIN
    INSERT INTO notes_fts (notes_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
  END;
  CREATE TRIGGER IF NOT EXISTS notes_fts_update AFTER UPDATE OF title, body ON notes BEGIN
    INSERT INTO notes_fts (notes_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
    INSERT INTO notes_fts (rowid, title, body) VALUES (new.id, new.title, new.body);
  END;
`);

// Note comments (see NoteComment in shared/types.ts): Markdown kept beside a note, anchored to a line
// of its body by a hidden `^c<id>`. The body decides the anchor, so no line is stored here.
// AUTOINCREMENT: an id is never handed out again, so an old revision's `^c<id>` can't anchor a newer comment.
db.exec(`
  CREATE TABLE IF NOT EXISTS note_comments (
    id                   INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id              INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    body                 TEXT NOT NULL,
    created_by           INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_by           INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_via_token_id INTEGER REFERENCES api_tokens(id) ON DELETE SET NULL,
    updated_via_name     TEXT,
    created_at           INTEGER NOT NULL,
    updated_at           INTEGER NOT NULL,
    deleted_at           INTEGER
  );
  CREATE INDEX IF NOT EXISTS note_comments_note ON note_comments(note_id);
`);

// tasks.note_id: the note whose checkbox line this task is ("- [ ] Title ^t123"), or NULL.
if (!hasColumn("tasks", "note_id")) {
  db.exec("ALTER TABLE tasks ADD COLUMN note_id INTEGER REFERENCES notes(id) ON DELETE SET NULL");
}
db.exec("CREATE INDEX IF NOT EXISTS tasks_note ON tasks(note_id) WHERE note_id IS NOT NULL");

// links.note_id: the note whose 🔗 line this link is ("- 🔗 [Title](https://…) ^l45"), or NULL.
// links.deleted_at: links go to the trash for 24 hours like tasks and notes (removing a note's line,
// an agent's delete_link), so nothing saved is lost to one mistaken edit.
if (!hasColumn("links", "note_id")) {
  db.exec("ALTER TABLE links ADD COLUMN note_id INTEGER REFERENCES notes(id) ON DELETE SET NULL");
}
if (!hasColumn("links", "deleted_at")) {
  db.exec("ALTER TABLE links ADD COLUMN deleted_at INTEGER");
}
db.exec("CREATE INDEX IF NOT EXISTS links_note ON links(note_id) WHERE note_id IS NOT NULL");
// links.pinned_note_id: the note whose links panel lists this link without a line in its text (added
// in the panel, or by an agent with save_links noteId), or NULL. A link is a note's 🔗 line (note_id)
// or pinned to a note, never both. Pinned links are trashed, restored and moved along with their note.
if (!hasColumn("links", "pinned_note_id")) {
  db.exec("ALTER TABLE links ADD COLUMN pinned_note_id INTEGER REFERENCES notes(id) ON DELETE SET NULL");
}
db.exec("CREATE INDEX IF NOT EXISTS links_pinned_note ON links(pinned_note_id) WHERE pinned_note_id IS NOT NULL");
// A live link is a note's line only where the note lives. Before December 2026 a link restored while its
// note was in the trash and then moved kept pointing at the note (another member's private link listed
// in it, or a private note's title in a member's links). Cheap and idempotent, so it runs on every start.
db.exec(`
  UPDATE links SET note_id = NULL
  WHERE note_id IS NOT NULL AND deleted_at IS NULL AND EXISTS (
    SELECT 1 FROM notes n WHERE n.id = links.note_id AND (n.project_id IS NOT links.project_id OR n.owner_id IS NOT links.owner_id)
  )
`);

// tasks.notes → notes (December 2026): tasks lost their descriptions. Each description becomes a note
// in the task's project (same author and dates; in the trash too if the task is), with the task as
// its checkbox line. Then the column goes.
if (hasColumn("tasks", "notes")) {
  tx(() => {
    type Row = {
      id: number; project_id: number; title: string; done: 0 | 1; due_date: string | null; notes: string;
      created_by: number | null; created_via_token_id: number | null; created_via_name: string | null;
      created_at: number; updated_at: number; deleted_at: number | null;
    };
    const rows = db.prepare("SELECT * FROM tasks WHERE notes IS NOT NULL AND trim(notes) <> '' ORDER BY id").all() as Row[];
    const insertNote = db.prepare(`
      INSERT INTO notes (project_id, title, body, revision, position, created_by, updated_by, updated_via_token_id, updated_via_name,
        created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertRevision = db.prepare(`
      INSERT INTO note_revisions (note_id, revision, title, body, author_id, via_token_id, via_name, created_at, updated_at)
      VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)`);
    const link = db.prepare("UPDATE tasks SET note_id = ? WHERE id = ?");
    for (const t of rows) {
      const line = renderTaskLine({ indent: "", bullet: "-", done: t.done === 1, title: t.title, dueDate: t.due_date, id: t.id });
      const body = `${t.notes.trim()}\n\n${line}\n`;
      const title = t.title.length > 200 ? `${t.title.slice(0, 199)}…` : t.title;
      const { lastInsertRowid } = insertNote.run(
        t.project_id, title, body, t.created_at, t.created_by, t.created_by, t.created_via_token_id, t.created_via_name,
        t.created_at, t.updated_at, t.deleted_at,
      );
      const noteId = Number(lastInsertRowid);
      insertRevision.run(noteId, title, body, t.created_by, t.created_via_token_id, t.created_via_name, t.created_at, t.updated_at);
      link.run(noteId, t.id);
    }
    db.exec("ALTER TABLE tasks DROP COLUMN notes");
  });
}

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
// Labels belong to their entity. Moves, deletes and visibility use the existing lifecycle.
// (Databases from the first tags prototype also have projects.tags; nothing reads it.)
for (const table of ["tasks", "notes", "links"]) {
  if (!hasColumn(table, "tags")) db.exec(`ALTER TABLE ${table} ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'`);
}
// Tag colors belong to the place the tags live in: a project, or a person's private notes and links.
for (const table of ["projects", "users"]) {
  if (!hasColumn(table, "tag_colors")) db.exec(`ALTER TABLE ${table} ADD COLUMN tag_colors TEXT NOT NULL DEFAULT '{}'`);
}

export type ProjectRow = {
  tag_colors: string;
  id: number;
  name: string;
  description: string | null;
  icon: string | null;
  color: ProjectColor | null;
  cover: ProjectCover | null;
  invite_policy: InvitePolicy;
  owner_id: number;
  created_at: number;
};
export type ProjectPrefsRow = {
  user_id: number;
  project_id: number;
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
  allowed_project_ids: string | null;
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
  allowed_project_ids: string | null;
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
  allowed_project_ids: string | null;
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
export type NoteCommentRow = {
  id: number;
  note_id: number;
  body: string;
  created_by: number | null;
  updated_by: number | null;
  updated_via_token_id: number | null;
  updated_via_name: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
};

export type NoteRow = {
  tags: string;
  id: number;
  project_id: number | null;
  owner_id: number | null;
  parent_id: number | null;
  title: string;
  icon: string | null;
  body: string;
  revision: number;
  position: number;
  created_by: number | null;
  updated_by: number | null;
  updated_via_token_id: number | null;
  updated_via_name: string | null;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
};
export type NoteRevisionRow = {
  id: number;
  note_id: number;
  revision: number;
  title: string;
  icon: string | null;
  body: string;
  author_id: number | null;
  via_token_id: number | null;
  via_name: string | null;
  created_at: number;
  updated_at: number;
};
export type TaskRow = {
  tags: string;
  id: number;
  project_id: number;
  title: string;
  done: 0 | 1;
  position: number;
  due_date: string | null;
  due_time: string | null;
  due_tz: string | null;
  priority: number;
  recurrence: string | null;
  assigned_to: number | null;
  note_id: number | null;
  created_by: number | null;
  completed_by: number | null;
  created_via_token_id: number | null;
  created_via_name: string | null;
  completed_via_token_id: number | null;
  completed_via_name: string | null;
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

/** Runs `fn` in a transaction. A nested call joins the outer transaction (all or nothing together). */
export function tx<T>(fn: () => T): T {
  if (txDepth > 0) return fn();
  db.exec("BEGIN");
  txDepth++;
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  } finally {
    txDepth--;
  }
}

// Password reset by email: one pending link per account, stored as a SHA-256 hash, valid for an hour.
db.exec(`CREATE TABLE IF NOT EXISTS password_resets (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
)`);

// Short-lived recovery credentials are scoped to the session that requested them.
db.exec(`CREATE TABLE IF NOT EXISTS temporary_passwords (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  session_token TEXT NOT NULL REFERENCES sessions(token) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
)`);

if (!hasColumn("users", "super_admin")) {
  tx(() => {
    db.exec(`
      ALTER TABLE users ADD COLUMN super_admin INTEGER NOT NULL DEFAULT 0 CHECK (super_admin IN (0, 1));
      ALTER TABLE users ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0 CHECK (suspended IN (0, 1));
      CREATE TABLE admin_audit (
        id INTEGER PRIMARY KEY, actor_id INTEGER NOT NULL, target_id INTEGER NOT NULL,
        action TEXT NOT NULL, created_at INTEGER NOT NULL
      );
      CREATE TABLE daily_creations (
        day TEXT NOT NULL, kind TEXT NOT NULL, total INTEGER NOT NULL, PRIMARY KEY(day, kind)
      );
    `);
    db.prepare("INSERT INTO server_config (key, value) VALUES ('metrics_started', ?)").run(String(Date.now()));
    for (const table of ["users", "tasks", "notes"]) {
      db.exec(`
        INSERT INTO daily_creations
          SELECT date(created_at / 1000, 'unixepoch'), '${table}', COUNT(*) FROM ${table} GROUP BY 1;
        CREATE TRIGGER count_new_${table} AFTER INSERT ON ${table} BEGIN
          INSERT INTO daily_creations VALUES (date(NEW.created_at / 1000, 'unixepoch'), '${table}', 1)
          ON CONFLICT(day, kind) DO UPDATE SET total = total + 1;
        END;
      `);
    }
  });
}

// The audit keeps the target's username, so entries stay readable after an orphaned guest is deleted.
if (!hasColumn("admin_audit", "target_name")) {
  tx(() => {
    db.exec("ALTER TABLE admin_audit ADD COLUMN target_name TEXT");
    db.exec("UPDATE admin_audit SET target_name = (SELECT username FROM users WHERE id = target_id)");
  });
}

const projectMembership = db.prepare("SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?");

export function isProjectMember(projectId: number, userId: number): boolean {
  return Boolean(projectMembership.get(projectId, userId));
}
