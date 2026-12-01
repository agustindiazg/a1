import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EXPORT_FORMAT, GUEST_INACTIVE_DAYS,
  type AccountExport, type ApiToken, type DeletionPreview, type Project, type Snapshot, type Task,
} from "../shared/types.ts";
import { client, startServer, subscribe, type TestServer } from "./helpers.ts";

// A file database (not :memory:) so tests can check what's left on disk after a deletion.
const dir = mkdtempSync(join(tmpdir(), "a1-lifecycle-"));
const DB_FILE = join(dir, "todo.db");
let srv: TestServer;
let BASE = "";
before(async () => {
  srv = await startServer(DB_FILE);
  BASE = srv.base;
});
after(async () => {
  await srv.stop();
  rmSync(dir, { recursive: true, force: true });
});

const PW = "password123";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function signup(base: string, username: string) {
  const c = client(base);
  assert.equal((await c("POST", "/api/signup", { username, password: PW })).status, 200);
  const { body } = await c<Snapshot>("GET", "/api/state");
  return { c, id: body.user.id, projectId: body.projects[0]!.id };
}

async function login(username: string) {
  const c = client(BASE);
  assert.equal((await c("POST", "/api/login", { username, password: PW })).status, 200);
  return c;
}

async function guest(base: string) {
  const c = client(base);
  assert.equal((await c("POST", "/api/guest")).status, 200);
  const { body } = await c<Snapshot>("GET", "/api/state");
  return { c, id: body.user.id, projectId: body.projects[0]!.id, username: body.user.username };
}

async function newToken(c: ReturnType<typeof client>, name = "cli") {
  const r = await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", { name, scopes: ["read", "tasks:write", "projects:write", "sharing"] });
  assert.equal(r.status, 201);
  return r.body;
}

function bearer(secret: string, method: string, path: string, body?: unknown) {
  return fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${secret}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Every row anywhere that still points at this user id. */
function referencesTo(userId: number): Record<string, number> {
  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  try {
    const checks: Record<string, string> = {
      users: "SELECT COUNT(*) AS n FROM users WHERE id = ?1",
      sessions: "SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?1",
      projects: "SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?1",
      project_members: "SELECT COUNT(*) AS n FROM project_members WHERE user_id = ?1",
      tasks: "SELECT COUNT(*) AS n FROM tasks WHERE ?1 IN (created_by, completed_by, assigned_to)",
      project_prefs: "SELECT COUNT(*) AS n FROM project_prefs WHERE user_id = ?1",
      api_tokens: "SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?1",
      push_subscriptions: "SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?1",
      project_invites: "SELECT COUNT(*) AS n FROM project_invites WHERE created_by = ?1",
      idempotency_keys: "SELECT COUNT(*) AS n FROM idempotency_keys WHERE user_id = ?1",
      avatars: "SELECT COUNT(*) AS n FROM avatars WHERE user_id = ?1",
    };
    const left: Record<string, number> = {};
    for (const [table, sql] of Object.entries(checks)) {
      const n = (db.prepare(sql).get(userId) as { n: number }).n;
      if (n > 0) left[table] = n;
    }
    return left;
  } finally {
    db.close();
  }
}

function projectExists(projectId: number): boolean {
  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  try {
    return Boolean(db.prepare("SELECT 1 FROM projects WHERE id = ?").get(projectId));
  } finally {
    db.close();
  }
}

test("deletion preview matches the deletion: earliest member inherits, solo project deleted, left project updates live", async () => {
  // Carol signs up first (lower id), but Bob joins the shared project first: joined_at wins over id.
  const carol = await signup(BASE, "lc_carol");
  const bob = await signup(BASE, "lc_bob");
  const dave = await signup(BASE, "lc_dave");
  const alice = await signup(BASE, "lc_alice");

  const { body: shared } = await alice.c<Project>("POST", "/api/projects", { name: "Shared" });
  await alice.c("POST", `/api/projects/${shared.id}/members`, { userId: bob.id });
  await pause(5);
  await alice.c("POST", `/api/projects/${shared.id}/members`, { userId: carol.id });
  await alice.c("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Solo 1" });
  const { body: gone } = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Solo deleted" });
  await alice.c("DELETE", `/api/tasks/${gone.id}`); // soft-deleted tasks don't count
  await dave.c("POST", `/api/projects/${dave.projectId}/members`, { userId: alice.id });

  const preview = await alice.c<DeletionPreview>("GET", "/api/me/deletion-preview");
  assert.equal(preview.status, 200);
  const { planToken, ...plan } = preview.body;
  assert.match(planToken, /^[0-9a-f]{32}$/);
  assert.deepEqual(plan, {
    transfers: [{ projectId: shared.id, projectName: "Shared", to: { id: bob.id, username: "lc_bob", displayName: null, avatarVersion: null } }],
    deletes: [{ projectId: alice.projectId, projectName: "My tasks", taskCount: 1 }],
    leaves: [{ projectId: dave.projectId, projectName: "My tasks" }],
  });
  // The preview changes nothing.
  assert.equal((await bob.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === shared.id)!.ownerId, alice.id);

  const bobStream = await subscribe(BASE, bob.c.cookie);
  const carolStream = await subscribe(BASE, carol.c.cookie);
  const daveStream = await subscribe(BASE, dave.c.cookie);

  const del = await alice.c("DELETE", "/api/me", { password: PW });
  assert.equal(del.status, 204);
  assert.match(del.headers.get("set-cookie") ?? "", /^sid=; .*Max-Age=0/);

  for (const s of [bobStream, carolStream]) {
    const ev = await s.next("project", (d) => d.project.id === shared.id);
    assert.equal(ev.project.ownerId, bob.id);
    assert.deepEqual(ev.project.members.map((m) => m.id).sort(), [bob.id, carol.id].sort());
  }
  const left = await daveStream.next("project", (d) => d.project.id === dave.projectId);
  assert.equal(left.project.ownerId, dave.id);
  assert.deepEqual(left.project.members.map((m) => m.id), [dave.id]);
  await daveStream.none("project-removed");
  await bobStream.none("project-removed");

  // Exactly what the preview said happened.
  assert.equal(projectExists(alice.projectId), false);
  const bobProjects = (await bob.c<Snapshot>("GET", "/api/state")).body.projects;
  assert.equal(bobProjects.find((l) => l.id === shared.id)!.ownerId, bob.id);
  assert.ok((await dave.c<Snapshot>("GET", "/api/state")).body.projects.some((l) => l.id === dave.projectId));
  assert.deepEqual(referencesTo(alice.id), {});
  for (const s of [bobStream, carolStream, daveStream]) s.close();
});

