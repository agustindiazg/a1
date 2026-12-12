import type { IncomingMessage } from "node:http";
import type { InvitePreview, Project, ServerEvents, Task } from "../../shared/types.ts";
import { db, isProjectMember, one, tx, type TaskRow, type UserRow } from "../db.ts";
import { HttpError, json, readJson } from "../http.ts";
import { can, requireCan } from "../permissions.ts";
import { inviteTokenFor, rotateInviteLink } from "../projects.ts";
import { publicRoute, route, type SessionUser } from "../router.ts";
import { text } from "../validation.ts";

type Sharing = {
  currentUser(req: IncomingMessage): SessionUser | null;
  findUser(idOrName: number | string): UserRow | undefined;
  shareProjectWith(user: SessionUser, projectId: number, invitee: UserRow): Project;
  addProjectMember(projectId: number, userId: number): void;
  transferOwnership(projectId: number, nextOwnerId: number): void;
  removeMember(projectId: number, userId: number): TaskRow[];
  getProject(id: number, userId?: number): Project;
  tasksOf(projectId: number): Task[];
  sendTo<K extends "project" | "project-removed">(ids: number[], type: K, data: ServerEvents[K]): void;
  broadcast(id: number, type: "project", data: ServerEvents["project"]): void;
  broadcastTaskRows(id: number, rows: TaskRow[]): void;
};

const q = {
  inviteByToken: db.prepare(`
    SELECT i.project_id, i.token, l.name AS project_name, u.username AS owner_username,
      (SELECT COUNT(*) FROM project_members WHERE project_id = l.id) AS member_count
    FROM project_invites i
    JOIN projects l ON l.id = i.project_id
    JOIN users u ON u.id = l.owner_id
    WHERE i.token = ?`),
  deleteInvite: db.prepare("DELETE FROM project_invites WHERE project_id = ?"),
};

type Invite = { project_id: number; token: string; project_name: string; owner_username: string; member_count: number };

function getInvite(token: string | undefined): Invite {
  const row = token ? one<Invite>(q.inviteByToken, token) : undefined;
  if (!row) throw new HttpError(404, "This invite link is invalid or has been disabled");
  return row;
}

function newOwner(projectId: number, current: number, candidate: unknown): number {
  const id = Number(candidate);
  if (!Number.isInteger(id) || id === current || !isProjectMember(projectId, id)) {
    throw new HttpError(400, "New owner must be another member of this project");
  }
  return id;
}

export function registerSharingRoutes(sharing: Sharing): void {
  route(
    "POST",
    "/api/projects/:id/members",
    async (req, res, { user, params }) => {
      const id = Number(params["id"]);
      requireCan(user, id, "invite");
      // Prefer `userId`: usernames can change, so a name picked from search a moment ago could
      // belong to someone else by now. `username` stays for typed names and API clients.
      const body = await readJson(req);
      let invitee: UserRow | undefined;
      if (body["userId"] !== undefined) {
        if (typeof body["userId"] !== "number" || !Number.isInteger(body["userId"]))
          throw new HttpError(400, "userId must be an integer");
        invitee = sharing.findUser(body["userId"]);
        if (!invitee) throw new HttpError(404, "That person no longer exists");
      } else {
        const username = text(body["username"], "Username", 32);
        invitee = sharing.findUser(username);
        if (!invitee) throw new HttpError(404, `No user named "${username}"`);
      }
      json(res, 200, sharing.shareProjectWith(user, id, invitee));
    },
    { scope: "sharing" },
  );

  route(
    "GET",
    "/api/projects/:id/invite",
    (_req, res, { user, params }) => {
      json(res, 200, { token: inviteTokenFor(user, Number(params["id"])) });
    },
    { scope: "sharing" },
  );

  route(
    "POST",
    "/api/projects/:id/invite",
    (_req, res, { user, params }) => {
      const id = Number(params["id"]);
      requireCan(user, id, "manage-invite-links");
      const token = rotateInviteLink(id, user.id);
      json(res, 200, { token });
    },
    { scope: "sharing" },
  );

  route(
    "DELETE",
    "/api/projects/:id/invite",
    (_req, res, { user, params }) => {
      const id = Number(params["id"]);
      requireCan(user, id, "manage-invite-links");
      q.deleteInvite.run(id);
      json(res, 204);
    },
    { scope: "sharing" },
  );

  registerInviteRoutes(sharing);
  registerMembershipRoutes(sharing);
}

function registerInviteRoutes(sharing: Sharing): void {
  publicRoute("GET", "/api/invites/:token", (req, res, { params }) => {
    const row = getInvite(params["token"]);
    const user = sharing.currentUser(req);
    const alreadyMember = user ? isProjectMember(row.project_id, user.id) : false;
    const preview: InvitePreview = {
      token: row.token,
      projectName: row.project_name,
      ownerUsername: row.owner_username,
      memberCount: row.member_count,
      alreadyMember,
      ...(alreadyMember ? { projectId: row.project_id } : {}),
    };
    json(res, 200, preview);
  });

  route(
    "POST",
    "/api/invites/:token/join",
    (_req, res, { user, params }) => {
      if (user.allowedProjectIds !== null) {
        throw new HttpError(403, "This token is restricted to specific projects");
      }
      const row = getInvite(params["token"]);
      const already = isProjectMember(row.project_id, user.id);
      if (!already) sharing.addProjectMember(row.project_id, user.id);
      const project = sharing.getProject(row.project_id, user.id);
      if (!already) {
        sharing.broadcast(row.project_id, "project", { project });
        sharing.sendTo([user.id], "project", { project, tasks: sharing.tasksOf(row.project_id) });
      }
      json(res, 200, { project });
    },
    { scope: "sharing" },
  );
}

function registerMembershipRoutes(sharing: Sharing): void {
  route(
    "PATCH",
    "/api/projects/:id/owner",
    async (req, res, { user, params }) => {
      const id = Number(params["id"]);
      requireCan(user, id, "transfer-ownership");
      const nextOwnerId = newOwner(id, user.id, (await readJson(req))["userId"]);
      sharing.transferOwnership(id, nextOwnerId);
      const project = sharing.getProject(id);
      sharing.broadcast(id, "project", { project });
      json(res, 200, project);
    },
    { scope: "sharing" },
  );

  route(
    "DELETE",
    "/api/projects/:id/members/:userId",
    (_req, res, { user, params, query }) => {
      const id = Number(params["id"]);
      const target = Number(params["userId"]);
      const { ownerId } = requireCan(user, id, "view");
      const transferParam = query.get("transferTo");
      let successor: number | null = null;
      if (target === ownerId) {
        if (!transferParam || !can(user, id, "transfer-ownership")) {
          throw new HttpError(400, "The owner can't leave their own project without transferring ownership");
        }
        successor = newOwner(id, ownerId, transferParam);
      } else if (target !== user.id) {
        requireCan(user, id, "remove-member");
      }
      const clearedTasks = tx(() => {
        if (successor !== null) sharing.transferOwnership(id, successor);
        return sharing.removeMember(id, target);
      });
      sharing.sendTo([target], "project-removed", { projectId: id });
      sharing.broadcast(id, "project", { project: sharing.getProject(id) });
      sharing.broadcastTaskRows(id, clearedTasks);
      json(res, 204);
    },
    { scope: "sharing" },
  );
}
