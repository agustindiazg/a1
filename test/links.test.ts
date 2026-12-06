import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { AccountExport, Project, SavedLink, Snapshot } from "../shared/types.ts";
import { client, startServer, subscribe, type TestServer } from "./helpers.ts";

let server: TestServer;
before(async () => { server = await startServer(); });
after(() => server.stop());

async function signup(username: string) {
  const c = client(server.base);
  assert.equal((await c("POST", "/api/signup", { username, password: "password123" })).status, 200);
  const { user } = (await c<Snapshot>("GET", "/api/state")).body;
  return { c, id: user.id };
}

test("links start private, can move across containers, and sync without broadcasting their URLs", async (t) => {
  const alice = await signup("links_alice");
  const bob = await signup("links_bob");
  const outsider = await signup("links_outsider");
  const project = (await alice.c<Project>("POST", "/api/projects", { name: "Lote 105" })).body;
  assert.equal((await alice.c("POST", `/api/projects/${project.id}/members`, { userId: bob.id })).status, 200);
  const bobStream = await subscribe(server.base, bob.c.cookie);
  const outsiderStream = await subscribe(server.base, outsider.c.cookie);
  t.after(() => { bobStream.close(); outsiderStream.close(); });

  const saved = await alice.c<SavedLink>("POST", "/api/links", { url: "https://example.test/budget", title: "Presupuesto" });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.projectId, null);
  assert.equal(saved.body.ownerId, alice.id);
  const endpoint = `/api/links/${saved.body.id}`;
  assert.deepEqual((await alice.c<SavedLink[]>("GET", "/api/links")).body, [saved.body]);
  assert.deepEqual((await bob.c<SavedLink[]>("GET", "/api/links")).body, []);
  assert.equal((await bob.c("PATCH", endpoint, { projectId: project.id })).status, 404);
  await bobStream.none("links-changed");

  const moved = await alice.c<SavedLink>("PATCH", endpoint, { projectId: project.id });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.projectId, project.id);
  assert.equal(moved.body.ownerId, null);
  assert.deepEqual(await bobStream.next("links-changed"), {});
  assert.equal(bobStream.raw().includes("example.test"), false);
  assert.deepEqual((await bob.c<SavedLink[]>("GET", "/api/links")).body, [moved.body]);
  assert.deepEqual((await outsider.c<SavedLink[]>("GET", "/api/links")).body, []);
  assert.equal((await outsider.c("DELETE", endpoint)).status, 404);
  await outsiderStream.none("links-changed");
  const exportBody = (await bob.c<AccountExport>("GET", "/api/me/export")).body;
  assert.deepEqual(exportBody.links, [moved.body]);

  assert.equal((await alice.c("PATCH", endpoint, { projectId: null })).status, 200);
  await bobStream.next("links-changed");
  assert.deepEqual((await bob.c<SavedLink[]>("GET", "/api/links")).body, []);
  assert.equal((await alice.c("DELETE", endpoint)).status, 200);
  assert.deepEqual((await alice.c<SavedLink[]>("GET", "/api/links")).body, []);
});

test("links can be assigned on creation; project membership governs visibility and deletion", async () => {
  const owner = await signup("links_owner");
  const peer = await signup("links_peer");
  const project = (await owner.c<Project>("POST", "/api/projects", { name: "Garden" })).body;
  const secretProject = (await peer.c<Project>("POST", "/api/projects", { name: "Other" })).body;
  assert.equal((await owner.c("POST", "/api/links", { url: "https://example.test", projectId: secretProject.id })).status, 404);

  const saved = await owner.c<SavedLink>("POST", "/api/links", { url: "https://example.test", projectId: project.id });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.title, "example.test");
  assert.equal(saved.body.projectId, project.id);
  assert.deepEqual((await peer.c<SavedLink[]>("GET", "/api/links")).body, []);
  assert.equal((await owner.c("POST", `/api/projects/${project.id}/members`, { userId: peer.id })).status, 200);
  assert.deepEqual((await peer.c<SavedLink[]>("GET", "/api/links")).body, [saved.body]);
  assert.equal((await owner.c("DELETE", `/api/projects/${project.id}/members/${peer.id}`)).status, 204);
  assert.deepEqual((await peer.c<SavedLink[]>("GET", "/api/links")).body, []);
  assert.equal((await owner.c("DELETE", `/api/projects/${project.id}`)).status, 204);
  assert.deepEqual((await owner.c<SavedLink[]>("GET", "/api/links")).body, []);
});

test("links require sign-in and an HTTP(S) URL; API tokens read with read and write with notes:write", async () => {
  assert.equal((await client(server.base)("GET", "/api/links")).status, 401);
  const { c } = await signup("links_validation");
  assert.equal((await c("POST", "/api/links", { url: "just text" })).status, 400);
  assert.equal((await c("POST", "/api/links", { url: "mailto:person@example.test" })).status, 400);
  assert.equal((await c("POST", "/api/links", { url: "https://user:pass@example.test" })).status, 400);
  const saved = (await c<SavedLink>("POST", "/api/links", { url: "https://example.test/doc" })).body;
  const bearer = async (secret: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(server.base + path, {
      method,
      headers: { Authorization: `Bearer ${secret}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json()) as unknown };
  };
  const reader = (await c<{ secret: string }>("POST", "/api/tokens", { name: "Reader", scopes: ["read"] })).body.secret;
  const writer = (await c<{ secret: string }>("POST", "/api/tokens", { name: "Writer", scopes: ["read", "notes:write"] })).body.secret;
  const listed = await bearer(reader, "GET", "/api/links");
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body, [saved]);
  assert.equal((await bearer(reader, "POST", "/api/links", { url: "https://example.test/x" })).status, 403);
  const renamed = await bearer(writer, "PATCH", `/api/links/${saved.id}`, { title: "Spec" });
  assert.equal(renamed.status, 200);
  assert.equal((renamed.body as SavedLink).title, "Spec");
  assert.equal((await bearer(writer, "PATCH", `/api/links/${saved.id}`, {})).status, 400);
});

test("deleted links go to the trash for 24 hours and come back with restore", async () => {
  const { c } = await signup("links_trash");
  const saved = (await c<SavedLink>("POST", "/api/links", { url: "https://example.test/keep" })).body;
  assert.equal((await c("DELETE", `/api/links/${saved.id}`)).status, 200);
  assert.deepEqual((await c<SavedLink[]>("GET", "/api/links")).body, []);
  assert.equal((await c("DELETE", `/api/links/${saved.id}`)).status, 404);
  const restored = await c<SavedLink>("POST", `/api/links/${saved.id}/restore`);
  assert.equal(restored.status, 200);
  assert.deepEqual((await c<SavedLink[]>("GET", "/api/links")).body, [restored.body]);
  assert.equal((await c("POST", `/api/links/${saved.id}/restore`)).status, 409);
});
