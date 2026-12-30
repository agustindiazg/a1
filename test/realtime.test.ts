import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { ApiToken, InvitePreview, Project, ProjectPrefs, Snapshot, Task, UserSearchResponse } from "../shared/types.ts";
import { client as clientAt, newAccount, PW, startServer, subscribe as subscribeAt, type TestServer } from "./helpers.ts";

let srv: TestServer;
let BASE = "";
before(async () => {
  srv = await startServer();
  BASE = srv.base;
});
after(() => srv.stop());

const client = () => clientAt(BASE);
const subscribe = (cookie: string, lastEventId?: string) => subscribeAt(BASE, cookie, lastEventId);

test("completing a task on one device shows up live on other users and devices", async () => {
  const alicePhone = client();
  const aliceLaptop = client();
  const bob = client();

  assert.equal((await alicePhone("POST", "/api/signup", { username: "alice", password: "password123" })).status, 200);
  assert.equal((await aliceLaptop("POST", "/api/login", { username: "alice", password: "password123" })).status, 200);
  assert.equal((await bob("POST", "/api/signup", { username: "bob", password: "password123" })).status, 200);

  const { body: state } = await alicePhone<Snapshot>("GET", "/api/state");
  const projectId = state.projects[0]!.id;
  assert.equal(state.projects[0]!.name, "My tasks");
  const bobId = (await bob<Snapshot>("GET", "/api/state")).body.user.id;

  // Bob can't touch Alice's project before it's shared.
  assert.equal((await bob("POST", `/api/projects/${projectId}/tasks`, { title: "sneaky" })).status, 404);

  const laptop = await subscribe(aliceLaptop.cookie);
  const bobStream = await subscribe(bob.cookie);

  const { body: task } = await alicePhone<Task>("POST", `/api/projects/${projectId}/tasks`, { title: "Buy milk" });
  await laptop.next("task", (d) => d.task.id === task.id);

  // Share with Bob: he gets the project along with its existing tasks.
  await alicePhone<Project>("POST", `/api/projects/${projectId}/members`, { username: "bob" });
  const shared = await bobStream.next("project", (d) => d.tasks !== undefined);
  assert.deepEqual(shared.tasks?.map((t) => t.title), ["Buy milk"]);

  // Bob marks it done -> Alice's laptop sees it right away.
  const t0 = Date.now();
  await bob("PATCH", `/api/tasks/${task.id}`, { done: true });
  const update = await laptop.next("task", (d) => d.task.done);
  assert.equal(update.task.completedBy, bobId);
  assert.ok(Date.now() - t0 < 500, "update should arrive in well under a second");

  // Removing Bob revokes access live.
  await alicePhone("DELETE", `/api/projects/${projectId}/members/${bobId}`);
  await bobStream.next("project-removed", (d) => d.projectId === projectId);
  assert.equal((await bob("PATCH", `/api/tasks/${task.id}`, { done: false })).status, 404);

  laptop.close();
  bobStream.close();
});

test("auth rejects bad credentials and unauthenticated access", async () => {
  const anon = client();
  assert.equal((await anon("GET", "/api/state")).status, 401);
  assert.equal((await anon("POST", "/api/login", { username: "alice", password: "wrong-password" })).status, 401);
  assert.equal((await anon("POST", "/api/signup", { username: "alice", password: "password123" })).status, 409);
  assert.equal((await anon("POST", "/api/signup", { username: "carol", password: "short" })).status, 400);
});

const signup = (username: string) => newAccount(BASE, username);

const names = (r: { body: UserSearchResponse }) => r.body.users.map((u) => u.username);

test("user search: your people, fragments, ordering, escaping", async () => {
  const me = await signup("srch_me");
  const pal = await signup("srch_pal");
  const pal2 = await signup("Xsrch_pal2");
  await signup("srch_stranger");
  await signup("srchXzeta");
  await signup("asrch_other");

  // No shared projects yet: empty q returns nobody.
  assert.deepEqual(names(await me.c<UserSearchResponse>("GET", "/api/users")), []);

  await me.c("POST", `/api/projects/${me.projectId}/members`, { username: "srch_pal" });
  await new Promise((r) => setTimeout(r, 5));
  const { body: extra } = await me.c<Project>("POST", "/api/projects", { name: "Second" });
  await me.c("POST", `/api/projects/${extra.id}/members`, { username: "srch_pal" });
  await new Promise((r) => setTimeout(r, 5));
  await me.c("POST", `/api/projects/${me.projectId}/members`, { username: "Xsrch_pal2" });

  // Empty / whitespace q: only shared people, most recently connected first, never self.
  for (const path of ["/api/users", "/api/users?q=", "/api/users?q=%20%20"]) {
    const r = await me.c<UserSearchResponse>("GET", path);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.users, [
      { id: pal2.id, username: "Xsrch_pal2", displayName: null, avatarVersion: null, sharedProjects: 1 },
      { id: pal.id, username: "srch_pal", displayName: null, avatarVersion: null, sharedProjects: 2 },
    ]);
  }

  // Fragment, case-insensitive: fuzzy matches only "your people" (prefix first), never enumerates strangers; self excluded.
  const r = await me.c<UserSearchResponse>("GET", "/api/users?q=%20@SRCH");
  assert.deepEqual(names(r), ["srch_pal", "Xsrch_pal2"]);

  // Exact username (case-insensitive) finds strangers so you can invite someone whose handle you know.
  const exact = await me.c<UserSearchResponse>("GET", "/api/users?q=%20@SRCH_STRANGER");
  assert.deepEqual(names(exact), ["srch_stranger"]);
  assert.equal(exact.body.users[0]?.sharedProjects, 0);

  // LIKE wildcards are literal: "%" matches nobody, "_" only matches contacts containing an underscore.
  assert.deepEqual(names(await me.c<UserSearchResponse>("GET", "/api/users?q=%25")), []);
  assert.deepEqual(names(await me.c<UserSearchResponse>("GET", "/api/users?q=srch_")),
    ["srch_pal", "Xsrch_pal2"]);

  // Over-long queries are capped rather than rejected.
  assert.equal((await me.c("GET", `/api/users?q=${"a".repeat(200)}`)).status, 200);
  assert.equal((await client()("GET", "/api/users?q=srch")).status, 401);
});

