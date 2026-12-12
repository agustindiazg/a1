import { isOneOf } from "../../shared/decode.ts";
import type { Project, ProjectPrefs, ServerEvents } from "../../shared/types.ts";
import { db, tx } from "../db.ts";
import { HttpError, json, readJson } from "../http.ts";
import { isProjectAllowed, requireCan } from "../permissions.ts";
import {
  COMPLETED_MODES,
  prefsFrom,
  projectFieldSets,
  rotateInviteLink,
  touchesProjectFields,
  type ProjectPreferences,
} from "../projects.ts";
import { route, requireScope, type SessionUser } from "../router.ts";
import { parseInvitePolicy } from "../validation.ts";

type Projects = {
  createProjectFor(user: SessionUser, raw: { name: unknown; description: unknown }): Project;
  getProject(id: number, userId?: number): Project;
  memberIds(id: number): number[];
  broadcast(id: number, type: "project", data: ServerEvents["project"]): void;
  sendTo<K extends "projects-order" | "project-removed" | "project-seen">(
    ids: number[],
    type: K,
    data: ServerEvents[K],
  ): void;
  prefsOf(userId: number, projectId: number): ProjectPrefs;
  writeProjectPrefs(userId: number, projectId: number, prefs: ProjectPreferences): ProjectPrefs;
};

const markSeen = db.prepare("UPDATE project_members SET last_seen_at = ? WHERE project_id = ? AND user_id = ?");

export function registerProjectRoutes(projects: Projects): void {
  route(
    "POST",
    "/api/projects",
    async (req, res, { user }) => {
      const body = await readJson(req);
      json(res, 201, projects.createProjectFor(user, { name: body["name"], description: body["description"] }));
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
      const members = projects.memberIds(id);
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
      requireCan(user, id, touchesProjectFields(body) ? "edit-settings" : "view");
      if (body["invitePolicy"] !== undefined) {
        requireScope(user, "sharing");
        requireCan(user, id, "set-invite-policy");
      }
      const { sets, values } = projectFieldSets(body);
      let rotateInvite = false;
      if (body["invitePolicy"] !== undefined) {
        const policy = parseInvitePolicy(body["invitePolicy"]);
        sets.push("invite_policy = ?");
        values.push(policy);
        // Members could read the link until now; a new one makes the old copies stop working.
        rotateInvite = policy === "owner" && projects.getProject(id).invitePolicy !== "owner";
      }
      if (sets.length > 0) {
        tx(() => {
          db.prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
          if (rotateInvite) rotateInviteLink(id, user.id, true);
        });
      }
      const project = projects.getProject(id, user.id);
      if (sets.length > 0) projects.broadcast(id, "project", { project: projects.getProject(id) });
      json(res, 200, project);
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
      const current = projects.prefsOf(user.id, projectId);

      const next: ProjectPreferences = {
        completed: current.completed ?? null,
        muted: Boolean(current.muted),
        archived: Boolean(current.archived),
        push: Boolean(current.push),
      };
      let changed = false;
      if (body["completed"] !== undefined) {
        const value = body["completed"];
        if (value !== null && !isOneOf(COMPLETED_MODES, value)) {
          throw new HttpError(400, `completed must be one of: ${COMPLETED_MODES.join(", ")}, or null`);
        }
        next.completed = value;
        changed = true;
      }

      for (const key of ["muted", "archived", "push"] as const) {
        const value = body[key];
        if (value === undefined) continue;
        if (typeof value !== "boolean") throw new HttpError(400, key + " must be a boolean");
        next[key] = value;
        changed = true;
      }
      json(res, 200, changed ? projects.writeProjectPrefs(user.id, projectId, next) : prefsFrom(next));
    },
    { scope: "projects:write" },
  );
}
