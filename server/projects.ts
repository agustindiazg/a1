import { randomBytes } from "node:crypto";
import {
  DEFAULT_PROJECT_PREFS,
  type Project,
  type Task,
  type ProjectColor,
  type ServerEvents,
  type CompletedMode,
  type ProjectPrefs,
} from "../shared/types.ts";
import { isOneOf } from "../shared/decode.ts";
import { HttpError } from "./http.ts";
import { getTask } from "./tasks.ts";
import { all, db, one, tx, type ProjectPrefsRow, type TaskRow, type UserRow } from "./db.ts";
import { requireCan } from "./permissions.ts";
import { parseInvitePolicy, parseColor, parseCover, parseDescription, parseIcon, text } from "./validation.ts";

export const COMPLETED_MODES: readonly CompletedMode[] = ["inline", "section", "hide"];

type ProjectPreferences = { completed: CompletedMode | null; muted: boolean; archived: boolean; push: boolean };

/** The shared project columns an edit may set, each with its validator, in validation order. */
const PROJECT_FIELDS = [
  ["name", (v: unknown) => text(v, "Name", 100)],
  ["description", parseDescription],
  ["icon", parseIcon],
  ["color", parseColor],
  ["cover", parseCover],
] as const satisfies readonly (readonly [string, (v: unknown) => string | null])[];
type ProjectFieldEdit = { [K in (typeof PROJECT_FIELDS)[number][0]]?: unknown };

/** Validates the given fields (all of them, before any write) into SET clauses; absent fields stay. */
function projectFieldSets(raw: ProjectFieldEdit): { sets: string[]; values: (string | null)[] } {
  const given = PROJECT_FIELDS.filter(([column]) => raw[column] !== undefined);
  return { sets: given.map(([column]) => `${column} = ?`), values: given.map(([column, parse]) => parse(raw[column])) };
}

const touchesProjectFields = (raw: ProjectFieldEdit): boolean =>
  PROJECT_FIELDS.some(([column]) => raw[column] !== undefined);

const invites = {
  inviteForProject: db.prepare("SELECT token FROM project_invites WHERE project_id = ?"),
  upsertInvite: db.prepare(`
    INSERT INTO project_invites (project_id, token, created_by, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (project_id) DO UPDATE SET token = excluded.token, created_by = excluded.created_by, created_at = excluded.created_at`),
};

export function rotateInviteLink(projectId: number, userId: number, onlyExisting = false): string | null {
  if (onlyExisting && !one(invites.inviteForProject, projectId)) return null;
  const token = randomBytes(18).toString("base64url");
  invites.upsertInvite.run(projectId, token, userId, Date.now());
  return token;
}

/** Seeing the link is inviting: with invitePolicy "owner", members can't read it to pass it on. */
export function inviteTokenFor(
  user: { id: number; allowedProjectIds: ReadonlySet<number> | null },
  projectId: number,
): string | null {
  requireCan(user, projectId, "invite");
  return one<{ token: string }>(invites.inviteForProject, projectId)?.token ?? null;
}

const q = {
  maxProjectPosition: db.prepare("SELECT COALESCE(MAX(position), 0) AS maxPos FROM project_members WHERE user_id = ?"),
  memberIds: db.prepare("SELECT user_id FROM project_members WHERE project_id = ?"),
  addMember: db.prepare(
    "INSERT OR IGNORE INTO project_members (project_id, user_id, joined_at, position, last_seen_at) VALUES (?, ?, ?, ?, ?)",
  ),
  prefs: db.prepare("SELECT * FROM project_prefs WHERE user_id = ? AND project_id = ?"),
  upsertPrefs: db.prepare(`
    INSERT INTO project_prefs (user_id, project_id, completed, muted, archived, push) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (user_id, project_id) DO UPDATE SET
      completed = excluded.completed,
      muted = excluded.muted,
      archived = excluded.archived,
      push = excluded.push`),
  deletePrefs: db.prepare("DELETE FROM project_prefs WHERE user_id = ? AND project_id = ?"),
};
export function formatPrefs(row: ProjectPrefsRow | ProjectPreferences): ProjectPrefs {
  return {
    ...(row.completed ? { completed: row.completed } : {}),
    ...(row.muted ? { muted: true } : {}),
    ...(row.archived ? { archived: true } : {}),
    ...(row.push ? { push: true } : {}),
  };
}