test("project prefs: snapshot, PATCH, validation, and per-user live sync", async () => {
  const ann = await signup("prefs_ann");
  const annLaptop = client();
  await annLaptop("POST", "/api/login", { username: "prefs_ann", password: "password123" });
  const ben = await signup("prefs_ben");
  await ann.c("POST", `/api/projects/${ann.projectId}/members`, { username: "prefs_ben" });

  assert.deepEqual((await ann.c<Snapshot>("GET", "/api/state")).body.prefs, {});

  const laptop = await subscribe(annLaptop.cookie);
  const benStream = await subscribe(ben.c.cookie);

  const r = await ann.c<ProjectPrefs>("PATCH", `/api/projects/${ann.projectId}/prefs`, { completed: "hide" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { completed: "hide" });
  assert.deepEqual(await laptop.next("prefs", (d) => d.projectId === ann.projectId), { projectId: ann.projectId, prefs: { completed: "hide" } });
  await benStream.none("prefs");

  assert.deepEqual((await ann.c<Snapshot>("GET", "/api/state")).body.prefs, { [ann.projectId]: { completed: "hide" } });
  assert.deepEqual((await ben.c<Snapshot>("GET", "/api/state")).body.prefs, {});

  // Empty patch returns the current prefs unchanged.
  assert.deepEqual((await ann.c<ProjectPrefs>("PATCH", `/api/projects/${ann.projectId}/prefs`, {})).body, { completed: "hide" });

  // Clearing the per-project override with null reverts to inheriting the user's global default and drops an empty row.
  const cleared = await ann.c<ProjectPrefs>("PATCH", `/api/projects/${ann.projectId}/prefs`, { completed: null });
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.body, {});
  assert.deepEqual(await laptop.next("prefs", (d) => d.projectId === ann.projectId), { projectId: ann.projectId, prefs: {} });
  assert.deepEqual((await ann.c<Snapshot>("GET", "/api/state")).body.prefs, {});

  assert.equal((await ann.c("PATCH", `/api/projects/${ann.projectId}/prefs`, { completed: "bogus" })).status, 400);
  assert.equal((await ann.c("PATCH", `/api/projects/${ann.projectId}/prefs`, { completed: 1 })).status, 400);
  const outsider = await signup("prefs_out");
  assert.equal((await outsider.c("PATCH", `/api/projects/${ann.projectId}/prefs`, { completed: "inline" })).status, 404);

  // Leaving drops the prefs, so they don't come back on a re-invite.
  await ben.c("PATCH", `/api/projects/${ann.projectId}/prefs`, { completed: "inline" });
  await ben.c("DELETE", `/api/projects/${ann.projectId}/members/${ben.id}`);
  await ann.c("POST", `/api/projects/${ann.projectId}/members`, { username: "prefs_ben" });
  assert.deepEqual((await ben.c<Snapshot>("GET", "/api/state")).body.prefs, {});

  laptop.close();
  benStream.close();
});

test("guest accounts: one click, real user, can't be logged into with a password", async () => {
  const guest = client();
  assert.equal((await guest("POST", "/api/guest")).status, 200);
  const { body: state } = await guest<Snapshot>("GET", "/api/state");
  assert.equal(state.user.guest, true);
  assert.match(state.user.username, /^guest_[0-9a-f]{8}$/);
  assert.deepEqual([state.projects, state.tasks], [[], []], "a guest starts from scratch");

  // Two guests never collide.
  const other = client();
  await other("POST", "/api/guest");
  const otherName = (await other<Snapshot>("GET", "/api/state")).body.user.username;
  assert.notEqual(otherName, state.user.username);

  // No password means no password login, not even an empty one.
  const anon = client();
  assert.equal((await anon("POST", "/api/login", { username: state.user.username, password: "" })).status, 401);
  assert.equal((await anon("POST", "/api/login", { username: state.user.username, password: "password123" })).status, 401);

  // The guest_ prefix is reserved.
  assert.equal((await anon("POST", "/api/signup", { username: "guest_12345678", password: "password123" })).status, 400);

  // Guests are normal users otherwise: they can be found and invited.
  const { body: shared } = await guest<Project>("POST", "/api/projects", { name: "Shared" });
  await guest("POST", `/api/projects/${shared.id}/members`, { username: otherName });
  assert.deepEqual((await other<Snapshot>("GET", "/api/state")).body.projects.map((p) => p.id), [shared.id]);

  // A regular account reports guest: false.
  const reg = client();
  await reg("POST", "/api/signup", { username: "regular", password: "password123" });
  assert.equal((await reg<Snapshot>("GET", "/api/state")).body.user.guest, false);
});

