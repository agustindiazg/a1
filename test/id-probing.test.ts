import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { ImageUpload, SavedImage } from "../shared/images.ts";
import type { ApiToken, Note, NoteComment, Project, SavedLink, Snapshot, Task } from "../shared/types.ts";
import { asToken, mcpTool, newAccount, startServer, type TestServer } from "./helpers.ts";
import { startFakeStorage } from "./fake-storage.ts";

// Ids are small guessable integers, so they must never tell anyone something. A row that doesn't
// exist and one the caller can't see get the very same answer: same status, same body, for every
// route and MCP tool that takes an id. A new one fails here until it's listed below.

process.env["DATABASE_PATH"] = ":memory:";
const { routes } = await import("../server/index.ts");

const MISSING = 999_999;
/** Ids that point at nothing: the same request must answer as it does with the owner's. */
const NOTHING = {
  project: MISSING,
  task: MISSING,
  trashedTask: MISSING,
  subtask: MISSING,
  reminder: MISSING,
  note: MISSING,
  revision: MISSING,
  comment: MISSING,
  link: MISSING,
  image: MISSING,
  view: MISSING,
  session: MISSING,
  token: MISSING,
  user: MISSING,
};
/** Ids of the owner's things (or NOTHING). */
type Ids = Record<keyof typeof NOTHING, number>;

