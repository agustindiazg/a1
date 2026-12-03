import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import type { AccountExport, ApiToken, Project, Me, Snapshot, TokenScope } from "../shared/types.ts";
import { client, startServer, subscribe, type Client, type TestServer } from "./helpers.ts";

let srv: TestServer;
let BASE = "";
before(async () => {
  srv = await startServer();
  BASE = srv.base;
});
after(() => srv.stop());

const PW = "password123";

async function signup(username: string) {
  const c = client(BASE);
  assert.equal((await c("POST", "/api/signup", { username, password: PW })).status, 200);
  const { body } = await c<Snapshot>("GET", "/api/state");
  return { c, id: body.user.id, projectId: body.projects[0]!.id };
}

/** An owner with a fresh project shared with `members`. */
async function sharedProject(prefix: string, memberCount = 1) {
  const owner = await signup(`${prefix}_owner`);
  const project = (await owner.c<Project>("POST", "/api/projects", { name: "Shared" })).body;
  const members = [];
  for (let i = 0; i < memberCount; i++) {
    const m = await signup(`${prefix}_m${i}`);
    assert.equal((await owner.c("POST", `/api/projects/${project.id}/members`, { userId: m.id })).status, 200);
    members.push(m);
  }
  return { owner, members, projectId: project.id };
}

async function token(c: Client, scopes: TokenScope[]) {
  const res = await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", { name: `t-${randomBytes(3).toString("hex")}`, scopes });
  assert.equal(res.status, 201);
  const secret = res.body.secret;
  return (method: string, path: string, body?: unknown) =>
    fetch(BASE + path, {
      method,
      headers: { Authorization: `Bearer ${secret}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
}

test("new projects start with no icon, no color and invitePolicy 'members'", async () => {
  const a = await signup("ls_defaults");
  const created = (await a.c<Project>("POST", "/api/projects", { name: "Fresh" })).body;
  assert.equal(created.icon, null);
  assert.equal(created.color, null);
  assert.equal(created.invitePolicy, "members");
  const state = (await a.c<Snapshot>("GET", "/api/state")).body;
  for (const l of state.projects) assert.deepEqual([l.icon, l.color, l.invitePolicy], [null, null, "members"]);
});

test("icon: one emoji is accepted, anything else is 400, null clears it", async () => {
  const a = await signup("ls_icon");
  const patch = (icon: unknown) => a.c<Project>("PATCH", `/api/projects/${a.projectId}`, { icon });

  for (const ok of ["🛒", "👩‍💻", "🇦🇷", "1️⃣", "#️⃣", "❤️", "👍🏽", "🏴󠁧󠁢󠁥󠁮󠁧󠁿"]) {
    const res = await patch(ok);
    assert.equal(res.status, 200, `${JSON.stringify(ok)} should be accepted: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.icon, ok);
  }

  const tooLong = "👨‍👩‍👧‍👦".repeat(2); // 22 units (and two graphemes)
  const oneGraphemeTooLong = "🏳️‍🌈" + "\u{E0061}".repeat(6); // one grapheme, 18 units
  assert.ok(oneGraphemeTooLong.length > 16);
  for (const bad of ["ab", "a", "1", "🛒🛒", "", " ", "​", "‍", "\u{E0061}", "🛒​", "a🛒", tooLong, oneGraphemeTooLong, 5, true, {}]) {
    const res = await patch(bad);
    assert.equal(res.status, 400, `${JSON.stringify(bad)} should be rejected`);
  }
  // Rejected values didn't change it.
  assert.equal((await a.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === a.projectId)!.icon, "🏴󠁧󠁢󠁥󠁮󠁧󠁿");

  const cleared = await patch(null);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.icon, null);
});