test("remaining members keep the deleted user's tasks with null by-fields, get events; other devices are signed out", async () => {
  const bob = await signup(BASE, "rm_bob");
  const alice = await signup(BASE, "rm_alice");
  await alice.c("POST", `/api/projects/${alice.projectId}/members`, { userId: bob.id });
  await bob.c("POST", `/api/projects/${bob.projectId}/members`, { userId: alice.id });

  // In her own (shared) project and in Bob's: tasks she created, completed, and was assigned.
  const { body: t1 } = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "A made + done", clientOpId: "op-1" });
  await alice.c("PATCH", `/api/tasks/${t1.id}`, { done: true });
  const { body: t2 } = await bob.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "B made, A assigned", assignedTo: alice.id });
  const { body: t3 } = await alice.c<Task>("POST", `/api/projects/${bob.projectId}/tasks`, { title: "A made in Bob's" });
  const { body: t4 } = await bob.c<Task>("POST", `/api/projects/${bob.projectId}/tasks`, { title: "B made, A done" });
  await alice.c("PATCH", `/api/tasks/${t4.id}`, { done: true });

  // Things that must all go with her.
  await alice.c("PATCH", `/api/projects/${bob.projectId}/prefs`, { muted: true });
  await alice.c.raw("PUT", "/api/me/avatar", PNG, "image/png");
  await alice.c("POST", "/api/push/subscribe", { endpoint: "https://push.example.invalid/rm", keys: { p256dh: "k", auth: "a" } });
  await alice.c("POST", `/api/projects/${alice.projectId}/invite`);
  const tok = await newToken(alice.c);

  const laptop = await login("rm_alice");
  const laptopStream = await subscribe(BASE, laptop.cookie);
  const bobStream = await subscribe(BASE, bob.c.cookie);

  assert.equal((await alice.c("DELETE", "/api/me", { password: PW })).status, 204);

  const own = await bobStream.next("project", (d) => d.project.id === alice.projectId);
  assert.equal(own.project.ownerId, bob.id);
  assert.deepEqual(own.project.members.map((m) => m.id), [bob.id]);
  assert.deepEqual((await bobStream.next("project", (d) => d.project.id === bob.projectId)).project.members.map((m) => m.id), [bob.id]);
  const batchA = await bobStream.next("tasks-batch", (d) => d.projectId === alice.projectId);
  const batchB = await bobStream.next("tasks-batch", (d) => d.projectId === bob.projectId);
  for (const t of [...batchA.tasks, ...batchB.tasks]) {
    assert.ok(![t.createdBy, t.completedBy, t.assignedTo].includes(alice.id), `task ${t.id} still mentions alice`);
  }
  assert.deepEqual(batchA.tasks.map((t) => t.id).sort(), [t1.id, t2.id].sort());
  assert.deepEqual(batchB.tasks.map((t) => t.id).sort(), [t3.id, t4.id].sort());
  // Bob was online, so he also hears she went offline.
  await bobStream.next("presence", (d) => d.userId === alice.id && !d.online);

  // Her other device: the stream ends, and the session (and API token) are dead.
  await laptopStream.waitEnded();
  assert.equal((await laptop("GET", "/api/state")).status, 401);
  assert.equal((await alice.c("GET", "/api/me")).status, 401);
  assert.equal((await bearer(tok.secret, "GET", "/api/state")).status, 401);

  const state = (await bob.c<Snapshot>("GET", "/api/state")).body;
  const byId = new Map(state.tasks.map((t) => [t.id, t]));
  assert.deepEqual(
    [t1, t2, t3, t4].map((t) => {
      const s = byId.get(t.id)!;
      return { title: s.title, done: s.done, createdBy: s.createdBy, completedBy: s.completedBy, assignedTo: s.assignedTo };
    }),
    [
      { title: "A made + done", done: true, createdBy: null, completedBy: null, assignedTo: null },
      { title: "B made, A assigned", done: false, createdBy: bob.id, completedBy: null, assignedTo: null },
      { title: "A made in Bob's", done: false, createdBy: null, completedBy: null, assignedTo: null },
      { title: "B made, A done", done: true, createdBy: bob.id, completedBy: null, assignedTo: null },
    ],
  );
  assert.equal(state.users[alice.id], undefined);
  assert.deepEqual(referencesTo(alice.id), {});
  bobStream.close();
});

