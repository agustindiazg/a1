import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { TOKEN_SCOPE_PRESETS, type AccountExport, type ApiToken } from "../shared/types.ts";
import { client, startServer, type TestServer } from "./helpers.ts";

// Agents (Claude, ChatGPT, Codex…) reach A1 only through the MCP server. Anything people keep in A1
// that has no MCP tool is invisible to them, and they fall back to the wrong place: Links shipped
// without tools, so agents saved URLs as task titles for weeks. This file makes that a decision
// instead of an accident: every API resource and every kind of user data in the account export must
// name the MCP tools that cover it, or say why agents must not have it. A new resource fails here
// until someone decides.

process.env["DATABASE_PATH"] = ":memory:";
const { routes } = await import("../server/index.ts");

type Coverage = { tools: string[] } | { appOnly: string };

/** First path segment after /api → how agents get at it. */
const API_RESOURCES: Record<string, Coverage> = {
  state: { tools: ["list_projects", "get_tasks", "list_notes", "list_links"] },
  me: { tools: ["whoami", "set_tag_color"] },
  projects: { tools: ["list_projects", "create_project", "rename_project", "update_project", "share_project", "get_invite_link", "add_tasks", "clear_completed", "uncheck_all_tasks", "set_tag_color"] },
  tasks: { tools: ["get_task", "get_tasks", "search_tasks", "add_tasks", "update_task", "update_tasks", "delete_task", "delete_tasks", "restore_task"] },
  subtasks: { tools: ["update_task"] },
  reminders: { tools: ["update_task"] },
  notes: {
    tools: [
      "list_notes", "get_note", "search_notes", "create_note", "edit_note", "append_to_note", "replace_note", "update_note", "delete_note", "restore_note",
      "get_note_history", "revert_note",
      "list_note_comments", "add_note_comment", "update_note_comment", "delete_note_comment", "restore_note_comment",
    ],
  },
  links: { tools: ["list_links", "save_links", "update_link", "delete_link", "restore_link"] },
  images: { tools: ["list_images", "view_image", "update_image", "delete_image", "restore_image"] },
  "image-board": { tools: ["arrange_images", "list_images"] },
  users: { tools: ["list_people"] },
  "tag-suggestions": { tools: ["list_tags"] },

  views: { appOnly: "A custom view is one person's arrangement of the app (which projects show together); it holds no data of its own, and agents read those projects directly." },
  invites: { appOnly: "Joining a project through someone's invite link is the person's own decision, made in the app." },
  events: { appOnly: "The live-update stream for open apps; agents read the current state on every call." },
  admin: { appOnly: "Server administration is for people signed in as admins, never for tokens." },
  tokens: { appOnly: "Creating or revoking API tokens from a token would let an agent extend its own access." },
  oauth: { appOnly: "Approving or revoking connected apps is the person's own decision." },
  push: { appOnly: "Push subscriptions belong to a device's browser." },
  signup: { appOnly: "Account creation." },
  guest: { appOnly: "Account creation." },
  login: { appOnly: "Signing in." },
  "password-reset": { appOnly: "Recovering an account is for its owner, through their own email." },
  logout: { appOnly: "Signing out." },
  health: { appOnly: "Uptime check, no user data." },
};

/** Each kind of user data in GET /api/me/export → how agents get at it. */
const EXPORTED_DATA: Record<string, Coverage> = {
  account: { tools: ["whoami"] },
  projects: { tools: ["list_projects", "get_tasks"] },
  notes: { tools: ["list_notes", "get_note"] },
  noteComments: { tools: ["list_note_comments"] },
  links: { tools: ["list_links"] },
  images: { tools: ["list_images", "view_image"] },
  views: API_RESOURCES["views"]!,
  apiTokens: API_RESOURCES["tokens"]!,
};
const EXPORT_ENVELOPE = new Set(["format", "exportedAt"]);

let srv: TestServer;
let tools = new Set<string>();
before(async () => {
  srv = await startServer();
  tools = await fullAccessTools();
});
after(() => srv.stop());

async function fullAccessTools(): Promise<Set<string>> {
  const c = client(srv.base);
  assert.equal((await c("POST", "/api/signup", { username: "parity_agent", password: "password123" })).status, 200);
  const { secret } = (await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", { name: "Parity", scopes: [...TOKEN_SCOPE_PRESETS.full] })).body;
  const res = await fetch(`${srv.base}/mcp`, {
    method: "POST",
    headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const { result } = (await res.json()) as { result: { tools: { name: string }[] } };
  return new Set(result.tools.map((t) => t.name));
}

function checkCoverage(what: string, table: Record<string, Coverage>, actual: Iterable<string>): void {
  const unclassified = [...new Set(actual)].filter((key) => !(key in table));
  assert.deepEqual(
    unclassified,
    [],
    `${what} with no agent decision: ${unclassified.join(", ")}. Add MCP tools for it (server/mcp.ts) and list them in ` +
      `test/agent-parity.test.ts, or mark it appOnly there with the reason agents must not have it.`,
  );
  for (const [key, coverage] of Object.entries(table)) {
    if ("appOnly" in coverage) {
      assert.ok(coverage.appOnly.trim().length > 10, `${key}: say why agents must not have it`);
      continue;
    }
    assert.ok(coverage.tools.length > 0, `${key}: name at least one MCP tool`);
    for (const tool of coverage.tools) assert.ok(tools.has(tool), `${key}: MCP tool ${tool} doesn't exist`);
  }
}

test("every API resource is reachable by agents through MCP tools, or deliberately app-only", () => {
  checkCoverage("API resources", API_RESOURCES, routes.map((r) => r.pattern.split("/")[2]!));
  const stale = Object.keys(API_RESOURCES).filter((key) => !routes.some((r) => r.pattern.split("/")[2] === key));
  assert.deepEqual(stale, [], "these resources no longer exist; remove them from API_RESOURCES");
});

test("every kind of user data (what the account export holds) is reachable by agents, or deliberately app-only", async () => {
  const c = client(srv.base);
  assert.equal((await c("POST", "/api/signup", { username: "parity_export", password: "password123" })).status, 200);
  const exported = (await c<AccountExport>("GET", "/api/me/export")).body;
  const kinds = Object.keys(exported).filter((key) => !EXPORT_ENVELOPE.has(key));
  checkCoverage("Kinds of user data", EXPORTED_DATA, kinds);
});
