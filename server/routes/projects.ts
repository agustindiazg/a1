import type { ServerEvents } from "../../shared/types.ts";
import { db, tx } from "../db.ts";
import { HttpError, json, readJson } from "../http.ts";
import { isProjectAllowed, requireCan } from "../permissions.ts";
import { memberIds, type ProjectService } from "../projects.ts";
import { route, requireScope } from "../router.ts";

type Projects = {
  service: ProjectService;
  sendTo<K extends "projects-order" | "project-removed" | "project-seen">(
    ids: number[],
    type: K,
    data: ServerEvents[K],
  ): void;
};

const markSeen = db.prepare("UPDATE project_members SET last_seen_at = ? WHERE project_id = ? AND user_id = ?");

export function registerProjectRoutes(projects: Projects): void {
  route(
    "POST",
    "/api/projects",
    async (req, res, { user }) => {
      const body = await readJson(req);
      json(res, 201, projects.service.create(user, { name: body["name"], description: body["description"] }));
    },
    { scope: "projects:write" },
  );

  route(
    "PATCH",
    "/api/projects/order",
    async (req, res, { user }) => {
      const body = await readJson(req);
      if (!Array.isArray(body["projectIds"]) || body["projectIds"].length === 0)
        throw new HttpError(400, "projectIds array is required");
      const ids = body["projectIds"].map(Number);
      if (ids.some((id) => !Number.isInteger(id))) throw new HttpError(400, "Invalid projectId");
      if (ids.some((id) => !isProjectAllowed(user, id))) {
        throw new HttpError(403, "This token is restricted to specific projects");
      }
      const update = db.prepare("UPDATE project_members SET position = ? WHERE project_id = ? AND user_id = ?");
      tx(() => {
        ids.forEach((id, i) => {
          update.run((i + 1) * 1024, id, user.id);
        });
      });
      projects.sendTo([user.id], "projects-order", { projectIds: ids });
      json(res, 200, { ok: true });
    },
    { scope: "projects:write" },
  );

  route(
    "DELETE",
    "/api/projects/:id",
    (_req, res, { user, params }) => {
      const id = Number(params["id"]);
      requireCan(user, id, "delete-project");
      const members = memberIds(id);
      db.prepare("DELETE FROM projects WHERE id = ?").run(id);
      projects.sendTo(members, "project-removed", { projectId: id });
      json(res, 204);
    },
    { scope: "projects:write" },
  );

  registerProjectSettings(projects);
  registerProjectPreferences(projects);
}

function registerProjectSettings(projects: Projects): void {
  // ProjectUpdate: every field optional. Permissions first, then every value is validated, then one write.
  route(
    "PATCH",
    "/api/projects/:id",
    async (req, res, { user, params }) => {
      const id = Number(params["id"]);
      const body = await readJson(req);

      const value = body["invitePolicy"];
      const invite = value === undefined ? undefined : { value, requireSharing: () => requireScope(user, "sharing") };
      json(res, 200, projects.service.update(user, id, body, invite));
    },
    { scope: "projects:write" },
  );
}

function registerProjectPreferences(projects: Projects): void {
  route(
    "POST",
    "/api/projects/:id/seen",
    (_req, res, { user, params }) => {
      const projectId = Number(params["id"]);
      requireCan(user, projectId, "view");
      const lastSeenAt = Date.now();
      markSeen.run(lastSeenAt, projectId, user.id);
      projects.sendTo([user.id], "project-seen", { projectId, lastSeenAt });
      json(res, 200, { lastSeenAt });
    },
    { scope: "projects:write" },
  );

  route(
    "PATCH",
    "/api/projects/:id/prefs",
    async (req, res, { user, params }) => {
      const projectId = Number(params["id"]);
      requireCan(user, projectId, "view");
      const body = await readJson(req);
      json(res, 200, projects.service.updatePreferences(user, projectId, body));
    },
    { scope: "projects:write" },
  );
}
