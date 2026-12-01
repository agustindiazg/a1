import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, scryptSync } from "node:crypto";
import type { AccountExport, ApiToken, List, Me, Snapshot, TokenScope } from "../shared/types.ts";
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
  return { c, id: body.user.id, listId: body.lists[0]!.id };
}

/** An owner with a fresh list shared with `members`. */
async function sharedList(prefix: string, memberCount = 1) {
  const owner = await signup(`${prefix}_owner`);
  const list = (await owner.c<List>("POST", "/api/lists", { name: "Shared" })).body;
  const members = [];
  for (let i = 0; i < memberCount; i++) {
    const m = await signup(`${prefix}_m${i}`);
    assert.equal((await owner.c("POST", `/api/lists/${list.id}/members`, { userId: m.id })).status, 200);
    members.push(m);
  }
  return { owner, members, listId: list.id };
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

test("new lists start with no icon, no color and invitePolicy 'members'", async () => {
  const a = await signup("ls_defaults");
  const created = (await a.c<List>("POST", "/api/lists", { name: "Fresh" })).body;
  assert.equal(created.icon, null);
  assert.equal(created.color, null);
  assert.equal(created.invitePolicy, "members");
  const state = (await a.c<Snapshot>("GET", "/api/state")).body;
  for (const l of state.lists) assert.deepEqual([l.icon, l.color, l.invitePolicy], [null, null, "members"]);
});

test("icon: one emoji is accepted, anything else is 400, null clears it", async () => {
  const a = await signup("ls_icon");
  const patch = (icon: unknown) => a.c<List>("PATCH", `/api/lists/${a.listId}`, { icon });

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
  assert.equal((await a.c<Snapshot>("GET", "/api/state")).body.lists.find((l) => l.id === a.listId)!.icon, "🏴󠁧󠁢󠁥󠁮󠁧󠁿");

  const cleared = await patch(null);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.icon, null);
});

test("color: one of LIST_COLORS or null", async () => {
  const a = await signup("ls_color");
  const patch = (color: unknown) => a.c<List>("PATCH", `/api/lists/${a.listId}`, { color });
  assert.equal((await patch("blue")).body.color, "blue");
  assert.equal((await patch("pink")).body.color, "pink");
  for (const bad of ["Blue", "teal", "#ff0000", "", 3]) assert.equal((await patch(bad)).status, 400, String(bad));
  assert.equal((await a.c<Snapshot>("GET", "/api/state")).body.lists.find((l) => l.id === a.listId)!.color, "pink");
  assert.equal((await patch(null)).body.color, null);
});

test("PATCH /api/lists/:id validates every field before writing anything", async () => {
  const a = await signup("ls_atomic");
  const res = await a.c("PATCH", `/api/lists/${a.listId}`, { name: "Renamed", icon: "🛒", color: "nope" });
  assert.equal(res.status, 400);
  const list = (await a.c<Snapshot>("GET", "/api/state")).body.lists.find((l) => l.id === a.listId)!;
  assert.deepEqual([list.name, list.icon, list.color], ["My tasks", null, null]);
  // Empty name is still invalid; an empty body changes nothing.
  assert.equal((await a.c("PATCH", `/api/lists/${a.listId}`, { name: "  " })).status, 400);
  const same = await a.c<List>("PATCH", `/api/lists/${a.listId}`, {});
  assert.equal(same.status, 200);
  assert.equal(same.body.name, "My tasks");
  // Non-members get 404 for every field.
  const stranger = await signup("ls_atomic_x");
  assert.equal((await stranger.c("PATCH", `/api/lists/${a.listId}`, { icon: "🛒" })).status, 404);
  assert.equal((await stranger.c("PATCH", `/api/lists/${a.listId}`, { invitePolicy: "owner" })).status, 404);
  assert.equal((await stranger.c("PATCH", `/api/lists/${a.listId}`, {})).status, 404);
});

test("a member renames and styles; every member gets the list event with the new fields", async () => {
  const { owner, members: [m0, m1], listId } = await sharedList("ls_live", 2);
  const ownerStream = await subscribe(BASE, owner.c.cookie);
  const otherStream = await subscribe(BASE, m1!.c.cookie);
  try {
    const res = await m0!.c<List>("PATCH", `/api/lists/${listId}`, { name: "Groceries", icon: "🛒", color: "green" });
    assert.equal(res.status, 200);
    assert.deepEqual([res.body.name, res.body.icon, res.body.color, res.body.invitePolicy], ["Groceries", "🛒", "green", "members"]);
    for (const s of [ownerStream, otherStream]) {
      const { list } = await s.next("list", (d) => d.list.id === listId);
      assert.deepEqual([list.name, list.icon, list.color, list.invitePolicy], ["Groceries", "🛒", "green", "members"]);
    }
    // Rejected updates broadcast nothing.
    assert.equal((await m0!.c("PATCH", `/api/lists/${listId}`, { icon: "ab" })).status, 400);
    await otherStream.none("list", (d) => d.list.id === listId);
  } finally {
    ownerStream.close();
    otherStream.close();
  }
});

