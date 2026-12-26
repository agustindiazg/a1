import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes, scryptSync } from "node:crypto";
import { TOKEN_SCOPES, type AdminSummary, type ApiToken, type Me, type Note, type SessionInfo, type Snapshot } from "../shared/types.ts";
import { client, newAccount, startServer } from "./helpers.ts";

// The schema as it was before the account work (what existing deployments have on disk).
const OLD_SCHEMA = `
  CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL, is_guest INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL);
  CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL);
  CREATE TABLE project_members (project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, joined_at INTEGER NOT NULL DEFAULT 0,
    position REAL NOT NULL DEFAULT 0, last_seen_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (project_id, user_id));
  CREATE TABLE tasks (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0, created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    deleted_at INTEGER, position REAL NOT NULL DEFAULT 0, due_date TEXT, assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
    notes TEXT);
  CREATE TABLE api_tokens (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, prefix TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_used_at INTEGER);
  CREATE TABLE project_prefs (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    completed TEXT NOT NULL CHECK (completed IN ('inline', 'section', 'hide')),
    muted INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, push INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, project_id));
`;

function columns(db: DatabaseSync, table: string): string[] {
  return (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
}

function hash(password: string): string {
  const salt = randomBytes(16);
  return `${salt.toString("hex")}:${scryptSync(password, salt, 64).toString("hex")}`;
}

test("migrates a database created with the previous schema, keeping users, sessions and data", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a1-migrate-"));
  const file = join(dir, "old.db");
  const now = Date.now();
  const old = new DatabaseSync(file);
  old.exec(OLD_SCHEMA);
  old.prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES (1, 'oldie', ?, ?)").run(hash("password123"), now - 864e5);
  old.prepare("INSERT INTO users (id, username, password_hash, created_at, is_guest) VALUES (2, 'guest_0ld0ld00', '', ?, 1)").run(now);
  old.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES ('tok-used', 1, ?)").run(now - 10 * 60_000);
  old.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES ('tok-idle', 1, ?)").run(now - 20 * 60_000);
  old.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES ('tok-guest', 2, ?)").run(now);
  old.prepare("INSERT INTO projects (id, name, owner_id, created_at) VALUES (1, 'Old project', 1, ?)").run(now);
  old.prepare("INSERT INTO project_members (project_id, user_id) VALUES (1, 1), (1, 2)").run();
  old.prepare("INSERT INTO project_prefs (user_id, project_id, completed, muted) VALUES (1, 1, 'section', 1), (2, 1, 'inline', 0)").run();
  old.prepare("INSERT INTO tasks (project_id, title, created_by, created_at, updated_at) VALUES (1, 'Old task', 1, ?, ?)").run(now, now);
  const legacySecret = "a1_legacy_token_secret_for_migration_test";
  const legacyHash = createHash("sha256").update(legacySecret).digest("hex");
  old.prepare("INSERT INTO api_tokens (id, user_id, name, prefix, token_hash, created_at) VALUES (1, 1, 'Legacy CLI', 'a1_legacy_t', ?, ?)").run(legacyHash, now - 864e5);
  old.close();

  try {
    let srv = await startServer(file);
    try {
      const c = client(srv.base);
      c.cookie = "sid=tok-used";
      const me = await c<Me>("GET", "/api/me");
      assert.equal(me.status, 200);
      assert.deepEqual(me.body, {
        id: 1,
        username: "oldie",
        displayName: null,
        avatarVersion: null,
        guest: false,
        email: null,
        defaultCompleted: "section",
        startView: "last",
        timezone: null,
      });
      const state = (await c<Snapshot>("GET", "/api/state")).body;
      assert.deepEqual(state.projects[0]!.members.map((m) => m.username), ["guest_0ld0ld00", "oldie"]);
      assert.deepEqual(state.tasks.map((t) => t.title), ["Old task"]);
      // Legacy project_prefs with completed='section' + muted=1 migrated to nullable completed (inherits global default).
      assert.deepEqual(state.prefs, { 1: { muted: true } });

      // last_used_at was backfilled with created_at; the session in use got touched.
      const sessions = (await c<{ sessions: SessionInfo[] }>("GET", "/api/me/sessions")).body.sessions;
      assert.equal(sessions.length, 2);
      const [used, idle] = sessions as [SessionInfo, SessionInfo];
      assert.equal(used.current, true);
      assert.equal(used.createdAt, now - 10 * 60_000);
      assert.ok(used.lastUsedAt >= now);
      assert.equal(idle.current, false);
      assert.equal(idle.userAgent, null);
      assert.equal(idle.lastUsedAt, idle.createdAt);

      // Legacy API tokens keep all data scopes, get expiresAt = null, and are blocked from session-only account routes.
      const tokens = (await c<{ tokens: ApiToken[] }>("GET", "/api/tokens")).body.tokens;
      assert.equal(tokens.length, 1);
      assert.deepEqual(tokens[0]!.scopes, [...TOKEN_SCOPES]);
      assert.equal(tokens[0]!.expiresAt, null);
      const legacyHeaders = { Authorization: `Bearer ${legacySecret}`, "Content-Type": "application/json" };
      assert.equal((await fetch(`${srv.base}/api/state`, { headers: legacyHeaders })).status, 200);
      const legacyTaskRes = await fetch(`${srv.base}/api/projects/1/tasks`, {
        method: "POST",
        headers: legacyHeaders,
        body: JSON.stringify({ title: "Via legacy token" }),
      });
      assert.equal(legacyTaskRes.status, 201);
      assert.equal(((await legacyTaskRes.json()) as { createdVia: string | null }).createdVia, "Legacy CLI");
      assert.equal((await fetch(`${srv.base}/api/tokens`, { method: "POST", headers: legacyHeaders, body: JSON.stringify({ name: "mint" }) })).status, 403);
      assert.equal((await fetch(`${srv.base}/api/me/sessions`, { method: "DELETE", headers: legacyHeaders })).status, 403);

      // Old accounts get the new features: profile edits, password login, upgrading an old guest.
      assert.equal((await c<Me>("PATCH", "/api/me", { displayName: "Old Timer", email: "old@example.com" })).body.displayName, "Old Timer");
      const login = client(srv.base);
      assert.equal((await login("POST", "/api/login", { username: "oldie", password: "password123" })).status, 200);
      const g = client(srv.base);
      g.cookie = "sid=tok-guest";
      assert.equal((await g<Me>("POST", "/api/me/upgrade", { username: "newbie", password: "password123" })).body.guest, false);
    } finally {
      await srv.stop();
    }

    const db = new DatabaseSync(file);
    for (const col of ["display_name", "email", "password_changed_at", "default_completed"]) assert.ok(columns(db, "users").includes(col), col);
    for (const col of ["user_agent", "last_used_at"]) assert.ok(columns(db, "sessions").includes(col), col);
    for (const col of ["scopes", "expires_at"]) assert.ok(columns(db, "api_tokens").includes(col), col);
    for (const col of ["created_via_token_id", "created_via_name", "completed_via_token_id", "completed_via_name"]) assert.ok(columns(db, "tasks").includes(col), col);
    for (const col of ["note_id", "pinned_note_id", "deleted_at", "tags"]) assert.ok(columns(db, "links").includes(col), col);
    assert.deepEqual(columns(db, "avatars"), ["user_id", "image", "mime", "version"]);
    db.prepare("UPDATE users SET super_admin=1 WHERE id=1").run();
    // Email uniqueness is enforced by the database too, case-insensitively.
    assert.throws(() => db.prepare("UPDATE users SET email = 'OLD@example.com' WHERE id = 2").run(), /UNIQUE/);
    db.close();

    // Migrations are idempotent: a second start on the migrated file works.
    srv = await startServer(file);
    try {
      const c = client(srv.base);
      c.cookie = "sid=tok-used";
      assert.equal((await c<Me>("GET", "/api/me")).body.email, "old@example.com");
      const summary = (await c<AdminSummary>("GET", "/api/admin/summary")).body;
      assert.deepEqual(summary.totals, { users: 2, tasks: 2, notes: 0 });
      assert.equal(summary.history.reduce((sum, day) => sum + day.tasks, 0), 2);
    } finally {
      await srv.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("starts on a copy of the real data/todo.db", { skip: !existsSync("data/todo.db") && "no data/todo.db" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "a1-realdb-"));
  const file = join(dir, "todo.db");
  copyFileSync("data/todo.db", file);
  if (existsSync("data/todo.db-wal")) copyFileSync("data/todo.db-wal", `${file}-wal`);
  try {
    const srv = await startServer(file);
    try {
      assert.equal((await client(srv.base)("GET", "/api/me")).status, 401);
      const c = client(srv.base);
      assert.equal((await c("POST", "/api/signup", { username: `migr_${randomBytes(3).toString("hex")}`, password: "password123" })).status, 200);
      assert.equal((await c<Me>("GET", "/api/me")).status, 200);
    } finally {
      await srv.stop();
    }
    const db = new DatabaseSync(file);
    assert.ok(columns(db, "users").includes("display_name"));
    assert.ok(columns(db, "sessions").includes("last_used_at"));
    const nulls = db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE last_used_at IS NULL").get() as { n: number };
    assert.equal(nulls.n, 0, "every existing session got last_used_at backfilled");
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// What production had before lists became projects and tasks lost their descriptions (December 2026).
const LISTS_SCHEMA = `
  CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL, is_guest INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at INTEGER NOT NULL);
  CREATE TABLE lists (id INTEGER PRIMARY KEY, name TEXT NOT NULL, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL);
  CREATE TABLE list_members (list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, joined_at INTEGER NOT NULL DEFAULT 0,
    position REAL NOT NULL DEFAULT 0, last_seen_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (list_id, user_id));
  CREATE TABLE list_prefs (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE, completed TEXT,
    muted INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, push INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, list_id));
  CREATE TABLE list_invites (list_id INTEGER PRIMARY KEY REFERENCES lists(id) ON DELETE CASCADE, token TEXT NOT NULL UNIQUE,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL);
  CREATE TABLE tasks (id INTEGER PRIMARY KEY, list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE, title TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0, created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    completed_by INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    deleted_at INTEGER, position REAL NOT NULL DEFAULT 0, due_date TEXT, assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
    notes TEXT);
  CREATE TABLE api_tokens (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL, prefix TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, scopes TEXT NOT NULL, created_at INTEGER NOT NULL,
    last_used_at INTEGER, expires_at INTEGER, allowed_list_ids TEXT);
`;

test("migrates lists to projects and task descriptions to notes, keeping every row", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a1-lists-"));
  const file = join(dir, "lists.db");
  const now = Date.now();
  const old = new DatabaseSync(file);
  old.exec(LISTS_SCHEMA);
  old.prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES (1, 'ana', ?, ?), (2, 'bruno', ?, ?)").run(hash("password123"), now, hash("password123"), now);
  old.prepare("INSERT INTO sessions (token, user_id, created_at) VALUES ('tok-ana', 1, ?), ('tok-bruno', 2, ?)").run(now, now);
  old.prepare("INSERT INTO lists (id, name, owner_id, created_at) VALUES (1, 'Groceries', 1, ?), (2, 'Mine', 1, ?)").run(now, now + 1);
  old.prepare("INSERT INTO list_members (list_id, user_id, position) VALUES (1, 1, 1), (1, 2, 1), (2, 1, 2)").run();
  old.prepare("INSERT INTO list_prefs (user_id, list_id, muted) VALUES (2, 1, 1)").run();
  old.prepare("INSERT INTO list_invites (list_id, token, created_by, created_at) VALUES (1, 'invite-groceries', 1, ?)").run(now);
  old.prepare(`INSERT INTO tasks (id, list_id, title, created_by, created_at, updated_at, due_date, notes, deleted_at) VALUES
    (1, 1, 'Milk', 1, ?1, ?1, '2026-12-05', '2 liters, organic', NULL),
    (2, 1, 'Eggs', 2, ?1, ?1, NULL, NULL, NULL),
    (3, 2, 'Old', 1, ?1, ?1, NULL, 'in the trash', ?1)`).run(now);
  const secret = "a1_legacy_lists_token_secret";
  old.prepare("INSERT INTO api_tokens (id, user_id, name, prefix, token_hash, scopes, created_at, allowed_list_ids) VALUES (1, 1, 'Claude', 'a1_legacy_l', ?, 'read tasks:write lists:write sharing', ?, '[1]')")
    .run(createHash("sha256").update(secret).digest("hex"), now);
  old.close();

  try {
    const srv = await startServer(file);
    try {
      const ana = client(srv.base);
      ana.cookie = "sid=tok-ana";
      const snap = (await ana<Snapshot>("GET", "/api/state")).body;
      assert.deepEqual(snap.projects.map((p) => p.name), ["Groceries", "Mine"]);
      assert.deepEqual(snap.projects[0]!.members.map((m) => m.username).sort(), ["ana", "bruno"]);
      const milk = snap.tasks.find((t) => t.title === "Milk")!;
      const eggs = snap.tasks.find((t) => t.title === "Eggs")!;
      assert.equal(eggs.noteId, null);
      assert.equal(snap.tasks.some((t) => t.title === "Old"), false, "the trashed task stays in the trash");
      // The description became a note in the task's project, with the task as its checkbox line.
      const meta = snap.notes.find((n) => n.id === milk.noteId)!;
      assert.equal(meta.title, "Milk");
      assert.equal(meta.projectId, 1);
      assert.equal(meta.createdBy, 1);
      const note = (await ana<Note>("GET", `/api/notes/${milk.noteId}`)).body;
      assert.equal(note.body, "2 liters, organic\n\n- [ ] Milk 📅 2026-12-05 ^t1\n");
      // The other member sees it too, and keeps their own prefs.
      const bruno = client(srv.base);
      bruno.cookie = "sid=tok-bruno";
      const brunoSnap = (await bruno<Snapshot>("GET", "/api/state")).body;
      assert.equal(brunoSnap.notes.some((n) => n.id === milk.noteId), true);
      assert.deepEqual(brunoSnap.prefs[1], { muted: true });
      // The invite link and the token (scope renamed, restriction kept) still work.
      assert.equal((await client(srv.base)<{ projectName: string }>("GET", "/api/invites/invite-groceries")).body.projectName, "Groceries");
      const { tokens } = (await ana<{ tokens: ApiToken[] }>("GET", "/api/tokens")).body;
      assert.deepEqual(tokens[0]!.scopes, ["read", "tasks:write", "projects:write", "sharing"]);
      assert.deepEqual(tokens[0]!.allowedProjectIds, [1]);
      const viaToken = await fetch(`${srv.base}/api/state`, { headers: { Authorization: `Bearer ${secret}` } });
      assert.deepEqual(((await viaToken.json()) as Snapshot).projects.map((p) => p.id), [1]);
    } finally {
      await srv.stop();
    }
    const db = new DatabaseSync(file);
    assert.equal(columns(db, "tasks").includes("notes"), false);
    assert.equal(columns(db, "tasks").includes("project_id"), true);
    const trashed = db.prepare("SELECT n.deleted_at FROM notes n JOIN tasks t ON t.note_id = n.id WHERE t.id = 3").get() as { deleted_at: number };
    assert.equal(trashed.deleted_at, now, "a trashed task's description is a trashed note");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on start, a live link moved away from its note's place stops being the note's line", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a1-strays-"));
  const file = join(dir, "strays.db");
  try {
    let srv = await startServer(file);
    let ids: { stray: number; kept: number; noteId: number; memberId: number };
    try {
      const owner = await newAccount(srv.base, "stray_owner");
      const member = await newAccount(srv.base, "stray_member");
      const project = (await owner.c<{ id: number }>("POST", "/api/projects", { name: "Shared" })).body;
      await owner.c("POST", `/api/projects/${project.id}/members`, { userId: member.id });
      const note = (await owner.c<Note>("POST", "/api/notes", { projectId: project.id, title: "Shared" })).body;
      await owner.c("PATCH", `/api/notes/${note.id}`, { append: "- 🔗 https://example.test/a\n- 🔗 https://example.test/b" });
      const links = (await owner.c<{ id: number; url: string }[]>("GET", "/api/links")).body;
      const id = (url: string) => links.find((l) => l.url === url)?.id ?? 0;
      ids = { stray: id("https://example.test/a"), kept: id("https://example.test/b"), noteId: note.id, memberId: member.id };
    } finally {
      await srv.stop();
    }
    // What the old bug left behind: a member's private link still pointing at the shared note.
    const db = new DatabaseSync(file);
    db.prepare("UPDATE links SET project_id = NULL, owner_id = ? WHERE id = ?").run(ids.memberId, ids.stray);
    db.close();

    srv = await startServer(file);
    await srv.stop();
    const after = new DatabaseSync(file);
    const noteOf = (id: number) => after.prepare("SELECT note_id FROM links WHERE id = ?").get(id)?.["note_id"] ?? null;
    assert.equal(noteOf(ids.stray), null);
    assert.equal(noteOf(ids.kept), ids.noteId, "a link in the note's place stays its line");
    after.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