/** Every route with an id in its path, as `METHOD pattern` → the request that reaches its lookup. */
const HTTP: Record<string, (i: Ids) => [path: string, body?: unknown]> = {
  "POST /api/admin/users/:id": (i) => [`/api/admin/users/${i.user}`, { action: "suspend" }],
  "GET /api/users/:id/avatar": (i) => [`/api/users/${i.user}/avatar`],
  "DELETE /api/me/sessions/:id": (i) => [`/api/me/sessions/${i.session}`],
  "DELETE /api/tokens/:id": (i) => [`/api/tokens/${i.token}`],
  "DELETE /api/projects/:id": (i) => [`/api/projects/${i.project}`],
  "PATCH /api/projects/:id": (i) => [`/api/projects/${i.project}`, { name: "Mine now" }],
  "POST /api/projects/:id/seen": (i) => [`/api/projects/${i.project}/seen`, {}],
  "PATCH /api/projects/:id/prefs": (i) => [`/api/projects/${i.project}/prefs`, { sort: "due" }],
  "POST /api/projects/:id/members": (i) => [`/api/projects/${i.project}/members`, { username: "prober" }],
  "GET /api/projects/:id/invite": (i) => [`/api/projects/${i.project}/invite`],
  "POST /api/projects/:id/invite": (i) => [`/api/projects/${i.project}/invite`, {}],
  "DELETE /api/projects/:id/invite": (i) => [`/api/projects/${i.project}/invite`],
  "PATCH /api/projects/:id/owner": (i) => [`/api/projects/${i.project}/owner`, { userId: i.user }],
  "DELETE /api/projects/:id/members/:userId": (i) => [`/api/projects/${i.project}/members/${i.user}`],
  "POST /api/projects/:id/tasks": (i) => [`/api/projects/${i.project}/tasks`, { title: "Planted" }],
  "POST /api/projects/:id/tasks/bulk": (i) => [`/api/projects/${i.project}/tasks/bulk`, { titles: ["Planted"] }],
  "DELETE /api/projects/:id/tasks": (i) => [`/api/projects/${i.project}/tasks`],
  "POST /api/projects/:id/uncheck-all": (i) => [`/api/projects/${i.project}/uncheck-all`, {}],
  "PATCH /api/projects/:id/tag-colors": (i) => [`/api/projects/${i.project}/tag-colors`, { tag: "x", color: "red" }],
  "PATCH /api/tasks/:id": (i) => [`/api/tasks/${i.task}`, { title: "Mine now" }],
  "DELETE /api/tasks/:id": (i) => [`/api/tasks/${i.task}`],
  "POST /api/tasks/:id/restore": (i) => [`/api/tasks/${i.trashedTask}/restore`, {}],
  "POST /api/tasks/:id/undo-recurrence": (i) => [
    `/api/tasks/${i.task}/undo-recurrence`,
    { recurrence: { freq: "daily", interval: 1, mode: "schedule" } },
  ],
  "POST /api/tasks/:id/subtasks": (i) => [`/api/tasks/${i.task}/subtasks`, { title: "Planted" }],
  "PATCH /api/tasks/:id/tags": (i) => [`/api/tasks/${i.task}/tags`, { tag: "x", action: "add" }],
  "PATCH /api/subtasks/:id": (i) => [`/api/subtasks/${i.subtask}`, { title: "Mine now" }],
  "DELETE /api/subtasks/:id": (i) => [`/api/subtasks/${i.subtask}`],
  "POST /api/subtasks/:id/promote": (i) => [`/api/subtasks/${i.subtask}/promote`, {}],
  "POST /api/tasks/:id/reminders": (i) => [`/api/tasks/${i.task}/reminders`, { offsetMinutes: 30 }],
  "DELETE /api/reminders/:id": (i) => [`/api/reminders/${i.reminder}`],
  "POST /api/reminders/:id/snooze": (i) => [`/api/reminders/${i.reminder}/snooze`, { minutes: 10 }],
  "GET /api/notes/:id": (i) => [`/api/notes/${i.note}`],
  "PATCH /api/notes/:id": (i) => [`/api/notes/${i.note}`, { title: "Mine now" }],
  "DELETE /api/notes/:id": (i) => [`/api/notes/${i.note}`],
  "POST /api/notes/:id/restore": (i) => [`/api/notes/${i.note}/restore`, {}],
  "PATCH /api/notes/:id/tags": (i) => [`/api/notes/${i.note}/tags`, { tag: "x", action: "add" }],
  "GET /api/notes/:id/revisions": (i) => [`/api/notes/${i.note}/revisions`],
  "GET /api/notes/:id/revisions/:revision": (i) => [`/api/notes/${i.note}/revisions/${i.revision}`],
  "POST /api/notes/:id/revert": (i) => [`/api/notes/${i.note}/revert`, { revision: i.revision }],
  "GET /api/notes/:id/comments": (i) => [`/api/notes/${i.note}/comments`],
  "POST /api/notes/:id/comments": (i) => [`/api/notes/${i.note}/comments`, { body: "Planted" }],
  "PATCH /api/notes/:id/comments/:commentId": (i) => [`/api/notes/${i.note}/comments/${i.comment}`, { body: "Mine" }],
  "DELETE /api/notes/:id/comments/:commentId": (i) => [`/api/notes/${i.note}/comments/${i.comment}`],
  "POST /api/notes/:id/comments/:commentId/restore": (i) => [`/api/notes/${i.note}/comments/${i.comment}/restore`, {}],
  "PATCH /api/links/:id": (i) => [`/api/links/${i.link}`, { title: "Mine now" }],
  "DELETE /api/links/:id": (i) => [`/api/links/${i.link}`],
  "GET /api/links/:id/preview": (i) => [`/api/links/${i.link}/preview`],
  "POST /api/links/:id/restore": (i) => [`/api/links/${i.link}/restore`, {}],
  "PATCH /api/links/:id/tags": (i) => [`/api/links/${i.link}/tags`, { tag: "x", action: "add" }],
  "POST /api/images/:id/complete": (i) => [`/api/images/${i.image}/complete`, {}],
  "GET /api/images/:id/file": (i) => [`/api/images/${i.image}/file`],
  "GET /api/images/:id/thumbnail": (i) => [`/api/images/${i.image}/thumbnail`],
  "PATCH /api/images/:id": (i) => [`/api/images/${i.image}`, { caption: "Mine now" }],
  "DELETE /api/images/:id": (i) => [`/api/images/${i.image}`],
  "POST /api/images/:id/restore": (i) => [`/api/images/${i.image}/restore`, {}],
  "PATCH /api/views/:id": (i) => [`/api/views/${i.view}`, { name: "Mine now" }],
  "DELETE /api/views/:id": (i) => [`/api/views/${i.view}`],
};

