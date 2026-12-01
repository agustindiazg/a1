// Regression tests for the Phase 2 QA review (account deletion edge cases).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { DeletionPreview, Project, Snapshot } from "../shared/types.ts";
import { client, startServer, subscribe, type TestServer } from "./helpers.ts";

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

test("QA: if a project changes between preview and confirm, deletion is refused (409) and nothing is deleted", async () => {
  const alice = await signup("q2_alice");
  const carol = await signup("q2_carol");
  const { body: invite } = await alice.c<{ token: string }>("POST", `/api/projects/${alice.projectId}/invite`);
  const { body: before } = await alice.c<DeletionPreview>("GET", "/api/me/deletion-preview");
  assert.equal(before.deletes.length, 1); // the solo project would be deleted
  // Carol joins through the link: the project is now shared, so it would be transferred instead.
  assert.equal((await carol.c("POST", `/api/invites/${invite.token}/join`)).status, 200);
  const res = await alice.c("DELETE", "/api/me", { password: PW, planToken: before.planToken });
  assert.equal(res.status, 409);
  assert.equal((await alice.c("GET", "/api/state")).status, 200, "alice still exists");
  // With the fresh plan it goes through.
  const { body: after } = await alice.c<DeletionPreview>("GET", "/api/me/deletion-preview");
  assert.equal(after.transfers[0]?.to.id, carol.id);
  assert.equal((await alice.c("DELETE", "/api/me", { password: PW, planToken: after.planToken })).status, 204);
});

test("QA: a deleted user's id is never given to a new user", async () => {
  const z = await signup("q2_zed");
  assert.equal((await z.c("DELETE", "/api/me", { password: PW })).status, 204);
  const y = await signup("q2_yan");
  assert.ok(y.id > z.id, `new id ${y.id} must be above deleted id ${z.id}`);
  const g = client(BASE);
  await g("POST", "/api/guest");
  const { body } = await g<Snapshot>("GET", "/api/state");
  assert.ok(body.user.id > y.id);
});

test("QA: a request whose body arrives after the account was deleted is rejected", async () => {
  const alice = await signup("q2_slow");
  const bob = await signup("q2_bob");
  await alice.c<Project>("POST", `/api/projects/${alice.projectId}/members`, { userId: bob.id });
  // Start a rename, but hold its body back.
  const url = new URL(`/api/projects/${alice.projectId}`, BASE);
  const body = JSON.stringify({ name: "renamed by deleted user" });
  const done = new Promise<number>((resolve, reject) => {
    const req = request(url, { method: "PATCH", headers: { cookie: alice.c.cookie, "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.flushHeaders();
    setTimeout(async () => {
      req.end(body);
    }, 300);
  });
  // Meanwhile the account is deleted from another device (same session works too).
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await alice.c("DELETE", "/api/me", { password: PW })).status, 204);
  assert.equal(await done, 401);
  const { body: bobState } = await bob.c<Snapshot>("GET", "/api/state");
  assert.ok(!bobState.projects.some((l) => l.name === "renamed by deleted user"));
});

test("QA: tasks in a project the user left earlier are updated live for its members", async () => {
  const alice = await signup("q2_leaver");
  const bob = await signup("q2_host");
  await bob.c("POST", `/api/projects/${bob.projectId}/members`, { userId: alice.id });
  const { body: task } = await alice.c<{ id: number }>("POST", `/api/projects/${bob.projectId}/tasks`, { title: "from alice" });
  await alice.c("DELETE", `/api/projects/${bob.projectId}/members/${alice.id}`);
  const stream = await subscribe(BASE, bob.c.cookie);
  assert.equal((await alice.c("DELETE", "/api/me", { password: PW })).status, 204);
  const batch = await stream.next("tasks-batch", (d) => d.projectId === bob.projectId);
  assert.equal(batch.tasks.find((t) => t.id === task.id)?.createdBy, null);
  stream.close();
});
