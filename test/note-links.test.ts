import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Note, Project, SavedLink } from "../shared/types.ts";
import { parseLinkLines } from "../server/notes.ts";
import { type Client, newAccount, startServer, subscribe, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => { srv = await startServer(); });
after(() => srv.stop());

const signup = (username: string) => newAccount(srv.base, username);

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

// ---------- links pinned to a note (its links panel): saved with it, no line in its text ----------

const pin = (c: Client, noteId: number, url: string, extra: Record<string, unknown> = {}) =>
  c<SavedLink>("POST", "/api/links", { url, noteId, ...extra });

async function linkWhere(c: Client, match: (l: SavedLink) => boolean): Promise<SavedLink> {
  const link = (await links(c)).find(match);
  assert.ok(link, "no such link");
  return link;
}

test("a link pinned to a note is saved where the note lives and leaves its text alone; the same URL isn't pinned twice", async (t) => {
  const { owner, member, projectId } = await shared("np_pin");
  const created = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Release", body: "Plan\n- 🔗 [Board](https://example.test/board)" })).body;
  const stream = await subscribe(srv.base, member.c.cookie);
  t.after(() => stream.close());

  const pinned = await pin(member.c, created.id, "https://example.test/sheet", { title: "Sheet" });
  assert.equal(pinned.status, 201);
  assert.equal(pinned.body.projectId, projectId);
  assert.equal(pinned.body.ownerId, null);
  assert.equal(pinned.body.pinnedNoteId, created.id);
  assert.equal(pinned.body.noteId, null);
  await stream.next("links-changed");
  const after = await note(owner.c, created.id);
  assert.equal(after.body, created.body);
  assert.equal(after.revision, created.revision);
  assert.ok((await links(owner.c)).some((l) => l.id === pinned.body.id), "it's in Links too");

  // Pinned again, or already a 🔗 line of the note: what's there comes back.
  assert.equal((await pin(owner.c, created.id, "https://example.test/sheet")).body.id, pinned.body.id);
  const board = await linkWhere(owner.c, (l) => l.title === "Board");
  assert.equal((await pin(owner.c, created.id, "https://example.test/board")).body.id, board.id);
  assert.equal((await links(owner.c)).length, 2);
});

test("pinning needs the right to edit the note, and the note decides the place", async () => {
  const { owner, projectId } = await shared("np_access");
  const outsider = await signup("np_access_out");
  const other = (await owner.c<Project>("POST", "/api/projects", { name: "Other" })).body;
  const projectNote = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Shared" })).body;
  const privateNote = (await owner.c<Note>("POST", "/api/notes", { title: "Mine" })).body;

  assert.equal((await pin(outsider.c, projectNote.id, "https://example.test/x")).status, 404);
  assert.equal((await pin(outsider.c, privateNote.id, "https://example.test/x")).status, 404);
  assert.equal((await pin(owner.c, projectNote.id, "https://example.test/x", { projectId: other.id })).status, 400);
  assert.equal((await pin(owner.c, projectNote.id, "https://example.test/x", { projectId })).status, 201);
  const mine = await pin(owner.c, privateNote.id, "https://example.test/mine");
  assert.equal(mine.status, 201);
  assert.equal(mine.body.projectId, null);
  assert.equal(mine.body.ownerId, owner.id);

  const token = async (scopes: string[], allowedProjectIds?: number[]) => (await owner.c<{ secret: string }>("POST", "/api/tokens", {
    name: "Agent", scopes, ...(allowedProjectIds ? { allowedProjectIds } : {}),
  })).body.secret;
  const post = async (secret: string, body: unknown) => {
    const res = await fetch(srv.base + "/api/links", {
      method: "POST", headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    await res.body?.cancel();
    return res.status;
  };
  assert.equal(await post(await token(["read"]), { url: "https://example.test/ro", noteId: projectNote.id }), 403);
  assert.equal(await post(await token(["read", "notes:write"], [other.id]), { url: "https://example.test/elsewhere", noteId: projectNote.id }), 404);
  assert.equal(await post(await token(["read", "notes:write"], [projectId]), { url: "https://example.test/scoped", noteId: projectNote.id }), 201);
});

test("pinned links go to the trash and come back with their note, and move along with it", async () => {
  const { owner, member, projectId } = await shared("np_life");
  const created = (await owner.c<Note>("POST", "/api/notes", { title: "Draft" })).body;
  const link = (await pin(owner.c, created.id, "https://example.test/ref")).body;
  const earlier = (await pin(owner.c, created.id, "https://example.test/gone")).body;
  assert.equal((await owner.c("DELETE", `/api/links/${earlier.id}`)).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 5)); // what goes with the note shares its timestamp

  assert.equal((await owner.c("DELETE", `/api/notes/${created.id}`)).status, 204);
  assert.deepEqual(await links(owner.c), []);
  assert.equal((await owner.c("POST", `/api/notes/${created.id}/restore`)).status, 200);
  assert.deepEqual((await links(owner.c)).map((l) => l.id), [link.id], "only what went with the note comes back");

  assert.equal((await owner.c("PATCH", `/api/notes/${created.id}`, { projectId })).status, 200);
  const moved = await linkWhere(member.c, (l) => l.id === link.id);
  assert.equal(moved.projectId, projectId);
  assert.equal(moved.pinnedNoteId, created.id);

  // Moved out of the note's place in Links: it stays saved, no longer pinned.
  const out = (await owner.c<SavedLink>("PATCH", `/api/links/${link.id}`, { projectId: null })).body;
  assert.equal(out.pinnedNoteId, null);
  assert.equal(out.projectId, null);
});

test("a 🔗 line with a pinned URL becomes that link; another note's line never takes it", async () => {
  const { owner, projectId } = await shared("np_line");
  const first = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "First" })).body;
  const second = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Second" })).body;
  const pinned = (await pin(owner.c, first.id, "https://example.test/doc", { title: "Doc" })).body;

  await owner.c("PATCH", `/api/notes/${second.id}`, { append: "- 🔗 https://example.test/doc" });
  assert.equal((await links(owner.c)).length, 2);
  assert.equal((await linkWhere(owner.c, (l) => l.id === pinned.id)).pinnedNoteId, first.id);
  assert.equal((await linkWhere(owner.c, (l) => l.id !== pinned.id)).noteId, second.id);

  const written = (await owner.c<Note>("PATCH", `/api/notes/${first.id}`, { append: "- 🔗 https://example.test/doc" })).body;
  assert.match(written.body, new RegExp(`^- 🔗 \\[Doc\\]\\(https://example\\.test/doc\\) \\^l${pinned.id}$`, "m"));
  const promoted = await linkWhere(owner.c, (l) => l.id === pinned.id);
  assert.equal(promoted.noteId, first.id);
  assert.equal(promoted.pinnedNoteId, null);
  assert.equal((await links(owner.c)).length, 2);
});