/** Routes whose path parameter isn't an id: a random secret nobody can guess. */
const HTTP_NOT_PROBED: Record<string, string> = {
  "GET /api/invites/:token": "invite tokens are random secrets",
  "POST /api/invites/:token/join": "invite tokens are random secrets",
  "DELETE /api/oauth/apps/:familyId": "connected-app family ids are random secrets",
};

/** Every MCP tool with an id among its arguments → arguments that reach its lookup. */
const MCP: Record<string, (i: Ids) => Record<string, unknown>> = {
  get_task: (i) => ({ taskId: i.task }),
  get_tasks: (i) => ({ projectId: i.project }),
  search_tasks: (i) => ({ query: "Secret", projectId: i.project }),
  add_tasks: (i) => ({ projectId: i.project, tasks: [{ title: "Planted" }] }),
  update_task: (i) => ({ taskId: i.task, done: true }),
  update_tasks: (i) => ({ updates: [{ taskId: i.task, done: true }] }),
  delete_task: (i) => ({ taskId: i.task }),
  delete_tasks: (i) => ({ taskIds: [i.task] }),
  restore_task: (i) => ({ taskId: i.trashedTask }),
  uncheck_all_tasks: (i) => ({ projectId: i.project }),
  clear_completed: (i) => ({ projectId: i.project }),
  rename_project: (i) => ({ projectId: i.project, name: "Mine now" }),
  update_project: (i) => ({ projectId: i.project, name: "Mine now" }),
  share_project: (i) => ({ projectId: i.project, username: "prober" }),
  get_invite_link: (i) => ({ projectId: i.project }),
  list_notes: (i) => ({ projectId: i.project }),
  get_note: (i) => ({ noteId: i.note }),
  create_note: (i) => ({ title: "Planted", projectId: i.project }),
  edit_note: (i) => ({ noteId: i.note, edits: [{ oldText: "Secret", newText: "Mine" }] }),
  append_to_note: (i) => ({ noteId: i.note, markdown: "Planted" }),
  replace_note: (i) => ({ noteId: i.note, markdown: "Mine", baseRevision: i.revision }),
  update_note: (i) => ({ noteId: i.note, title: "Mine now" }),
  delete_note: (i) => ({ noteId: i.note }),
  restore_note: (i) => ({ noteId: i.note }),
  get_note_history: (i) => ({ noteId: i.note }),
  revert_note: (i) => ({ noteId: i.note, revision: i.revision }),
  list_note_comments: (i) => ({ noteId: i.note }),
  add_note_comment: (i) => ({ noteId: i.note, markdown: "Planted" }),
  update_note_comment: (i) => ({ commentId: i.comment, markdown: "Mine" }),
  delete_note_comment: (i) => ({ commentId: i.comment }),
  restore_note_comment: (i) => ({ commentId: i.comment }),
  list_links: (i) => ({ projectId: i.project }),
  save_links: (i) => ({ projectId: i.project, links: [{ url: "https://example.test/planted" }] }),
  update_link: (i) => ({ linkId: i.link, title: "Mine now" }),
  delete_link: (i) => ({ linkId: i.link }),
  restore_link: (i) => ({ linkId: i.link }),
  list_images: (i) => ({ projectId: i.project }),
  view_image: (i) => ({ imageId: i.image }),
  update_image: (i) => ({ imageId: i.image, caption: "Mine now" }),
  arrange_images: (i) => ({ projectId: i.project, imageIds: [i.image] }),
  delete_image: (i) => ({ imageId: i.image }),
  restore_image: (i) => ({ imageId: i.image }),
  list_tags: (i) => ({ projectId: i.project }),
  set_tag_color: (i) => ({ projectId: i.project, tag: "x", color: "red" }),
};