test("invitePolicy: owner only; tokens also need the sharing scope", async () => {
  const { owner, members: [m0], listId } = await sharedList("ls_policy");
  const memberStream = await subscribe(BASE, m0!.c.cookie);
  try {
    const res = await owner.c<List>("PATCH", `/api/lists/${listId}`, { invitePolicy: "owner" });
    assert.equal(res.status, 200);
    assert.equal(res.body.invitePolicy, "owner");
    assert.equal((await memberStream.next("list", (d) => d.list.id === listId)).list.invitePolicy, "owner");
  } finally {
    memberStream.close();
  }
  assert.equal((await owner.c("PATCH", `/api/lists/${listId}`, { invitePolicy: "nobody" })).status, 400);
  assert.equal((await owner.c("PATCH", `/api/lists/${listId}`, { invitePolicy: null })).status, 400);

  const denied = await m0!.c<{ error: string }>("PATCH", `/api/lists/${listId}`, { invitePolicy: "members" });
  assert.equal(denied.status, 403);
  assert.match(denied.body.error, /owner/i);
  // Name + policy together from a member: nothing is written.
  assert.equal((await m0!.c("PATCH", `/api/lists/${listId}`, { name: "Hijacked", invitePolicy: "members" })).status, 403);
  const after1 = (await owner.c<Snapshot>("GET", "/api/state")).body.lists.find((l) => l.id === listId)!;
  assert.deepEqual([after1.name, after1.invitePolicy], ["Shared", "owner"]);

  // The owner's token: lists:write alone can style but not change the policy; with sharing it can.
  const narrow = await token(owner.c, ["read", "lists:write"]);
  assert.equal((await narrow("PATCH", `/api/lists/${listId}`, { color: "red" })).status, 200);
  const noScope = await narrow("PATCH", `/api/lists/${listId}`, { invitePolicy: "members" });
  assert.equal(noScope.status, 403);
  assert.match(((await noScope.json()) as { error: string }).error, /sharing/);
  assert.equal((await owner.c<Snapshot>("GET", "/api/state")).body.lists.find((l) => l.id === listId)!.invitePolicy, "owner");
  const sharingOnly = await token(owner.c, ["read", "sharing"]);
  assert.equal((await sharingOnly("PATCH", `/api/lists/${listId}`, { invitePolicy: "members" })).status, 403); // route needs lists:write
  const full = await token(owner.c, ["read", "lists:write", "sharing"]);
  const ok = await full("PATCH", `/api/lists/${listId}`, { invitePolicy: "members" });
  assert.equal(ok.status, 200);
  assert.equal(((await ok.json()) as List).invitePolicy, "members");
});

test("invitePolicy 'owner' blocks members from inviting; 'members' allows it again", async () => {
  const { owner, members: [m0], listId } = await sharedList("ls_inv");
  const p1 = await signup("ls_inv_p1");
  const p2 = await signup("ls_inv_p2");
  const p3 = await signup("ls_inv_p3");

  // Default: members can invite.
  assert.equal((await m0!.c("POST", `/api/lists/${listId}/members`, { userId: p1.id })).status, 200);

  assert.equal((await owner.c("PATCH", `/api/lists/${listId}`, { invitePolicy: "owner" })).status, 200);
  const blocked = await m0!.c<{ error: string }>("POST", `/api/lists/${listId}/members`, { userId: p2.id });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error, "Only the owner can invite people to this list");
  assert.equal((await m0!.c("POST", `/api/lists/${listId}/members`, { username: "ls_inv_p2" })).status, 403);
  assert.ok(!(await owner.c<Snapshot>("GET", "/api/state")).body.lists.find((l) => l.id === listId)!.members.some((m) => m.id === p2.id));
  // Non-members still get 404, not 403.
  assert.equal((await p3.c("POST", `/api/lists/${listId}/members`, { userId: p3.id })).status, 404);
  // The owner can still invite.
  assert.equal((await owner.c("POST", `/api/lists/${listId}/members`, { userId: p2.id })).status, 200);

  assert.equal((await owner.c("PATCH", `/api/lists/${listId}`, { invitePolicy: "members" })).status, 200);
  assert.equal((await m0!.c("POST", `/api/lists/${listId}/members`, { userId: p3.id })).status, 200);
});

