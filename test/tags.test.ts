import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { matchesTag, tagKey } from "../shared/tags.ts";
import type { AccountExport, Note, Project, SavedLink, Snapshot, Task } from "../shared/types.ts";
import { client, startServer, subscribe, type Client, type TestServer } from "./helpers.ts";

let server: TestServer;
before(async () => { server = await startServer(); });
after(() => server.stop());

async function signup(username: string) {
  const c = client(server.base);
  assert.equal((await c("POST", "/api/signup", { username, password: "password123" })).status, 200);
  return { c, id: (await c<Snapshot>("GET", "/api/state")).body.user.id };
}

function tag(c: Client, resource: string, id: number, value: unknown, action = "add") {
  return c<{ tags: string[] }>("PATCH", `/api/${resource}/${id}/tags`, { tag: value, action });
}

test("tags stay attached to individual entities, normalize duplicates, and work across a project", async () => {
  const { c } = await signup("tags_owner");
  const project = (await c<Project>("POST", "/api/projects", { name: "Viaje", tags: ["  Europa  "] })).body;
  const task = (await c<Task>("POST", `/api/projects/${project.id}/tasks`, { title: "Buscar auto", tags: ["Al llegar", "al   llegar"] })).body;
  const link = (await c<SavedLink>("POST", "/api/links", { url: "https://example.test", projectId: project.id, tags: ["al llegar"] })).body;
  const note = (await c<Note>("POST", "/api/notes", { title: "Check-in", projectId: project.id })).body;
  assert.deepEqual(project.tags, ["Europa"]);
  assert.deepEqual(task.tags, ["Al llegar"]);
  assert.deepEqual(link.tags, ["al llegar"]);
  assert.equal(link.title, "example.test");
  assert.equal(note.tags, undefined);
  assert.deepEqual((await tag(c, "notes", note.id, "al llegar")).body.tags, ["al llegar"]);

  const snapshot = (await c<Snapshot>("GET", "/api/state")).body;
  const items = [snapshot.tasks.find((value) => value.id === task.id)!, snapshot.notes.find((value) => value.id === note.id)!, link];
  assert.ok(items.every((entity) => matchesTag(entity, tagKey("AL LLEGAR"))));
  const suggestions = `/api/tag-suggestions?projectId=${project.id}`;
  assert.deepEqual(new Set((await c<string[]>("GET", suggestions)).body.map(tagKey)), new Set(["europa", "al llegar"]));

  assert.deepEqual((await tag(c, "tasks", task.id, "AL LLEGAR", "remove")).body.tags, []);
  const data = (await c<AccountExport>("GET", "/api/me/export")).body;
  assert.equal(data.projects.find((p) => p.id === project.id)?.tasks[0]?.tags, undefined);
  assert.deepEqual(data.links?.[0]?.tags, ["al llegar"]);
  assert.deepEqual(data.notes[0]?.tags, ["al llegar"]);
  assert.equal((await c<Note>("GET", `/api/notes/${note.id}`)).body.revision, note.revision);
});

test("tags inherit live permissions and do not leak through suggestions or events", async (t) => {
  const owner = await signup("tags_alice");
  const peer = await signup("tags_bob");
  const outsider = await signup("tags_eve");
  const project = (await owner.c<Project>("POST", "/api/projects", { name: "Compartido" })).body;
  assert.equal((await owner.c("POST", `/api/projects/${project.id}/members`, { userId: peer.id })).status, 200);
  const link = (await owner.c<SavedLink>("POST", "/api/links", { url: "https://example.test/private", tags: ["itinerario"] })).body;
  const note = (await owner.c<Note>("POST", "/api/notes", { title: "Personal" })).body;
  assert.equal((await tag(owner.c, "notes", note.id, "nota privada")).status, 200);
  const shared = `/api/tag-suggestions?projectId=${project.id}`;
  const stream = await subscribe(server.base, peer.c.cookie);
  t.after(() => stream.close());

  assert.deepEqual((await peer.c("GET", "/api/tag-suggestions")).body, []);
  assert.deepEqual((await peer.c("GET", shared)).body, []);
  assert.equal((await tag(peer.c, "links", link.id, "no")).status, 404);
  assert.equal((await tag(peer.c, "notes", note.id, "no")).status, 404);
  assert.equal((await outsider.c("GET", shared)).status, 404);

  const endpoint = `/api/links/${link.id}`;
  assert.equal((await owner.c("PATCH", endpoint, { projectId: project.id })).status, 200);
  assert.deepEqual(await stream.next("links-changed"), {});
  assert.deepEqual((await peer.c("GET", shared)).body, ["itinerario"]);
  assert.equal(stream.raw().includes("itinerario"), false);
  const responses = await Promise.all([
    tag(peer.c, "links", link.id, "al llegar"),
    tag(owner.c, "links", link.id, "pagado"),
  ]);
  assert.ok(responses.every(({ status }) => status === 200));
  assert.deepEqual(new Set((await peer.c<SavedLink[]>("GET", "/api/links")).body[0]?.tags), new Set(["itinerario", "al llegar", "pagado"]));
  assert.equal((await tag(outsider.c, "links", link.id, "no")).status, 404);

  assert.equal((await owner.c("PATCH", endpoint, { projectId: null })).status, 200);
  assert.deepEqual((await peer.c("GET", shared)).body, []);
  assert.deepEqual((await peer.c("GET", "/api/links")).body, []);
  assert.deepEqual((await owner.c<Snapshot>("GET", "/api/state")).body.notes.find((n) => n.id === note.id)?.tags, ["nota privada"]);
  assert.equal((await tag(peer.c, "links", link.id, "no")).status, 404);
});

test("invalid tags do not create or mutate entities", async () => {
  const { c } = await signup("tags_validation");
  assert.equal((await client(server.base)("GET", "/api/tag-suggestions")).status, 401);
  assert.equal((await c("GET", "/api/tag-suggestions?projectId=invalid")).status, 400);
  assert.equal((await c("POST", "/api/projects", { name: "Invalid", tags: ["  "] })).status, 400);
  assert.equal((await c("POST", "/api/links", { url: "https://example.test", tags: [false] })).status, 400);
  const project = (await c<Project>("POST", "/api/projects", { name: "Valid" })).body;
  assert.equal((await tag(c, "projects", project.id, "a".repeat(65))).status, 400);
  assert.deepEqual((await tag(c, "projects", project.id, "súper")).body.tags, ["súper"]);
  assert.deepEqual((await tag(c, "projects", project.id, "su\u0301per")).body.tags, ["súper"]);
});

test("a tag's default color depends only on its name (the Apple app computes the same values)", async () => {
  const { defaultTagColor, tagColor } = await import("../shared/tags.ts");
  const expected = { viaje: "orange", "al llegar": "yellow", "súper": "pink", urgente: "pink", "2027": "gray" };
  for (const [key, color] of Object.entries(expected)) assert.equal(defaultTagColor(key), color, key);
  assert.equal(tagColor("  VIAJE ", undefined), "orange");
  assert.equal(tagColor("Viaje", { viaje: "blue" }), "blue");
});

test("a note can be created with tags, like tasks, links and projects", async () => {
  const { c } = await signup("tags_note_create");
  const note = (await c<Note>("POST", "/api/notes", { title: "Itinerario", tags: ["Planificación", "planificación"] })).body;
  assert.deepEqual(note.tags, ["Planificación"]);
  assert.equal((await c("POST", "/api/notes", { title: "Mal", tags: [""] })).status, 400);
});