/** Tools with an id argument that only narrows what the caller already sees, so it fails for no one. */
const MCP_NOT_PROBED: Record<string, string> = {
  list_people: "excludeProjectId only hides people; it lists the caller's own contacts either way",
};

const ALL_SCOPES = ["read", "tasks:write", "projects:write", "notes:write", "sharing"];

let storage: Awaited<ReturnType<typeof startFakeStorage>>;
let server: TestServer;
before(async () => {
  storage = await startFakeStorage();
  // Every write tool is called twice per caller: well past the per-minute limit agents get.
  server = await startServer(":memory:", { ...storage.env, LINK_PREVIEWS: "0", MCP_WRITE_LIMIT_PER_MIN: "1000" });
});
after(async () => {
  await server.stop();
  storage.stop();
});

/** The owner's things: one of each kind that has an id. */
function first<T>(list: readonly T[], what: string): T {
  const [item] = list;
  if (item === undefined) throw new Error(`No ${what}`);
  return item;
}

async function seed(username: string) {
  const owner = await newAccount(server.base, username);
  const c = owner.c;
  const project = owner.projectId;
  const other = (await c<Project>("POST", "/api/projects", { name: "Elsewhere" })).body.id;
  const task = (
    await c<Task>("POST", `/api/projects/${project}/tasks`, {
      title: "Secret",
      dueDate: "2035-04-12",
      reminders: [{ offsetMinutes: 15 }],
    })
  ).body;
  const withSubtask = (await c<{ task: Task }>("POST", `/api/tasks/${task.id}/subtasks`, { title: "Step" })).body.task;
  const trashed = (await c<Task>("POST", `/api/projects/${project}/tasks`, { title: "Gone" })).body;
  assert.equal((await c("DELETE", `/api/tasks/${trashed.id}`)).status, 204);
  const note = (await c<Note>("POST", "/api/notes", { title: "Secret", body: "Secret plans", projectId: project }))
    .body;
  const comment = (await c<NoteComment>("POST", `/api/notes/${note.id}/comments`, { body: "Psst" })).body;
  const link = (await c<SavedLink>("POST", "/api/links", { url: "https://example.test/secret", projectId: project }))
    .body;
  const upload = (
    await c<ImageUpload>("POST", "/api/images", {
      contentType: "image/png",
      bytes: PNG.length,
      width: 8,
      height: 8,
      projectId: project,
    })
  ).body;
  const put = await fetch(upload.upload.url, {
    method: upload.upload.method,
    headers: upload.upload.headers,
    body: new Uint8Array(PNG),
  });
  assert.equal(put.status, 200);
  const image = (await c<SavedImage>("POST", `/api/images/${upload.image.id}/complete`)).body;
  const view = (await c<{ id: number }>("POST", "/api/views", { name: "Mine", projectIds: [project] })).body;
  const session = first((await c<{ sessions: { id: number }[] }>("GET", "/api/me/sessions")).body.sessions, "session");
  const apiToken = (await c<{ token: ApiToken }>("POST", "/api/tokens", { name: "mine", scopes: ["read"] })).body.token;
  const limited = (
    await c<{ secret: string }>("POST", "/api/tokens", {
      name: "elsewhere",
      scopes: ALL_SCOPES,
      allowedProjectIds: [other],
    })
  ).body.secret;
  const ids: Ids = {
    project,
    task: task.id,
    trashedTask: trashed.id,
    subtask: first(withSubtask.subtasks, "subtask").id,
    reminder: first(task.reminders, "reminder").id,
    note: note.id,
    revision: note.revision,
    comment: comment.id,
    link: link.id,
    image: image.id,
    view: view.id,
    session: session.id,
    token: apiToken.id,
    user: owner.id,
  };
  return { owner, ids, limited };
}

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);