test("people search: fuzzy only on your people, exact match for strangers, excludeProject hides current members", async () => {
  const me = client();
  const friend = client();
  const stranger = client();
  await me("POST", "/api/signup", { username: "qzme", password: "password123" });
  await friend("POST", "/api/signup", { username: "qzfriend", password: "password123" });
  await stranger("POST", "/api/signup", { username: "qzstranger", password: "password123" });

  const { body: mine } = await me<Snapshot>("GET", "/api/state");
  const projectA = mine.projects[0]!.id;
  const { body: projectB } = await me<Project>("POST", "/api/projects", { name: "B" });
  await me("POST", `/api/projects/${projectA}/members`, { username: "qzfriend" });

  const getNames = async (path: string) =>
    (await me<{ users: { username: string }[] }>("GET", path)).body.users.map((u) => u.username);

  // Partial queries only match people you already share a project with.
  assert.deepEqual(await getNames("/api/users?q=q"), ["qzfriend"]);
  assert.deepEqual(await getNames("/api/users?q=qzs"), []);
  // Exact username matches strangers (case-insensitive).
  assert.deepEqual(await getNames("/api/users?q=QZSTRANGER"), ["qzstranger"]);

  // "Your people" for project A leaves out A's members; for project B it includes them.
  assert.deepEqual(await getNames(`/api/users?q=&excludeProject=${projectA}`), []);
  assert.deepEqual(await getNames(`/api/users?q=&excludeProject=${projectB.id}`), ["qzfriend"]);
  // A project you're not in is ignored rather than leaking its membership.
  const { body: theirs } = await stranger<Snapshot>("GET", "/api/state");
  assert.deepEqual(await getNames(`/api/users?q=&excludeProject=${theirs.projects[0]!.id}`), ["qzfriend"]);
});

test("soft-delete restore, bulk paste, uncheck-all, and clear-completed sync live", async () => {
  const owner = await signup("hyg_owner");
  const peer = await signup("hyg_peer");
  await owner.c("POST", `/api/projects/${owner.projectId}/members`, { username: "hyg_peer" });
  const peerStream = await subscribe(peer.c.cookie);

  // Bulk paste creates tasks in order and broadcasts tasks-batch.
  const bulkRes = await owner.c<{ tasks: Task[] }>("POST", `/api/projects/${owner.projectId}/tasks/bulk`, {
    titles: ["Milk", "Eggs", "Bread"],
  });
  assert.equal(bulkRes.status, 201);
  assert.equal(bulkRes.body.tasks.length, 3);
  const batchEvent = await peerStream.next("tasks-batch", (d) => d.projectId === owner.projectId && d.tasks.length === 3);
  assert.deepEqual(batchEvent.tasks.map((t) => t.title), ["Milk", "Eggs", "Bread"]);
  assert.ok(batchEvent.tasks[0]!.createdAt > batchEvent.tasks[1]!.createdAt);

  // Reject empty or oversized bulk requests.
  assert.equal((await owner.c("POST", `/api/projects/${owner.projectId}/tasks/bulk`, { titles: [] })).status, 400);
  assert.equal((await owner.c("POST", `/api/projects/${owner.projectId}/tasks/bulk`, { titles: Array(51).fill("x") })).status, 400);

  // Soft-delete and restore (Undo).
  const milk = bulkRes.body.tasks[0]!;
  assert.equal((await owner.c("DELETE", `/api/tasks/${milk.id}`)).status, 204);
  await peerStream.next("task-removed", (d) => d.taskId === milk.id);
  assert.equal((await owner.c<Snapshot>("GET", "/api/state")).body.tasks.some((t) => t.id === milk.id), false);

  const restored = await owner.c<Task>("POST", `/api/tasks/${milk.id}/restore`);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.id, milk.id);
  await peerStream.next("task", (d) => d.task.id === milk.id);
  // Restoring an already active task returns 409.
  assert.equal((await owner.c("POST", `/api/tasks/${milk.id}/restore`)).status, 409);

  // Mark two done, then uncheck-all.
  const eggs = bulkRes.body.tasks[1]!;
  await owner.c("PATCH", `/api/tasks/${milk.id}`, { done: true });
  await owner.c("PATCH", `/api/tasks/${eggs.id}`, { done: true });
  const uncheckRes = await owner.c<{ tasks: Task[] }>("POST", `/api/projects/${owner.projectId}/uncheck-all`);
  assert.equal(uncheckRes.status, 200);
  assert.equal(uncheckRes.body.tasks.length, 2);
  assert.ok(uncheckRes.body.tasks.every((t) => !t.done));
  await peerStream.next("tasks-batch", (d) => d.tasks.length === 2 && d.tasks.every((t) => !t.done));

  // Mark one done again, then clear-completed removes only completed ones.
  await owner.c("PATCH", `/api/tasks/${eggs.id}`, { done: true });
  const clearRes = await owner.c<{ taskIds: number[] }>("DELETE", `/api/projects/${owner.projectId}/tasks?done=1`);
  assert.equal(clearRes.status, 200);
  assert.deepEqual(clearRes.body.taskIds, [eggs.id]);
  await peerStream.next("tasks-removed", (d) => d.taskIds.includes(eggs.id));
  const remaining = (await owner.c<Snapshot>("GET", "/api/state")).body.tasks.map((t) => t.title).sort();
  assert.deepEqual(remaining, ["Bread", "Milk"]);

  peerStream.close();
});

