// Contract scenarios: sharing, notes, links, images, custom views and admin, with the bodies the Swift apps
// send (APIClient+More.swift, APIClient+Notes.swift, NoteComments.swift, Links.swift, Images.swift, Tags.swift, CustomViews.swift, Admin.swift).
import type { CustomView, Note, NoteComment, SavedLink, Task } from "../../shared/types.ts";
import type { ImageUpload } from "../../shared/images.ts";
import { saveLinkWithPreview } from "../helpers.ts";
import { bodyOf, makeSuperAdmin, signup, type Account, type Ctx } from "./context.ts";

/** Shares `projectId` with b (by username and by id), and has b come online and rename itself. */
export async function sharingScenarios(ctx: Ctx, a: Account, b: Account, projectId: number): Promise<void> {
  const { rec } = ctx;
  await rec.call(a.c, "GET /api/users?q=");
  await rec.call(a.c, `GET /api/users?q=${b.username}&excludeProject=${projectId}`);
  bodyOf(await rec.call(a.c, `POST /api/projects/${projectId}/members`, { username: b.username }), "add by username");
  bodyOf(await rec.call(a.c, `POST /api/projects/${a.projectId}/members`, { userId: b.id }), "add by id");
  await rec.call(a.c, `GET /api/projects/${projectId}/invite`);
  bodyOf(await rec.call(a.c, `POST /api/projects/${projectId}/invite`), "invite");
  await rec.call(a.c, `GET /api/projects/${projectId}/invite`);
  bodyOf(await rec.call(a.c, `DELETE /api/projects/${projectId}/invite`), "disable invite");
  bodyOf(await rec.call(b.c, "PATCH /api/me", { displayName: "Contract B" }), "b rename");
}

export async function leaveScenarios(ctx: Ctx, a: Account, b: Account): Promise<void> {
  bodyOf(await ctx.rec.call(a.c, `DELETE /api/projects/${a.projectId}/members/${b.id}`), "remove member");
}

export async function noteScenarios(ctx: Ctx, a: Account, projectId: number): Promise<void> {
  const { rec } = ctx;
  const note = bodyOf(await rec.call<Note>(a.c, "POST /api/notes", { projectId, title: "Contract note", body: "- [ ] Item" }), "note");
  await rec.call(a.c, "POST /api/notes", { projectId: null, title: "Private", body: "" });
  await rec.call(a.c, `GET /api/notes/${note.id}`);
  const meta = bodyOf(await rec.call<Note>(a.c, `PATCH /api/notes/${note.id}`, { title: "Renamed" }), "note title");
  await rec.call(a.c, `PATCH /api/notes/${note.id}`, { body: "Hello", baseRevision: meta.revision });
  await rec.call(a.c, "GET /api/notes/search?q=Hello&limit=30");
  // Comments beside the note (NoteComments.swift); the app anchors one by saving the body with its ^c id.
  const comment = bodyOf(await rec.call<NoteComment>(a.c, `POST /api/notes/${note.id}/comments`, { body: "Payload", clientOpId: "6f1c2d3e-0000-4000-8000-000000000001" }), "comment");
  await rec.call(a.c, `GET /api/notes/${note.id}/comments`);
  bodyOf(await rec.call(a.c, `PATCH /api/notes/${note.id}/comments/${comment.id}`, { body: "Edited payload" }), "edit comment");
  bodyOf(await rec.call(a.c, `DELETE /api/notes/${note.id}/comments/${comment.id}`), "delete comment");
  bodyOf(await rec.call(a.c, `POST /api/notes/${note.id}/comments/${comment.id}/restore`), "restore comment");
  bodyOf(await rec.call(a.c, `DELETE /api/notes/${note.id}`), "delete note");
  bodyOf(await rec.call(a.c, `POST /api/notes/${note.id}/restore`), "restore note");
}

export async function linkScenarios(ctx: Ctx, a: Account, projectId: number): Promise<void> {
  const { rec } = ctx;
  const link = bodyOf(await rec.call<SavedLink>(a.c, "POST /api/links", { url: "https://example.com/a", title: "Example", projectId }), "link");
  await rec.call(a.c, "POST /api/links", { url: "https://example.com/b" });
  // The note's links panel pins a link to it (Links.swift pinLink).
  const note = bodyOf(await rec.call<Note>(a.c, "POST /api/notes", { projectId, title: "Links note", body: "" }), "note for links");
  const pinned = bodyOf(await rec.call<SavedLink>(a.c, "POST /api/links", { url: "https://example.com/pinned", noteId: note.id }), "pinned link");
  bodyOf(await rec.call(a.c, `DELETE /api/links/${pinned.id}?pinnedTo=${note.id}`), "remove from the note's panel");
  bodyOf(await rec.call(a.c, `POST /api/links/${pinned.id}/restore`), "undo the panel removal");
  const pictured = await saveLinkWithPreview(a.c, projectId);
  await rec.call(a.c, "GET /api/links");
  await rec.fetchRaw(a.c, `/api/links/${pictured.id}/preview`);
  await rec.call(a.c, `PATCH /api/links/${link.id}`, { projectId: null });
  bodyOf(await rec.call(a.c, `DELETE /api/links/${link.id}`), "delete link");
  bodyOf(await rec.call(a.c, `POST /api/links/${link.id}/restore`), "restore link");
}

