import { normalizeScopes, type TokenScope } from "../shared/types.ts";
import { all, db, isProjectMember, type ApiTokenRow } from "./db.ts";
import { HttpError } from "./http.ts";

const personalTokens = db.prepare(
  "SELECT * FROM api_tokens WHERE user_id = ? AND oauth_client_id IS NULL ORDER BY created_at DESC",
);

export function tokensForUser(userId: number): ApiTokenRow[] {
  return all<ApiTokenRow>(personalTokens, userId);
}

export function parseStoredScopes(raw: string): TokenScope[] {
  return normalizeScopes(raw.split(/\s+/));
}

export function parseStoredAllowedProjectIds(raw: string | null): number[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const ids = [...new Set(parsed.filter(isProjectId))];
    return ids.length > 0 ? ids : null;
  } catch {
    return null;
  }
}

export function parseAllowedProjectIds(value: unknown, userId: number): number[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw new HttpError(400, "allowedProjectIds must be an array of project ids or null");
  if (value.length === 0)
    throw new HttpError(400, "allowedProjectIds must contain at least one project id (or null for all projects)");
  if (value.length > 100) throw new HttpError(400, "Too many project ids in allowedProjectIds");
  const ids = new Set<number>();
  for (const item of value) {
    if (!isProjectId(item)) {
      throw new HttpError(400, "allowedProjectIds must contain positive integer project ids");
    }
    if (!isProjectMember(item, userId)) {
      throw new HttpError(400, `Project ${item} not found`);
    }
    ids.add(item);
  }
  return [...ids];
}

function isProjectId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}
