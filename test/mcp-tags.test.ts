import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TOKEN_SCOPE_PRESETS, type ApiToken, type Project, type SavedLink, type Snapshot, type TokenScope } from "../shared/types.ts";
import type { McpLink, McpNote, McpNoteSummary, McpProjectSummary, McpTask } from "../server/mcp.ts";
import { client, startServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => { srv = await startServer(); });
after(() => srv.stop());

async function signup(username: string) {
  const c = client(srv.base);
  assert.equal((await c("POST", "/api/signup", { username, password: "password123" })).status, 200);
  const { body } = await c<Snapshot>("GET", "/api/state");
  return { c, id: body.user.id };
}

async function agent(c: ReturnType<typeof client>, scopes: readonly TokenScope[], allowedProjectIds?: number[]) {
  const res = await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", {
    name: "Claude", scopes: [...scopes], ...(allowedProjectIds ? { allowedProjectIds } : {}),
  });
  assert.equal(res.status, 201);
  let seq = 1;
  return async <T = Record<string, unknown>>(name: string, args: Record<string, unknown> = {}) => {
    const r = await fetch(`${srv.base}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${res.body.secret}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: seq++, method: "tools/call", params: { name, arguments: args } }),
    });
    const reply = (await r.json()) as { result?: { structuredContent?: T; isError?: boolean; content?: { text: string }[] }; error?: { message: string } };
    return {
      data: reply.result?.structuredContent as T,
      isError: Boolean(reply.result?.isError) || reply.error !== undefined,
      error: reply.result?.content?.[0]?.text ?? reply.error?.message ?? "",
    };
  };
}

test("an agent tags tasks, notes, links and projects, and finds them again by tag", async () => {
  const alice = await signup("mt_tagger");
  const project = (await alice.c<Project>("POST", "/api/projects", { name: "Viaje" })).body;
  const call = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);

  const added = await call<{ tasks: McpTask[] }>("add_tasks", {
    projectId: project.id,
    tasks: [{ title: "Buscar auto", tags: ["Al llegar", "al  llegar"] }, { title: "Pasaportes" }],
  });
  assert.equal(added.isError, false, added.error);
  assert.deepEqual(added.data.tasks.map((t) => t.tags), [["Al llegar"], []]);

  const note = await call<{ note: McpNote }>("create_note", { projectId: project.id, title: "Check-in", tags: ["al llegar"] });
  assert.equal(note.isError, false, note.error);
  assert.deepEqual(note.data.note.tags, ["al llegar"]);

  const links = await call<{ links: McpLink[] }>("save_links", {
    projectId: project.id,
    links: [{ url: "https://example.test/hotel", title: "Hotel", tags: ["AL LLEGAR"] }, { url: "https://example.test/vuelos" }],
  });
  assert.equal(links.isError, false, links.error);
  assert.deepEqual(links.data.links.map((l) => l.tags), [["AL LLEGAR"], []]);
  // Saving the same URL again with a tag adds it to the link already there.
  const again = await call<{ links: McpLink[]; alreadySavedIds: number[] }>("save_links", {
    projectId: project.id, links: [{ url: "https://example.test/vuelos", tags: ["reservas"] }],
  });
  assert.deepEqual(again.data.alreadySavedIds, [links.data.links[1]!.id]);
  assert.deepEqual(again.data.links[0]!.tags, ["reservas"]);

  const projectTag = await call<{ project: McpProjectSummary }>("update_project", { projectId: project.id, addTags: ["2027"] });
  assert.deepEqual(projectTag.data.project.tags, ["2027"]);

  // Only the named tags change.
  const pasaportes = added.data.tasks[1]!;
  const updated = await call<{ task: McpTask }>("update_task", { taskId: pasaportes.id, addTags: ["al llegar", "papeles"] });
  assert.deepEqual(updated.data.task.tags, ["al llegar", "papeles"]);
  const removed = await call<{ task: McpTask }>("update_task", { taskId: pasaportes.id, removeTags: ["PAPELES"], title: "Pasaportes y visas" });
  assert.deepEqual([removed.data.task.title, removed.data.task.tags], ["Pasaportes y visas", ["al llegar"]]);
  const noteTag = await call<{ note: McpNote }>("update_note", { noteId: note.data.note.id, addTags: ["hotel"] });
  assert.deepEqual(noteTag.data.note.tags, ["al llegar", "hotel"]);
  const linkTag = await call<{ link: McpLink }>("update_link", { linkId: links.data.links[0]!.id, removeTags: ["al llegar"] });
  assert.deepEqual(linkTag.data.link.tags, []);

  const byTag = await call<{ tasks: McpTask[] }>("get_tasks", { tag: "AL LLEGAR" });
  assert.deepEqual(byTag.data.tasks.map((t) => t.title).sort(), ["Buscar auto", "Pasaportes y visas"]);
  const notes = await call<{ notes: McpNoteSummary[] }>("list_notes", { tag: "Hotel" });
  assert.deepEqual(notes.data.notes.map((n) => n.title), ["Check-in"]);
  const tagged = await call<{ links: McpLink[] }>("list_links", { tag: "reservas" });
  assert.deepEqual(tagged.data.links.map((l) => l.url), ["https://example.test/vuelos"]);
  const projects = await call<{ projects: McpProjectSummary[] }>("list_projects", { tag: "2027" });
  assert.deepEqual(projects.data.projects.map((p) => p.name), ["Viaje"]);

  const inUse = await call<{ tags: { name: string; color: string; projectId: number | null }[] }>("list_tags", { projectId: project.id });
  assert.deepEqual(inUse.data.tags.map((t) => t.name), ["2027", "Al llegar", "hotel", "reservas"]);
  assert.ok(inUse.data.tags.every((t) => t.projectId === project.id && typeof t.color === "string"));

  // Colors: a default one from the name, until someone picks another; everyone in the project sees it.
  const picked = await call<{ tag: { name: string; color: string; isDefault: boolean } }>("set_tag_color", { projectId: project.id, tag: "AL LLEGAR", color: "purple" });
  assert.equal(picked.isError, false, picked.error);
  assert.deepEqual([picked.data.tag.color, picked.data.tag.isDefault], ["purple", false]);
  const colored = await call<{ tags: { name: string; color: string }[] }>("list_tags", { projectId: project.id });
  assert.equal(colored.data.tags.find((t) => t.name === "Al llegar")?.color, "purple");
  assert.deepEqual((await alice.c<Snapshot>("GET", "/api/state")).body.projects.find((p) => p.id === project.id)?.tagColors, { "al llegar": "purple" });
  const reset = await call<{ tag: { color: string; isDefault: boolean } }>("set_tag_color", { projectId: project.id, tag: "al llegar", color: null });
  assert.equal(reset.data.tag.isDefault, true);
  assert.equal((await alice.c<Snapshot>("GET", "/api/state")).body.projects.find((p) => p.id === project.id)?.tagColors, undefined);
  assert.equal((await call("set_tag_color", { projectId: project.id, tag: "x", color: "teal" })).isError, true);

  // People see the agent's tags in the app.
  const state = (await alice.c<Snapshot>("GET", "/api/state")).body;
  assert.deepEqual(state.tasks.find((t) => t.id === pasaportes.id)?.tags, ["al llegar"]);
  assert.deepEqual((await alice.c<SavedLink[]>("GET", "/api/links")).body.find((l) => l.url.endsWith("vuelos"))?.tags, ["reservas"]);
});

test("tags follow the same permissions as editing, and tokens limited to projects never see private ones", async () => {
  const alice = await signup("mt_owner");
  const shared = (await alice.c<Project>("POST", "/api/projects", { name: "Compartido" })).body;
  const other = (await alice.c<Project>("POST", "/api/projects", { name: "Otro" })).body;
  await alice.c("POST", "/api/links", { url: "https://example.test/private", tags: ["secreto"] });

  const reader = await agent(alice.c, TOKEN_SCOPE_PRESETS.read);
  const task = (await alice.c<{ id: number }>("POST", `/api/projects/${shared.id}/tasks`, { title: "Algo" })).body;
  const denied = await reader("update_task", { taskId: task.id, addTags: ["x"] });
  assert.equal(denied.isError, true);

  const limited = await agent(alice.c, TOKEN_SCOPE_PRESETS.full, [shared.id]);
  assert.deepEqual((await limited<{ tags: unknown[] }>("list_tags")).data.tags, []);
  assert.deepEqual((await limited<{ tags: unknown[] }>("list_tags", { private: true })).data.tags, []);
  assert.equal((await limited("set_tag_color", { projectId: null, tag: "secreto", color: "red" })).isError, true);
  assert.equal((await limited("update_project", { projectId: other.id, addTags: ["x"] })).isError, true);

  const bad = await limited("update_task", { taskId: task.id, addTags: ["a".repeat(65)], title: "Cambiado" });
  assert.equal(bad.isError, true);
  assert.equal((await alice.c<Snapshot>("GET", "/api/state")).body.tasks.find((t) => t.id === task.id)?.title, "Algo");

  // A deleted link's tags stop being suggested.
  const full = await agent(alice.c, TOKEN_SCOPE_PRESETS.full);
  assert.equal((await full("set_tag_color", { projectId: null, tag: "Secreto", color: "red" })).isError, false);
  assert.deepEqual((await full<{ tags: { name: string; color: string }[] }>("list_tags", { private: true })).data.tags, [{ name: "secreto", color: "red", projectId: null }]);
  assert.deepEqual((await alice.c<Snapshot>("GET", "/api/state")).body.user.tagColors, { secreto: "red" });
  const link = (await alice.c<SavedLink[]>("GET", "/api/links")).body[0]!;
  assert.equal((await alice.c("DELETE", `/api/links/${link.id}`)).status, 200);
  assert.deepEqual((await full<{ tags: unknown[] }>("list_tags", { private: true })).data.tags, []);
});