test("color: one of PROJECT_COLORS or null", async () => {
  const a = await signup("ls_color");
  const patch = (color: unknown) => a.c<Project>("PATCH", `/api/projects/${a.projectId}`, { color });
  assert.equal((await patch("blue")).body.color, "blue");
  assert.equal((await patch("pink")).body.color, "pink");
  for (const bad of ["Blue", "teal", "#ff0000", "", 3]) assert.equal((await patch(bad)).status, 400, String(bad));
  assert.equal((await a.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === a.projectId)!.color, "pink");
  assert.equal((await patch(null)).body.color, null);
});

test("PATCH /api/projects/:id validates every field before writing anything", async () => {
  const a = await signup("ls_atomic");
  const res = await a.c("PATCH", `/api/projects/${a.projectId}`, { name: "Renamed", icon: "🛒", color: "nope" });
  assert.equal(res.status, 400);
  const project = (await a.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === a.projectId)!;
  assert.deepEqual([project.name, project.icon, project.color], ["My tasks", null, null]);
  // Empty name is still invalid; an empty body changes nothing.
  assert.equal((await a.c("PATCH", `/api/projects/${a.projectId}`, { name: "  " })).status, 400);
  const same = await a.c<Project>("PATCH", `/api/projects/${a.projectId}`, {});
  assert.equal(same.status, 200);
  assert.equal(same.body.name, "My tasks");
  // Non-members get 404 for every field.
  const stranger = await signup("ls_atomic_x");
  assert.equal((await stranger.c("PATCH", `/api/projects/${a.projectId}`, { icon: "🛒" })).status, 404);
  assert.equal((await stranger.c("PATCH", `/api/projects/${a.projectId}`, { invitePolicy: "owner" })).status, 404);
  assert.equal((await stranger.c("PATCH", `/api/projects/${a.projectId}`, {})).status, 404);
});

test("a member renames and styles; every member gets the project event with the new fields", async () => {
  const { owner, members: [m0, m1], projectId } = await sharedProject("ls_live", 2);
  const ownerStream = await subscribe(BASE, owner.c.cookie);
  const otherStream = await subscribe(BASE, m1!.c.cookie);
  try {
    const res = await m0!.c<Project>("PATCH", `/api/projects/${projectId}`, { name: "Groceries", icon: "🛒", color: "green" });
    assert.equal(res.status, 200);
    assert.deepEqual([res.body.name, res.body.icon, res.body.color, res.body.invitePolicy], ["Groceries", "🛒", "green", "members"]);
    for (const s of [ownerStream, otherStream]) {
      const { project } = await s.next("project", (d) => d.project.id === projectId);
      assert.deepEqual([project.name, project.icon, project.color, project.invitePolicy], ["Groceries", "🛒", "green", "members"]);
    }
    // Rejected updates broadcast nothing.
    assert.equal((await m0!.c("PATCH", `/api/projects/${projectId}`, { icon: "ab" })).status, 400);
    await otherStream.none("project", (d) => d.project.id === projectId);
  } finally {
    ownerStream.close();
    otherStream.close();
  }
});