test("uncheck-all gives each member their own reminders with the tasks, in the answer and in the live event", async () => {
  const owner = await signup("uc_owner");
  const peer = await signup("uc_peer");
  await owner.c("POST", `/api/projects/${owner.projectId}/members`, { username: "uc_peer" });
  const { body: task } = await owner.c<Task>("POST", `/api/projects/${owner.projectId}/tasks`, { title: "Water the plants" });
  const soon = Date.now() + 3_600_000;
  assert.equal((await owner.c("POST", `/api/tasks/${task.id}/reminders`, { remindAt: soon })).status, 201);
  assert.equal((await peer.c("POST", `/api/tasks/${task.id}/reminders`, { remindAt: soon + 60_000 })).status, 201);
  assert.equal((await owner.c("PATCH", `/api/tasks/${task.id}`, { done: true })).status, 200);
  const ownerStream = await subscribe(owner.c.cookie);
  const peerStream = await subscribe(peer.c.cookie);

  const res = await owner.c<{ tasks: Task[] }>("POST", `/api/projects/${owner.projectId}/uncheck-all`);
  assert.equal(res.status, 200);
  const remindAts = (tasks: Task[]) => tasks.flatMap((t) => t.reminders.map((r) => r.remindAt));
  assert.deepEqual(remindAts(res.body.tasks), [soon], "the answer has the caller's reminder");
  const ownEvent = await ownerStream.next("tasks-batch", (d) => d.tasks.some((t) => t.id === task.id));
  assert.deepEqual(remindAts(ownEvent.tasks), [soon]);
  const peerEvent = await peerStream.next("tasks-batch", (d) => d.tasks.some((t) => t.id === task.id));
  assert.deepEqual(remindAts(peerEvent.tasks), [soon + 60_000], "a member gets only their own reminders");
  assert.ok(peerEvent.tasks.every((t) => !t.done));

  // Nothing to uncheck: no event.
  assert.deepEqual((await owner.c<{ tasks: Task[] }>("POST", `/api/projects/${owner.projectId}/uncheck-all`)).body.tasks, []);
  ownerStream.close();
  peerStream.close();
});