export function prefsOf(userId: number, projectId: number): ProjectPrefs {
  const row = one<ProjectPrefsRow>(q.prefs, userId, projectId);
  return row ? formatPrefs(row) : { ...DEFAULT_PROJECT_PREFS };
}

function nextProjectPosition(userId: number): number {
  const maxPos = one<{ maxPos: number }>(q.maxProjectPosition, userId)?.maxPos ?? 0;
  return Math.max(maxPos + 1024, Date.now());
}

export function memberIds(projectId: number): number[] {
  return all<{ user_id: number }>(q.memberIds, projectId).map((r) => r.user_id);
}

export function addProjectMember(projectId: number, userId: number): void {
  const now = Date.now();
  q.addMember.run(projectId, userId, now, nextProjectPosition(userId), now);
}

/** Makes `nextOwnerId` (already a member) the project's owner. */
export function transferOwnership(projectId: number, nextOwnerId: number): void {
  db.prepare("UPDATE projects SET owner_id = ? WHERE id = ?").run(nextOwnerId, projectId);
}

/**
 * Takes `userId` out of a project: unassigns their tasks there and drops their prefs for it (so a
 * re-invite starts from the defaults). Returns the unassigned tasks. Run it inside a transaction.
 */
export function removeMember(projectId: number, userId: number): TaskRow[] {
  const ids = all<{ id: number }>(
    db.prepare("SELECT id FROM tasks WHERE project_id = ? AND assigned_to = ? AND deleted_at IS NULL"),
    projectId,
    userId,
  ).map((r) => r.id);
  if (ids.length > 0) {
    db.prepare(
      "UPDATE tasks SET assigned_to = NULL, updated_at = ? WHERE project_id = ? AND assigned_to = ? AND deleted_at IS NULL",
    ).run(Date.now(), projectId, userId);
  }
  db.prepare("DELETE FROM project_members WHERE project_id = ? AND user_id = ?").run(projectId, userId);
  q.deletePrefs.run(userId, projectId);
  return ids.map((tid) => getTask(tid));
}

type NewProject = { name: string; description: string | null; icon: string | null; color: ProjectColor | null };

export const starterProject: NewProject = { name: "My tasks", description: null, icon: null, color: null };