/** A tool call's answer: a tool error, a result, or a JSON-RPC error (bad arguments), as one comparable shape. */
function mcpAnswer(secret: string) {
  return async (name: string, args: Record<string, unknown>) => {
    const res = await asToken(server.base, secret)("POST", "/mcp", {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    });
    const body: {
      result?: { isError?: boolean; content: { text: string }[] };
      error?: { message: string };
    } = JSON.parse(await res.text());
    if (body.error) return { isError: true, text: `JSON-RPC: ${body.error.message}` };
    return { isError: Boolean(body.result?.isError), text: body.result?.content[0]?.text ?? "" };
  };
}

type Caller = { name: string; headers: Record<string, string> };

async function send(caller: Caller, method: string, path: string, body?: unknown) {
  const res = await fetch(server.base + path, {
    method,
    redirect: "manual",
    headers: { ...caller.headers, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    body: body === undefined ? null : JSON.stringify(body),
  });
  return { status: res.status, body: await res.text() };
}

/** What the owner can see, to check that nobody changed it. */
async function ownerView(owner: Awaited<ReturnType<typeof newAccount>>["c"], ids: Ids) {
  const { projects, tasks, notes } = (await owner<Snapshot>("GET", "/api/state")).body;
  return {
    projects: projects.map(({ id, name, ownerId, members }) => ({ id, name, ownerId, members })),
    tasks,
    notes,
    links: (await owner("GET", "/api/links")).body,
    images: (await owner("GET", "/api/images")).body,
    comments: (await owner("GET", `/api/notes/${ids.note}/comments`)).body,
    views: (await owner("GET", "/api/views")).body,
    // Not lastUsedAt: the probes themselves use one of these tokens.
    tokens: (await owner<{ tokens: ApiToken[] }>("GET", "/api/tokens")).body.tokens.map(({ id, name, scopes }) => ({
      id,
      name,
      scopes,
    })),
  };
}

async function httpLeaks(callers: Caller[], ids: Ids): Promise<string[]> {
  const leaks: string[] = [];
  for (const caller of callers) {
    for (const [key, request] of Object.entries(HTTP)) {
      const [method = ""] = key.split(" ");
      const real = await send(caller, method, ...request(ids));
      const none = await send(caller, method, ...request(NOTHING));
      if (![403, 404].includes(real.status) || real.status !== none.status || real.body !== none.body) {
        leaks.push(`${key} as ${caller.name}: ${real.status} ${real.body} vs missing ${none.status} ${none.body}`);
      }
    }
  }
  return leaks;
}

async function mcpLeaks(name: string, secret: string, ids: Ids): Promise<string[]> {
  const tool = mcpAnswer(secret);
  const leaks: string[] = [];
  for (const [toolName, args] of Object.entries(MCP)) {
    const real = await tool(toolName, args(ids));
    const none = await tool(toolName, args(NOTHING));
    if (!real.isError || !none.isError || real.text !== none.text) {
      leaks.push(`${toolName} as ${name}: ${real.text} vs missing ${none.text}`);
    }
  }
  return leaks;
}

test("every route and MCP tool that takes an id is probed below (or says why not)", async () => {
  const withIds = routes.filter((r) => r.pattern.includes(":")).map((r) => `${r.method} ${r.pattern}`);
  assert.deepEqual(
    withIds.filter((key) => !(key in HTTP) && !(key in HTTP_NOT_PROBED)),
    [],
    "new routes with an id: add them to HTTP (or HTTP_NOT_PROBED)",
  );
  assert.deepEqual(
    Object.keys({ ...HTTP, ...HTTP_NOT_PROBED }).filter((key) => !withIds.includes(key)),
    [],
    "stale entries",
  );

  const someone = await newAccount(server.base, "lister");
  const secret = (await someone.c<{ secret: string }>("POST", "/api/tokens", { name: "list", scopes: ALL_SCOPES })).body
    .secret;
  const res = await asToken(server.base, secret)("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const { result }: { result: { tools: { name: string; inputSchema: unknown }[] } } = JSON.parse(await res.text());
  const takesId = (schema: unknown): boolean => {
    if (!schema || typeof schema !== "object") return false;
    const { properties = {}, items } = schema as { properties?: Record<string, unknown>; items?: unknown };
    return Object.entries(properties).some(([key, value]) => /Ids?$/.test(key) || takesId(value)) || takesId(items);
  };
  const tools = result.tools.filter((tool) => takesId(tool.inputSchema)).map((tool) => tool.name);
  assert.deepEqual(
    tools.filter((name) => !(name in MCP) && !(name in MCP_NOT_PROBED)),
    [],
    "new MCP tools with an id: add them to MCP (or MCP_NOT_PROBED)",
  );
  assert.deepEqual(
    Object.keys({ ...MCP, ...MCP_NOT_PROBED }).filter((name) => !tools.includes(name)),
    [],
    "stale entries",
  );
});

test("someone else's id answers exactly like an id that doesn't exist, and changes nothing", async () => {
  const { owner, ids, limited } = await seed("owner");
  const stranger = await newAccount(server.base, "stranger");
  const strangerToken = (
    await stranger.c<{ secret: string }>("POST", "/api/tokens", { name: "probe", scopes: ALL_SCOPES })
  ).body.secret;
  const before = await ownerView(owner.c, ids);

  const callers: Caller[] = [
    { name: "a stranger's session", headers: { cookie: stranger.c.cookie } },
    { name: "a stranger's token", headers: { Authorization: `Bearer ${strangerToken}` } },
    { name: "the owner's token for another project", headers: { Authorization: `Bearer ${limited}` } },
  ];
  // Collected rather than asserted one by one, so a failure lists every leak at once.
  const leaks = [
    ...(await httpLeaks(callers, ids)),
    ...(await mcpLeaks("a stranger's token", strangerToken, ids)),
    ...(await mcpLeaks("the owner's token for another project", limited, ids)),
  ];
  assert.deepEqual(leaks, []);
  assert.deepEqual(await ownerView(owner.c, ids), before);
});

test("the owner still reaches all of it", async () => {
  const { owner, ids } = await seed("reacher");
  const me: Caller = { name: "owner", headers: { cookie: owner.c.cookie } };
  const ok = async (method: string, path: string, body?: unknown) => {
    const res = await send(me, method, path, body);
    assert.ok(res.status >= 200 && res.status < 400, `${method} ${path}: ${res.status} ${res.body}`);
  };
  await ok("GET", `/api/notes/${ids.note}`);
  await ok("GET", `/api/notes/${ids.note}/revisions`);
  await ok("GET", `/api/notes/${ids.note}/revisions/${ids.revision}`);
  await ok("GET", `/api/notes/${ids.note}/comments`);
  await ok("GET", `/api/images/${ids.image}/file`);
  await ok("GET", `/api/images/${ids.image}/thumbnail`);
  await ok("PATCH", `/api/tasks/${ids.task}`, { title: "Renamed" });
  await ok("PATCH", `/api/subtasks/${ids.subtask}`, { title: "Renamed step" });
  await ok("POST", `/api/tasks/${ids.task}/reminders`, { offsetMinutes: 30 });
  await ok("POST", `/api/reminders/${ids.reminder}/snooze`, { minutes: 10 });
  await ok("POST", `/api/tasks/${ids.trashedTask}/restore`, {});

  const secret = (await owner.c<{ secret: string }>("POST", "/api/tokens", { name: "all", scopes: ALL_SCOPES })).body
    .secret;
  const tool = mcpTool(server.base, secret);
  for (const [name, args] of [
    ["get_task", { taskId: ids.task }],
    ["get_note", { noteId: ids.note }],
    ["list_note_comments", { noteId: ids.note }],
    ["view_image", { imageId: ids.image }],
  ] as const) {
    const res = await tool(name, args);
    assert.equal(res.isError, false, `${name}: ${res.text}`);
  }
});