test("invitePolicy: owner only; tokens also need the sharing scope", async () => {
  const { owner, members: [m0], projectId } = await sharedProject("ls_policy");
  const memberStream = await subscribe(BASE, m0!.c.cookie);
  try {
    const res = await owner.c<Project>("PATCH", `/api/projects/${projectId}`, { invitePolicy: "owner" });
    assert.equal(res.status, 200);
    assert.equal(res.body.invitePolicy, "owner");
    assert.equal((await memberStream.next("project", (d) => d.project.id === projectId)).project.invitePolicy, "owner");
  } finally {
    memberStream.close();
  }
  assert.equal((await owner.c("PATCH", `/api/projects/${projectId}`, { invitePolicy: "nobody" })).status, 400);
  assert.equal((await owner.c("PATCH", `/api/projects/${projectId}`, { invitePolicy: null })).status, 400);

  const denied = await m0!.c<{ error: string }>("PATCH", `/api/projects/${projectId}`, { invitePolicy: "members" });
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /owner/i);
  // Name + policy together from a member: nothing is written.
  assert.equal((await m0!.c("PATCH", `/api/projects/${projectId}`, { name: "Hijacked", invitePolicy: "members" })).status, 403);
  const after1 = (await owner.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === projectId)!;
  assert.deepEqual([after1.name, after1.invitePolicy], ["Shared", "owner"]);

  // The owner's token: projects:write alone can style but not change the policy; with sharing it can.
  const narrow = await token(owner.c, ["read", "projects:write"]);
  assert.equal((await narrow("PATCH", `/api/projects/${projectId}`, { color: "red" })).status, 200);
  const noScope = await narrow("PATCH", `/api/projects/${projectId}`, { invitePolicy: "members" });
  assert.equal(noScope.status, 403);
  assert.match(((await noScope.json()) as { error: string }).error, /sharing/);
  assert.equal((await owner.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === projectId)!.invitePolicy, "owner");
  const sharingOnly = await token(owner.c, ["read", "sharing"]);
  assert.equal((await sharingOnly("PATCH", `/api/projects/${projectId}`, { invitePolicy: "members" })).status, 403); // route needs projects:write
  const full = await token(owner.c, ["read", "projects:write", "sharing"]);
  const ok = await full("PATCH", `/api/projects/${projectId}`, { invitePolicy: "members" });
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as Project).invitePolicy, "members");
});

test("invitePolicy 'owner' blocks members from inviting; 'members' allows it again", async () => {
  const { owner, members: [m0], projectId } = await sharedProject("ls_inv");
  const p1 = await signup("ls_inv_p1");
  const p2 = await signup("ls_inv_p2");
  const p3 = await signup("ls_inv_p3");

  // Default: members can invite.
  assert.equal((await m0!.c("POST", `/api/projects/${projectId}/members`, { userId: p1.id })).status, 200);

  assert.equal((await owner.c("PATCH", `/api/projects/${projectId}`, { invitePolicy: "owner" })).status, 200);
  const blocked = await m0!.c<{ error: string }>("POST", `/api/projects/${projectId}/members`, { userId: p2.id });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error, "Only the owner can invite people to this project");
  assert.equal((await m0!.c("POST", `/api/projects/${projectId}/members`, { username: "ls_inv_p2" })).status, 403);
  assert.ok(!(await owner.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === projectId)!.members.some((m) => m.id === p2.id));
  // Non-members still get 404, not 403.
  assert.equal((await p3.c("POST", `/api/projects/${projectId}/members`, { userId: p3.id })).status, 404);
  // The owner can still invite.
  assert.equal((await owner.c("POST", `/api/projects/${projectId}/members`, { userId: p2.id })).status, 200);

  assert.equal((await owner.c("PATCH", `/api/projects/${projectId}`, { invitePolicy: "members" })).status, 200);
  assert.equal((await m0!.c("POST", `/api/projects/${projectId}/members`, { userId: p3.id })).status, 200);
});

