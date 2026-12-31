import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  TOKEN_SCOPES,
  TOKEN_SCOPE_PRESETS,
  type ApiToken,
  type Note,
  type Project,
  type NoteComment,
  type SavedLink,
  type Snapshot,
  type Task,
  type TokenScope,
} from "../shared/types.ts";
import { type Client, asToken, client, newAccount, newGuest, saveLinkWithPreview, PW, startServer, type TestServer } from "./helpers.ts";
import type { ImageUpload, SavedImage } from "../shared/images.ts";
import { startFakeStorage } from "./fake-storage.ts";

// Import the route table with an in-memory database so importing server/index.ts never touches data/todo.db.
process.env["DATABASE_PATH"] = ":memory:";
const { routes } = await import("../server/index.ts");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
const IMAGE = { contentType: "image/png", bytes: PNG.length, width: 1, height: 1 };

let storage: Awaited<ReturnType<typeof startFakeStorage>>;
let srv: TestServer;
let BASE = "";
before(async () => {
  storage = await startFakeStorage();
  srv = await startServer(":memory:", { ...storage.env, LINK_PREVIEWS: "local" });
  BASE = srv.base;
});
after(async () => {
  await srv.stop();
  storage.stop();
});


const signup = (username: string) => newAccount(BASE, username);

