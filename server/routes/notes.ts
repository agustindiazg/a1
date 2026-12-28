import type { Note, NoteRevision, NoteRevisionInfo, NoteSearchResult } from "../../shared/types.ts";
import type { NoteRow } from "../db.ts";
import type { NoteChange, NoteCreateInput } from "../notes.ts";
import {
  parseIcon,
  parseNoteEdits,
  parseNoteMarkdown,
  parseNoteTitle,
  parseOptionalId,
  parseTags,
  text,
} from "../validation.ts";
import { HttpError, json, readJson } from "../http.ts";
import { route, type SessionUser } from "../router.ts";

/** JSON requests that carry a whole note body (256 KB of UTF-8 can take a lot more once escaped). */
export const NOTE_REQUEST_MAX_CHARS = 1_200_000;

type NoteRoutes = {
  createTaggedNote(user: SessionUser, input: NoteCreateInput, tags: string[]): NoteRow;
  searchNotes(user: SessionUser, query: string, limit: number): NoteSearchResult[];
  requireNote(user: SessionUser, id: number, need: "view" | "edit"): NoteRow;
  updateNote(user: SessionUser, existing: NoteRow, change: NoteChange): NoteRow;
  deleteNote(user: SessionUser, id: number): void;
  restoreNote(user: SessionUser, id: number): NoteRow;
  noteRevisions(user: SessionUser, id: number): NoteRevisionInfo[];
  noteRevision(user: SessionUser, id: number, revision: number): NoteRevision;
  revertNote(user: SessionUser, id: number, revision: number): NoteRow;
  toNote(row: NoteRow): Note;
};

function parseNoteChange(body: Record<string, unknown>): NoteChange {
  const change: NoteChange = {};
  if (body["title"] !== undefined) change.title = parseNoteTitle(body["title"]);
  if (body["icon"] !== undefined) change.icon = parseIcon(body["icon"]);
  if (body["body"] !== undefined) change.body = parseNoteMarkdown(body["body"], "body");
  if (body["edits"] !== undefined) change.edits = parseNoteEdits(body["edits"]);
  if (body["append"] !== undefined) change.append = parseAppend(body);
  if (body["baseRevision"] !== undefined) change.baseRevision = revisionNumber(body["baseRevision"], "baseRevision");
  if (body["projectId"] !== undefined) change.projectId = parseOptionalId(body["projectId"], "projectId");
  if (body["parentId"] !== undefined) change.parentId = parseOptionalId(body["parentId"], "parentId");
  return change;
}

function parseAppend(body: Record<string, unknown>) {
  const afterHeading = body["afterHeading"] === undefined ? undefined : text(body["afterHeading"], "afterHeading", 300);
  return {
    markdown: parseNoteMarkdown(body["append"], "append"),
    ...(afterHeading !== undefined ? { afterHeading } : {}),
  };
}

function revisionNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) throw new HttpError(400, field + " must be an integer");
  return value;
}

export function registerNoteRoutes(notes: NoteRoutes): void {
  route(
    "POST",
    "/api/notes",
    async (req, res, { user }) => {
      const body = await readJson(req);
      const tags = parseTags(body["tags"]);
      const row = notes.createTaggedNote(
        user,
        {
          projectId: parseOptionalId(body["projectId"], "projectId"),
          title: parseNoteTitle(body["title"]),
          icon: body["icon"] === undefined ? null : parseIcon(body["icon"]),
          body: body["body"] === undefined ? "" : parseNoteMarkdown(body["body"], "body"),
          parentId: parseOptionalId(body["parentId"], "parentId"),
        },
        tags,
      );
      json(res, 201, notes.toNote(row));
    },
    { scope: "notes:write", maxBody: NOTE_REQUEST_MAX_CHARS },
  );

  route(
    "GET",
    "/api/notes/search",
    (_req, res, { user, query }) => {
      const limit = Math.min(50, Math.max(1, Number(query.get("limit")) || 20));
      json(res, 200, notes.searchNotes(user, query.get("q") ?? "", limit));
    },
    { scope: "read" },
  );

  route(
    "GET",
    "/api/notes/:id",
    (_req, res, { user, params }) => {
      json(res, 200, notes.toNote(notes.requireNote(user, Number(params["id"]), "view")));
    },
    { scope: "read" },
  );

  route(
    "PATCH",
    "/api/notes/:id",
    async (req, res, { user, params }) => {
      const body = await readJson(req);
      const existing = notes.requireNote(user, Number(params["id"]), "edit");
      const change = parseNoteChange(body);
      json(res, 200, notes.toNote(notes.updateNote(user, existing, change)));
    },
    { scope: "notes:write", maxBody: NOTE_REQUEST_MAX_CHARS },
  );

  route(
    "DELETE",
    "/api/notes/:id",
    (_req, res, { user, params }) => {
      notes.deleteNote(user, Number(params["id"]));
      json(res, 204);
    },
    { scope: "notes:write" },
  );

  route(
    "POST",
    "/api/notes/:id/restore",
    (_req, res, { user, params }) => {
      json(res, 200, notes.toNote(notes.restoreNote(user, Number(params["id"]))));
    },
    { scope: "notes:write" },
  );

  registerRevisionRoutes(notes);
}

function registerRevisionRoutes(notes: NoteRoutes): void {
  route(
    "GET",
    "/api/notes/:id/revisions",
    (_req, res, { user, params }) => {
      json(res, 200, notes.noteRevisions(user, Number(params["id"])));
    },
    { scope: "read" },
  );

  route(
    "GET",
    "/api/notes/:id/revisions/:revision",
    (_req, res, { user, params }) => {
      json(res, 200, notes.noteRevision(user, Number(params["id"]), Number(params["revision"])));
    },
    { scope: "read" },
  );

  route(
    "POST",
    "/api/notes/:id/revert",
    async (req, res, { user, params }) => {
      const body = await readJson(req);
      const revision = revisionNumber(body["revision"], "revision");
      json(res, 200, notes.toNote(notes.revertNote(user, Number(params["id"]), revision)));
    },
    { scope: "notes:write" },
  );
}
