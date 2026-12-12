import { randomBytes } from "node:crypto";
import type { CompletedMode, ProjectPrefs } from "../shared/types.ts";
import { db, one } from "./db.ts";
import { requireCan } from "./permissions.ts";
import { parseColor, parseCover, parseDescription, parseIcon, text } from "./validation.ts";

export const COMPLETED_MODES: readonly CompletedMode[] = ["inline", "section", "hide"];

export type ProjectPreferences = { completed: CompletedMode | null; muted: boolean; archived: boolean; push: boolean };

/** The wire form: only non-default prefs are present. */
export function prefsFrom({ completed, muted, archived, push }: ProjectPreferences): ProjectPrefs {
  return {
    ...(completed ? { completed } : {}),
    ...(muted ? { muted: true } : {}),
    ...(archived ? { archived: true } : {}),
    ...(push ? { push: true } : {}),
  };
}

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
export function projectFieldSets(raw: ProjectFieldEdit): { sets: string[]; values: (string | null)[] } {
  const given = PROJECT_FIELDS.filter(([column]) => raw[column] !== undefined);
  return { sets: given.map(([column]) => `${column} = ?`), values: given.map(([column, parse]) => parse(raw[column])) };
}

export const touchesProjectFields = (raw: ProjectFieldEdit): boolean =>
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