test("owner-only actions keep their 404/403 behavior through can()", async () => {
  const { owner, members: [m0], projectId } = await sharedProject("ls_can");
  const stranger = await signup("ls_can_x");
  const cases: [string, string, unknown?][] = [
    ["DELETE", `/api/projects/${projectId}`],
    ["POST", `/api/projects/${projectId}/invite`],
    ["DELETE", `/api/projects/${projectId}/invite`],
    ["PATCH", `/api/projects/${projectId}/owner`, { userId: m0!.id }],
    ["DELETE", `/api/projects/${projectId}/members/${owner.id}`],
  ];
  for (const [method, path, body] of cases) {
    assert.equal((await stranger.c(method, path, body)).status, 404, `${method} ${path} (stranger)`);
  }
  assert.equal((await m0!.c<{ error: string }>("DELETE", `/api/projects/${projectId}`)).body.error, "Only the owner can delete this project");
  assert.equal((await m0!.c<{ error: string }>("POST", `/api/projects/${projectId}/invite`)).body.error, "Only the owner can manage invite links");
  assert.equal((await m0!.c<{ error: string }>("DELETE", `/api/projects/${projectId}/invite`)).body.error, "Only the owner can manage invite links");
  assert.equal((await m0!.c<{ error: string }>("PATCH", `/api/projects/${projectId}/owner`, { userId: m0!.id })).body.error, "Only the owner can transfer ownership");
  // Removing the owner is a 400 (owners leave by transferring), as before.
  assert.equal((await m0!.c("DELETE", `/api/projects/${projectId}/members/${owner.id}?transferTo=${m0!.id}`)).status, 400);
  const p = await signup("ls_can_p");
  await owner.c("POST", `/api/projects/${projectId}/members`, { userId: p.id });
  const removeOther = await m0!.c<{ error: string }>("DELETE", `/api/projects/${projectId}/members/${p.id}`);
  assert.equal(removeOther.status, 403);
  assert.equal(removeOther.body.error, "Only the owner can remove other members");
  // Members can still view the invite link, leave, and edit tasks.
  assert.equal((await m0!.c("GET", `/api/projects/${projectId}/invite`)).status, 200);
  assert.equal((await m0!.c("POST", `/api/projects/${projectId}/tasks`, { title: "Milk" })).status, 201);
  assert.equal((await p.c("DELETE", `/api/projects/${projectId}/members/${p.id}`)).status, 204);
  assert.equal((await owner.c("DELETE", `/api/projects/${projectId}/members/${m0!.id}`)).status, 204);
});

test("the snapshot and the export include icon, color and invitePolicy", async () => {
  const a = await signup("ls_export");
  await a.c("PATCH", `/api/projects/${a.projectId}`, { icon: "🇦🇷", color: "purple", invitePolicy: "owner" });
  const snapProject = (await a.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === a.projectId)!;
  assert.deepEqual([snapProject.icon, snapProject.color, snapProject.invitePolicy], ["🇦🇷", "purple", "owner"]);
  const exp = await a.c<AccountExport>("GET", "/api/me/export");
  assert.equal(exp.status, 200);
  const expProject = exp.body.projects.find((l) => l.id === a.projectId)!;
  assert.deepEqual([expProject.icon, expProject.color, expProject.invitePolicy], ["🇦🇷", "purple", "owner"]);
  assert.equal(exp.body.account.startView, "last");
});

test("startView: defaults to 'last', can be set, is validated, and reaches other devices as `me`", async () => {
  const a = await signup("ls_start");
  assert.equal((await a.c<Me>("GET", "/api/me")).body.startView, "last");
  const other = client(BASE);
  other.cookie = a.c.cookie;
  const stream = await subscribe(BASE, other.cookie);
  try {
    const res = await a.c<Me>("PATCH", "/api/me", { startView: "today" });
    assert.equal(res.status, 200);
    assert.equal(res.body.startView, "today");
    assert.equal((await stream.next("me")).me.startView, "today");
  } finally {
    stream.close();
  }
  for (const bad of ["inbox", "", null, 1]) assert.equal((await a.c("PATCH", "/api/me", { startView: bad })).status, 400, String(bad));
  assert.equal((await a.c<Me>("GET", "/api/me")).body.startView, "today");
  assert.equal((await a.c<Snapshot>("GET", "/api/state")).body.user.startView, "today");
  for (const v of ["upcoming", "assigned", "last"] as const) assert.equal((await a.c<Me>("PATCH", "/api/me", { startView: v })).body.startView, v);
});