/** A picture saved from the share sheet: announced, uploaded to storage, confirmed; then edited, trashed and restored. */
export async function imageScenarios(ctx: Ctx, a: Account, projectId: number): Promise<void> {
  const { rec } = ctx;
  const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const announce = { contentType: "image/jpeg", bytes: bytes.length, width: 1200, height: 800 };
  const { image, upload, thumbnailUpload } = bodyOf(await rec.call<ImageUpload>(a.c, "POST /api/images", { ...announce, thumbnail: { bytes: bytes.length }, caption: "Living", sourceUrl: "https://example.com/a", projectId }), "image");
  await fetch(upload.url, { method: upload.method, headers: upload.headers, body: bytes });
  if (thumbnailUpload) await fetch(thumbnailUpload.url, { method: thumbnailUpload.method, headers: thumbnailUpload.headers, body: bytes });
  bodyOf(await rec.call(a.c, `POST /api/images/${image.id}/complete`), "complete image");
  await rec.call(a.c, "POST /api/images", announce);
  await rec.call(a.c, "GET /api/images");
  await rec.fetchRaw(a.c, `/api/images/${image.id}/file`);
  await rec.fetchRaw(a.c, `/api/images/${image.id}/thumbnail`);
  bodyOf(await rec.call(a.c, "POST /api/image-board/move", { projectId, images: [{ id: image.id, x: 300, y: 40 }] }), "move on the board");
  bodyOf(await rec.call(a.c, "POST /api/image-board/arrange", { projectId }), "tidy the board");
  await rec.call(a.c, `PATCH /api/images/${image.id}`, { caption: null });
  await rec.call(a.c, `PATCH /api/images/${image.id}`, { projectId: null });
  bodyOf(await rec.call(a.c, `DELETE /api/images/${image.id}`), "delete image");
  bodyOf(await rec.call(a.c, `POST /api/images/${image.id}/restore`), "restore image");
}

/** Tags on a task, a note and a link, suggestions, and tag colors in a project and on private items (Tags.swift). */
export async function tagScenarios(ctx: Ctx, a: Account, projectId: number): Promise<void> {
  const { rec } = ctx;
  const task = bodyOf(await rec.call<Task>(a.c, `POST /api/projects/${projectId}/tasks`, { title: "Tagged", tags: ["Viaje"], clientOpId: "contract-tagged" }), "tagged task");
  bodyOf(await rec.call(a.c, `PATCH /api/tasks/${task.id}/tags`, { tag: "Urgente", action: "add" }), "tag task");
  bodyOf(await rec.call(a.c, `PATCH /api/tasks/${task.id}/tags`, { tag: "Urgente", action: "remove" }), "untag task");
  const note = bodyOf(await rec.call<Note>(a.c, "POST /api/notes", { projectId: null, title: "Tagged note", body: "" }), "note to tag");
  bodyOf(await rec.call(a.c, `PATCH /api/notes/${note.id}/tags`, { tag: "Ideas", action: "add" }), "tag note");
  const link = bodyOf(await rec.call<SavedLink>(a.c, "POST /api/links", { url: "https://example.com/tagged", projectId, tags: ["Viaje"] }), "tagged link");
  bodyOf(await rec.call(a.c, `PATCH /api/links/${link.id}/tags`, { tag: "Leer", action: "add" }), "tag link");
  await rec.call(a.c, `GET /api/tag-suggestions?projectId=${projectId}`);
  await rec.call(a.c, "GET /api/tag-suggestions");
  bodyOf(await rec.call(a.c, `PATCH /api/projects/${projectId}/tag-colors`, { tag: "Viaje", color: "green" }), "project tag color");
  bodyOf(await rec.call(a.c, "PATCH /api/me/tag-colors", { tag: "Ideas", color: "blue" }), "private tag color");
  bodyOf(await rec.call(a.c, "PATCH /api/me/tag-colors", { tag: "Ideas", color: null }), "reset private tag color");
}

export async function viewScenarios(ctx: Ctx, a: Account, projectId: number): Promise<void> {
  const { rec } = ctx;
  const view = bodyOf(await rec.call<CustomView>(a.c, "POST /api/views", { name: "Contract view", icon: "⭐", cover: "sunset", projectIds: [projectId] }), "view");
  const other = bodyOf(await rec.call<CustomView>(a.c, "POST /api/views", { name: "Plain", projectIds: [a.projectId] }), "plain view");
  await rec.call(a.c, "GET /api/views");
  await rec.call(a.c, `PATCH /api/views/${view.id}`, { name: "Renamed", icon: null, cover: null, projectIds: [projectId, a.projectId] });
  bodyOf(await rec.call(a.c, "PATCH /api/views/order", { viewIds: [other.id, view.id] }), "order views");
  bodyOf(await rec.call(a.c, `DELETE /api/views/${view.id}`), "delete view");
}

export async function adminScenarios(ctx: Ctx, a: Account): Promise<void> {
  const { rec } = ctx;
  makeSuperAdmin(ctx, a.id);
  const target = await signup(ctx, "contract_d");
  await rec.call(a.c, "GET /api/admin/summary?days=30");
  await rec.call(a.c, "GET /api/admin/users?q=&filter=all&page=0");
  bodyOf(await rec.call(a.c, `POST /api/admin/users/${target.id}`, { action: "suspend" }), "suspend");
  await rec.call(a.c, "GET /api/admin/audit?page=0");
}
