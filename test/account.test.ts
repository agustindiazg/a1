import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { AVATAR_MAX_BYTES, type Project, type Me, type SessionInfo, type Snapshot, type Task, type UserSearchResponse } from "../shared/types.ts";
import { client, startServer, subscribe, type TestServer } from "./helpers.ts";

let srv: TestServer;
let BASE = "";
before(async () => {
  srv = await startServer();
  BASE = srv.base;
});
after(() => srv.stop());

const PW = "password123";

async function signup(username: string, ua?: string) {
  const c = client(BASE, ua);
  assert.equal((await c("POST", "/api/signup", { username, password: PW })).status, 200);
  const { body } = await c<Snapshot>("GET", "/api/state");
  return { c, id: body.user.id, projectId: body.projects[0]!.id };
}

async function login(username: string, password = PW, ua?: string) {
  const c = client(BASE, ua);
  const r = await c("POST", "/api/login", { username, password });
  return { c, status: r.status };
}

async function guest() {
  const c = client(BASE);
  assert.equal((await c("POST", "/api/guest")).status, 200);
  const { body } = await c<Snapshot>("GET", "/api/state");
  return { c, id: body.user.id, projectId: body.projects[0]!.id, username: body.user.username };
}

const PNG = (extra = 16) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array<number>(extra).fill(7)]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const WEBP = new Uint8Array([...Buffer.from("RIFF"), 0, 0, 0, 0, ...Buffer.from("WEBP"), ...Buffer.from("VP8 ")]);

test("PATCH /api/me: username, display name, email rules", async () => {
  const alice = await signup("me_alice");
  await signup("me_bob");

  const me = await alice.c<Me>("GET", "/api/me");
  assert.deepEqual(me.body, {
    id: alice.id,
    username: "me_alice",
    displayName: null,
    avatarVersion: null,
    guest: false,
    email: null,
    defaultCompleted: "inline",
    startView: "last",
    timezone: null,
  });
  assert.equal((await client(BASE)("GET", "/api/me")).status, 401);

  // Rename (no limit on how often), case changes of your own name are fine.
  assert.equal((await alice.c<Me>("PATCH", "/api/me", { username: " me_alice2 " })).body.username, "me_alice2");
  assert.equal((await alice.c<Me>("PATCH", "/api/me", { username: "Me_Alice2" })).body.username, "Me_Alice2");
  // Taken, case-insensitively.
  assert.equal((await alice.c("PATCH", "/api/me", { username: "ME_BOB" })).status, 409);
  // Reserved prefix, invalid characters, too long, empty.
  assert.equal((await alice.c("PATCH", "/api/me", { username: "Guest_abc" })).status, 400);
  assert.equal((await alice.c("PATCH", "/api/me", { username: "has space" })).status, 400);
  assert.equal((await alice.c("PATCH", "/api/me", { username: "a".repeat(33) })).status, 400);
  assert.equal((await alice.c("PATCH", "/api/me", { username: "" })).status, 400);
  assert.equal((await alice.c("PATCH", "/api/me", { username: 42 })).status, 400);

  // Display name: trimmed, "" and null clear it, length capped.
  assert.equal((await alice.c<Me>("PATCH", "/api/me", { displayName: "  Alice A.  " })).body.displayName, "Alice A.");
  assert.equal((await alice.c<Me>("PATCH", "/api/me", { displayName: "   " })).body.displayName, null);
  assert.equal((await alice.c<Me>("PATCH", "/api/me", { displayName: "Alice" })).body.displayName, "Alice");
  assert.equal((await alice.c<Me>("PATCH", "/api/me", { displayName: null })).body.displayName, null);
  assert.equal((await alice.c("PATCH", "/api/me", { displayName: "x".repeat(51) })).status, 400);
  assert.equal((await alice.c("PATCH", "/api/me", { displayName: 5 })).status, 400);

  // Email: trimmed + lower-cased, unique, sanity-checked, clearable.
  assert.equal((await alice.c<Me>("PATCH", "/api/me", { email: "  Alice@Example.COM " })).body.email, "alice@example.com");
  const bob = await login("me_bob");
  assert.equal((await bob.c("PATCH", "/api/me", { email: "ALICE@example.com" })).status, 409);
  for (const bad of ["nope", "a@b", "a@@b.com", "@b.com", "a@.com", "a b@c.com", `${"a".repeat(250)}@b.com`]) {
    assert.equal((await alice.c("PATCH", "/api/me", { email: bad })).status, 400, bad);
  }
  assert.equal((await alice.c<Me>("PATCH", "/api/me", { email: "" })).body.email, null);
  // Once cleared, the address is free again.
  assert.equal((await bob.c<Me>("PATCH", "/api/me", { email: "alice@example.com" })).body.email, "alice@example.com");
  assert.equal((await bob.c<Me>("PATCH", "/api/me", { email: null })).body.email, null);

  // A failed field leaves everything unchanged (no partial writes).
  assert.equal((await alice.c("PATCH", "/api/me", { displayName: "Partial", username: "ME_BOB" })).status, 409);
  assert.equal((await alice.c<Me>("GET", "/api/me")).body.displayName, null);
  // Empty patch = current Me.
  assert.equal((await alice.c<Me>("PATCH", "/api/me", {})).body.username, "Me_Alice2");

  // Default completed-tasks preference: valid for both full accounts and guests, rejected if invalid.
  assert.equal((await alice.c<Me>("PATCH", "/api/me", { defaultCompleted: "inline" })).body.defaultCompleted, "inline");
  assert.equal((await alice.c<Me>("PATCH", "/api/me", { defaultCompleted: "hide" })).body.defaultCompleted, "hide");
  assert.equal((await alice.c("PATCH", "/api/me", { defaultCompleted: "bogus" })).status, 400);
  assert.equal((await alice.c<Me>("PATCH", "/api/me", { defaultCompleted: "section" })).body.defaultCompleted, "section");

  // Guests: display name & defaultCompleted yes, username/email no.
  const g = await guest();
  assert.equal((await g.c<Me>("PATCH", "/api/me", { displayName: "Guesty", defaultCompleted: "inline" })).body.defaultCompleted, "inline");
  assert.equal((await g.c<Me>("GET", "/api/me")).body.displayName, "Guesty");
  assert.equal((await g.c("PATCH", "/api/me", { username: "realname" })).status, 400);
  assert.equal((await g.c("PATCH", "/api/me", { email: "g@example.com" })).status, 400);
  assert.equal((await g.c<Me>("GET", "/api/me")).body.username, g.username);
});

