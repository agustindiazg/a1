import { randomBytes } from "node:crypto";
import {
  normalizeScopes,
  TOKEN_SCOPES,
  TOKEN_SCOPE_PRESETS,
  type ApiToken,
  type TokenScope,
} from "../../shared/types.ts";
import { db, one, type ApiTokenRow } from "../db.ts";
import { sha256Hex } from "../oauth.ts";
import { parseAllowedProjectIds, parseStoredAllowedProjectIds, parseStoredScopes, tokensForUser } from "../tokens.ts";
import { text } from "../validation.ts";
import { HttpError, json, readJson } from "../http.ts";
import { sessionRoute } from "../router.ts";

function parseTokenScopes(value: unknown): TokenScope[] {
  if (value === undefined) return [...TOKEN_SCOPE_PRESETS.tasks];
  if (!Array.isArray(value)) throw new HttpError(400, "scopes must be an array");
  const valid = new Set<string>(TOKEN_SCOPES);
  for (const item of value) {
    if (typeof item !== "string" || !valid.has(item)) {
      throw new HttpError(400, `Unknown scope: ${String(item)}`);
    }
  }
  return normalizeScopes(value);
}

function parseTokenExpiry(value: unknown, now: number): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 3650) {
    throw new HttpError(400, "expiresInDays must be an integer between 1 and 3650, or null");
  }
  return now + value * 86_400_000;
}

function toApiToken(row: ApiTokenRow): ApiToken {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: parseStoredScopes(row.scopes),
    allowedProjectIds: parseStoredAllowedProjectIds(row.allowed_project_ids),
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
  };
}

export function registerTokenRoutes(endTokenStreams: (userId: number, tokenId: number) => void): void {
  sessionRoute("GET", "/api/tokens", (_req, res, { user }) => {
    const tokens = tokensForUser(user.id).map(toApiToken);
    json(res, 200, { tokens });
  });

  sessionRoute("POST", "/api/tokens", async (req, res, { user }) => {
    const existingCount = tokensForUser(user.id).length;
    if (existingCount >= 20) throw new HttpError(400, "Maximum of 20 API tokens per account");
    const body = await readJson(req);
    const name = text(body["name"], "Name", 64);
    const scopes = parseTokenScopes(body["scopes"]);
    const allowedProjectIds = parseAllowedProjectIds(body["allowedProjectIds"], user.id);
    const now = Date.now();
    const expiresAt = parseTokenExpiry(body["expiresInDays"], now);
    const secret = `a1_${randomBytes(24).toString("base64url")}`;
    const prefix = secret.slice(0, 11);
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO api_tokens (user_id, name, prefix, token_hash, scopes, allowed_project_ids, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        user.id,
        name,
        prefix,
        sha256Hex(secret),
        scopes.join(" "),
        allowedProjectIds ? JSON.stringify(allowedProjectIds) : null,
        now,
        expiresAt,
      );
    const row = one<ApiTokenRow>(db.prepare("SELECT * FROM api_tokens WHERE id = ?"), Number(lastInsertRowid));
    if (!row) throw new Error("Missing newly created token");
    json(res, 201, { token: toApiToken(row), secret });
  });

  sessionRoute("DELETE", "/api/tokens/:id", (_req, res, { user, params }) => {
    const id = Number(params["id"]);
    const resDel = db
      .prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ? AND oauth_client_id IS NULL")
      .run(id, user.id);
    if (resDel.changes === 0) throw new HttpError(404, "Token not found");
    endTokenStreams(user.id, id);
    json(res, 204);
  });
}