test("a note keeps one link per URL: undo after re-adding or writing the line, a line brought back, a URL edited onto another", async () => {
  const { owner, projectId } = await shared("np_once");
  const created = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Refs" })).body;
  const inNote = async (url: string) => (await links(owner.c)).filter((l) => l.url === url && (l.noteId === created.id || l.pinnedNoteId === created.id));

  // Removed, pasted again, then the first removal undone: the restored copy is no longer pinned.
  const first = (await pin(owner.c, created.id, "https://example.test/a")).body;
  await owner.c("DELETE", `/api/links/${first.id}`);
  await pin(owner.c, created.id, "https://example.test/a");
  assert.equal((await owner.c<SavedLink>("POST", `/api/links/${first.id}/restore`)).body.pinnedNoteId, null);
  assert.equal((await inNote("https://example.test/a")).length, 1);

  // Removed, written as a line, then undone: the line keeps the URL.
  const second = (await pin(owner.c, created.id, "https://example.test/b")).body;
  await owner.c("DELETE", `/api/links/${second.id}`);
  await owner.c("PATCH", `/api/notes/${created.id}`, { append: "- 🔗 https://example.test/b" });
  await owner.c("POST", `/api/links/${second.id}/restore`);
  assert.equal((await inNote("https://example.test/b")).length, 1);

  // A line deleted, its URL pinned, then the line written again: the pin becomes the line, not the trashed copy.
  await owner.c("PATCH", `/api/notes/${created.id}`, { append: "- 🔗 https://example.test/c" });
  const line = await linkWhere(owner.c, (l) => l.url === "https://example.test/c");
  const current = await note(owner.c, created.id);
  await owner.c("PATCH", `/api/notes/${created.id}`, { body: current.body.replace(/^- 🔗 .*example\.test\/c.*$\n?/m, ""), baseRevision: current.revision });
  const pinnedC = (await pin(owner.c, created.id, "https://example.test/c", { title: "Pinned C" })).body;
  await owner.c("PATCH", `/api/notes/${created.id}`, { append: "- 🔗 https://example.test/c" });
  const [c, ...extra] = await inNote("https://example.test/c");
  assert.ok(c);
  assert.equal(extra.length, 0);
  assert.equal(c.id, pinnedC.id);
  assert.notEqual(c.id, line.id);
  assert.equal(c.title, "Pinned C");

  // A pinned link re-pointed at a URL the note already has stops being pinned.
  const other = (await pin(owner.c, created.id, "https://example.test/d")).body;
  assert.equal((await owner.c<SavedLink>("PATCH", `/api/links/${other.id}`, { url: "https://example.test/a" })).body.pinnedNoteId, null);
});