test("owner-only actions keep their 404/403 behavior through can()", async () => {
  const { owner, members: [m0], listId } = await sharedList("ls_can");
  const stranger = await signup("ls_can_x");
  const cases: [string, string, unknown?][] = [
    ["DELETE", `/api/lists/${listId}`],
    ["POST", `/api/lists/${listId}/invite`],
    ["DELETE", `/api/lists/${listId}/invite`],
    ["PATCH", `/api/lists/${listId}/owner`, { userId: m0!.id }],
    ["DELETE", `/api/lists/${listId}/members/${owner.id}`],
  ];
  for (const [method, path, body] of cases) {
    assert.equal((await stranger.c(method, path, body)).status, 404, `${method} ${path} (stranger)`);
  }
  assert.equal((await m0!.c<{ error: string }>("DELETE", `/api/lists/${listId}`)).body.error, "Only the owner can delete this list");
  assert.equal((await m0!.c<{ error: string }>("POST", `/api/lists/${listId}/invite`)).body.error, "Only the owner can manage invite links");
  assert.equal((await m0!.c<{ error: string }>("DELETE", `/api/lists/${listId}/invite`)).body.error, "Only the owner can manage invite links");
  assert.equal((await m0!.c<{ error: string }>("PATCH", `/api/lists/${listId}/owner`, { userId: m0!.id })).body.error, "Only the owner can transfer ownership");
  // Removing the owner is a 400 (owners leave by transferring), as before.
  assert.equal((await m0!.c("DELETE", `/api/lists/${listId}/members/${owner.id}?transferTo=${m0!.id}`)).status, 400);
  const p = await signup("ls_can_p");
  await owner.c("POST", `/api/lists/${listId}/members`, { userId: p.id });
  const removeOther = await m0!.c<{ error: string }>("DELETE", `/api/lists/${listId}/members/${p.id}`);
  assert.equal(removeOther.status, 403);
  assert.equal(removeOther.body.error, "Only the owner can remove other members");
  // Members can still view the invite link, leave, and edit tasks.
  assert.equal((await m0!.c("GET", `/api/lists/${listId}/invite`)).status, 200);
  assert.equal((await m0!.c("POST", `/api/lists/${listId}/tasks`, { title: "Milk" })).status, 201);
  assert.equal((await p.c("DELETE", `/api/lists/${listId}/members/${p.id}`)).status, 204);
  assert.equal((await owner.c("DELETE", `/api/lists/${listId}/members/${m0!.id}`)).status, 204);
});