test("tasks-batch events from member removal, account deletion and bulk paste carry each member's own reminders", async () => {
  const host = await signup("tb_host");
  const guest = await signup("tb_guest");
  const leaver = await signup("tb_leaver");
  for (const m of ["tb_guest", "tb_leaver"]) await host.c("POST", `/api/projects/${host.projectId}/members`, { username: m });
  const soon = Date.now() + 3_600_000;
  const mine = (tasks: Task[], id: number) => tasks.find((t) => t.id === id)?.reminders.map((r) => r.remindAt);
  const hostStream = await subscribe(host.c.cookie);
  const guestStream = await subscribe(guest.c.cookie);

  // A member leaves: the tasks assigned to them are freed, each remaining member keeps their own reminders on them.
  const { body: assigned } = await host.c<Task>("POST", `/api/projects/${host.projectId}/tasks`, { title: "Assigned to the leaver", assignedTo: leaver.id });
  assert.equal((await host.c("POST", `/api/tasks/${assigned.id}/reminders`, { remindAt: soon })).status, 201);
  assert.equal((await guest.c("POST", `/api/tasks/${assigned.id}/reminders`, { remindAt: soon + 1000 })).status, 201);
  assert.equal((await host.c("DELETE", `/api/projects/${host.projectId}/members/${leaver.id}`)).status, 204);
  const hostLeft = await hostStream.next("tasks-batch", (d) => d.tasks.some((t) => t.id === assigned.id));
  const guestLeft = await guestStream.next("tasks-batch", (d) => d.tasks.some((t) => t.id === assigned.id));
  assert.equal(hostLeft.tasks.find((t) => t.id === assigned.id)?.assignedTo, null);
  assert.deepEqual(mine(hostLeft.tasks, assigned.id), [soon]);
  assert.deepEqual(mine(guestLeft.tasks, assigned.id), [soon + 1000]);

  // An account is deleted: tasks that mentioned it are sent again, with each member's own reminders.
  const author = await signup("tb_author");
  await host.c("POST", `/api/projects/${host.projectId}/members`, { username: "tb_author" });
  const { body: authored } = await author.c<Task>("POST", `/api/projects/${host.projectId}/tasks`, { title: "By the author" });
  assert.equal((await host.c("POST", `/api/tasks/${authored.id}/reminders`, { remindAt: soon })).status, 201);
  assert.equal((await guest.c("POST", `/api/tasks/${authored.id}/reminders`, { remindAt: soon + 1000 })).status, 201);
  assert.equal((await author.c("DELETE", "/api/me", { password: PW })).status, 204);
  const hostGone = await hostStream.next("tasks-batch", (d) => d.tasks.some((t) => t.id === authored.id));
  const guestGone = await guestStream.next("tasks-batch", (d) => d.tasks.some((t) => t.id === authored.id));
  assert.equal(hostGone.tasks.find((t) => t.id === authored.id)?.createdBy, null);
  assert.deepEqual(mine(hostGone.tasks, authored.id), [soon]);
  assert.deepEqual(mine(guestGone.tasks, authored.id), [soon + 1000]);

  // Bulk paste: new tasks have no reminders yet; same event as before.
  const bulk = await host.c<{ tasks: Task[] }>("POST", `/api/projects/${host.projectId}/tasks/bulk`, { titles: ["x", "y"] });
  const bulkEvent = await guestStream.next("tasks-batch", (d) => d.tasks.length === 2 && d.tasks.every((t) => bulk.body.tasks.some((b) => b.id === t.id)));
  assert.deepEqual(bulkEvent.tasks.map((t) => t.reminders), [[], []]);
  hostStream.close();
  guestStream.close();
});

test("moving a task between projects updates SSE audiences accurately", async () => {
  const alice = await signup("mv_alice");
  const bob = await signup("mv_bob");
  const carol = await signup("mv_carol");
  const { body: dest } = await alice.c<Project>("POST", "/api/projects", { name: "Dest" });
  await alice.c("POST", `/api/projects/${alice.projectId}/members`, { username: "mv_bob" });
  await alice.c("POST", `/api/projects/${dest.id}/members`, { username: "mv_carol" });

  const { body: task } = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Move me" });
  const bobStream = await subscribe(bob.c.cookie);
  const carolStream = await subscribe(carol.c.cookie);

  // Bob can't move the task to a project he's not a member of.
  assert.equal((await bob.c("PATCH", `/api/tasks/${task.id}`, { projectId: dest.id })).status, 404);

  // Alice moves it from projectA (Alice+Bob) -> dest (Alice+Carol).
  const moved = await alice.c<Task>("PATCH", `/api/tasks/${task.id}`, { projectId: dest.id });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.projectId, dest.id);

  // Bob loses it; Carol receives it.
  await bobStream.next("task-removed", (d) => d.taskId === task.id && d.projectId === alice.projectId);
  const got = await carolStream.next("task", (d) => d.task.id === task.id);
  assert.equal(got.task.projectId, dest.id);

  bobStream.close();
  carolStream.close();
});

test("ownership transfer and atomic transfer-and-leave", async () => {
  const alice = await signup("own_alice");
  const bob = await signup("own_bob");
  const carol = await signup("own_carol");
  await alice.c("POST", `/api/projects/${alice.projectId}/members`, { username: "own_bob" });
  await alice.c("POST", `/api/projects/${alice.projectId}/members`, { username: "own_carol" });

  // Non-owner cannot transfer ownership.
  assert.equal((await bob.c("PATCH", `/api/projects/${alice.projectId}/owner`, { userId: carol.id })).status, 403);
  // Owner cannot leave without specifying transferTo.
  assert.equal((await alice.c("DELETE", `/api/projects/${alice.projectId}/members/${alice.id}`)).status, 400);

  // Transfer ownership to Bob while staying on the project.
  const transferred = await alice.c<Project>("PATCH", `/api/projects/${alice.projectId}/owner`, { userId: bob.id });
  assert.equal(transferred.status, 200);
  assert.equal(transferred.body.ownerId, bob.id);

  // Bob transfers to Carol and leaves atomically.
  const carolStream = await subscribe(carol.c.cookie);
  const leaveRes = await bob.c("DELETE", `/api/projects/${alice.projectId}/members/${bob.id}?transferTo=${carol.id}`);
  assert.equal(leaveRes.status, 204);
  const updated = await carolStream.next("project", (d) => d.project.ownerId === carol.id);
  assert.equal(updated.project.members.some((m) => m.id === bob.id), false);
  assert.equal((await bob.c<Snapshot>("GET", "/api/state")).body.projects.some((l) => l.id === alice.projectId), false);

  carolStream.close();
});