test("the links panel takes out only a link still pinned to the note, never a line written meanwhile", async () => {
  const { owner, member, projectId } = await shared("np_stale");
  const created = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Shared refs" })).body;
  const pinned = (await pin(owner.c, created.id, "https://example.test/doc", { title: "Doc" })).body;
  // The member makes it a line of the text; the owner's panel still shows it as pinned.
  await member.c("PATCH", `/api/notes/${created.id}`, { append: "- 🔗 https://example.test/doc" });
  assert.equal((await owner.c("DELETE", `/api/links/${pinned.id}?pinnedTo=${created.id}`)).status, 409);
  assert.match((await note(owner.c, created.id)).body, /example\.test\/doc/);
  // A link restored while its note is in the trash comes back unpinned.
  const loose = (await pin(owner.c, created.id, "https://example.test/later")).body;
  assert.equal((await owner.c("DELETE", `/api/links/${loose.id}?pinnedTo=${created.id}`)).status, 200);
  await owner.c("DELETE", `/api/notes/${created.id}`);
  assert.equal((await owner.c<SavedLink>("POST", `/api/links/${loose.id}/restore`)).body.pinnedNoteId, null);
});

test("a 🔗 line that takes a pinned URL leaves one link: edited in the text or in Links, or brought back", async () => {
  const { owner, projectId } = await shared("np_twins");
  const created = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Twins" })).body;
  const inNote = async (url: string) => (await links(owner.c)).filter((l) => l.url === url && (l.noteId === created.id || l.pinnedNoteId === created.id));

  // A line edited in the text onto a pinned URL: the pin steps aside, still saved.
  await owner.c("PATCH", `/api/notes/${created.id}`, { append: "- 🔗 https://example.test/one" });
  const pinned = (await pin(owner.c, created.id, "https://example.test/two")).body;
  const current = await note(owner.c, created.id);
  await owner.c("PATCH", `/api/notes/${created.id}`, { body: current.body.replace("example.test/one", "example.test/two"), baseRevision: current.revision });
  assert.equal((await inNote("https://example.test/two")).length, 1);
  assert.equal((await linkWhere(owner.c, (l) => l.id === pinned.id)).pinnedNoteId, null);

  // A line's link re-pointed in Links onto a pinned URL.
  await owner.c("PATCH", `/api/notes/${created.id}`, { append: "- 🔗 https://example.test/three" });
  const line = await linkWhere(owner.c, (l) => l.url === "https://example.test/three");
  await pin(owner.c, created.id, "https://example.test/four");
  await owner.c("PATCH", `/api/links/${line.id}`, { url: "https://example.test/four" });
  assert.equal((await inNote("https://example.test/four")).length, 1);

  // A line's link deleted in Links, its URL pinned, then the link restored.
  await owner.c("DELETE", `/api/links/${line.id}`);
  await pin(owner.c, created.id, "https://example.test/four");
  await owner.c("POST", `/api/links/${line.id}/restore`);
  assert.equal((await inNote("https://example.test/four")).length, 1);
});

