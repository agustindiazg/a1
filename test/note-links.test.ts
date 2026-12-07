import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Note, Project, SavedLink, Snapshot } from "../shared/types.ts";
import { parseLinkLines } from "../server/notes.ts";
import { client, startServer, subscribe, type Client, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => { srv = await startServer(); });
after(() => srv.stop());

async function signup(username: string) {
  const c = client(srv.base);
  assert.equal((await c("POST", "/api/signup", { username, password: "password123" })).status, 200);
  const { body } = await c<Snapshot>("GET", "/api/state");
  return { c, id: body.user.id };
}

async function shared(prefix: string) {
  const owner = await signup(`${prefix}_owner`);
  const member = await signup(`${prefix}_member`);
  const project = (await owner.c<Project>("POST", "/api/projects", { name: "Research" })).body;
  assert.equal((await owner.c("POST", `/api/projects/${project.id}/members`, { userId: member.id })).status, 200);
  return { owner, member, projectId: project.id };
}

const links = async (c: Client) => (await c<SavedLink[]>("GET", "/api/links")).body;
const note = async (c: Client, id: number) => (await c<Note>("GET", `/api/notes/${id}`)).body;

test("🔗 lines become saved links in the note's project, with their ids written back; plain links stay text", async (t) => {
  const { owner, member, projectId } = await shared("nl_create");
  const stream = await subscribe(srv.base, member.c.cookie);
  t.after(() => stream.close());
  const body = [
    "Sources for the offsite:",
    "- 🔗 [Venue](https://example.test/venue)",
    "- 🔗 https://example.test/menu",
    "- See also [the old plan](https://example.test/old) (just a mention)",
  ].join("\n");
  const created = await owner.c<Note>("POST", "/api/notes", { projectId, title: "Offsite", body });
  assert.equal(created.status, 201);

  const saved = await links(member.c);
  assert.deepEqual(saved.map((l) => [l.title, l.url, l.projectId, l.noteId]).sort(), [
    ["Venue", "https://example.test/venue", projectId, created.body.id],
    ["example.test", "https://example.test/menu", projectId, created.body.id],
  ].sort());
  await stream.next("links-changed");

  const lines = parseLinkLines(created.body.body);
  assert.deepEqual(lines.map((l) => [l.title, l.id]).sort(), saved.map((l) => [l.title, l.id]).sort());
  // A bare URL gets the site's name as its title, written into the line.
  assert.match(created.body.body, /^- 🔗 \[example\.test\]\(https:\/\/example\.test\/menu\) \^l\d+$/m);
  // The excerpt shows neither the ids nor the URLs.
  assert.doesNotMatch(created.body.excerpt, /\^l\d|https:/);
});

