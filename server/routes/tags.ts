import type { TagColors } from "../../shared/tags.ts";
import { parseOptionalId } from "../validation.ts";
import { HttpError, json, readJson } from "../http.ts";
import { route, type SessionUser } from "../router.ts";

export type TagEntity = "tasks" | "notes" | "links";

type TagRoutes = {
  tagsInUse(user: SessionUser, projectId: number | null): string[];
  changeTags(user: SessionUser, entity: TagEntity, id: number, change: { add?: unknown; remove?: unknown }): string[];
  setTagColor(user: SessionUser, projectId: number | null, tag: unknown, color: unknown): TagColors;
};

export function registerTagRoutes(tags: TagRoutes): void {
  route(
    "GET",
    "/api/tag-suggestions",
    (_req, res, { user, query }) => {
      const projectId = parseOptionalId(query.has("projectId") ? Number(query.get("projectId")) : null, "projectId");
      json(res, 200, tags.tagsInUse(user, projectId), { "Cache-Control": "no-store" });
    },
    { scope: "read" },
  );

  // One label at a time from the apps ({ tag, action }); several at once with { add, remove }.
  const TAG_ROUTE_SCOPES = { tasks: "tasks:write", notes: "notes:write", links: "notes:write" } as const;
  for (const entity of ["tasks", "notes", "links"] as const) {
    route(
      "PATCH",
      `/api/${entity}/:id/tags`,
      async (req, res, { user, params }) => {
        const body = await readJson(req);
        let change: { add?: unknown; remove?: unknown };
        if (body["action"] !== undefined) {
          if (body["action"] !== "add" && body["action"] !== "remove") throw new HttpError(400, "Invalid tag action");
          change = { [body["action"]]: [body["tag"]] };
        } else {
          change = { add: body["add"], remove: body["remove"] };
        }
        json(res, 200, { tags: tags.changeTags(user, entity, Number(params["id"]), change) });
      },
      { scope: TAG_ROUTE_SCOPES[entity] },
    );
  }

  // A tag's color, like a project's, is a setting of the place it's used in.
  route(
    "PATCH",
    "/api/projects/:id/tag-colors",
    async (req, res, { user, params }) => {
      const body = await readJson(req);
      json(res, 200, { tagColors: tags.setTagColor(user, Number(params["id"]), body["tag"], body["color"]) });
    },
    { scope: "projects:write" },
  );

  route(
    "PATCH",
    "/api/me/tag-colors",
    async (req, res, { user }) => {
      const body = await readJson(req);
      json(res, 200, { tagColors: tags.setTagColor(user, null, body["tag"], body["color"]) });
    },
    { scope: "projects:write" },
  );
}