test("DELETE /api/me: wrong or missing password is 403 and keeps the account; guests need none; tokens get 403", async () => {
  const alice = await signup(BASE, "pw_alice");
  assert.equal((await alice.c("DELETE", "/api/me", { password: "wrong-password" })).status, 403);
  assert.equal((await alice.c("DELETE", "/api/me", {})).status, 403);
  assert.equal((await alice.c("DELETE", "/api/me")).status, 403);
  assert.equal((await alice.c("DELETE", "/api/me", { password: 12345678 })).status, 403);
  assert.equal((await alice.c("GET", "/api/me")).status, 200);

  const tok = await newToken(alice.c);
  assert.equal((await bearer(tok.secret, "DELETE", "/api/me", { password: PW })).status, 403);
  assert.equal((await bearer(tok.secret, "GET", "/api/me/deletion-preview")).status, 403);
  assert.equal((await alice.c("GET", "/api/me")).status, 200);

  const g = await guest(BASE);
  const del = await g.c("DELETE", "/api/me");
  assert.equal(del.status, 204);
  assert.equal((await g.c("GET", "/api/me")).status, 401);
  assert.equal(projectExists(g.projectId), false);
  assert.deepEqual(referencesTo(g.id), {});

  // Rate-limited like password changes.
  let last = 0;
  for (let i = 0; i < 12; i++) last = (await alice.c("DELETE", "/api/me", { password: "nope-nope" })).status;
  assert.equal(last, 429);
  assert.equal((await alice.c("GET", "/api/me")).status, 200);
});