test("editing a line changes its link; removing it trashes the link; typing it back brings the same link back", async () => {
  const { owner, projectId } = await shared("nl_edit");
  const created = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Reading", body: "- 🔗 [Paper](https://example.test/paper)" })).body;
  const [link] = await links(owner.c);

  const retitled = (await owner.c<Note>("PATCH", `/api/notes/${created.id}`, {
    edits: [{ oldText: "[Paper]", newText: "[The paper]" }],
  })).body;
  assert.equal((await links(owner.c))[0]!.title, "The paper");

  const emptied = (await owner.c<Note>("PATCH", `/api/notes/${created.id}`, { body: "Nothing left", baseRevision: retitled.revision })).body;
  assert.deepEqual(await links(owner.c), []);

  // Retyped without its id (an agent rewriting the list): the same link comes back, not a copy.
  await owner.c("PATCH", `/api/notes/${created.id}`, { body: "- 🔗 [Paper again](https://example.test/paper)", baseRevision: emptied.revision });
  const back = await links(owner.c);
  assert.equal(back.length, 1);
  assert.equal(back[0]!.id, link!.id);
  assert.equal(back[0]!.title, "Paper again");
  assert.match((await note(owner.c, created.id)).body, new RegExp(`\\^l${link!.id}$`));
});

test("changes made in Links rewrite the note's line; moving a link out of the project or deleting it removes the line", async () => {
  const { owner, member, projectId } = await shared("nl_sync");
  const created = (await owner.c<Note>("POST", "/api/notes", {
    projectId, title: "Refs", body: "Refs:\n- 🔗 [A](https://example.test/a)\n- 🔗 [B](https://example.test/b)\nEnd",
  })).body;
  const byTitle = new Map((await links(owner.c)).map((l) => [l.title, l]));
  const a = byTitle.get("A")!;
  const b = byTitle.get("B")!;

  assert.equal((await member.c("PATCH", `/api/links/${a.id}`, { title: "Alpha", url: "https://example.test/alpha" })).status, 200);
  let body = (await note(owner.c, created.id)).body;
  assert.match(body, new RegExp(`^- 🔗 \\[Alpha\\]\\(https://example\\.test/alpha\\) \\^l${a.id}$`, "m"));

  // Made private: it leaves the project, so it leaves the note too (and stays saved, privately).
  assert.equal((await owner.c("PATCH", `/api/links/${a.id}`, { projectId: null })).status, 200);
  body = (await note(owner.c, created.id)).body;
  assert.doesNotMatch(body, /Alpha/);
  const privateA = (await links(owner.c)).find((l) => l.id === a.id)!;
  assert.equal(privateA.projectId, null);
  assert.equal(privateA.noteId, null);

  assert.equal((await member.c("DELETE", `/api/links/${b.id}`)).status, 200);
  body = (await note(owner.c, created.id)).body;
  assert.equal(body, "Refs:\nEnd");

  // Restored from the trash: back in the note, at the end.
  assert.equal((await member.c("POST", `/api/links/${b.id}/restore`)).status, 200);
  assert.match((await note(owner.c, created.id)).body, new RegExp(`^- 🔗 \\[B\\]\\(https://example\\.test/b\\) \\^l${b.id}$`, "m"));
});

test("a private note's links are private; deleting the note trashes its links and restoring brings them back", async () => {
  const { owner, member } = await shared("nl_private");
  const created = (await owner.c<Note>("POST", "/api/notes", { title: "Mine", body: "- 🔗 https://example.test/secret" })).body;
  const [mine] = await links(owner.c);
  assert.equal(mine!.projectId, null);
  assert.equal(mine!.ownerId, owner.id);
  assert.deepEqual(await links(member.c), []);

  assert.equal((await owner.c("DELETE", `/api/notes/${created.id}`)).status, 204);
  assert.deepEqual(await links(owner.c), []);
  assert.equal((await owner.c("POST", `/api/notes/${created.id}/restore`)).status, 200);
  assert.deepEqual((await links(owner.c)).map((l) => l.id), [mine!.id]);
});

test("moving a note takes its links along; a URL already saved in the place is adopted, not saved twice", async () => {
  const { owner, member, projectId } = await shared("nl_move");
  const loose = (await owner.c<SavedLink>("POST", "/api/links", { url: "https://example.test/known", title: "Known", projectId })).body;
  const created = (await owner.c<Note>("POST", "/api/notes", { title: "Draft", body: "- 🔗 https://example.test/draft" })).body;
  assert.equal((await owner.c("PATCH", `/api/notes/${created.id}`, { projectId })).status, 200);
  const moved = (await links(member.c)).find((l) => l.url === "https://example.test/draft")!;
  assert.equal(moved.projectId, projectId);
  assert.equal(moved.noteId, created.id);

  await owner.c("PATCH", `/api/notes/${created.id}`, { append: "- 🔗 https://example.test/known" });
  const all = await links(member.c);
  assert.equal(all.filter((l) => l.url === "https://example.test/known").length, 1);
  const adopted = all.find((l) => l.id === loose.id)!;
  assert.equal(adopted.noteId, created.id);
  assert.equal(adopted.title, "Known");
  assert.match((await note(owner.c, created.id)).body, new RegExp(`\\[Known\\]\\(https://example\\.test/known\\) \\^l${loose.id}`));
});

test("API tokens: 🔗 lines need notes:write like the note itself; tokens limited to projects can't save private links", async () => {
  const { owner, projectId } = await shared("nl_tokens");
  const restricted = (await owner.c<{ secret: string }>("POST", "/api/tokens", {
    name: "Agent", scopes: ["read", "notes:write"], allowedProjectIds: [projectId],
  })).body.secret;
  const post = (path: string, body: unknown) => fetch(srv.base + path, {
    method: "POST", headers: { Authorization: `Bearer ${restricted}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const inProject = await post("/api/notes", { projectId, title: "Via token", body: "- 🔗 https://example.test/token" });
  assert.equal(inProject.status, 201);
  const savedVia = (await inProject.json()) as Note;
  assert.match(savedVia.body, /\^l\d+$/);
  const privateLink = await post("/api/links", { url: "https://example.test/private" });
  assert.equal(privateLink.status, 403);
  await privateLink.body?.cancel();
});