test("login rate limiting returns 429 with Retry-After after repeated attempts", async () => {
  await signup("rl_user");
  const attacker = client();
  for (let i = 0; i < 10; i++) {
    assert.equal((await attacker("POST", "/api/login", { username: "rl_user", password: "wrong-password" })).status, 401);
  }
  const blocked = await attacker("POST", "/api/login", { username: "rl_user", password: "password123" });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
});

test("invite links: create, public preview, join, reset, and revoke", async () => {
  const owner = await signup("inv_owner");
  const friend = await signup("inv_friend");
  const anon = client();

  await owner.c("POST", `/api/projects/${owner.projectId}/tasks`, { title: "Secret task" });

  // Initially no link.
  assert.deepEqual((await owner.c<{ token: string | null }>("GET", `/api/projects/${owner.projectId}/invite`)).body, { token: null });

  // Owner creates invite link.
  const created = await owner.c<{ token: string }>("POST", `/api/projects/${owner.projectId}/invite`);
  assert.equal(created.status, 200);
  const token1 = created.body.token;
  assert.ok(token1.length >= 16);

  // Public preview exposes only safe metadata (no tasks/members).
  const pub = await anon<InvitePreview>("GET", `/api/invites/${token1}`);
  assert.equal(pub.status, 200);
  assert.deepEqual(pub.body, {
    token: token1,
    projectName: "My tasks",
    ownerUsername: "inv_owner",
    memberCount: 1,
    alreadyMember: false,
  });

  // Friend joins via link and receives project + existing tasks via SSE.
  const friendStream = await subscribe(friend.c.cookie);
  const joined = await friend.c<{ project: Project }>("POST", `/api/invites/${token1}/join`);
  assert.equal(joined.status, 200);
  assert.equal(joined.body.project.id, owner.projectId);
  const ev = await friendStream.next("project", (d) => d.tasks !== undefined);
  assert.deepEqual(ev.tasks?.map((t) => t.title), ["Secret task"]);

  // Preview for a member reports alreadyMember: true + projectId.
  const afterJoin = await friend.c<InvitePreview>("GET", `/api/invites/${token1}`);
  assert.equal(afterJoin.body.alreadyMember, true);
  assert.equal(afterJoin.body.projectId, owner.projectId);

  // Non-owner cannot reset or revoke the link.
  assert.equal((await friend.c("POST", `/api/projects/${owner.projectId}/invite`)).status, 403);
  assert.equal((await friend.c("DELETE", `/api/projects/${owner.projectId}/invite`)).status, 403);

  // Reset invalidates old token.
  const token2 = (await owner.c<{ token: string }>("POST", `/api/projects/${owner.projectId}/invite`)).body.token;
  assert.notEqual(token2, token1);
  assert.equal((await anon("GET", `/api/invites/${token1}`)).status, 404);
  assert.equal((await anon("GET", `/api/invites/${token2}`)).status, 200);

  // Revoke invalidates active token.
  assert.equal((await owner.c("DELETE", `/api/projects/${owner.projectId}/invite`)).status, 204);
  assert.equal((await anon("GET", `/api/invites/${token2}`)).status, 404);

  friendStream.close();
});

test("manual ordering for tasks and per-user sidebar projects, plus due dates", async () => {
  const alice = await signup("ord_alice");
  const bob = await signup("ord_bob");
  const { body: project2 } = await alice.c<Project>("POST", "/api/projects", { name: "Second" });
  await alice.c("POST", `/api/projects/${alice.projectId}/members`, { username: "ord_bob" });
  await alice.c("POST", `/api/projects/${project2.id}/members`, { username: "ord_bob" });

  // Create tasks with due dates and validate invalid dates.
  const t1 = (await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "First", dueDate: "2026-12-01" })).body;
  const t2 = (await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Second" })).body;
  assert.equal(t1.dueDate, "2026-12-01");
  assert.equal(t2.dueDate, null);
  assert.equal((await alice.c("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Bad", dueDate: "2026-02-30" })).status, 400);
  assert.equal((await alice.c("PATCH", `/api/tasks/${t2.id}`, { dueDate: "not-a-date" })).status, 400);

  // Update and clear dueDate.
  const dated = (await alice.c<Task>("PATCH", `/api/tasks/${t2.id}`, { dueDate: "2026-12-05" })).body;
  assert.equal(dated.dueDate, "2026-12-05");
  const cleared = (await alice.c<Task>("PATCH", `/api/tasks/${t2.id}`, { dueDate: null })).body;
  assert.equal(cleared.dueDate, null);

  // Reorder task: move t1 above t2 via fractional position.
  const bobStream = await subscribe(bob.c.cookie);
  const reordered = (await alice.c<Task>("PATCH", `/api/tasks/${t1.id}`, { position: t2.position + 1024 })).body;
  assert.ok(reordered.position > t2.position);
  await bobStream.next("task", (d) => d.task.id === t1.id && d.task.position === reordered.position);
  const aliceTasks = (await alice.c<Snapshot>("GET", "/api/state")).body.tasks.filter((t) => t.projectId === alice.projectId);
  assert.deepEqual(aliceTasks.map((t) => t.title), ["First", "Second"]);

  // Reorder projects per-user: Alice puts project2 first; Bob's order is untouched.
  const aliceLaptop = client();
  await aliceLaptop("POST", "/api/login", { username: "ord_alice", password: "password123" });
  const laptopStream = await subscribe(aliceLaptop.cookie);
  await alice.c("PATCH", "/api/projects/order", { projectIds: [project2.id, alice.projectId] });
  const orderEv = await laptopStream.next("projects-order");
  assert.deepEqual(orderEv.projectIds, [project2.id, alice.projectId]);
  await bobStream.none("projects-order");

  const aliceProjects = (await alice.c<Snapshot>("GET", "/api/state")).body.projects.map((l) => l.id);
  assert.deepEqual(aliceProjects, [project2.id, alice.projectId]);

  laptopStream.close();
  bobStream.close();
});

