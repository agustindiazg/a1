import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TOKEN_SCOPE_PRESETS, type ApiToken, type Project, type SavedLink, type TokenScope } from "../shared/types.ts";
import type { McpLink, McpNote } from "../server/mcp.ts";
import { type Client, newAccount, startServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => { srv = await startServer(); });
after(() => srv.stop());

const signup = (username: string) => newAccount(srv.base, username);

async function agent(c: Client, scopes: readonly TokenScope[], allowedProjectIds?: number[]) {
  const res = await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", {
    name: "Claude", scopes: [...scopes], ...(allowedProjectIds ? { allowedProjectIds } : {}),
  });
  assert.equal(res.status, 201);
  let seq = 1;
  const rpc = async (method: string, params?: unknown) => {
    const r = await fetch(`${srv.base}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${res.body.secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: seq++, method, ...(params !== undefined ? { params } : {}) }),
    });
    return (await r.json()) as { result?: Record<string, unknown>; error?: { message: string } };
  };
  /** A tool error (isError) and a refused call (a JSON-RPC error, e.g. a missing scope) both count as errors. */
  const call = async <T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) => {
    const reply = await rpc("tools/call", { name, arguments: args });
    const result = reply.result as { structuredContent?: T; isError?: boolean; content?: { text: string }[] } | undefined;
    return {
      data: result?.structuredContent as T,
      isError: Boolean(result?.isError) || reply.error !== undefined,
      error: result?.content?.[0]?.text ?? reply.error?.message ?? "",
    };
  };
  return { call, rpc };
}

test("an agent saves URLs to Links: private or in a project, never twice, and people see them in the app", async () => {
  const alice = await signup("ml_save");
  const bob = await signup("ml_save_bob");
  const project = (await alice.c<Project>("POST", "/api/projects", { name: "Trip" })).body;
  await alice.c("POST", `/api/projects/${project.id}/members`, { userId: bob.id });
  const claude = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);

  const saved = await claude.call<{ links: McpLink[]; alreadySavedIds: number[] }>("save_links", {
    projectId: project.id,
    links: [{ url: "https://example.test/hotel", title: "Hotel" }, { url: "https://example.test/flights" }],
  });
  assert.equal(saved.isError, false, saved.error);
  assert.deepEqual(saved.data.links.map((l) => [l.title, l.projectName]), [["Hotel", "Trip"], ["example.test", "Trip"]]);
  assert.deepEqual(saved.data.alreadySavedIds, []);
  assert.deepEqual((await bob.c<SavedLink[]>("GET", "/api/links")).body.map((l) => l.title).sort(), ["Hotel", "example.test"]);

  // A retry, or the same URL again, returns what's there.
  const again = await claude.call<{ links: McpLink[]; alreadySavedIds: number[] }>("save_links", {
    projectId: project.id, links: [{ url: "https://example.test/hotel" }],
  });
  assert.deepEqual(again.data.alreadySavedIds, [saved.data.links[0]!.id]);
  assert.equal((await alice.c<SavedLink[]>("GET", "/api/links")).body.length, 2);

  const mine = await claude.call<{ links: McpLink[] }>("save_links", { links: [{ url: "https://example.test/diary" }] });
  assert.equal(mine.data.links[0]!.projectId, null);
  assert.deepEqual((await bob.c<SavedLink[]>("GET", "/api/links")).body.length, 2);

  // All or nothing: one bad URL saves none.
  const bad = await claude.call("save_links", { links: [{ url: "https://example.test/ok" }, { url: "javascript:alert(1)" }] });
  assert.equal(bad.isError, true);
  assert.equal((await alice.c<SavedLink[]>("GET", "/api/links")).body.length, 3);

  const found = await claude.call<{ links: McpLink[]; total: number }>("list_links", { query: "HOTEL" });
  assert.deepEqual(found.data.links.map((l) => l.id), [saved.data.links[0]!.id]);
  assert.equal((await claude.call<{ total: number }>("list_links", { private: true })).data.total, 1);
  assert.equal((await claude.call<{ total: number }>("list_links", { projectId: project.id })).data.total, 2);
});

test("update, delete and restore a link; a note's 🔗 lines follow, and get_note lists its links", async () => {
  const alice = await signup("ml_note");
  const project = (await alice.c<Project>("POST", "/api/projects", { name: "Research" })).body;
  const claude = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);

  const created = await claude.call<{ note: McpNote }>("create_note", {
    projectId: project.id, title: "Competitors", markdown: "## Links\n- 🔗 [Acme](https://acme.example.test)\n",
  });
  assert.equal(created.isError, false, created.error);
  const [link] = created.data.note.links;
  assert.equal(link!.title, "Acme");
  assert.match(created.data.note.markdown, new RegExp(`\\^l${link!.id}$`, "m"));

  const listed = await claude.call<{ links: McpLink[] }>("list_links", {});
  assert.equal(listed.data.links[0]!.noteTitle, "Competitors");

  const renamed = await claude.call<{ link: McpLink }>("update_link", { linkId: link!.id, title: "Acme Inc" });
  assert.equal(renamed.data.link.title, "Acme Inc");
  const read = await claude.call<{ note: McpNote }>("get_note", { noteId: created.data.note.id });
  assert.match(read.data.note.markdown, /\[Acme Inc\]\(https:\/\/acme\.example\.test\/\)/);

  const deleted = await claude.call<{ undo: { tool: string; arguments: { linkId: number } } }>("delete_link", { linkId: link!.id });
  assert.deepEqual(deleted.data.undo, { tool: "restore_link", arguments: { linkId: link!.id } });
  assert.deepEqual((await claude.call<{ note: McpNote }>("get_note", { noteId: created.data.note.id })).data.note.links, []);
  assert.equal((await claude.call("restore_link", { linkId: link!.id })).isError, false);
  assert.equal((await claude.call<{ note: McpNote }>("get_note", { noteId: created.data.note.id })).data.note.links.length, 1);
});

test("scopes: read-only agents list links but can't save; agents limited to projects can't touch private links", async () => {
  const alice = await signup("ml_scopes");
  const project = (await alice.c<Project>("POST", "/api/projects", { name: "Work" })).body;
  await alice.c("POST", "/api/links", { url: "https://example.test/private-one" });
  const reader = await agent(alice.c, ["read"]);
  assert.equal((await reader.call<{ total: number }>("list_links", {})).data.total, 1);
  const denied = await reader.call("save_links", { links: [{ url: "https://example.test/x" }] });
  assert.equal(denied.isError, true);

  const limited = await agent(alice.c, TOKEN_SCOPE_PRESETS.full, [project.id]);
  assert.equal((await limited.call<{ total: number }>("list_links", {})).data.total, 0);
  assert.equal((await limited.call("save_links", { links: [{ url: "https://example.test/y" }] })).isError, true);
  assert.equal((await limited.call("save_links", { projectId: project.id, links: [{ url: "https://example.test/y" }] })).isError, false);
});

test("the server tells agents that URLs go to Links, not into task titles", async () => {
  const alice = await signup("ml_instructions");
  const claude = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);
  const init = await claude.rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.match(String(init.result?.["instructions"]), /save_links/);
  const tools = (await claude.rpc("tools/list")).result as { tools: { name: string; description: string }[] };
  const describe = (name: string) => tools.tools.find((t) => t.name === name)!.description;
  assert.match(describe("save_links"), /never put a URL in a task title/i);
  assert.match(describe("save_links"), /noteId/);
  assert.match(describe("create_note"), /🔗/);
  assert.match(describe("get_note"), /\^l45/);
});

test("an agent pins reference links to a note: saved where it lives, text untouched, listed with get_note and list_links", async () => {
  const alice = await signup("ml_pin");
  const bob = await signup("ml_pin_bob");
  const project = (await alice.c<Project>("POST", "/api/projects", { name: "F1" })).body;
  const other = (await alice.c<Project>("POST", "/api/projects", { name: "Other" })).body;
  await alice.c("POST", `/api/projects/${project.id}/members`, { userId: bob.id });
  const loose = (await alice.c<SavedLink>("POST", "/api/links", { url: "https://example.test/known", title: "Known", projectId: project.id })).body;
  const claude = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);
  const note = (await claude.call<{ note: McpNote }>("create_note", { projectId: project.id, title: "Release", markdown: "Plan" })).data.note;

  const pinned = await claude.call<{ links: McpLink[]; alreadySavedIds: number[] }>("save_links", {
    noteId: note.id, links: [{ url: "https://example.test/sheet", title: "Sheet" }, { url: "https://example.test/known" }],
  });
  assert.equal(pinned.isError, false, pinned.error);
  assert.deepEqual(pinned.data.links.map((l) => [l.title, l.projectId, l.pinnedNoteId, l.noteId, l.noteTitle]), [
    ["Sheet", project.id, note.id, null, "Release"],
    ["Known", project.id, note.id, null, "Release"],
  ]);
  assert.deepEqual(pinned.data.alreadySavedIds, [loose.id], "a saved link no note claims is pinned, not copied");
  // A retry pins nothing twice.
  const retry = await claude.call<{ alreadySavedIds: number[] }>("save_links", { noteId: note.id, links: [{ url: "https://example.test/sheet" }] });
  assert.deepEqual(retry.data.alreadySavedIds, pinned.data.links.filter((l) => l.title === "Sheet").map((l) => l.id));

  const read = (await claude.call<{ note: McpNote }>("get_note", { noteId: note.id })).data.note;
  assert.equal(read.markdown, "Plan");
  assert.equal(read.revision, note.revision);
  assert.deepEqual(read.pinnedLinks.map((l) => l.title), ["Known", "Sheet"]);
  assert.deepEqual(read.links, []);
  assert.equal((await claude.call<{ total: number }>("list_links", { noteId: note.id })).data.total, 2);
  assert.equal((await bob.c<SavedLink[]>("GET", "/api/links")).body.filter((l) => l.pinnedNoteId === note.id).length, 2);

  const elsewhere = await claude.call("save_links", { noteId: note.id, projectId: other.id, links: [{ url: "https://example.test/z" }] });
  assert.equal(elsewhere.isError, true);
  assert.match(elsewhere.error, /leave projectId out/);
});

test("agents limited to other projects can't see or pin to a note", async () => {
  const alice = await signup("ml_pin_scope");
  const project = (await alice.c<Project>("POST", "/api/projects", { name: "Work" })).body;
  const other = (await alice.c<Project>("POST", "/api/projects", { name: "Home" })).body;
  const note = (await alice.c<{ id: number }>("POST", "/api/notes", { projectId: project.id, title: "Secret" })).body;
  const limited = await agent(alice.c, TOKEN_SCOPE_PRESETS.full, [other.id]);
  assert.equal((await limited.call("save_links", { noteId: note.id, links: [{ url: "https://example.test/x" }] })).isError, true);
  assert.equal((await limited.call("list_links", { noteId: note.id })).isError, true);
});