test("GET /api/me/export: an attachment with account, projects, tasks, prefs and token names, and no secrets", async () => {
  const bob = await signup(BASE, "ex_bob");
  await bob.c("PATCH", "/api/me", { email: "ex_bob@example.com" });
  const alice = await signup(BASE, "ex_alice");
  await alice.c("PATCH", "/api/me", { displayName: "Alice", email: "ex_alice@example.com" });
  await alice.c("POST", `/api/projects/${alice.projectId}/members`, { userId: bob.id });
  const { body: kept } = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Keep", notes: "n" });
  const { body: trashed } = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Trashed" });
  await alice.c("DELETE", `/api/tasks/${trashed.id}`);
  await bob.c("POST", `/api/projects/${bob.projectId}/members`, { userId: alice.id });
  await alice.c("PATCH", `/api/projects/${bob.projectId}/prefs`, { muted: true, completed: "hide" });
  const tok = await newToken(alice.c, "My script");

  const res = await alice.c.fetch("/api/me/export");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(res.headers.get("content-disposition"), `attachment; filename="a1-todo-export-ex_alice-${today}.json"`);
  const raw = await res.text();
  const ex = JSON.parse(raw) as AccountExport;

  assert.equal(ex.format, EXPORT_FORMAT);
  assert.ok(!Number.isNaN(Date.parse(ex.exportedAt)));
  assert.deepEqual(Object.keys(ex).sort(), ["account", "apiTokens", "exportedAt", "format", "notes", "projects"]);
  assert.equal(ex.account.id, alice.id);
  assert.equal(ex.account.username, "ex_alice");
  assert.equal(ex.account.displayName, "Alice");
  assert.equal(ex.account.email, "ex_alice@example.com");
  assert.equal(ex.account.guest, false);
  assert.equal(typeof ex.account.createdAt, "number");

  assert.deepEqual(ex.projects.map((l) => l.id).sort(), [alice.projectId, bob.projectId].sort());
  const mine = ex.projects.find((l) => l.id === alice.projectId)!;
  assert.equal(mine.ownerId, alice.id);
  assert.deepEqual(mine.members.map((m) => m.id).sort(), [alice.id, bob.id].sort());
  assert.deepEqual(mine.tasks.map((t) => t.id), [kept.id]);
  assert.equal(mine.tasks[0]!.notes, "n");
  assert.deepEqual(mine.myPrefs, {});
  assert.deepEqual(ex.projects.find((l) => l.id === bob.projectId)!.myPrefs, { muted: true, completed: "hide" });
  assert.deepEqual(ex.apiTokens.map((t) => ({ name: t.name, lastUsedAt: t.lastUsedAt })), [{ name: "My script", lastUsedAt: null }]);
  assert.deepEqual(Object.keys(ex.apiTokens[0]!).sort(), ["createdAt", "lastUsedAt", "name"]);

  for (const secret of ["password_hash", "passwordHash", "token_hash", tok.secret, tok.token.prefix, "ex_bob@example.com",
    alice.c.cookie.slice("sid=".length)]) {
    assert.ok(!raw.includes(secret), `export leaks ${secret}`);
  }
  for (const m of ex.projects.flatMap((l) => l.members)) assert.equal("email" in m, false);

  assert.equal((await bearer(tok.secret, "GET", "/api/me/export")).status, 403);
});

test("inactive guests are cleaned up at startup; recent guests stay; their shared projects pass on", async () => {
  const gdir = mkdtempSync(join(tmpdir(), "a1-guests-"));
  const file = join(gdir, "todo.db");
  let s = await startServer(file);
  try {
    const alice = await signup(s.base, "gc_alice");
    const old = await guest(s.base);
    const oldSolo = await guest(s.base);
    const recent = await guest(s.base);
    await old.c("POST", `/api/projects/${old.projectId}/members`, { userId: alice.id });
    await s.stop();

    const longAgo = Date.now() - (GUEST_INACTIVE_DAYS + 1) * 864e5;
    const db = new DatabaseSync(file);
    for (const id of [old.id, oldSolo.id, recent.id]) db.prepare("UPDATE users SET created_at = ? WHERE id = ?").run(longAgo, id);
    for (const id of [old.id, oldSolo.id]) {
      db.prepare("UPDATE sessions SET created_at = ?, last_used_at = ? WHERE user_id = ?").run(longAgo, longAgo, id);
    }
    // A guest who signed up long ago but used a session yesterday is active.
    db.prepare("UPDATE sessions SET last_used_at = ? WHERE user_id = ?").run(Date.now() - 864e5, recent.id);
    db.close();

    s = await startServer(file);
    const a = client(s.base);
    a.cookie = alice.c.cookie;
    const state = (await a<Snapshot>("GET", "/api/state")).body;
    const inherited = state.projects.find((l) => l.id === old.projectId);
    assert.ok(inherited, "the inactive guest's shared project stays");
    assert.equal(inherited.ownerId, alice.id);
    assert.deepEqual(inherited.members.map((m) => m.id), [alice.id]);
    assert.ok(state.tasks.some((t) => t.projectId === old.projectId && t.createdBy === null), "welcome tasks stay, creator nulled");

    const r = client(s.base);
    r.cookie = recent.c.cookie;
    assert.equal((await r("GET", "/api/me")).status, 200);

    const check = new DatabaseSync(file, { readOnly: true });
    const userIds = (check.prepare("SELECT id FROM users ORDER BY id").all() as { id: number }[]).map((u) => u.id);
    const projectGone = !check.prepare("SELECT 1 FROM projects WHERE id = ?").get(oldSolo.projectId);
    check.close();
    assert.deepEqual(userIds, [alice.id, recent.id]);
    assert.ok(projectGone, "the solo inactive guest's project is deleted");
  } finally {
    await s.stop();
    rmSync(gdir, { recursive: true, force: true });
  }
});

test("POST /api/guest is rate-limited per IP", async () => {
  const s = await startServer();
  try {
    for (let i = 0; i < 20; i++) assert.equal((await client(s.base)("POST", "/api/guest")).status, 200, `guest ${i + 1}`);
    const limited = await client(s.base)("POST", "/api/guest");
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
  } finally {
    await s.stop();
  }
});
