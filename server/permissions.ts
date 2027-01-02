import { isOneOf } from "../shared/decode.ts";
import type { InvitePolicy } from "../shared/types.ts";
import { db, one } from "./db.ts";
import { HttpError } from "./http.ts";

const accessByMember = db.prepare(`
    SELECT m.role, l.owner_id, l.invite_policy FROM project_members m JOIN projects l ON l.id = m.project_id
    WHERE m.project_id = ? AND m.user_id = ?`);

export function isProjectAllowed(user: { allowedProjectIds?: ReadonlySet<number> | null }, projectId: number): boolean {
  return !user.allowedProjectIds || user.allowedProjectIds.has(projectId);
}

/** Everything a user may do to a project. Routes ask for one of these instead of checking roles themselves. */
export type ProjectAction =
  | "view" // see the project, its tasks and its invite link; per-user state (prefs, seen); leave it
  | "edit-tasks" // add, edit, move, delete, restore tasks
  | "edit-notes" // create, edit, move, delete, restore the project's notes
  | "edit-links" // create, move, delete the project's links
  | "edit-images" // save, edit, move, delete, restore the project's images
  | "edit-settings" // rename, icon, color, cover
  | "invite" // add people by username (POST /members); depends on the project's invitePolicy
  | "manage-invite-links" // create, rotate or disable the invite link
  | "remove-member" // remove someone other than yourself
  | "transfer-ownership"
  | "delete-project"
  | "set-invite-policy";

/**
 * A member's effective role. "owner" comes from projects.owner_id (never stored in project_members.role);
 * everyone else has their stored project_members.role, which is "member" for everyone today.
 *
 * Adding a role (say "viewer"): write it to project_members.role, add it to StoredRole, and give it a
 * line in each action of ROLE_ALLOWS below (e.g. viewer: view only). Routes don't change. A role this
 * server doesn't know (a newer version wrote it) gets UNKNOWN_ROLE: view only, never more.
 */
type StoredRole = "member";
type ProjectRole = "owner" | StoredRole;
const STORED_ROLES = ["member"] as const satisfies readonly StoredRole[];

type ProjectAccess = { role: ProjectRole | "unknown"; ownerId: number; invitePolicy: InvitePolicy };

const ROLE_ALLOWS: Record<ProjectAction, (a: ProjectAccess) => boolean> = {
  view: () => true,
  "edit-tasks": (a) => a.role === "owner" || a.role === "member",
  "edit-notes": (a) => a.role === "owner" || a.role === "member",
  "edit-links": (a) => a.role === "owner" || a.role === "member",
  "edit-images": (a) => a.role === "owner" || a.role === "member",
  "edit-settings": (a) => a.role === "owner" || a.role === "member",
  invite: (a) => a.role === "owner" || (a.role === "member" && a.invitePolicy === "members"),
  "manage-invite-links": (a) => a.role === "owner",
  "remove-member": (a) => a.role === "owner",
  "transfer-ownership": (a) => a.role === "owner",
  "delete-project": (a) => a.role === "owner",
  "set-invite-policy": (a) => a.role === "owner",
};

/** What a member who lacks the right is told (403). The owner-only ones keep their pre-Phase-3 wording. */
export const DENIED: Record<ProjectAction, string> = {
  view: "You can't view this project",
  "edit-tasks": "You can't edit tasks in this project",
  "edit-notes": "You can't edit notes in this project",
  "edit-links": "You can't edit links in this project",
  "edit-images": "You can't edit images in this project",
  "edit-settings": "You can't change this project's settings",
  invite: "Only the owner can invite people to this project",
  "manage-invite-links": "Only the owner can manage invite links",
  "remove-member": "Only the owner can remove other members",
  "transfer-ownership": "Only the owner can transfer ownership",
  "delete-project": "Only the owner can delete this project",
  "set-invite-policy": "Only the owner can change who can invite",
};

/** The user's access to a project, or null if they aren't a member (or the project doesn't exist). */
export function projectAccess(userId: number, projectId: number): ProjectAccess | null {
  const row = one<{ role: string; owner_id: number; invite_policy: InvitePolicy }>(accessByMember, projectId, userId);
  if (!row) return null;
  const role: ProjectAccess["role"] =
    row.owner_id === userId ? "owner" : isOneOf(STORED_ROLES, row.role) ? row.role : "unknown";
  return { role, ownerId: row.owner_id, invitePolicy: row.invite_policy };
}

export function can(
  user: { id: number; allowedProjectIds?: ReadonlySet<number> | null },
  projectId: number,
  action: ProjectAction,
): boolean {
  if (!isProjectAllowed(user, projectId)) return false;
  const access = projectAccess(user.id, projectId);
  return access !== null && ROLE_ALLOWS[action](access);
}

/** Non-members (or tokens restricted away from this project) get 404; members lacking the right get 403. */
export function requireCan(
  user: { id: number; allowedProjectIds?: ReadonlySet<number> | null },
  projectId: number,
  action: ProjectAction,
): ProjectAccess {
  if (!isProjectAllowed(user, projectId)) throw new HttpError(404, "Project not found");
  const access = projectAccess(user.id, projectId);
  if (!access) throw new HttpError(404, "Project not found");
  if (!ROLE_ALLOWS[action](access)) throw new HttpError(403, DENIED[action]);
  return access;
}