test("offline idempotency (clientOpId) and SSE Last-Event-ID replay", async () => {
  const user = await signup("off_user");
  const device2 = client();
  await device2("POST", "/api/login", { username: "off_user", password: "password123" });

  // Posting with the same clientOpId twice returns the exact same task without duplicating.
  const first = await user.c<Task>("POST", `/api/projects/${user.projectId}/tasks`, { title: "Queued offline", clientOpId: "op-abc-123" });
  assert.equal(first.status, 201);
  const retry = await user.c<Task>("POST", `/api/projects/${user.projectId}/tasks`, { title: "Queued offline", clientOpId: "op-abc-123" });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.id, first.body.id);
  const allTasks = (await user.c<Snapshot>("GET", "/api/state")).body.tasks;
  assert.equal(allTasks.filter((t) => t.title === "Queued offline").length, 1);

  // SSE Last-Event-ID replays events missed while disconnected.
  const stream1 = await subscribe(device2.cookie);
  const tA = (await user.c<Task>("POST", `/api/projects/${user.projectId}/tasks`, { title: "Before drop" })).body;
  await stream1.next("task", (d) => d.task.id === tA.id);
  // Capture sequence id via a fresh event before closing.
  const tB = (await user.c<Task>("POST", `/api/projects/${user.projectId}/tasks`, { title: "Anchor" })).body;
  const anchorStream = await subscribe(device2.cookie);
  const tC = (await user.c<Task>("POST", `/api/projects/${user.projectId}/tasks`, { title: "Get id" })).body;
  await anchorStream.next("task", (d) => d.task.id === tC.id);
  const lastId = anchorStream.lastId();
  anchorStream.close();
  stream1.close();
  assert.ok(tB.id > 0);

  // Create a task while device2 has no open stream, then reconnect with Last-Event-ID.
  const missed = (await user.c<Task>("POST", `/api/projects/${user.projectId}/tasks`, { title: "Missed while offline" })).body;
  const replayed = await subscribe(device2.cookie, lastId);
  const got = await replayed.next("task", (d) => d.task.id === missed.id);
  assert.equal(got.task.title, "Missed while offline");
  replayed.close();
});

test("assignment, no task descriptions, historical usernames, mute, archive, and project-seen", async () => {
  const alice = await signup("f3_alice");
  const bob = await signup("f3_bob");
  const outsider = await signup("f3_out");
  const aliceLaptop = client();
  await aliceLaptop("POST", "/api/login", { username: "f3_alice", password: "password123" });

  await alice.c("POST", `/api/projects/${alice.projectId}/members`, { username: "f3_bob" });

  // Assign to member. Tasks have no description anymore: sending one is an error that points to notes.
  const created = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Book hotel", assignedTo: bob.id });
  assert.equal(created.status, 201);
  assert.equal(created.body.assignedTo, bob.id);
  assert.equal("notes" in created.body, false);
  const withNotes = await alice.c<{ error: string }>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Old client", notes: "x" });
  assert.equal(withNotes.status, 400);
  assert.match(withNotes.body.error, /note/);

  // Reject non-member assignee and a description on update.
  assert.equal((await alice.c("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Bad", assignedTo: outsider.id })).status, 400);
  assert.equal((await alice.c("PATCH", `/api/tasks/${created.body.id}`, { notes: "a" })).status, 400);

  // Moving task to a private project clears assignee who is not a member of the destination.
  const { body: privateProject } = await alice.c<Project>("POST", "/api/projects", { name: "Private" });
  const moved = await alice.c<Task>("PATCH", `/api/tasks/${created.body.id}`, { projectId: privateProject.id });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.assignedTo, null);

  // Bob creates a task and gets assigned another; when Bob leaves, his assignment clears
  // but his historical username remains resolvable in snapshot.users.
  const bobTask = (await bob.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Bob added this", assignedTo: bob.id })).body;
  await alice.c("DELETE", `/api/projects/${alice.projectId}/members/${bob.id}`);
  const snapAfter = (await alice.c<Snapshot>("GET", "/api/state")).body;
  const refreshed = snapAfter.tasks.find((t) => t.id === bobTask.id)!;
  assert.equal(refreshed.assignedTo, null);
  assert.equal(refreshed.createdBy, bob.id);
  assert.deepEqual(snapAfter.users[bob.id], { id: bob.id, username: "f3_bob", displayName: null, avatarVersion: null });

  // Per-user mute, archive, and project-seen sync only to the user's own devices.
  const laptopStream = await subscribe(aliceLaptop.cookie);
  const muted = await alice.c<ProjectPrefs>("PATCH", `/api/projects/${alice.projectId}/prefs`, { muted: true, archived: true });
  assert.equal(muted.status, 200);
  assert.deepEqual(muted.body, { muted: true, archived: true });
  const prefEv = await laptopStream.next("prefs", (d) => d.projectId === alice.projectId);
  assert.deepEqual(prefEv.prefs, { muted: true, archived: true });
  assert.equal((await alice.c("PATCH", `/api/projects/${alice.projectId}/prefs`, { muted: "yes" })).status, 400);
  assert.equal((await alice.c("PATCH", `/api/projects/${alice.projectId}/prefs`, { archived: 1 })).status, 400);

  const seenRes = await alice.c<{ lastSeenAt: number }>("POST", `/api/projects/${alice.projectId}/seen`);
  assert.equal(seenRes.status, 200);
  const seenEv = await laptopStream.next("project-seen", (d) => d.projectId === alice.projectId);
  assert.equal(seenEv.lastSeenAt, seenRes.body.lastSeenAt);
  const snapSeen = (await alice.c<Snapshot>("GET", "/api/state")).body;
  assert.equal(snapSeen.lastSeen[alice.projectId], seenRes.body.lastSeenAt);

  laptopStream.close();
});