test("a line's link that no longer belongs to its note leaves the note's pins alone", async () => {
  const { owner, member, projectId } = await shared("np_away");
  const elsewhere = (await owner.c<Project>("POST", "/api/projects", { name: "Elsewhere" })).body;
  const created = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Away" })).body;
  const url = "https://example.test/away";

  // Deleted while the note was shared, its URL pinned once the note went private, then brought back by a member.
  await owner.c("PATCH", `/api/notes/${created.id}`, { append: `- 🔗 ${url}` });
  const line = await linkWhere(owner.c, (l) => l.url === url);
  assert.equal((await owner.c("DELETE", `/api/links/${line.id}`)).status, 200);
  assert.equal((await owner.c("PATCH", `/api/notes/${created.id}`, { projectId: null })).status, 200);
  const privatePin = (await pin(owner.c, created.id, url)).body;
  const restored = await member.c<SavedLink>("POST", `/api/links/${line.id}/restore`);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.noteId, null, "back in the project, no longer the private note's line");
  assert.equal((await linkWhere(owner.c, (l) => l.id === privatePin.id)).pinnedNoteId, created.id);

  // Moved out of the note's place and re-pointed onto a pinned URL in one change.
  await owner.c("PATCH", `/api/notes/${created.id}`, { append: "- 🔗 https://example.test/line" });
  const second = await linkWhere(owner.c, (l) => l.url === "https://example.test/line");
  const kept = (await pin(owner.c, created.id, "https://example.test/kept")).body;
  const moved = await owner.c<SavedLink>("PATCH", `/api/links/${second.id}`, { projectId: elsewhere.id, url: "https://example.test/kept" });
  assert.equal(moved.body.noteId, null);
  assert.equal((await linkWhere(owner.c, (l) => l.id === kept.id)).pinnedNoteId, created.id);
});

test("a link brought back while its note is in the trash and moved elsewhere isn't the note's anymore", async () => {
  const { owner, member, projectId } = await shared("np_trashed");

  // Its line deleted, the note made private and trashed, then the link restored by a member.
  const first = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Private soon" })).body;
  await owner.c("PATCH", `/api/notes/${first.id}`, { append: "- 🔗 https://example.test/old" });
  const old = await linkWhere(owner.c, (l) => l.url === "https://example.test/old");
  await owner.c("DELETE", `/api/links/${old.id}`);
  assert.equal((await owner.c("PATCH", `/api/notes/${first.id}`, { projectId: null })).status, 200);
  assert.equal((await owner.c("DELETE", `/api/notes/${first.id}`)).status, 204);
  const back = await member.c<SavedLink>("POST", `/api/links/${old.id}/restore`);
  assert.equal(back.status, 200);
  assert.equal(back.body.noteId, null, "a project link, not the private note's line");

  // A trashed shared note's line restored by a member and moved to their private links.
  const second = (await owner.c<Note>("POST", "/api/notes", { projectId, title: "Shared" })).body;
  await owner.c("PATCH", `/api/notes/${second.id}`, { append: "- 🔗 https://example.test/line" });
  const line = await linkWhere(owner.c, (l) => l.url === "https://example.test/line");
  assert.equal((await owner.c("DELETE", `/api/notes/${second.id}`)).status, 204);
  assert.equal((await member.c("POST", `/api/links/${line.id}/restore`)).status, 200);
  const mine = await member.c<SavedLink>("PATCH", `/api/links/${line.id}`, { projectId: null, url: "https://example.test/mine" });
  assert.equal(mine.body.noteId, null);
  assert.equal((await owner.c("POST", `/api/notes/${second.id}/restore`)).status, 200);
  const pinned = await pin(owner.c, second.id, "https://example.test/mine");
  assert.notEqual(pinned.body.id, line.id, "the member's private link isn't handed to the note");
  assert.equal(pinned.body.projectId, projectId);
});
