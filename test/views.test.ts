import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { AccountExport, CustomView, Project, Snapshot } from "../shared/types.ts";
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

test("a view joins projects for its owner only, and syncs to their other devices", async (t) => {
  const alice = await signup("views_alice");
  const bob = await signup("views_bob");
  const super_ = (await alice.c<Project>("POST", "/api/projects", { name: "Súper" })).body;
  const verduleria = (await alice.c<Project>("POST", "/api/projects", { name: "Verdulería" })).body;
  const bobs = (await bob.c<Project>("POST", "/api/projects", { name: "Bob's" })).body;
  assert.equal((await alice.c("POST", `/api/projects/${super_.id}/members`, { userId: bob.id })).status, 200);

  const aliceStream = await subscribe(server.base, alice.c.cookie);
  const bobStream = await subscribe(server.base, bob.c.cookie);
  t.after(() => { aliceStream.close(); bobStream.close(); });

  // Only projects you're in.
  assert.equal((await alice.c("POST", "/api/views", { name: "Compras", projectIds: [super_.id, bobs.id] })).status, 404);
  assert.equal((await alice.c("POST", "/api/views", { name: "Compras", projectIds: [] })).status, 400);
  assert.equal((await alice.c("POST", "/api/views", { name: " ", projectIds: [super_.id] })).status, 400);

  const created = await alice.c<CustomView>("POST", "/api/views", { name: "Compras", icon: "🛒", cover: "ocean", projectIds: [super_.id, verduleria.id, super_.id] });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body.projectIds, [super_.id, verduleria.id]);
  assert.equal(created.body.icon, "🛒");
  assert.equal(created.body.cover, "ocean");
  assert.deepEqual((await aliceStream.next("views")).views, [created.body]);
  await bobStream.none("views");

  // Personal: Bob shares Súper but doesn't see Alice's view, and can't touch it.
  assert.deepEqual((await bob.c<Snapshot>("GET", "/api/state")).body.views, []);
  assert.equal((await bob.c("PATCH", `/api/views/${created.body.id}`, { name: "Mine" })).status, 404);
  assert.equal((await bob.c("DELETE", `/api/views/${created.body.id}`)).status, 404);
  assert.deepEqual((await alice.c<Snapshot>("GET", "/api/state")).body.views, [created.body]);

  const renamed = await alice.c<CustomView>("PATCH", `/api/views/${created.body.id}`, { name: "Mercado", icon: null, projectIds: [verduleria.id] });
  assert.equal(renamed.status, 200);
  assert.deepEqual([renamed.body.name, renamed.body.icon, renamed.body.cover, renamed.body.projectIds], ["Mercado", null, "ocean", [verduleria.id]]);
  await aliceStream.next("views");
  assert.equal((await alice.c<CustomView>("PATCH", `/api/views/${created.body.id}`, { cover: null })).body.cover, null);
  await aliceStream.next("views");
  assert.equal((await alice.c("PATCH", `/api/views/${created.body.id}`, { cover: "neon" })).status, 400);

  const second = (await alice.c<CustomView>("POST", "/api/views", { name: "Todo", projectIds: [super_.id, verduleria.id] })).body;
  await aliceStream.next("views");
  assert.equal((await alice.c("PATCH", "/api/views/order", { viewIds: [second.id, created.body.id] })).status, 200);
  assert.deepEqual((await aliceStream.next("views")).views.map((v) => v.id), [second.id, created.body.id]);

  // A project you leave (or that's deleted) drops out of your views.
  assert.equal((await alice.c("DELETE", `/api/projects/${verduleria.id}`)).status, 204);
  const views = (await alice.c<CustomView[]>("GET", "/api/views")).body;
  assert.deepEqual(views.map((v) => v.projectIds), [[super_.id], []]);
  assert.deepEqual((await alice.c<AccountExport>("GET", "/api/me/export")).body.views, views);

  assert.equal((await alice.c("DELETE", `/api/views/${created.body.id}`)).status, 200);
  assert.deepEqual((await alice.c<CustomView[]>("GET", "/api/views")).body.map((v) => v.id), [second.id]);
});

test("views need a browser or app session", async () => {
  assert.equal((await client(server.base)("GET", "/api/views")).status, 401);
});