test("the snapshot and the export include icon, color and invitePolicy", async () => {
  const a = await signup("ls_export");
  await a.c("PATCH", `/api/lists/${a.listId}`, { icon: "🇦🇷", color: "purple", invitePolicy: "owner" });
  const snapList = (await a.c<Snapshot>("GET", "/api/state")).body.lists.find((l) => l.id === a.listId)!;
  assert.deepEqual([snapList.icon, snapList.color, snapList.invitePolicy], ["🇦🇷", "purple", "owner"]);
  const exp = await a.c<AccountExport>("GET", "/api/me/export");
  assert.equal(exp.status, 200);
  const expList = exp.body.lists.find((l) => l.id === a.listId)!;
  assert.deepEqual([expList.icon, expList.color, expList.invitePolicy], ["🇦🇷", "purple", "owner"]);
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

test("migrates a pre-Phase-3 database: list settings get defaults, roles are 'member'", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a1-ls-migrate-"));
  const file = join(dir, "old.db");
  const now = Date.now();
  const old = new DatabaseSync(file);
  // The schema just before Phase 3 (no lists.icon/color/invite_policy, list_members.role, users.start_view).
  old.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL, is_guest INTEGER NOT NULL DEFAULT 0, display_name TEXT, email TEXT, password_changed_at INTEGER,
      default_completed TEXT NOT NULL DEFAULT 'section');
    CREATE TABLE sessions (id INTEGER PRIMARY KEY, token TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL, user_agent TEXT, last_used_at INTEGER);
    CREATE TABLE lists (id INTEGER PRIMARY KEY, name TEXT NOT NULL, owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL);
    CREATE TABLE list_members (list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, joined_at INTEGER NOT NULL DEFAULT 0,
      position REAL NOT NULL DEFAULT 0, last_seen_at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (list_id, user_id));
  `);
  const salt = randomBytes(16);
  const hash = `${salt.toString("hex")}:${scryptSync(PW, salt, 64).toString("hex")}`;
  old.prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES (1, 'oldowner', ?, ?), (2, 'oldmember', ?, ?)").run(hash, now, hash, now);
  old.prepare("INSERT INTO sessions (token, user_id, created_at, last_used_at) VALUES ('s-owner', 1, ?, ?), ('s-member', 2, ?, ?)").run(now, now, now, now);
  old.prepare("INSERT INTO lists (id, name, owner_id, created_at) VALUES (1, 'Old shared', 1, ?)").run(now);
  old.prepare("INSERT INTO list_members (list_id, user_id, joined_at) VALUES (1, 1, ?), (1, 2, ?)").run(now, now);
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
        const list = state.lists.find((l) => l.id === 1)!;
        if (run === 0) {
          assert.deepEqual([list.name, list.icon, list.color, list.invitePolicy], ["Old shared", null, null, "members"]);
          // Existing members are plain members: they can style, not set the policy.
          assert.equal((await member<List>("PATCH", "/api/lists/1", { icon: "📦", color: "orange" })).status, 200);
          assert.equal((await member("PATCH", "/api/lists/1", { invitePolicy: "owner" })).status, 403);
          assert.equal((await owner("PATCH", "/api/lists/1", { invitePolicy: "owner" })).status, 200);
          assert.equal((await owner("PATCH", "/api/me", { startView: "upcoming" })).status, 200);
        } else {
          // Second start on the migrated file keeps what was written.
          assert.deepEqual([list.icon, list.color, list.invitePolicy], ["📦", "orange", "owner"]);
        }
      } finally {
        await s.stop();
      }
    }
    const db = new DatabaseSync(file);
    const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    for (const c of ["icon", "color", "invite_policy"]) assert.ok(cols("lists").includes(c), c);
    assert.ok(cols("list_members").includes("role"));
    assert.ok(cols("users").includes("start_view"));
    assert.deepEqual(db.prepare("SELECT DISTINCT role FROM list_members").all().map((r) => (r as { role: string }).role), ["member"]);
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("with invitePolicy owner, members can't read the invite link to pass it on", async () => {
  const owner = await signup("ls_link_owner");
  const member = await signup("ls_link_member");
  await owner.c("POST", `/api/lists/${owner.listId}/members`, { userId: member.id });
  assert.equal((await owner.c("POST", `/api/lists/${owner.listId}/invite`)).status, 200);
  assert.equal((await member.c("GET", `/api/lists/${owner.listId}/invite`)).status, 200);
  await owner.c("PATCH", `/api/lists/${owner.listId}`, { invitePolicy: "owner" });
  assert.equal((await member.c("GET", `/api/lists/${owner.listId}/invite`)).status, 403);
  assert.equal((await owner.c("GET", `/api/lists/${owner.listId}/invite`)).status, 200);
});

test("QA: icons are exactly one RGI emoji; text symbols get U+FE0F; whitespace is trimmed", async () => {
  const { owner, listId } = await sharedList("ls_rgi", 0);
  const set = (icon: unknown) => owner.c<List>("PATCH", `/api/lists/${listId}`, { icon });
  assert.equal((await set("☺")).body.icon, "☺️");
  assert.equal((await set(" 😀 ")).body.icon, "😀");
  assert.equal((await set("👍🏽")).status, 200);
  for (const bad of ["😀́́́", "😀\u{E0068}\u{E0069}", "😀‍", "😀︎", "©x"]) {
    assert.equal((await set(bad)).status, 400, JSON.stringify(bad));
  }
});

test("QA: switching to 'Only me' replaces the invite link, so copies members saw stop working", async () => {
  const { owner, members, listId } = await sharedList("ls_rotate", 1);
  const { body: before } = await owner.c<{ token: string }>("POST", `/api/lists/${listId}/invite`);
  const { body: seen } = await members[0]!.c<{ token: string }>("GET", `/api/lists/${listId}/invite`);
  assert.equal(seen.token, before.token);
  await owner.c("PATCH", `/api/lists/${listId}`, { invitePolicy: "owner" });
  const outsider = await signup("ls_rotate_out");
  assert.notEqual((await outsider.c("POST", `/api/invites/${before.token}/join`)).status, 200);
  const { body: after } = await owner.c<{ token: string }>("GET", `/api/lists/${listId}/invite`);
  assert.ok(after.token && after.token !== before.token);
  assert.equal((await outsider.c("POST", `/api/invites/${after.token}/join`)).status, 200);
});

test("cover: a named cover is accepted, anything else is 400, null clears it, members see it", async () => {
  const { owner, members, listId } = await sharedList("ls_cover");
  const patch = (c: Client, cover: unknown) => c<List>("PATCH", `/api/lists/${listId}`, { cover });

  const fresh = (await owner.c<Snapshot>("GET", "/api/state")).body.lists.find((l) => l.id === listId)!;
  assert.equal(fresh.cover, null);

  const set = await patch(members[0]!.c, "ocean");
  assert.equal(set.status, 200);
  assert.equal(set.body.cover, "ocean");
  const seen = (await owner.c<Snapshot>("GET", "/api/state")).body.lists.find((l) => l.id === listId)!;
  assert.equal(seen.cover, "ocean");

  for (const bad of ["", "Ocean", "https://example.com/a.png", 3, true, {}]) {
    assert.equal((await patch(owner.c, bad)).status, 400, `${JSON.stringify(bad)} should be rejected`);
  }
  assert.equal((await patch(owner.c, null)).body.cover, null);
});