test("live presence, personal API tokens (Bearer auth), and Web Push subscription", async () => {
  const alice = await signup("f4_alice");
  const bob = await signup("f4_bob");
  await alice.c("POST", `/api/projects/${alice.projectId}/members`, { username: "f4_bob" });

  // Presence: Alice sees Bob come online and go offline via SSE and snapshot.onlineUserIds.
  const aliceStream = await subscribe(alice.c.cookie);
  const bobStream = await subscribe(bob.c.cookie);
  const onlineEv = await aliceStream.next("presence", (d) => d.userId === bob.id && d.online);
  assert.equal(onlineEv.online, true);
  assert.ok((await alice.c<Snapshot>("GET", "/api/state")).body.onlineUserIds.includes(bob.id));

  bobStream.close();
  const offlineEv = await aliceStream.next("presence", (d) => d.userId === bob.id && !d.online);
  assert.equal(offlineEv.online, false);
  aliceStream.close();

  // Personal API tokens: create, use via Bearer header without cookie, inspect lastUsedAt, revoke.
  const created = await alice.c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", { name: "CLI test" });
  assert.equal(created.status, 201);
  assert.match(created.body.secret, /^a1_/);
  assert.equal(created.body.token.lastUsedAt, null);

  const bearerState = await fetch(`${BASE}/api/state`, {
    headers: { Authorization: `Bearer ${created.body.secret}` },
  });
  assert.equal(bearerState.status, 200);
  const bearerSnap = (await bearerState.json()) as Snapshot;
  assert.equal(bearerSnap.user.username, "f4_alice");

  const bearerAdd = await fetch(`${BASE}/api/projects/${alice.projectId}/tasks`, {
    method: "POST",
    headers: { Authorization: `Bearer ${created.body.secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ title: "Added via CLI token" }),
  });
  assert.equal(bearerAdd.status, 201);

  const listed = await alice.c<{ tokens: ApiToken[] }>("GET", "/api/tokens");
  assert.equal(listed.body.tokens.length, 1);
  assert.ok(listed.body.tokens[0]!.lastUsedAt !== null);

  assert.equal((await alice.c("DELETE", `/api/tokens/${created.body.token.id}`)).status, 204);
  const revokedRes = await fetch(`${BASE}/api/state`, {
    headers: { Authorization: `Bearer ${created.body.secret}` },
  });
  assert.equal(revokedRes.status, 401);

  // Web Push: VAPID public key, subscribe, toggle project push pref, unsubscribe.
  const k1 = (await alice.c<{ publicKey: string }>("GET", "/api/push/public-key")).body.publicKey;
  const k2 = (await bob.c<{ publicKey: string }>("GET", "/api/push/public-key")).body.publicKey;
  assert.ok(k1.length > 40);
  assert.equal(k1, k2);

  assert.equal((await alice.c("POST", "/api/push/subscribe", { endpoint: "not-a-url", keys: { p256dh: "x", auth: "y" } })).status, 400);
  const subEndpoint = "https://push.example.invalid/sub/123";
  assert.equal(
    (await alice.c("POST", "/api/push/subscribe", { endpoint: subEndpoint, keys: { p256dh: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U", auth: "tBHItJI5svbpez7KI4CCXg" } })).status,
    201,
  );
  const pushPref = await alice.c<ProjectPrefs>("PATCH", `/api/projects/${alice.projectId}/prefs`, { push: true });
  assert.equal(pushPref.status, 200);
  assert.equal(pushPref.body.push, true);
  assert.equal((await alice.c("DELETE", "/api/push/subscribe", { endpoint: subEndpoint })).status, 204);
});