export function createProject(userId: number, { name, description, icon, color }: NewProject): number {
  return tx(() => {
    const now = Date.now();
    const { lastInsertRowid } = db
      .prepare("INSERT INTO projects (name, description, icon, color, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(name, description, icon, color, userId, now);
    const id = Number(lastInsertRowid);
    q.addMember.run(id, userId, now, nextProjectPosition(userId), now);
    return id;
  });
}

type ProjectActor = { id: number; allowedProjectIds: ReadonlySet<number> | null };

type ProjectDependencies = {
  getProject(id: number, userId?: number): Project;
  tasksOf(id: number): Task[];
  broadcast(id: number, type: "project", data: ServerEvents["project"]): void;
  sendTo<K extends "project" | "prefs">(ids: number[], type: K, data: ServerEvents[K]): void;
  findUser: (key: number | string) => UserRow | undefined;
};

type Invitee = { userId?: unknown; username?: unknown };
type InvitePolicyEdit = { value: unknown; requireSharing(): void };

function findInvitee(findUser: ProjectDependencies["findUser"], input: Invitee, surface: "rest" | "mcp"): UserRow {
  // Prefer the stable id when the client picked someone from search.
  if (input.userId !== undefined) {
    if (typeof input.userId !== "number" || !Number.isInteger(input.userId))
      throw new HttpError(400, "userId must be an integer");
    const user = findUser(input.userId);
    if (!user) throw new HttpError(404, "That person no longer exists");
    return user;
  }
  const username =
    surface === "mcp" ? text(input.username, "Username", 33).replace(/^@/, "") : text(input.username, "Username", 32);
  if (!username) throw new HttpError(400, "Username is required");
  const user = findUser(username);
  if (!user) throw new HttpError(404, `No user named "${username}"`);
  return user;
}

type PreferenceEdit = { [K in keyof ProjectPreferences]?: unknown };

function mergePreferences(current: ProjectPrefs, body: PreferenceEdit): ProjectPreferences | null {
  const next: ProjectPreferences = {
    completed: current.completed ?? null,
    muted: Boolean(current.muted),
    archived: Boolean(current.archived),
    push: Boolean(current.push),
  };
  let changed = false;
  if (body.completed !== undefined) {
    const value = body.completed;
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

  return changed ? next : null;
}

export class ProjectService {
  private readonly deps: ProjectDependencies;
  constructor(deps: ProjectDependencies) {
    this.deps = deps;
  }

  /** Creates a project owned by `user` and tells its (one) member. Project-restricted tokens can't. */
  create(user: ProjectActor, raw: { name: unknown; description?: unknown; icon?: unknown; color?: unknown }): Project {
    if (user.allowedProjectIds !== null) {
      throw new HttpError(403, "This token is restricted to specific projects and cannot create new projects");
    }
    const id = createProject(user.id, {
      name: text(raw.name, "Name", 100),
      description: raw.description === undefined ? null : parseDescription(raw.description),
      icon: raw.icon === undefined ? null : parseIcon(raw.icon),
      color: raw.color === undefined ? null : parseColor(raw.color),
    });
    const project = this.deps.getProject(id, user.id);
    this.deps.broadcast(project.id, "project", { project, tasks: [] });
    return project;
  }

  update(user: ProjectActor, id: number, fields: ProjectFieldEdit, invite?: InvitePolicyEdit): Project {
    const access = requireCan(user, id, touchesProjectFields(fields) ? "edit-settings" : "view");
    if (invite) {
      invite.requireSharing();
      requireCan(user, id, "set-invite-policy");
    }
    const { sets, values } = projectFieldSets(fields);
    let rotateInvite = false;
    if (invite) {
      const policy = parseInvitePolicy(invite.value);
      sets.push("invite_policy = ?");
      values.push(policy);
      // Members may have copied the old link while it was public to them.
      rotateInvite = policy === "owner" && access.invitePolicy !== "owner";
    }
    if (sets.length > 0) {
      tx(() => {
        db.prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`).run(...values, id);
        if (rotateInvite) rotateInviteLink(id, user.id, true);
      });
    }
    const project = this.deps.getProject(id, user.id);
    if (sets.length > 0) this.deps.broadcast(id, "project", { project: this.deps.getProject(id) });

    return project;
  }

  updatePreferences(user: ProjectActor, projectId: number, patch: PreferenceEdit): ProjectPrefs {
    requireCan(user, projectId, "view");
    const current = prefsOf(user.id, projectId);
    const next = mergePreferences(current, patch);
    if (!next) return current;
    return this.writeProjectPrefs(user.id, projectId, next);
  }

  /** Stores one user's prefs for a project (no row when everything is default) and tells their devices. */
  private writeProjectPrefs(userId: number, projectId: number, p: ProjectPreferences): ProjectPrefs {
    if (p.completed === null && !p.muted && !p.archived && !p.push) q.deletePrefs.run(userId, projectId);
    else q.upsertPrefs.run(userId, projectId, p.completed, p.muted ? 1 : 0, p.archived ? 1 : 0, p.push ? 1 : 0);
    const prefs = formatPrefs(p);
    this.deps.sendTo([userId], "prefs", { projectId, prefs });
    return prefs;
  }

  share(user: ProjectActor, projectId: number, input: Invitee, surface: "rest" | "mcp"): Project {
    requireCan(user, projectId, "invite");
    const invitee = findInvitee(this.deps.findUser, input, surface);
    addProjectMember(projectId, invitee.id);
    const project = this.deps.getProject(projectId, user.id);
    this.deps.broadcast(projectId, "project", { project });
    // The new member also needs the project's existing tasks.
    this.deps.sendTo([invitee.id], "project", {
      project: this.deps.getProject(projectId, invitee.id),
      tasks: this.deps.tasksOf(projectId),
    });
    return project;
  }
}
