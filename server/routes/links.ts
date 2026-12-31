import type { SavedLink } from "../../shared/types.ts";
import { parseOptionalId, parseTags } from "../validation.ts";
import { HttpError, json, readJson, redirectToFile } from "../http.ts";
import { route, type SessionUser } from "../router.ts";

export type LinkChange = { projectId?: number | null; title?: unknown; url?: unknown };

type LinkRoutes = {
  list(user: SessionUser): SavedLink[];
  save(
    user: SessionUser,
    input: { url: unknown; title: unknown; projectId: number | null; noteId: number | null; tags: string[] },
  ): SavedLink;
  change(user: SessionUser, id: number, change: LinkChange): SavedLink;
  trash(user: SessionUser, id: number, pinnedTo: number | null): void;
  restore(user: SessionUser, id: number): SavedLink;
  /** `previewId`: 404 unless it is still that one. */
  previewUrl(user: SessionUser, id: number, previewId: number | null): string;
};

export function registerLinkRoutes(links: LinkRoutes): void {
  route(
    "GET",
    "/api/links",
    (_req, res, { user }) => {
      json(res, 200, links.list(user), { "Cache-Control": "no-store" });
    },
    { scope: "read" },
  );

  route(
    "POST",
    "/api/links",
    async (req, res, { user }) => {
      const body = await readJson(req);
      const link = links.save(user, {
        url: body["url"],
        title: body["title"],
        projectId: parseOptionalId(body["projectId"], "projectId"),
        noteId: parseOptionalId(body["noteId"], "noteId"),
        tags: parseTags(body["tags"]),
      });
      json(res, 201, link);
    },
    { scope: "notes:write" },
  );

  route(
    "PATCH",
    "/api/links/:id",
    async (req, res, { user, params }) => {
      const body = await readJson(req);
      const change: LinkChange = {};
      if (body["projectId"] !== undefined) change.projectId = parseOptionalId(body["projectId"], "projectId");
      if (body["title"] !== undefined) change.title = body["title"];
      if (body["url"] !== undefined) change.url = body["url"];
      if (Object.keys(change).length === 0) throw new HttpError(400, "Send projectId, title or url");
      json(res, 200, links.change(user, Number(params["id"]), change));
    },
    { scope: "notes:write" },
  );

  route(
    "DELETE",
    "/api/links/:id",
    (_req, res, { user, params, query }) => {
      const pinnedTo = parseOptionalId(query.has("pinnedTo") ? Number(query.get("pinnedTo")) : null, "pinnedTo");
      links.trash(user, Number(params["id"]), pinnedTo);
      json(res, 200, { ok: true });
    },
    { scope: "notes:write" },
  );

  route(
    "GET",
    "/api/links/:id/preview",
    (_req, res, { user, params, query }) => redirectToFile(res, links.previewUrl(user, Number(params["id"]), query.has("v") ? Number(query.get("v")) : null)),
    { scope: "read" },
  );

  route(
    "POST",
    "/api/links/:id/restore",
    (_req, res, { user, params }) => {
      json(res, 200, links.restore(user, Number(params["id"])));
    },
    { scope: "notes:write" },
  );
}