test("migrates a pre-Phase-3 database: project settings get defaults, roles are 'member'", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a1-ls-migrate-"));
  const file = join(dir, "old.db");
  const now = Date.now();
  const old = new DatabaseSync(file);
  // The schema just before Phase 3 (no projects.icon/color/invite_policy, project_members.role, users.start_view).
  old.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL, is_guest INTEGER NOT NULL DEFAULT 0, display_name TEXT, email TEXT, password_changed_at INTEGER,
      default_completed TEXT NOT NULL DEFAULT 'section');
    CREATE TABLE sessions (id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL, user_agent TEXT, last_used_at INTEGER);
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT NOT NULL, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL);
    CREATE TABLE project_members (project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, joined_at INTEGER NOT NULL DEFAULT 0,
      position REAL NOT NULL DEFAULT 0, last_seen_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (project_id, user_id));
  `);
  const salt = randomBytes(16);
  const hash = `${salt.toString("hex")}:${scryptSync(PW, salt, 64).toString("hex")}`;
  old.prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES (1, 'oldowner', ?, ?), (2, 'oldmember', ?, ?)").run(hash, now, hash, now);
  old.prepare("INSERT INTO sessions (token, user_id, created_at, last_used_at) VALUES ('s-owner', 1, ?, ?), ('s-member', 2, ?, ?)").run(now, now, now, now);
  old.prepare("INSERT INTO projects (id, name, owner_id, created_at) VALUES (1, 'Old shared', 1, ?)").run(now);
  old.prepare("INSERT INTO project_members (project_id, user_id, joined_at) VALUES (1, 1, ?), (1, 2, ?)").run(now, now);
  old.close();

  try {
    for (let run = 0; run < 2; run++) {
      const s = await startServer(file);
      try {
        const owner = client(s.base);
        owner.cookie = "sid=s-owner";
        const member = client(s.base);
        member.cookie = "sid=s-member";
        const state = (await owner<Snapshot>("GET", "/api/state")).body;
        assert.equal(state.user.startView, run === 0 ? "last" : "upcoming");
        const project = state.projects.find((l) => l.id === 1)!;
        if (run === 0) {
          assert.deepEqual([project.name, project.icon, project.color, project.invitePolicy], ["Old shared", null, null, "members"]);
          // Existing members are plain members: they can style, not set the policy.
          assert.equal((await member<Project>("PATCH", "/api/projects/1", { icon: "📦", color: "orange" })).status, 200);
          assert.equal((await member("PATCH", "/api/projects/1", { invitePolicy: "owner" })).status, 403);
          assert.equal((await owner("PATCH", "/api/projects/1", { invitePolicy: "owner" })).status, 200);
          assert.equal((await owner("PATCH", "/api/me", { startView: "upcoming" })).status, 200);
        } else {
          // Second start on the migrated file keeps what was written.
          assert.deepEqual([project.icon, project.color, project.invitePolicy], ["📦", "orange", "owner"]);
        }
      } finally {
        await s.stop();
      }
    }
    const db = new DatabaseSync(file);
    const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    for (const c of ["icon", "color", "invite_policy"]) assert.ok(cols("projects").includes(c), c);
    assert.ok(cols("project_members").includes("role"));
    assert.ok(cols("users").includes("start_view"));
    assert.deepEqual(db.prepare("SELECT DISTINCT role FROM project_members").all().map((r) => (r as { role: string }).role), ["member"]);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("with invitePolicy owner, members can't read the invite link to pass it on", async () => {
  const owner = await signup("ls_link_owner");
  const member = await signup("ls_link_member");
  await owner.c("POST", `/api/projects/${owner.projectId}/members`, { userId: member.id });
  assert.equal((await owner.c("POST", `/api/projects/${owner.projectId}/invite`)).status, 200);
  assert.equal((await member.c("GET", `/api/projects/${owner.projectId}/invite`)).status, 200);
  await owner.c("PATCH", `/api/projects/${owner.projectId}`, { invitePolicy: "owner" });
  assert.equal((await member.c("GET", `/api/projects/${owner.projectId}/invite`)).status, 403);
  assert.equal((await owner.c("GET", `/api/projects/${owner.projectId}/invite`)).status, 200);
});

test("QA: icons are exactly one RGI emoji; text symbols get U+FE0F; whitespace is trimmed", async () => {
  const { owner, projectId } = await sharedProject("ls_rgi", 0);
  const set = (icon: unknown) => owner.c<Project>("PATCH", `/api/projects/${projectId}`, { icon });
  assert.equal((await set("☺")).body.icon, "☺️");
  assert.equal((await set(" 😀 ")).body.icon, "😀");
  assert.equal((await set("👍🏽")).status, 200);
  for (const bad of ["😀́́́", "😀\u{E0068}\u{E0069}", "😀‍", "😀︎", "©x"]) {
    assert.equal((await set(bad)).status, 400, JSON.stringify(bad));
  }
});

test("QA: switching to 'Only me' replaces the invite link, so copies members saw stop working", async () => {
  const { owner, members, projectId } = await sharedProject("ls_rotate", 1);
  const { body: before } = await owner.c<{ token: string }>("POST", `/api/projects/${projectId}/invite`);
  const { body: seen } = await members[0]!.c<{ token: string }>("GET", `/api/projects/${projectId}/invite`);
  assert.equal(seen.token, before.token);
  await owner.c("PATCH", `/api/projects/${projectId}`, { invitePolicy: "owner" });
  const outsider = await signup("ls_rotate_out");
  assert.notEqual((await outsider.c("POST", `/api/invites/${before.token}/join`)).status, 200);
  const { body: after } = await owner.c<{ token: string }>("GET", `/api/projects/${projectId}/invite`);
  assert.ok(after.token && after.token !== before.token);
  assert.equal((await outsider.c("POST", `/api/invites/${after.token}/join`)).status, 200);
});

test("cover: a named cover is accepted, anything else is 400, null clears it, members see it", async () => {
  const { owner, members, projectId } = await sharedProject("ls_cover");
  const patch = (c: Client, cover: unknown) => c<Project>("PATCH", `/api/projects/${projectId}`, { cover });

  const fresh = (await owner.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === projectId)!;
  assert.equal(fresh.cover, null);

  const set = await patch(members[0]!.c, "ocean");
  assert.equal(set.status, 200);
  assert.equal(set.body.cover, "ocean");
  const seen = (await owner.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === projectId)!;
  assert.equal(seen.cover, "ocean");

  for (const bad of ["", "Ocean", "https://example.com/a.png", 3, true, {}]) {
    assert.equal((await patch(owner.c, bad)).status, 400, `${JSON.stringify(bad)} should be rejected`);
  }
  assert.equal((await patch(owner.c, null)).body.cover, null);
});

test("description: optional text is trimmed, shared across members, rejects oversized/non-strings, and empty/null clears it", async () => {
  const { owner, members, projectId } = await sharedProject("ls_desc");
  const patch = (c: Client, description: unknown) => c<Project>("PATCH", `/api/projects/${projectId}`, { description });

  const fresh = (await owner.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === projectId)!;
  assert.equal(fresh.description, null);

  const set = await patch(members[0]!.c, "  Viaje de invierno en familia  ");
  assert.equal(set.status, 200);
  assert.equal(set.body.description, "Viaje de invierno en familia");
  const seen = (await owner.c<Snapshot>("GET", "/api/state")).body.projects.find((l) => l.id === projectId)!;
  assert.equal(seen.description, "Viaje de invierno en familia");

  for (const bad of [42, true, {}, "x".repeat(501)]) {
    assert.equal((await patch(owner.c, bad)).status, 400, `${typeof bad} should be rejected`);
  }
  assert.equal((await patch(owner.c, "   ")).body.description, null);
  assert.equal((await patch(owner.c, "Otro texto")).body.description, "Otro texto");
  assert.equal((await patch(owner.c, null)).body.description, null);
});