test("renaming keeps projects, tasks and memberships; peers get `user` live, never the email", async () => {
  const alice = await signup("rn_alice");
  const bob = await signup("rn_bob");
  const carol = await signup("rn_carol"); // shares nothing with alice
  await alice.c("PATCH", "/api/me", { email: "rn_alice@example.com" });
  await alice.c("POST", `/api/projects/${alice.projectId}/members`, { username: "rn_bob" });
  const { body: task } = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Keep me" });

  const laptop = await login("rn_alice");
  const laptopStream = await subscribe(BASE, laptop.c.cookie);
  const bobStream = await subscribe(BASE, bob.c.cookie);
  const carolStream = await subscribe(BASE, carol.c.cookie);

  const renamed = await alice.c<Me>("PATCH", "/api/me", { username: "rn_alicia", displayName: "Alicia" });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.id, alice.id);

  const peerEv = await bobStream.next("user", (d) => d.user.id === alice.id);
  assert.deepEqual(peerEv.user, { id: alice.id, username: "rn_alicia", displayName: "Alicia", avatarVersion: null });
  const ownEv = await laptopStream.next("user", (d) => d.user.id === alice.id);
  assert.equal(ownEv.user.username, "rn_alicia");
  const meEv = await laptopStream.next("me");
  assert.equal(meEv.me.email, "rn_alice@example.com");
  assert.equal(meEv.me.username, "rn_alicia");
  await carolStream.none("user");
  await bobStream.none("me");

  // Email changes reach only her own devices (`me`), not peers (no `user` either: the profile didn't change).
  await alice.c("PATCH", "/api/me", { email: "rn_new@example.com" });
  assert.equal((await laptopStream.next("me")).me.email, "rn_new@example.com");
  await bobStream.none("user");

  // Same project, task and membership, by id.
  const bobState = (await bob.c<Snapshot>("GET", "/api/state")).body;
  const shared = bobState.projects.find((l) => l.id === alice.projectId)!;
  assert.deepEqual(shared.members.find((m) => m.id === alice.id), { id: alice.id, username: "rn_alicia", displayName: "Alicia", avatarVersion: null });
  assert.equal(bobState.tasks.find((t) => t.id === task.id)?.createdBy, alice.id);
  assert.deepEqual(bobState.users[alice.id], { id: alice.id, username: "rn_alicia", displayName: "Alicia", avatarVersion: null });
  const aliceState = (await alice.c<Snapshot>("GET", "/api/state")).body;
  assert.equal(aliceState.user.username, "rn_alicia");
  assert.equal(aliceState.user.email, "rn_new@example.com");
  assert.ok(aliceState.tasks.some((t) => t.id === task.id));
  assert.ok(aliceState.projects.some((l) => l.id === alice.projectId));

  // Search by the new name; the profile carries no email.
  const search = await bob.c<UserSearchResponse>("GET", "/api/users?q=rn_ali");
  assert.deepEqual(search.body.users, [{ id: alice.id, username: "rn_alicia", displayName: "Alicia", avatarVersion: null, sharedProjects: 1 }]);

  // Login follows the rename; the old name is free (and gone).
  assert.equal((await login("rn_alice")).status, 401);
  assert.equal((await login("RN_ALICIA")).status, 200);

  // The email never shows up anywhere a peer can see it.
  const peerPayloads = [bobStream.raw(), JSON.stringify(bobState), JSON.stringify(search.body),
    JSON.stringify((await bob.c<Project>("PATCH", `/api/projects/${alice.projectId}`, { name: "Renamed project" })).body)];
  for (const p of peerPayloads) assert.ok(!p.includes("rn_alice@example.com") && !p.includes("rn_new@example.com"), p);
  assert.ok(!bobStream.raw().includes('"email"'), "no email field in any peer event");
  assert.ok(!("email" in bobState.users[alice.id]!));

  laptopStream.close();
  bobStream.close();
  carolStream.close();
});