async function createToken(
  c: Client,
  name: string,
  opts?: { scopes?: TokenScope[]; expiresInDays?: number | null },
) {
  const res = await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", { name, ...opts });
  assert.equal(res.status, 201, `expected 201 creating token ${name}, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

const bearerFetch = (secret: string, method: string, path: string, body?: unknown, headers?: Record<string, string>) =>
  asToken(BASE, secret)(method, path, body, headers);

// Expected authorization classification for every route registered in server/index.ts.
// Adding a new route to server/index.ts without classifying it here fails the test.
type RoutePolicy = "public" | "session-only" | TokenScope;

const EXPECTED_ROUTE_POLICIES: Record<string, RoutePolicy> = {
  "POST /api/signup": "public",
  "POST /api/guest": "public",
  "POST /api/login": "public",
  "GET /api/password-reset": "public",
  "POST /api/password-reset": "public",
  "POST /api/password-reset/confirm": "public",
  "GET /api/health": "public",
  "GET /api/invites/:token": "public",

  "GET /api/admin/audit": "session-only",
  "POST /api/admin/bulk": "session-only",
  "GET /api/admin/summary": "session-only",
  "GET /api/admin/users": "session-only",
  "POST /api/admin/users/:id": "session-only",
  "GET /api/state": "read",
  "GET /api/me": "read",
  "GET /api/events": "read",

  "POST /api/projects/:id/tasks": "tasks:write",
  "POST /api/projects/:id/tasks/bulk": "tasks:write",
  "DELETE /api/projects/:id/tasks": "tasks:write",
  "POST /api/projects/:id/uncheck-all": "tasks:write",
  "PATCH /api/tasks/:id": "tasks:write",
  "DELETE /api/tasks/:id": "tasks:write",
  "POST /api/tasks/:id/restore": "tasks:write",
  "GET /api/links": "read",
  "GET /api/links/:id/preview": "read",
  "POST /api/links": "notes:write",
  "PATCH /api/links/:id": "notes:write",
  "DELETE /api/links/:id": "notes:write",
  "POST /api/links/:id/restore": "notes:write",
  "GET /api/images": "read",
  "POST /api/images": "notes:write",
  "POST /api/images/:id/complete": "notes:write",
  "GET /api/images/:id/file": "read",
  "GET /api/images/:id/thumbnail": "read",
  "PATCH /api/images/:id": "notes:write",
  "DELETE /api/images/:id": "notes:write",
  "POST /api/images/:id/restore": "notes:write",
  "POST /api/image-board/move": "notes:write",
  "POST /api/image-board/arrange": "notes:write",
  "PATCH /api/tasks/:id/tags": "tasks:write",
  "PATCH /api/notes/:id/tags": "notes:write",
  "PATCH /api/links/:id/tags": "notes:write",
  "GET /api/tag-suggestions": "read",
  "PATCH /api/projects/:id/tag-colors": "projects:write",
  "PATCH /api/me/tag-colors": "projects:write",
  "GET /api/views": "session-only",
  "POST /api/views": "session-only",
  "PATCH /api/views/:id": "session-only",
  "PATCH /api/views/order": "session-only",
  "DELETE /api/views/:id": "session-only",
  "POST /api/notes": "notes:write",
  "GET /api/notes/search": "read",
  "GET /api/notes/:id": "read",
  "PATCH /api/notes/:id": "notes:write",
  "DELETE /api/notes/:id": "notes:write",
  "POST /api/notes/:id/restore": "notes:write",
  "GET /api/notes/:id/revisions": "read",
  "GET /api/notes/:id/revisions/:revision": "read",
  "POST /api/notes/:id/revert": "notes:write",
  "GET /api/notes/:id/comments": "read",
  "POST /api/notes/:id/comments": "notes:write",
  "PATCH /api/notes/:id/comments/:commentId": "notes:write",
  "DELETE /api/notes/:id/comments/:commentId": "notes:write",
  "POST /api/notes/:id/comments/:commentId/restore": "notes:write",
  "POST /api/tasks/:id/undo-recurrence": "tasks:write",
  "POST /api/tasks/:id/subtasks": "tasks:write",
  "PATCH /api/subtasks/:id": "tasks:write",
  "DELETE /api/subtasks/:id": "tasks:write",
  "POST /api/subtasks/:id/promote": "tasks:write",
  "POST /api/tasks/:id/reminders": "tasks:write",
  "DELETE /api/reminders/:id": "tasks:write",
  "POST /api/reminders/:id/snooze": "tasks:write",

  "POST /api/projects": "projects:write",
  "PATCH /api/projects/order": "projects:write",
  "PATCH /api/projects/:id": "projects:write",
  "DELETE /api/projects/:id": "projects:write",
  "POST /api/projects/:id/seen": "projects:write",
  "PATCH /api/projects/:id/prefs": "projects:write",

  "GET /api/users": "sharing",
  "POST /api/projects/:id/members": "sharing",
  "GET /api/projects/:id/invite": "sharing",
  "POST /api/projects/:id/invite": "sharing",
  "DELETE /api/projects/:id/invite": "sharing",
  "POST /api/invites/:token/join": "sharing",
  "PATCH /api/projects/:id/owner": "sharing",
  "DELETE /api/projects/:id/members/:userId": "sharing",

  "POST /api/logout": "session-only",
  "PATCH /api/me": "session-only",
  "PUT /api/me/avatar": "session-only",
  "DELETE /api/me/avatar": "session-only",
  "GET /api/users/:id/avatar": "session-only",
  "POST /api/me/password": "session-only",
  "POST /api/me/temporary-password": "session-only",
  "POST /api/me/upgrade": "session-only",
  "GET /api/me/sessions": "session-only",
  "DELETE /api/me/sessions/:id": "session-only",
  "DELETE /api/me/sessions": "session-only",
  "GET /api/me/deletion-preview": "session-only",
  "DELETE /api/me": "session-only",
  "GET /api/me/export": "session-only",
  "GET /api/tokens": "session-only",
  "POST /api/tokens": "session-only",
  "DELETE /api/tokens/:id": "session-only",
  "GET /api/oauth/authorize/preview": "session-only",
  "POST /api/oauth/authorize": "session-only",
  "GET /api/oauth/apps": "session-only",
  "DELETE /api/oauth/apps/:familyId": "session-only",
  "GET /api/push/public-key": "session-only",
  "POST /api/push/subscribe": "session-only",
  "DELETE /api/push/subscribe": "session-only",
};

test("route table exhaustiveness: every route has an explicit, reviewed auth/scope policy", () => {
  const actualKeys = routes.map((r) => `${r.method} ${r.pattern}`);
  assert.equal(new Set(actualKeys).size, actualKeys.length, "no duplicate method+pattern routes");
  assert.deepEqual(
    [...actualKeys].sort(),
    Object.keys(EXPECTED_ROUTE_POLICIES).sort(),
    "route table changed — classify new/removed routes in EXPECTED_ROUTE_POLICIES",
  );

  for (const r of routes) assert.equal(r.access, EXPECTED_ROUTE_POLICIES[`${r.method} ${r.pattern}`], `${r.method} ${r.pattern} access`);
});

test("route scope enforcement matrix: missing scope returns 403 + WWW-Authenticate; session-only rejects all tokens", async () => {
  const alice = await signup("mx_alice");
  const bob = await signup("mx_bob");

  // Prepare real resources so authorized calls hit the handlers and return 2xx/expected non-auth statuses.
  const { body: extraProject } = await alice.c<Project>("POST", "/api/projects", { name: "Extra" });
  const { body: task1 } = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, {
    title: "Task 1",
    dueDate: "2026-12-10",
    dueTime: "10:00",
    dueTz: "UTC",
  });
  const { body: taskSub } = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, {
    title: "Task Sub",
    dueDate: "2026-12-10",
    dueTime: "10:00",
    dueTz: "UTC",
    subtasks: ["Sub A", "Sub B", "Sub C"],
    reminders: [{ offsetMinutes: 15 }, { offsetMinutes: 60 }],
  });
  const { body: taskDeleted } = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Task 2" });
  await alice.c("DELETE", `/api/tasks/${taskDeleted.id}`);
  const { body: invite } = await bob.c<{ token: string }>("POST", `/api/projects/${bob.projectId}/invite`);
  const { body: note } = await alice.c<Note>("POST", "/api/notes", { projectId: alice.projectId, title: "Matrix note", body: "Hello" });
  const { body: noteDeleted } = await alice.c<Note>("POST", "/api/notes", { title: "Deleted note" });
  const { body: noteToDelete } = await alice.c<Note>("POST", "/api/notes", { title: "Delete me" });
  await alice.c("DELETE", `/api/notes/${noteDeleted.id}`);
  const { body: comment } = await alice.c<NoteComment>("POST", `/api/notes/${note.id}/comments`, { body: "Payload" });
  const { body: commentDeleted } = await alice.c<NoteComment>("POST", `/api/notes/${note.id}/comments`, { body: "Gone" });
  await alice.c("DELETE", `/api/notes/${note.id}/comments/${commentDeleted.id}`);
  const { body: link } = await alice.c<SavedLink>("POST", "/api/links", { url: "https://example.test/matrix" });
  const { body: linkDeleted } = await alice.c<SavedLink>("POST", "/api/links", { url: "https://example.test/deleted" });
  await alice.c("DELETE", `/api/links/${linkDeleted.id}`);
  const pictured = await saveLinkWithPreview(alice.c, alice.projectId);

  const { body: reserved } = await alice.c<ImageUpload>("POST", "/api/images", IMAGE);
  await fetch(reserved.upload.url, { method: "PUT", headers: reserved.upload.headers, body: new Uint8Array(PNG) });
  const { body: image } = await alice.c<SavedImage>("POST", `/api/images/${reserved.image.id}/complete`);

  // One token per single write scope, one read-only, one full-access, and one missing each specific write scope.
  const readOnly = await createToken(alice.c, "read-only", { scopes: ["read"] });
  const tasksOnly = await createToken(alice.c, "tasks-only", { scopes: ["tasks:write"] });
  const projectsOnly = await createToken(alice.c, "projects-only", { scopes: ["projects:write"] });
  const sharingOnly = await createToken(alice.c, "sharing-only", { scopes: ["sharing"] });
  const notesOnly = await createToken(alice.c, "notes-only", { scopes: ["notes:write"] });
  const full = await createToken(alice.c, "full", { scopes: [...TOKEN_SCOPE_PRESETS.full] });

  const withoutScope: Record<Exclude<TokenScope, "read">, string> = {
    "tasks:write": (await createToken(alice.c, "no-tasks", { scopes: ["read", "projects:write", "notes:write", "sharing"] })).secret,
    "projects:write": (await createToken(alice.c, "no-projects", { scopes: ["read", "tasks:write", "notes:write", "sharing"] })).secret,
    "notes:write": (await createToken(alice.c, "no-notes", { scopes: ["read", "tasks:write", "projects:write", "sharing"] })).secret,
    sharing: (await createToken(alice.c, "no-sharing", { scopes: ["read", "tasks:write", "projects:write", "notes:write"] })).secret,
  };
  const withScope: Record<TokenScope, string> = {
    read: readOnly.secret,
    "tasks:write": tasksOnly.secret,
    "projects:write": projectsOnly.secret,
    "notes:write": notesOnly.secret,
    sharing: sharingOnly.secret,
  };

  // Sample path/body for every authenticated route so the matrix invokes every single registered route.
  const requestFor = (method: string, pattern: string): { path: string; body?: unknown } => {
    const key = `${method} ${pattern}`;
    switch (key) {
      case "POST /api/admin/bulk":
        return { path: "/api/admin/bulk", body: { action: "revoke", ids: [bob.id] } };
      case "POST /api/admin/users/:id":
        return { path: `/api/admin/users/${bob.id}`, body: { action: "revoke" } };
      case "GET /api/admin/audit":
      case "GET /api/admin/summary":
      case "GET /api/admin/users":
      case "GET /api/state":
      case "GET /api/me":
      case "GET /api/events":
      case "GET /api/me/sessions":
      case "DELETE /api/me/sessions":
      case "GET /api/tokens":
      case "GET /api/push/public-key":
      case "POST /api/logout":
      case "DELETE /api/me/avatar":
      case "GET /api/me/deletion-preview":
      case "GET /api/me/export":
        return { path: pattern };
      case "DELETE /api/me":
        return { path: pattern, body: { password: PW } };
      case "GET /api/users":
        return { path: "/api/users?q=mx_" };
      case "GET /api/users/:id/avatar":
        return { path: `/api/users/${alice.id}/avatar` };
      case "PATCH /api/me":
        return { path: "/api/me", body: { displayName: "Nope" } };
      case "PUT /api/me/avatar":
        return { path: "/api/me/avatar", body: {} };
      case "POST /api/me/temporary-password":
        return { path: "/api/me/temporary-password", body: {} };
      case "POST /api/me/password":
        return { path: "/api/me/password", body: { currentPassword: PW, newPassword: "newpassword1" } };
      case "POST /api/me/upgrade":
        return { path: "/api/me/upgrade", body: { username: "nope", password: PW } };
      case "DELETE /api/me/sessions/:id":
        return { path: "/api/me/sessions/1" };
      case "POST /api/tokens":
        return { path: "/api/tokens", body: { name: "nested" } };
      case "DELETE /api/tokens/:id":
        return { path: `/api/tokens/${readOnly.token.id}` };
      case "GET /api/oauth/authorize/preview":
        return { path: "/api/oauth/authorize/preview?response_type=code" };
      case "POST /api/oauth/authorize":
        return { path: "/api/oauth/authorize", body: {} };
      case "GET /api/oauth/apps":
        return { path: "/api/oauth/apps" };
      case "DELETE /api/oauth/apps/:familyId":
        return { path: "/api/oauth/apps/fakefamily" };
      case "POST /api/push/subscribe":
        return { path: "/api/push/subscribe", body: { endpoint: "https://example.invalid/p", keys: { p256dh: "a", auth: "b" } } };
      case "DELETE /api/push/subscribe":
        return { path: "/api/push/subscribe", body: { endpoint: "https://example.invalid/p" } };
      case "POST /api/projects":
        return { path: "/api/projects", body: { name: "Via token" } };
      case "PATCH /api/projects/order":
        return { path: "/api/projects/order", body: { projectIds: [alice.projectId, extraProject.id] } };
      case "PATCH /api/projects/:id":
        return { path: `/api/projects/${alice.projectId}`, body: { name: "Renamed via token" } };
      case "DELETE /api/projects/:id":
        return { path: `/api/projects/${extraProject.id}` };
      case "POST /api/projects/:id/seen":
        return { path: `/api/projects/${alice.projectId}/seen` };
      case "PATCH /api/projects/:id/prefs":
        return { path: `/api/projects/${alice.projectId}/prefs`, body: { muted: true } };
      case "POST /api/projects/:id/members":
        return { path: `/api/projects/${alice.projectId}/members`, body: { username: "mx_bob" } };
      case "GET /api/projects/:id/invite":
      case "POST /api/projects/:id/invite":
      case "DELETE /api/projects/:id/invite":
        return { path: `/api/projects/${alice.projectId}/invite` };
      case "POST /api/invites/:token/join":
        return { path: `/api/invites/${invite.token}/join` };
      case "PATCH /api/projects/:id/owner":
        return { path: `/api/projects/${alice.projectId}/owner`, body: { userId: bob.id } };
      case "DELETE /api/projects/:id/members/:userId":
        return { path: `/api/projects/${bob.projectId}/members/${alice.id}` };
      case "POST /api/projects/:id/tasks":
        return { path: `/api/projects/${alice.projectId}/tasks`, body: { title: "Token task" } };
      case "POST /api/projects/:id/tasks/bulk":
        return { path: `/api/projects/${alice.projectId}/tasks/bulk`, body: { titles: ["Bulk A"] } };
      case "DELETE /api/projects/:id/tasks":
        return { path: `/api/projects/${alice.projectId}/tasks?done=1` };
      case "POST /api/projects/:id/uncheck-all":
        return { path: `/api/projects/${alice.projectId}/uncheck-all` };
      case "PATCH /api/tasks/:id":
        return { path: `/api/tasks/${task1.id}`, body: { done: true } };
      case "DELETE /api/tasks/:id":
        return { path: `/api/tasks/${task1.id}` };
      case "POST /api/tasks/:id/restore":
        return { path: `/api/tasks/${taskDeleted.id}/restore` };
      case "POST /api/tasks/:id/undo-recurrence":
        return { path: `/api/tasks/${taskSub.id}/undo-recurrence`, body: { nextTaskId: taskDeleted.id } };
      case "POST /api/tasks/:id/subtasks":
        return { path: `/api/tasks/${taskSub.id}/subtasks`, body: { title: "New sub" } };
      case "PATCH /api/subtasks/:id":
        return { path: `/api/subtasks/${taskSub.subtasks[0]!.id}`, body: { done: true } };
      case "DELETE /api/subtasks/:id":
        return { path: `/api/subtasks/${taskSub.subtasks[1]!.id}` };
      case "POST /api/subtasks/:id/promote":
        return { path: `/api/subtasks/${taskSub.subtasks[2]!.id}/promote` };
      case "POST /api/tasks/:id/reminders":
        return { path: `/api/tasks/${taskSub.id}/reminders`, body: { offsetMinutes: 30 } };
      case "DELETE /api/reminders/:id":
        return { path: `/api/reminders/${taskSub.reminders[0]!.id}` };
      case "POST /api/reminders/:id/snooze":
        return { path: `/api/reminders/${taskSub.reminders[1]!.id}/snooze`, body: { minutes: 15 } };
      case "GET /api/tag-suggestions":
        return { path: "/api/tag-suggestions" };
      case "PATCH /api/projects/:id/tag-colors":
        return { path: `/api/projects/${alice.projectId}/tag-colors`, body: { tag: "sample", color: "green" } };
      case "PATCH /api/me/tag-colors":
        return { path: "/api/me/tag-colors", body: { tag: "sample", color: "green" } };
      case "PATCH /api/tasks/:id/tags":
        return { path: `/api/tasks/${task1.id}/tags`, body: { add: ["sample"] } };
      case "PATCH /api/notes/:id/tags":
        return { path: `/api/notes/${note.id}/tags`, body: { tag: "sample", action: "add" } };
      case "PATCH /api/links/:id/tags":
        return { path: `/api/links/${link.id}/tags`, body: { add: ["sample"] } };
      case "GET /api/links":
        return { path: "/api/links" };
      case "GET /api/links/:id/preview":
        return { path: `/api/links/${pictured.id}/preview` };
      case "POST /api/links":
        return { path: "/api/links", body: { url: "https://example.test/" } };
      case "PATCH /api/links/:id":
        return { path: `/api/links/${link.id}`, body: { title: "Renamed via token" } };
      case "DELETE /api/links/:id":
        return { path: `/api/links/${link.id}` };
      case "POST /api/links/:id/restore":
        return { path: `/api/links/${linkDeleted.id}/restore` };
      case "GET /api/images":
        return { path: "/api/images" };
      case "POST /api/images":
        return { path: "/api/images", body: IMAGE };
      case "GET /api/images/:id/file":
        return { path: `/api/images/${image.id}/file` };
      case "GET /api/images/:id/thumbnail":
        return { path: `/api/images/${image.id}/thumbnail` };
      case "POST /api/images/:id/complete":
        return { path: `/api/images/${image.id}/complete` };
      case "PATCH /api/images/:id":
        return { path: `/api/images/${image.id}`, body: { caption: "Via token" } };
      case "DELETE /api/images/:id":
        return { path: `/api/images/${image.id}` };
      case "POST /api/images/:id/restore":
        return { path: `/api/images/${image.id}/restore` };
      case "POST /api/image-board/move":
        return { path: "/api/image-board/move", body: { projectId: image.projectId, images: [{ id: image.id, x: 1, y: 1 }] } };
      case "POST /api/image-board/arrange":
        return { path: "/api/image-board/arrange", body: { projectId: image.projectId } };
      case "GET /api/views":
        return { path: "/api/views" };
      case "POST /api/views":
        return { path: "/api/views", body: { name: "Token view", projectIds: [1] } };
      case "PATCH /api/views/:id":
        return { path: "/api/views/1", body: { name: "Renamed" } };
      case "PATCH /api/views/order":
        return { path: "/api/views/order", body: { viewIds: [] } };
      case "DELETE /api/views/:id":
        return { path: "/api/views/1" };
      case "POST /api/notes":
        return { path: "/api/notes", body: { title: "Token note" } };
      case "GET /api/notes/search":
        return { path: "/api/notes/search?q=hello" };
      case "GET /api/notes/:id":
        return { path: `/api/notes/${note.id}` };
      case "DELETE /api/notes/:id":
        return { path: `/api/notes/${noteToDelete.id}` };
      case "GET /api/notes/:id/revisions":
        return { path: `/api/notes/${note.id}/revisions` };
      case "PATCH /api/notes/:id":
        return { path: `/api/notes/${note.id}`, body: { append: "More" } };
      case "POST /api/notes/:id/restore":
        return { path: `/api/notes/${noteDeleted.id}/restore` };
      case "GET /api/notes/:id/revisions/:revision":
        return { path: `/api/notes/${note.id}/revisions/1` };
      case "POST /api/notes/:id/revert":
        return { path: `/api/notes/${note.id}/revert`, body: { revision: 1 } };
      case "GET /api/notes/:id/comments":
        return { path: `/api/notes/${note.id}/comments` };
      case "POST /api/notes/:id/comments":
        return { path: `/api/notes/${note.id}/comments`, body: { body: "Via token" } };
      case "PATCH /api/notes/:id/comments/:commentId":
        return { path: `/api/notes/${note.id}/comments/${comment.id}`, body: { body: "Edited via token" } };
      case "DELETE /api/notes/:id/comments/:commentId":
        return { path: `/api/notes/${note.id}/comments/${comment.id}` };
      case "POST /api/notes/:id/comments/:commentId/restore":
        return { path: `/api/notes/${note.id}/comments/${commentDeleted.id}/restore` };
      default:
        throw new Error(`No sample request defined for ${key}`);
    }
  };

  for (const r of routes) {
    if (r.access === "public") continue;
    const key = `${r.method} ${r.pattern}`;
    const sample = requestFor(r.method, r.pattern);

    if (r.access === "session-only") {
      // Session-only: even a full-access token must be rejected with 403.
      const res = await bearerFetch(full.secret, r.method, sample.path, sample.body);
      assert.equal(res.status, 403, `${key} should reject full-access token with 403`);
      assert.equal(res.headers.get("www-authenticate"), null, `${key} session-only 403 should not advertise insufficient_scope`);
      continue;
    }

    if (r.access === "read") {
      // Every token includes `read`. Verify read-only token succeeds (abort SSE stream promptly).
      const ctrl = new AbortController();
      const res = await fetch(BASE + sample.path, {
        method: r.method,
        headers: { Authorization: `Bearer ${readOnly.secret}` },
        signal: ctrl.signal,
      });
      assert.equal(res.status, 200, `${key} should allow read-only token`);
      ctrl.abort();
      continue;
    }

    // Scoped write route: token missing this scope gets 403 + RFC 6750 WWW-Authenticate header.
    const denied = await bearerFetch(withoutScope[r.access], r.method, sample.path, sample.body);
    assert.equal(denied.status, 403, `${key} should reject token without ${r.access}`);
    assert.equal(
      denied.headers.get("www-authenticate"),
      `Bearer error="insufficient_scope", scope="${r.access}"`,
      `${key} should return RFC 6750 WWW-Authenticate header`,
    );

    // Read-only token also gets 403 with the same header.
    const deniedRead = await bearerFetch(readOnly.secret, r.method, sample.path, sample.body);
    assert.equal(deniedRead.status, 403, `${key} should reject read-only token`);
    assert.equal(
      deniedRead.headers.get("www-authenticate"),
      `Bearer error="insufficient_scope", scope="${r.access}"`,
    );

    // Token carrying only `read` + this route's scope passes the scope gate.
    const allowed = await bearerFetch(withScope[r.access], r.method, sample.path, sample.body);
    assert.ok(
      allowed.status !== 401 && allowed.status !== 403,
      `${key} should allow token with ${r.access} (got ${allowed.status})`,
    );
  }
});

test("guest accounts: can create tokens for tasks, but tokens cannot upgrade or hijack the account", async () => {
  const { c: g, projectId } = await newGuest(BASE);

  const tok = await createToken(g, "Guest assistant", { scopes: [...TOKEN_SCOPE_PRESETS.full] });
  assert.equal((await bearerFetch(tok.secret, "GET", "/api/me")).status, 200);
  assert.equal((await bearerFetch(tok.secret, "POST", `/api/projects/${projectId}/tasks`, { title: "Guest MCP task" })).status, 201);

  // Cannot upgrade the guest account or mint new tokens via API token.
  assert.equal(
    (await bearerFetch(tok.secret, "POST", "/api/me/upgrade", { username: "hijacked_guest", password: PW })).status,
    403,
  );
  assert.equal((await bearerFetch(tok.secret, "POST", "/api/tokens", { name: "backdoor" })).status, 403);
  assert.equal((await bearerFetch(tok.secret, "PATCH", "/api/me", { displayName: "Hijacked" })).status, 403);
});

test("token creation validation, scope normalization, expiration presets, and SSE revocation", async () => {
  const alice = await signup("val_alice");

  // Default scopes when omitted = tasks preset (read + tasks:write), no expiration.
  const def = await createToken(alice.c, "Default token");
  assert.deepEqual(def.token.scopes, ["read", "tasks:write"]);
  assert.equal(def.token.expiresAt, null);

  // `read` is always included and scopes are returned in canonical order without duplicates.
  const norm = await createToken(alice.c, "Normalized", { scopes: ["sharing", "tasks:write", "sharing"] });
  assert.deepEqual(norm.token.scopes, ["read", "tasks:write", "sharing"]);

  // Expiration in days (30, 90, null).
  const before30 = Date.now();
  const exp30 = await createToken(alice.c, "30d", { scopes: ["read"], expiresInDays: 30 });
  assert.ok(exp30.token.expiresAt !== null);
  assert.ok(exp30.token.expiresAt >= before30 + 30 * 86_400_000 - 1000);
  assert.ok(exp30.token.expiresAt <= Date.now() + 30 * 86_400_000 + 1000);

  const expNever = await createToken(alice.c, "never", { scopes: ["read"], expiresInDays: null });
  assert.equal(expNever.token.expiresAt, null);

  // Validation errors.
  assert.equal((await alice.c("POST", "/api/tokens", { name: "bad", scopes: "read" })).status, 400);
  assert.equal((await alice.c("POST", "/api/tokens", { name: "bad", scopes: ["admin"] })).status, 400);
  assert.equal((await alice.c("POST", "/api/tokens", { name: "bad", expiresInDays: 0 })).status, 400);
  assert.equal((await alice.c("POST", "/api/tokens", { name: "bad", expiresInDays: -1 })).status, 400);
  assert.equal((await alice.c("POST", "/api/tokens", { name: "bad", expiresInDays: 1.5 })).status, 400);
  assert.equal((await alice.c("POST", "/api/tokens", { name: "bad", expiresInDays: 5000 })).status, 400);
  assert.equal((await alice.c("POST", "/api/tokens", { name: "bad", expiresInDays: "30" })).status, 400);

  // Invalid Bearer token returns 401 with WWW-Authenticate: Bearer error="invalid_token".
  const invalid = await bearerFetch("a1_not_a_real_token", "GET", "/api/me");
  assert.equal(invalid.status, 401);
  assert.equal(invalid.headers.get("www-authenticate"), 'Bearer error="invalid_token"');

  // Revoking a token closes any active SSE stream opened with it.
  const streamTok = await createToken(alice.c, "SSE token", { scopes: ["read"] });
  const ctrl = new AbortController();
  const sse = await fetch(`${BASE}/api/events`, {
    headers: { Authorization: `Bearer ${streamTok.secret}` },
    signal: ctrl.signal,
  });
  assert.equal(sse.status, 200);
  let ended = false;
  const drain = (async () => {
    try {
      for await (const _chunk of sse.body!) {
        // consume until closed
      }
      ended = true;
    } catch {
      // aborted
    }
  })();
  assert.equal((await alice.c("DELETE", `/api/tokens/${streamTok.token.id}`)).status, 204);
  const deadline = Date.now() + 2000;
  while (!ended && Date.now() < deadline) await new Promise((r) => setTimeout(r, 15));
  ctrl.abort();
  await drain;
  assert.equal(ended, true, "revoking a token should close its active SSE stream");
});

test("expired API tokens are rejected with 401 and do not update lastUsedAt", async () => {
  const dir = mkdtempSync(join(tmpdir(), "a1-exp-"));
  const file = join(dir, "exp.db");
  try {
    const expSrv = await startServer(file);
    let expiredSecret = "";
    let expiredId = 0;
    try {
      const c = client(expSrv.base);
      assert.equal((await c("POST", "/api/signup", { username: "exp_alice", password: PW })).status, 200);
      const created = await c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", {
        name: "Soon expired",
        scopes: [...TOKEN_SCOPES],
        expiresInDays: 30,
      });
      assert.equal(created.status, 201);
      expiredSecret = created.body.secret;
      expiredId = created.body.token.id;
    } finally {
      await expSrv.stop();
    }

    // Backdate expires_at in SQLite so the token is already expired.
    const db = new DatabaseSync(file);
    const past = Date.now() - 60_000;
    const hash = createHash("sha256").update(expiredSecret).digest("hex");
    db.prepare("UPDATE api_tokens SET expires_at = ? WHERE id = ? AND token_hash = ?").run(past, expiredId, hash);
    db.close();

    const expSrv2 = await startServer(file);
    try {
      const res = await fetch(`${expSrv2.base}/api/me`, {
        headers: { Authorization: `Bearer ${expiredSecret}` },
      });
      assert.equal(res.status, 401);
      assert.equal(res.headers.get("www-authenticate"), 'Bearer error="invalid_token"');

      // Login via session and confirm the expired token is still listed with expiresAt in the past and lastUsedAt = null.
      const c = client(expSrv2.base);
      assert.equal((await c("POST", "/api/login", { username: "exp_alice", password: PW })).status, 200);
      const project = (await c<{ tokens: ApiToken[] }>("GET", "/api/tokens")).body.tokens;
      assert.equal(project.length, 1);
      assert.equal(project[0]!.id, expiredId);
      assert.equal(project[0]!.lastUsedAt, null);
      assert.equal(project[0]!.expiresAt, past);
    } finally {
      await expSrv2.stop();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("per-project token restrictions (allowedProjectIds) isolate REST state, writes, and live SSE events", async () => {
  const alice = await signup("projectscope_alice");
  const { body: projectB } = await alice.c<Project>("POST", "/api/projects", { name: "Private Project B" });
  const { body: taskA } = await alice.c<Task>("POST", `/api/projects/${alice.projectId}/tasks`, { title: "Task on A" });
  const { body: taskB } = await alice.c<Task>("POST", `/api/projects/${projectB.id}/tasks`, { title: "Secret on B" });

  // Validation: empty array or foreign project id rejected.
  assert.equal((await alice.c("POST", "/api/tokens", { name: "empty", allowedProjectIds: [] })).status, 400);
  assert.equal((await alice.c("POST", "/api/tokens", { name: "foreign", allowedProjectIds: [999999] })).status, 400);

  const scopedRes = await alice.c<{ token: ApiToken; secret: string }>("POST", "/api/tokens", {
    name: "Only Project A",
    scopes: [...TOKEN_SCOPE_PRESETS.full],
    allowedProjectIds: [alice.projectId],
  });
  assert.equal(scopedRes.status, 201);
  assert.deepEqual(scopedRes.body.token.allowedProjectIds, [alice.projectId]);
  const secret = scopedRes.body.secret;

  // GET /api/state only exposes Project A and its tasks.
  const snapRes = await bearerFetch(secret, "GET", "/api/state");
  assert.equal(snapRes.status, 200);
  const snap = (await snapRes.json()) as Snapshot;
  assert.deepEqual(snap.projects.map((l) => l.id), [alice.projectId]);
  assert.deepEqual(snap.tasks.map((t) => t.id), [taskA.id]);

  // Allowed project writes succeed; disallowed project writes return 404; creating new projects returns 403.
  assert.equal((await bearerFetch(secret, "PATCH", `/api/tasks/${taskA.id}`, { done: true })).status, 200);
  assert.equal((await bearerFetch(secret, "PATCH", `/api/tasks/${taskB.id}`, { done: true })).status, 404);
  assert.equal((await bearerFetch(secret, "POST", `/api/projects/${projectB.id}/tasks`, { title: "Leak" })).status, 404);
  assert.equal((await bearerFetch(secret, "POST", "/api/projects", { name: "New" })).status, 403);

  // SSE stream with restricted token receives Project A events and NEVER receives Project B events.
  const ctrl = new AbortController();
  const sse = await fetch(`${BASE}/api/events`, {
    headers: { Authorization: `Bearer ${secret}` },
    signal: ctrl.signal,
  });
  assert.equal(sse.status, 200);
  const chunks: string[] = [];
  const reader = (async () => {
    const dec = new TextDecoder();
    try {
      for await (const chunk of sse.body!) chunks.push(dec.decode(chunk, { stream: true }));
    } catch {
      // aborted
    }
  })();
  await alice.c("POST", `/api/projects/${projectB.id}/tasks`, { title: "HIDDEN_SECRET_B" });
  await alice.c("POST", `/api/projects/${alice.projectId}/tasks`, { title: "VISIBLE_TASK_A" });
  const deadline = Date.now() + 2000;
  while (!chunks.join("").includes("VISIBLE_TASK_A") && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15));
  }
  ctrl.abort();
  await reader;
  const fullStream = chunks.join("");
  assert.ok(fullStream.includes("VISIBLE_TASK_A"), "allowed project event should arrive");
  assert.ok(!fullStream.includes("HIDDEN_SECRET_B"), "disallowed project event must never leak over SSE");
});
