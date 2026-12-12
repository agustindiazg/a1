// Characterization of the project operations REST (web, iOS) and MCP (agents) share: field edits,
// per-user prefs, create, and share. Written against the code before the two were unified.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Project, ProjectPrefs, Snapshot } from "../shared/types.ts";
import { mcpTool, newAccount, startServer, type TestServer } from "./helpers.ts";

let srv: TestServer;
before(async () => {
  srv = await startServer();
});
after(() => srv.stop());

async function setup(username: string) {
  const a = await newAccount(srv.base, username);
  const tok = await a.c<{ secret: string }>("POST", "/api/tokens", { name: "Agent", scopes: ["read", "projects:write", "sharing"] });
  const state = async () => (await a.c<Snapshot>("GET", "/api/state")).body;
  return { a, tool: mcpTool(srv.base, tok.body.secret), state };
}

test("field edits validate every field in order and write nothing on any error", async () => {
  const { a, tool, state } = await setup("ps_fields");
  const [before] = (await state()).projects;
  assert.ok(before);
  const rest = await a.c<{ error: string }>("PATCH", `/api/projects/${a.projectId}`, { name: "  ", color: "nope" });
  assert.equal(rest.status, 400);
  assert.match(rest.body.error, /Name/);
  const restColor = await a.c<{ error: string }>("PATCH", `/api/projects/${a.projectId}`, { icon: "🛒", description: "d", color: "nope" });
  assert.equal(restColor.status, 400);
  assert.match(restColor.body.error, /color/i);
  const mcp = await tool("update_project", { projectId: a.projectId, name: "Renamed", icon: "🛒", color: "nope" });
  assert.equal(mcp.isError, true);
  assert.match(mcp.text, /color/i);
  const [after] = (await state()).projects;
  assert.ok(after);
  assert.deepEqual([after.name, after.icon, after.color, after.description], [before.name, before.icon, before.color, before.description]);

  const ok = await tool("update_project", { projectId: a.projectId, name: "Groceries", description: "Weekly", icon: "🛒", color: "green" });
  assert.equal(ok.isError, false, ok.text);
  const [edited] = (await state()).projects;
  assert.ok(edited);
  assert.deepEqual([edited.name, edited.description, edited.icon, edited.color], ["Groceries", "Weekly", "🛒", "green"]);
  const cleared = await a.c<Project>("PATCH", `/api/projects/${a.projectId}`, { description: null, icon: null, color: null, cover: null });
  assert.deepEqual([cleared.body.description, cleared.body.icon, cleared.body.color, cleared.body.cover], [null, null, null, null]);
});

test("prefs: REST and MCP write the same row, and clearing every pref deletes it", async () => {
  const { a, tool, state } = await setup("ps_prefs");
  const rest = await a.c<ProjectPrefs>("PATCH", `/api/projects/${a.projectId}/prefs`, { completed: "hide", push: true });
  assert.deepEqual(rest.body, { completed: "hide", push: true });
  assert.equal((await tool("update_project", { projectId: a.projectId, archived: true, muted: true })).isError, false);
  assert.deepEqual((await state()).prefs[a.projectId], { completed: "hide", muted: true, archived: true, push: true });
  await tool("update_project", { projectId: a.projectId, archived: false, muted: false });
  const back = await a.c<ProjectPrefs>("PATCH", `/api/projects/${a.projectId}/prefs`, { completed: null, push: false });
  assert.deepEqual(back.body, {});
  assert.equal((await state()).prefs[a.projectId], undefined);
  assert.equal((await a.c("PATCH", `/api/projects/${a.projectId}/prefs`, { muted: "yes" })).status, 400);
  assert.equal((await a.c("PATCH", `/api/projects/${a.projectId}/prefs`, { completed: "sometimes" })).status, 400);
});

test("create: REST takes name and description; MCP also icon and color", async () => {
  const { a, tool } = await setup("ps_create");
  const rest = await a.c<Project>("POST", "/api/projects", { name: "Trip", description: "Spain", icon: "🛒", color: "green" });
  assert.equal(rest.status, 201);
  assert.deepEqual([rest.body.name, rest.body.description, rest.body.icon, rest.body.color], ["Trip", "Spain", null, null]);
  const mcp = await tool<{ project: { name: string; icon: string | null; color: string | null } }>("create_project", { name: "Gym", icon: "🏋️", color: "blue" });
  assert.equal(mcp.isError, false, mcp.text);
  assert.deepEqual([mcp.data?.project.name, mcp.data?.project.icon, mcp.data?.project.color], ["Gym", "🏋️", "blue"]);
  assert.equal((await a.c("POST", "/api/projects", { name: " " })).status, 400);
});

test("share: REST takes a userId or exact username; MCP also strips a leading @", async () => {
  const { a, tool, state } = await setup("ps_share");
  const bob = await newAccount(srv.base, "ps_share_bob");
  const carol = await newAccount(srv.base, "ps_share_carol");
  assert.equal((await a.c("POST", `/api/projects/${a.projectId}/members`, { username: "@ps_share_bob" })).status, 404);
  assert.equal((await a.c("POST", `/api/projects/${a.projectId}/members`, { userId: "1" })).status, 400);
  assert.equal((await a.c("POST", `/api/projects/${a.projectId}/members`, { userId: bob.id })).status, 200);
  const viaMcp = await tool("share_project", { projectId: a.projectId, username: "@ps_share_carol" });
  assert.equal(viaMcp.isError, false, viaMcp.text);
  const members = ((await state()).projects.find((p) => p.id === a.projectId)?.members ?? []).map((m) => m.id);
  assert.ok(members.includes(bob.id) && members.includes(carol.id));
  const carolState = (await carol.c<Snapshot>("GET", "/api/state")).body;
  assert.ok(carolState.projects.some((p) => p.id === a.projectId));
});