test("avatar: upload, type and size checks, serving, version bump, delete", async () => {
  const alice = await signup("av_alice");
  const bob = await signup("av_bob");
  await alice.c("POST", `/api/projects/${alice.projectId}/members`, { username: "av_bob" });
  const bobStream = await subscribe(BASE, bob.c.cookie);

  const png = PNG(64);
  const up = await alice.c.raw<Me>("PUT", "/api/me/avatar", png, "image/png");
  assert.equal(up.status, 200);
  const v1 = up.body.avatarVersion!;
  assert.equal(typeof v1, "number");
  assert.equal((await bobStream.next("user", (d) => d.user.id === alice.id)).user.avatarVersion, v1);

  // Served with the bytes and the security headers; auth required.
  const img = await bob.c.fetch(`/api/users/${alice.id}/avatar?v=${v1}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.equal(img.headers.get("cache-control"), "private, max-age=31536000, immutable");
  assert.equal(img.headers.get("x-content-type-options"), "nosniff");
  assert.equal(img.headers.get("content-security-policy"), "default-src 'none'");
  assert.deepEqual(new Uint8Array(await img.arrayBuffer()), png);
  assert.equal((await client(BASE).fetch(`/api/users/${alice.id}/avatar?v=${v1}`)).status, 401);
  assert.equal((await bob.c.fetch(`/api/users/${bob.id}/avatar?v=1`)).status, 404);

  // Wrong magic bytes, unsupported or missing type: 415. Too big: 413.
  assert.equal((await alice.c.raw("PUT", "/api/me/avatar", JPEG, "image/png")).status, 415);
  assert.equal((await alice.c.raw("PUT", "/api/me/avatar", png, "image/jpeg")).status, 415);
  assert.equal((await alice.c.raw("PUT", "/api/me/avatar", png, "image/gif")).status, 415);
  assert.equal((await alice.c.raw("PUT", "/api/me/avatar", new Uint8Array([1, 2, 3]), "image/webp")).status, 415);
  assert.equal((await alice.c.raw("PUT", "/api/me/avatar", png, "text/html")).status, 415);
  assert.equal((await alice.c.raw("PUT", "/api/me/avatar", PNG(AVATAR_MAX_BYTES), "image/png")).status, 413);
  // Exactly at the cap is fine.
  const atCap = await alice.c.raw<Me>("PUT", "/api/me/avatar", PNG(AVATAR_MAX_BYTES - 8), "image/png");
  assert.equal(atCap.status, 200);
  assert.ok(atCap.body.avatarVersion! > v1);

  // Every new photo bumps the version; JPEG and WebP are accepted.
  const v3 = (await alice.c.raw<Me>("PUT", "/api/me/avatar", JPEG, "image/jpeg; charset=binary")).body.avatarVersion!;
  assert.ok(v3 > atCap.body.avatarVersion!);
  const webp = await alice.c.raw<Me>("PUT", "/api/me/avatar", WEBP, "image/webp");
  assert.equal(webp.status, 200);
  const v4 = webp.body.avatarVersion!;
  assert.ok(v4 > v3);
  assert.equal((await bob.c.fetch(`/api/users/${alice.id}/avatar?v=${v4}`)).headers.get("content-type"), "image/webp");
  const bobState = (await bob.c<Snapshot>("GET", "/api/state")).body;
  assert.equal(bobState.projects.find((l) => l.id === alice.projectId)!.members.find((m) => m.id === alice.id)!.avatarVersion, v4);
  assert.equal(bobState.users[alice.id]!.avatarVersion, v4);

  // Delete → null, 404, peers told. A later upload still gets a higher version than any before.
  const del = await alice.c<Me>("DELETE", "/api/me/avatar");
  assert.equal(del.status, 200);
  assert.equal(del.body.avatarVersion, null);
  await bobStream.next("user", (d) => d.user.id === alice.id && d.user.avatarVersion === null);
  assert.equal((await bob.c.fetch(`/api/users/${alice.id}/avatar?v=${v4}`)).status, 404);
  const again = (await alice.c.raw<Me>("PUT", "/api/me/avatar", png, "image/png")).body.avatarVersion!;
  assert.ok(again > v4);

  // Guests can have a photo too.
  const g = await guest();
  assert.equal((await g.c.raw<Me>("PUT", "/api/me/avatar", png, "image/png")).status, 200);

  bobStream.close();
});

test("password change: verifies the current one, signs out other sessions, keeps this one and API tokens", async () => {
  const phone = await signup("pw_user");
  const laptop = await login("pw_user");
  const { body: tok } = await phone.c<{ secret: string }>("POST", "/api/tokens", { name: "cli" });
  const laptopStream = await subscribe(BASE, laptop.c.cookie);
  const phoneStream = await subscribe(BASE, phone.c.cookie);

  assert.equal((await phone.c("POST", "/api/me/password", { currentPassword: "wrong-pass", newPassword: "newpassword1" })).status, 401);
  assert.equal((await phone.c("POST", "/api/me/password", { newPassword: "newpassword1" })).status, 401);
  assert.equal((await phone.c("POST", "/api/me/password", { currentPassword: PW, newPassword: "short" })).status, 400);
  // Nothing was revoked by the failed attempts.
  assert.equal((await laptop.c("GET", "/api/me")).status, 200);

  const ok = await phone.c<{ ok: true; revokedSessions: number }>("POST", "/api/me/password", { currentPassword: PW, newPassword: "newpassword1" });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { ok: true, revokedSessions: 1 });

  // The other session is gone, live.
  await laptopStream.waitEnded();
  assert.equal((await laptop.c("GET", "/api/me")).status, 401);
  assert.equal((await laptop.c("GET", "/api/state")).status, 401);
  // This session and the API token keep working.
  assert.equal(phoneStream.ended(), false);
  assert.equal((await phone.c("GET", "/api/me")).status, 200);
  assert.equal((await fetch(`${BASE}/api/me`, { headers: { Authorization: `Bearer ${tok.secret}` } })).status, 200);
  // Old password no longer works, the new one does.
  assert.equal((await login("pw_user")).status, 401);
  assert.equal((await login("pw_user", "newpassword1")).status, 200);

  // Guests have no password to change.
  const g = await guest();
  assert.equal((await g.c("POST", "/api/me/password", { currentPassword: "", newPassword: "newpassword1" })).status, 400);

  phoneStream.close();
});

test("guest upgrade: same user, projects and session; then a normal account", async () => {
  const bob = await signup("up_bob");
  const g = await guest();
  await g.c("POST", `/api/projects/${g.projectId}/members`, { username: "up_bob" });
  const { body: task } = await g.c<Task>("POST", `/api/projects/${g.projectId}/tasks`, { title: "Guest task" });
  const before = (await g.c<Snapshot>("GET", "/api/state")).body;
  const bobStream = await subscribe(BASE, bob.c.cookie);
  const guestStream = await subscribe(BASE, g.c.cookie);

  // Validation: same rules as sign-up.
  assert.equal((await g.c("POST", "/api/me/upgrade", { username: "UP_BOB", password: PW })).status, 409);
  assert.equal((await g.c("POST", "/api/me/upgrade", { username: "guest_mine", password: PW })).status, 400);
  assert.equal((await g.c("POST", "/api/me/upgrade", { username: "bad name", password: PW })).status, 400);
  assert.equal((await g.c("POST", "/api/me/upgrade", { username: "up_gina", password: "short" })).status, 400);
  assert.equal((await g.c("POST", "/api/me/upgrade", { username: "up_gina", password: PW, email: "nope" })).status, 400);
  await bob.c("PATCH", "/api/me", { email: "taken@example.com" });
  assert.equal((await g.c("POST", "/api/me/upgrade", { username: "up_gina", password: PW, email: "Taken@example.com" })).status, 409);
  assert.equal((await g.c<Me>("GET", "/api/me")).body.guest, true);

  const up = await g.c<Me>("POST", "/api/me/upgrade", { username: "up_gina", password: "ginapassword", email: " Gina@Example.com " });
  assert.equal(up.status, 200);
  assert.deepEqual(up.body, {
    id: g.id,
    username: "up_gina",
    displayName: null,
    avatarVersion: null,
    guest: false,
    email: "gina@example.com",
    defaultCompleted: "inline",
    startView: "last",
    timezone: null,
  });

  // Live: peers see the new name; her own devices get `me`.
  assert.equal((await bobStream.next("user", (d) => d.user.id === g.id)).user.username, "up_gina");
  assert.equal((await guestStream.next("me")).me.guest, false);
  assert.ok(!bobStream.raw().includes("gina@example.com"));

  // Same session, same projects and tasks.
  const after = (await g.c<Snapshot>("GET", "/api/state")).body;
  assert.equal(after.user.guest, false);
  assert.deepEqual(after.projects.map((l) => l.id), before.projects.map((l) => l.id));
  assert.deepEqual(after.tasks.map((t) => t.id).sort(), before.tasks.map((t) => t.id).sort());
  assert.ok(after.tasks.some((t) => t.id === task.id && t.createdBy === g.id));
  assert.equal(guestStream.ended(), false);

  // Password login works now; upgrading twice doesn't.
  assert.equal((await login("up_gina", "ginapassword")).status, 200);
  assert.equal((await g.c("POST", "/api/me/upgrade", { username: "up_gina2", password: PW })).status, 400);
  assert.equal((await bob.c("POST", "/api/me/upgrade", { username: "up_bob2", password: PW })).status, 400);
  // And it can now change its username/email like anyone.
  assert.equal((await g.c<Me>("PATCH", "/api/me", { email: null })).body.email, null);

  // Without an email is fine too.
  const g2 = await guest();
  const up2 = await g2.c<Me>("POST", "/api/me/upgrade", { username: "up_noemail", password: PW });
  assert.equal(up2.status, 200);
  assert.equal(up2.body.email, null);

  bobStream.close();
  guestStream.close();
});

test("sessions: project with current flag, revoke one, can't revoke current, revoke all others", async () => {
  const a = await signup("ss_user", "Device A");
  await new Promise((r) => setTimeout(r, 5));
  const b = await login("ss_user", PW, "Device B");
  await new Promise((r) => setTimeout(r, 5));
  const c = await login("ss_user", PW, "Device C");
  const other = await signup("ss_other");

  const { body } = await a.c<{ sessions: SessionInfo[] }>("GET", "/api/me/sessions");
  assert.equal(body.sessions.length, 3);
  assert.deepEqual(body.sessions.map((s) => s.userAgent), ["Device C", "Device B", "Device A"]); // newest use first
  assert.deepEqual(body.sessions.map((s) => s.current), [false, false, true]);
  for (const s of body.sessions) {
    assert.deepEqual(Object.keys(s).sort(), ["createdAt", "current", "id", "lastUsedAt", "userAgent"]);
    assert.equal(typeof s.id, "number");
    assert.ok(s.lastUsedAt >= s.createdAt);
    assert.ok(!JSON.stringify(s).includes(a.c.cookie.slice(4)), "never exposes the token");
  }
  const [sc, sb, sa] = body.sessions as [SessionInfo, SessionInfo, SessionInfo];

  // Can't revoke the current one; someone else's is 404.
  assert.equal((await a.c("DELETE", `/api/me/sessions/${sa.id}`)).status, 400);
  assert.equal((await other.c("DELETE", `/api/me/sessions/${sb.id}`)).status, 404);
  assert.equal((await a.c("DELETE", "/api/me/sessions/999999")).status, 404);
  assert.equal((await b.c("GET", "/api/me")).status, 200);

  // Revoke B: its stream ends and its requests are 401.
  const bStream = await subscribe(BASE, b.c.cookie);
  const aStream = await subscribe(BASE, a.c.cookie);
  assert.deepEqual((await a.c("DELETE", `/api/me/sessions/${sb.id}`)).body, { ok: true });
  await bStream.waitEnded();
  assert.equal((await b.c("GET", "/api/me")).status, 401);
  assert.equal((await a.c("DELETE", `/api/me/sessions/${sb.id}`)).status, 404);

  // Revoke all others: only C was left.
  const cStream = await subscribe(BASE, c.c.cookie);
  assert.deepEqual((await a.c("DELETE", "/api/me/sessions")).body, { ok: true, revokedSessions: 1 });
  await cStream.waitEnded();
  assert.equal((await c.c("GET", "/api/me")).status, 401);
  assert.equal(aStream.ended(), false);
  const left = (await a.c<{ sessions: SessionInfo[] }>("GET", "/api/me/sessions")).body.sessions;
  assert.deepEqual(left.map((s) => [s.id, s.current]), [[sa.id, true]]);
  assert.deepEqual((await a.c("DELETE", "/api/me/sessions")).body, { ok: true, revokedSessions: 0 });
  assert.equal(sc.current, false);

  aStream.close();
});


// ---------- fixes from the QA review ----------

test("QA: invite by userId reaches the person picked, even if someone takes their old username", async () => {
  const alice = await signup("qa_alice");
  const carol = await signup("qa_carol");
  // Carol renames; Mallory grabs her old name.
  assert.equal((await carol.c("PATCH", "/api/me", { username: "qa_carol_new" })).status, 200);
  const mallory = await signup("qa_carol");
  const res = await alice.c<Project>("POST", `/api/projects/${alice.projectId}/members`, { userId: carol.id });
  assert.equal(res.status, 200);
  const ids = res.body.members.map((m) => m.id);
  assert.ok(ids.includes(carol.id) && !ids.includes(mallory.id));
  assert.equal((await alice.c("POST", `/api/projects/${alice.projectId}/members`, { userId: 999999 })).status, 404);
  assert.equal((await alice.c("POST", `/api/projects/${alice.projectId}/members`, { userId: "1" })).status, 400);
});

test("QA: display names reject invisible/direction characters and a leading @", async () => {
  const u = await signup("qa_names");
  for (const bad of ["\u202Eecila", "a\u200b\u200b", "\u2066x\u2069", "@alice"]) {
    assert.equal((await u.c("PATCH", "/api/me", { displayName: bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await u.c("PATCH", "/api/me", { displayName: "Ana María 🌻" })).status, 200);
});

test("QA: usernames that look like guests or have no letters/digits are rejected", async () => {
  const u = await signup("qa_shapes");
  for (const bad of ["guest-x", "guest.x", "GUEST_x", "...", "-"]) {
    assert.equal((await u.c("PATCH", "/api/me", { username: bad })).status, 400, bad);
  }
  assert.equal((await u.c("PATCH", "/api/me", { username: "guesthouse" })).status, 200);
});

test("QA: two simultaneous guest upgrades: one wins, the other gets 409", async () => {
  const g = await guest();
  const [a, b] = await Promise.all([
    g.c("POST", "/api/me/upgrade", { username: "qa_raceA", password: "pwAAAAAA" }),
    g.c("POST", "/api/me/upgrade", { username: "qa_raceB", password: "pwBBBBBB" }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  const winner = a.status === 200 ? { name: "qa_raceA", pw: "pwAAAAAA" } : { name: "qa_raceB", pw: "pwBBBBBB" };
  assert.equal((await login(winner.name, winner.pw)).status, 200);
});

test("QA: a photo is only served to its owner and people who share a project with them", async () => {
  const owner = await signup("qa_photo");
  const friend = await signup("qa_friend");
  const stranger = await signup("qa_stranger");
  const up = await owner.c.raw<Me>("PUT", "/api/me/avatar", PNG(), "image/png");
  assert.equal(up.status, 200);
  const path = `/api/users/${owner.id}/avatar?v=${up.body.avatarVersion}`;
  assert.equal((await owner.c.fetch(path)).status, 200);
  assert.equal((await stranger.c.fetch(path)).status, 404);
  // Exact-name search shows the stranger's profile but doesn't point at a photo they can't load.
  const found = await stranger.c<UserSearchResponse>("GET", "/api/users?q=qa_photo");
  assert.equal(found.body.users.find((x) => x.id === owner.id)?.avatarVersion, null);
  await owner.c("POST", `/api/projects/${owner.projectId}/members`, { userId: friend.id });
  assert.equal((await friend.c.fetch(path)).status, 200);
});

test("temporary password: session-only, own account, replaces prior credential and is single-use", async () => {
  const alice = await signup("temporary_alice");
  const other = await login("temporary_alice");
  const bob = await signup("temporary_bob");
  const anon = client(BASE);
  assert.equal((await anon("POST", "/api/me/temporary-password")).status, 401);
  const g = await guest();
  assert.equal((await g.c("POST", "/api/me/temporary-password")).status, 400);
  const first = await alice.c<{ password: string; expiresAt: number }>("POST", "/api/me/temporary-password");
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.ok(first.body.expiresAt > Date.now());
  const second = await alice.c<{ password: string }>("POST", "/api/me/temporary-password");
  const change = (password: string) => ({ currentPassword: password, newPassword: "replacement123" });
  assert.equal((await alice.c("POST", "/api/me/password", change(first.body.password))).status, 401);
  assert.equal((await bob.c("POST", "/api/me/password", change(second.body.password))).status, 401);
  assert.equal((await other.c("POST", "/api/me/password", change(second.body.password))).status, 401);
  assert.equal((await login("temporary_alice", second.body.password)).status, 401);
  assert.equal((await alice.c("POST", "/api/me/password", change(second.body.password))).status, 200);
  assert.equal((await other.c("GET", "/api/me")).status, 401);
  assert.equal((await alice.c("POST", "/api/me/password", change(second.body.password))).status, 401);
  assert.equal((await login("temporary_alice", "replacement123")).status, 200);
  assert.equal((await login("temporary_alice")).status, 401);
});

test("signing out of a guest account deletes it; shared projects pass to the other members", async () => {
  const g = await guest();
  const ann = await signup("guestout_ann");
  // The guest owns a project shared with Ann, and has a private one.
  await g.c("POST", `/api/projects/${g.projectId}/members`, { username: "guestout_ann" });
  const priv = (await g.c<Project>("POST", "/api/projects", { name: "Private" })).body;

  assert.equal((await g.c("POST", "/api/logout")).status, 200);
  assert.equal((await g.c("GET", "/api/me")).status, 401);

  const annState = (await ann.c<Snapshot>("GET", "/api/state")).body;
  const shared = annState.projects.find((l) => l.id === g.projectId);
  assert.ok(shared, "the shared project stays for Ann");
  assert.equal(shared.ownerId, ann.id);
  assert.deepEqual(shared.members.map((m) => m.id), [ann.id]);
  assert.equal(annState.projects.some((l) => l.id === priv.id), false);

  // The user is gone: they can't be invited any more.
  assert.equal((await ann.c("POST", `/api/projects/${g.projectId}/members`, { username: g.username })).status, 404);

  // A regular account's sign-out only ends the session.
  assert.equal((await ann.c("POST", "/api/logout")).status, 200);
  assert.equal((await login("guestout_ann")).status, 200);
});
