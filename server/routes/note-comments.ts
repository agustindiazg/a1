import type { NoteComment } from "../../shared/types.ts";
import { json, readJson } from "../http.ts";
import { route, type SessionUser } from "../router.ts";
import { clientOpIdOf } from "../task-ops.ts";
import { parseNoteCommentBody } from "../validation.ts";
import { NOTE_REQUEST_MAX_CHARS } from "./notes.ts";

type NoteCommentRoutes = {
  list(user: SessionUser, noteId: number): NoteComment[];
  create(
    user: SessionUser,
    noteId: number,
    input: { body: string; clientOpId: string | null },
  ): { comment: NoteComment; created: boolean };
  change(user: SessionUser, noteId: number, id: number, body: string): NoteComment;
  trash(user: SessionUser, noteId: number, id: number): void;
  restore(user: SessionUser, noteId: number, id: number): NoteComment;
};

/** A note's comments (see NoteComment in shared/types.ts). Each one is addressed under its note. */
export function registerNoteCommentRoutes(comments: NoteCommentRoutes): void {
  route(
    "GET",
    "/api/notes/:id/comments",
    (_req, res, { user, params }) => {
      json(res, 200, comments.list(user, Number(params["id"])), { "Cache-Control": "no-store" });
    },
    { scope: "read" },
  );

  route(
    "POST",
    "/api/notes/:id/comments",
    async (req, res, { user, params }) => {
      const body = await readJson(req);
      const { comment, created } = comments.create(user, Number(params["id"]), {
        body: parseNoteCommentBody(body["body"], "body"),
        clientOpId: clientOpIdOf(body),
      });
      json(res, created ? 201 : 200, comment);
    },
    { scope: "notes:write", maxBody: NOTE_REQUEST_MAX_CHARS },
  );

  route(
    "PATCH",
    "/api/notes/:id/comments/:commentId",
    async (req, res, { user, params }) => {
      const body = await readJson(req);
      json(
        res,
        200,
        comments.change(
          user,
          Number(params["id"]),
          Number(params["commentId"]),
          parseNoteCommentBody(body["body"], "body"),
        ),
      );
    },
    { scope: "notes:write", maxBody: NOTE_REQUEST_MAX_CHARS },
  );

  route(
    "DELETE",
    "/api/notes/:id/comments/:commentId",
    (_req, res, { user, params }) => {
      comments.trash(user, Number(params["id"]), Number(params["commentId"]));
      json(res, 200, { ok: true });
    },
    { scope: "notes:write" },
  );

  route(
    "POST",
    "/api/notes/:id/comments/:commentId/restore",
    (_req, res, { user, params }) => {
      json(res, 200, comments.restore(user, Number(params["id"]), Number(params["commentId"])));
    },
    { scope: "notes:write" },
  );
}
