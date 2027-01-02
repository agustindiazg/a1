// OAuth 2.1 Authorization Server + RFC 9728 Protected Resource Metadata for A1 Todo MCP.
// Supports PKCE (S256), RFC 7591 Dynamic Client Registration, MCP 2025-11-25 Client ID Metadata Documents (CIMD),
// RFC 8707 Resource Indicators, rotating refresh tokens with reuse detection, and RFC 7009 revocation.
// Zero external dependencies (Node built-ins only).

import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { db, tx, one, all, type OAuthClientRow, type OAuthCodeRow, type OAuthRefreshTokenRow } from "./db.ts";
import {
  TOKEN_SCOPES,
  normalizeScopes,
  type OAuthAppGrant,
  type OAuthApproveRequest,
  type OAuthAuthorizePreview,
  type TokenScope,
} from "../shared/types.ts";
import { isRecord } from "../shared/decode.ts";
import { fetchPublic, type PublicFile } from "./public-fetch.ts";
import { IS_DEV_DEPLOY } from "./app-env.ts";

const AUTH_CODE_TTL_MS = 5 * 60_000;
const ACCESS_TOKEN_TTL_SEC = 3600; // 1 hour
const REFRESH_TOKEN_TTL_MS = 30 * 86_400_000; // 30 days
const CIMD_CACHE_TTL_MS = 10 * 60_000;
const CIMD_MAX_BYTES = 32 * 1024;
const MAX_OAUTH_BODY_BYTES = 32 * 1024;

export class OAuthError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export type OAuthDeps = {
  trustProxy: string;
  checkRateLimit: (key: string, max: number, windowMs: number) => void;
  clientIp: (req: IncomingMessage) => string;
  parseStoredScopes: (raw: string) => TokenScope[];
  parseAllowedProjectIds: (raw: unknown, userId: number) => number[] | null;
  parseStoredAllowedProjectIds: (raw: string | null) => number[] | null;
  endTokenStreamsByIds: (userId: number, tokenIds: number[]) => void;
};

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

const OAUTH_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
};

function sendOAuthJson(res: ServerResponse, status: number, body?: unknown, extraHeaders: Record<string, string> = {}): void {
  res.writeHead(status, {
    ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    "Cache-Control": "no-store",
    Pragma: "no-cache",
    ...OAUTH_CORS_HEADERS,
    ...extraHeaders,
  });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

/**
 * Caddy serves A1_DOMAIN (A1_DEV_DOMAIN on dev) over HTTPS (deploy/Caddyfile); the compose files pass them to the app.
 * Only a bare host counts: Caddy also takes lists and schemes there, which aren't one origin.
 */
const domainOrigin = ((): string => {
  const domain = (process.env[IS_DEV_DEPLOY ? "A1_DEV_DOMAIN" : "A1_DOMAIN"] ?? "").trim();
  if (!domain) return "";
  // Anything else is left to PUBLIC_ORIGIN (or, as before, the request).
  const url = /^[a-z0-9.-]+(:\d+)?$/i.test(domain) ? URL.parse(`https://${domain}`) : null;
  return url?.origin ?? "";
})();

/**
 * The address people reach this server at, for links it sends out (password resets, OAuth metadata). The Host
 * header is only the last resort: anyone can send any Host, so a reset mail could otherwise link to their site.
 */
export function publicOrigin(req: IncomingMessage, trustProxy: string): string {
  const configured = (process.env["PUBLIC_ORIGIN"] ?? "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  if (domainOrigin) return domainOrigin;
  const host = (req.headers.host ?? "localhost:3000").trim();
  const forwardedProto = typeof req.headers["x-forwarded-proto"] === "string"
    ? req.headers["x-forwarded-proto"].split(",")[0]!.trim().toLowerCase()
    : "";
  // Without a proxy in front, X-Forwarded-Proto is whatever the client sent.
  const isHttps = trustProxy !== "" && forwardedProto === "https";
  return `${isHttps ? "https" : "http"}://${host}`;
}

export function isResourceAllowedForMcpPath(resource: string | null, pathname: string, origin: string): boolean {
  if (!resource) return true; // personal API tokens or tokens without RFC 8707 binding
  const normalized = resource.replace(/\/+$/, "");
  const mcpUrl = `${origin}/mcp`;
  const readonlyUrl = `${origin}/mcp/readonly`;
  if (pathname === "/mcp/readonly") {
    return normalized === readonlyUrl || normalized === mcpUrl || normalized === origin;
  }
  return normalized === mcpUrl || normalized === origin;
}

function normalizeResource(raw: string | null | undefined, origin: string): string | null {
  if (!raw || !raw.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new OAuthError(400, "invalid_target", "Invalid resource URI");
  }
  if (parsed.hash) throw new OAuthError(400, "invalid_target", "resource URI must not contain a fragment");
  const clean = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  const allowed = new Set([origin, `${origin}/mcp`, `${origin}/mcp/readonly`]);
  if (!allowed.has(clean)) {
    throw new OAuthError(400, "invalid_target", `Unsupported resource target: ${clean}`);
  }
  return clean;
}

function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "::1";
}

function validateRedirectUri(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 2048) {
    throw new OAuthError(400, "invalid_redirect_uri", "redirect_uri must be a valid URL");
  }
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new OAuthError(400, "invalid_redirect_uri", `Invalid redirect_uri: ${raw}`);
  }
  if (u.hash) {
    throw new OAuthError(400, "invalid_redirect_uri", "redirect_uri must not contain a fragment");
  }
  const okScheme = u.protocol === "https:" || (u.protocol === "http:" && isLoopbackHostname(u.hostname));
  if (!okScheme) {
    throw new OAuthError(400, "invalid_redirect_uri", "redirect_uri must use https:// or http://localhost / 127.0.0.1");
  }
  return u.toString();
}

function validateOptionalClientUri(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || raw.length > 2048) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol === "https:" || (u.protocol === "http:" && isLoopbackHostname(u.hostname))) {
      return u.toString();
    }
  } catch {
    // ignore invalid optional client_uri
  }
  return null;
}

function isCimdClientId(clientId: string): boolean {
  const allowLocal = process.env["ALLOW_LOCAL_CIMD"] === "1";
  if (!clientId.startsWith("https://") && !(allowLocal && clientId.startsWith("http://"))) return false;
  try {
    const u = new URL(clientId);
    if (u.username || u.password || u.hash) return false;
    if (!u.pathname || u.pathname === "/") return false;
    if (u.protocol === "http:" && !(allowLocal && isLoopbackHostname(u.hostname))) return false;
    return true;
  } catch {
    return false;
  }
}

async function fetchCimdClient(clientId: string): Promise<OAuthClientRow> {
  const cached = one<OAuthClientRow>(db.prepare("SELECT * FROM oauth_clients WHERE client_id = ?"), clientId);
  const now = Date.now();
  if (cached && cached.source === "cimd" && now - cached.updated_at < CIMD_CACHE_TTL_MS) {
    return cached;
  }

  const allowLocal = process.env["ALLOW_LOCAL_CIMD"] === "1";
  const u = new URL(clientId);
  if (!allowLocal && isLoopbackHostname(u.hostname)) {
    throw new OAuthError(400, "invalid_client", "Client metadata URL cannot target localhost");
  }
  // Anyone signed in (a one-click guest too) picks this address: fetch it like a link preview, public internet
  // only (checked when connecting, so DNS rebinding can't get around it), no redirects, and never more than
  // the limit in memory, however much the server sends or how well it compresses.
  let file: PublicFile;
  try {
    file = await fetchPublic(clientId, {
      accept: "application/json",
      maxBytes: CIMD_MAX_BYTES,
      maxRedirects: 0,
      localOnly: allowLocal,
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    const why = err instanceof Error && err.message ? `: ${err.message}` : "";
    throw new OAuthError(400, "invalid_client", `Failed to fetch client metadata document${why}`);
  }
  if (file.cut) {
    throw new OAuthError(400, "invalid_client", "Client metadata document too large");
  }
  // TextDecoder drops a leading BOM, as Response.text() did.
  const text = new TextDecoder().decode(file.body);
  let doc: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isRecord(parsed)) throw new Error();
    doc = parsed;
  } catch {
    throw new OAuthError(400, "invalid_client", "Client metadata document is not valid JSON");
  }
  if (doc["client_id"] !== clientId) {
    throw new OAuthError(400, "invalid_client", "Client metadata client_id does not match URL");
  }
  if (!Array.isArray(doc["redirect_uris"]) || doc["redirect_uris"].length === 0 || doc["redirect_uris"].length > 10) {
    throw new OAuthError(400, "invalid_client", "Client metadata must include 1 to 10 redirect_uris");
  }
  const redirectUris = doc["redirect_uris"].map(validateRedirectUri);
  const clientName =
    typeof doc["client_name"] === "string" && doc["client_name"].trim()
      ? doc["client_name"].trim().slice(0, 80)
      : u.hostname;
  const clientUri = validateOptionalClientUri(doc["client_uri"]);

  db.prepare(`
    INSERT INTO oauth_clients (client_id, client_name, redirect_uris, client_uri, source, created_at, updated_at)
    VALUES (?1, ?2, ?3, ?4, 'cimd', ?5, ?5)
    ON CONFLICT (client_id) DO UPDATE SET
      client_name = excluded.client_name,
      redirect_uris = excluded.redirect_uris,
      client_uri = excluded.client_uri,
      updated_at = excluded.updated_at
  `).run(clientId, clientName, JSON.stringify(redirectUris), clientUri, now);

  return one<OAuthClientRow>(db.prepare("SELECT * FROM oauth_clients WHERE client_id = ?"), clientId)!;
}

async function resolveClient(clientId: string): Promise<OAuthClientRow> {
  if (!clientId || clientId.length > 512) {
    throw new OAuthError(400, "invalid_client", "client_id is required");
  }
  if (isCimdClientId(clientId)) {
    return fetchCimdClient(clientId);
  }
  const existing = one<OAuthClientRow>(db.prepare("SELECT * FROM oauth_clients WHERE client_id = ?"), clientId);
  if (!existing) {
    throw new OAuthError(400, "invalid_client", "Unknown OAuth client_id");
  }
  return existing;
}

function clientRedirectUris(client: OAuthClientRow): string[] {
  try {
    const parsed = JSON.parse(client.redirect_uris);
    return Array.isArray(parsed) ? parsed.filter((u): u is string => typeof u === "string") : [];
  } catch {
    return [];
  }
}

/**
 * RFC 8252 Section 7.3: for loopback HTTP redirect URIs (127.0.0.1, [::1], localhost),
 * authorization servers MUST allow any ephemeral port at authorization time while
 * requiring exact scheme, loopback hostname, pathname, and query matching.
 */
function matchesRegisteredRedirectUri(requested: string, registeredUris: string[]): boolean {
  if (registeredUris.includes(requested)) return true;
  let reqUrl: URL;
  try {
    reqUrl = new URL(requested);
  } catch {
    return false;
  }
  if (reqUrl.hash || reqUrl.username || reqUrl.password) return false;
  if (reqUrl.protocol !== "http:" || !isLoopbackHostname(reqUrl.hostname)) return false;
  return registeredUris.some((reg) => {
    try {
      const regUrl = new URL(reg);
      return (
        regUrl.protocol === "http:" &&
        isLoopbackHostname(regUrl.hostname) &&
        regUrl.hostname === reqUrl.hostname &&
        regUrl.pathname === reqUrl.pathname &&
        regUrl.search === reqUrl.search &&
        !regUrl.hash &&
        !regUrl.username &&
        !regUrl.password
      );
    } catch {
      return false;
    }
  });
}

function parseScopeParam(raw: string | null | undefined): TokenScope[] {
  if (!raw || !raw.trim()) return ["read", "tasks:write"];
  const parts = raw.trim().split(/\s+/);
  const valid = new Set<string>(TOKEN_SCOPES);
  const unknown = parts.find((part) => !valid.has(part));
  if (unknown !== undefined) throw new OAuthError(400, "invalid_scope", `Unknown scope: ${unknown}`);
  return normalizeScopes(parts);
}

function validateCodeChallenge(challenge: string, method: string): void {
  if (method !== "S256") {
    throw new OAuthError(400, "invalid_request", "PKCE code_challenge_method must be S256");
  }
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) {
    throw new OAuthError(400, "invalid_request", "Invalid PKCE code_challenge");
  }
}

async function readFormOrJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > MAX_OAUTH_BODY_BYTES) throw new OAuthError(413, "invalid_request", "Body too large");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  const ct = (req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (ct === "application/x-www-form-urlencoded") {
    const params = new URLSearchParams(raw);
    const out: Record<string, unknown> = {};
    for (const [k, v] of params.entries()) out[k] = v;
    return out;
  }
  if (ct === "application/json") {
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : {};
      if (!isRecord(parsed)) throw new Error();
      return parsed;
    } catch {
      throw new OAuthError(400, "invalid_request", "Invalid JSON body");
    }
  }
  throw new OAuthError(415, "invalid_request", "Content-Type must be application/x-www-form-urlencoded or application/json");
}

function revokeOAuthFamily(userId: number, familyId: string, deps: OAuthDeps): void {
  const now = Date.now();
  const tokenIds = all<{ id: number }>(
    db.prepare("SELECT id FROM api_tokens WHERE user_id = ? AND oauth_family_id = ?"),
    userId,
    familyId,
  ).map((r) => r.id);
  tx(() => {
    db.prepare("UPDATE oauth_refresh_tokens SET revoked_at = COALESCE(revoked_at, ?) WHERE user_id = ? AND family_id = ?")
      .run(now, userId, familyId);
    db.prepare("DELETE FROM api_tokens WHERE user_id = ? AND oauth_family_id = ?").run(userId, familyId);
  });
  if (tokenIds.length > 0) deps.endTokenStreamsByIds(userId, tokenIds);
}

function isRateLimitError(err: unknown): err is { status: 429; message: string; headers?: Record<string, string> } {
  return (
    typeof err === "object" &&
    err !== null &&
    "status" in err &&
    (err).status === 429 &&
    "message" in err &&
    typeof (err as { message: unknown }).message === "string"
  );
}

export function purgeExpiredOAuthArtifacts(): void {
  const now = Date.now();
  db.prepare("DELETE FROM oauth_codes WHERE expires_at < ?").run(now - 60_000);
  db.prepare("DELETE FROM api_tokens WHERE oauth_client_id IS NOT NULL AND expires_at IS NOT NULL AND expires_at < ?")
    .run(now - 86_400_000);
  db.prepare("DELETE FROM oauth_refresh_tokens WHERE expires_at < ?").run(now - 7 * 86_400_000);
}

// ---------- Public OAuth & Discovery HTTP dispatcher ----------

export async function dispatchPublicOAuth(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  deps: OAuthDeps,
): Promise<boolean> {
  const origin = publicOrigin(req, deps.trustProxy);

  // RFC 9728 Protected Resource Metadata
  if (
    pathname === "/.well-known/oauth-protected-resource" ||
    pathname === "/.well-known/oauth-protected-resource/mcp" ||
    pathname === "/.well-known/oauth-protected-resource/mcp/readonly"
  ) {
    if (req.method === "OPTIONS") {
      sendOAuthJson(res, 204);
      return true;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, HEAD, OPTIONS" });
      return true;
    }
    const isReadonly = pathname.endsWith("/readonly");
    sendOAuthJson(res, 200, {
      resource: isReadonly ? `${origin}/mcp/readonly` : `${origin}/mcp`,
      authorization_servers: [origin],
      scopes_supported: isReadonly ? ["read"] : [...TOKEN_SCOPES],
      bearer_methods_supported: ["header"],
      resource_name: isReadonly ? "A1 Todo MCP (Read-only)" : "A1 Todo MCP",
    });
    return true;
  }

  // RFC 8414 Authorization Server Metadata
  if (pathname === "/.well-known/oauth-authorization-server") {
    if (req.method === "OPTIONS") {
      sendOAuthJson(res, 204);
      return true;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendOAuthJson(res, 405, { error: "method_not_allowed" }, { Allow: "GET, HEAD, OPTIONS" });
      return true;
    }
    sendOAuthJson(res, 200, {
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: [...TOKEN_SCOPES],
      client_id_metadata_document_supported: true,
    });
    return true;
  }

  // RFC 7591 Dynamic Client Registration
  if (pathname === "/oauth/register") {
    if (req.method === "OPTIONS") {
      sendOAuthJson(res, 204);
      return true;
    }
    if (req.method !== "POST") {
      sendOAuthJson(res, 405, { error: "invalid_request", error_description: "Use POST" }, { Allow: "POST, OPTIONS" });
      return true;
    }
    try {
      deps.checkRateLimit(`oauth:register:ip:${deps.clientIp(req)}`, 30, 15 * 60_000);
      const body = await readFormOrJsonBody(req);
      if (!Array.isArray(body["redirect_uris"]) || body["redirect_uris"].length === 0 || body["redirect_uris"].length > 10) {
        throw new OAuthError(400, "invalid_redirect_uri", "redirect_uris must be a non-empty array (max 10)");
      }
      const redirectUris = body["redirect_uris"].map(validateRedirectUri);
      const fallbackName = new URL(redirectUris[0]!).hostname;
      const clientName =
        typeof body["client_name"] === "string" && body["client_name"].trim()
          ? body["client_name"].trim().slice(0, 80)
          : fallbackName;
      const clientUri = validateOptionalClientUri(body["client_uri"]);
      const clientId = `a1c_${randomBytes(16).toString("base64url")}`;
      const now = Date.now();
      db.prepare(
        "INSERT INTO oauth_clients (client_id, client_name, redirect_uris, client_uri, source, created_at, updated_at) VALUES (?, ?, ?, ?, 'dcr', ?, ?)",
      ).run(clientId, clientName, JSON.stringify(redirectUris), clientUri, now, now);

      sendOAuthJson(res, 201, {
        client_id: clientId,
        client_id_issued_at: Math.floor(now / 1000),
        client_name: clientName,
        ...(clientUri ? { client_uri: clientUri } : {}),
        redirect_uris: redirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      });
    } catch (err) {
      if (err instanceof OAuthError) {
        sendOAuthJson(res, err.status, { error: err.code, error_description: err.message });
      } else if (isRateLimitError(err)) {
        sendOAuthJson(res, 429, { error: "slow_down", error_description: err.message }, err.headers ?? {});
      } else {
        console.error("OAuth register error:", err);
        sendOAuthJson(res, 500, { error: "server_error", error_description: "Internal error" });
      }
    }
    return true;
  }

  // OAuth 2.1 Token Endpoint (authorization_code + refresh_token)
  if (pathname === "/oauth/token") {
    if (req.method === "OPTIONS") {
      sendOAuthJson(res, 204);
      return true;
    }
    if (req.method !== "POST") {
      sendOAuthJson(res, 405, { error: "invalid_request", error_description: "Use POST" }, { Allow: "POST, OPTIONS" });
      return true;
    }
    try {
      deps.checkRateLimit(`oauth:token:ip:${deps.clientIp(req)}`, 120, 5 * 60_000);
      const body = await readFormOrJsonBody(req);
      const grantType = typeof body["grant_type"] === "string" ? body["grant_type"] : "";
      const now = Date.now();

      if (grantType === "authorization_code") {
        const code = typeof body["code"] === "string" ? body["code"].trim() : "";
        const redirectUri = typeof body["redirect_uri"] === "string" ? body["redirect_uri"].trim() : "";
        const clientId = typeof body["client_id"] === "string" ? body["client_id"].trim() : "";
        const codeVerifier = typeof body["code_verifier"] === "string" ? body["code_verifier"].trim() : "";
        const requestedResource = typeof body["resource"] === "string" ? normalizeResource(body["resource"], origin) : null;

        if (!code || !redirectUri || !clientId || !codeVerifier) {
          throw new OAuthError(400, "invalid_request", "code, redirect_uri, client_id, and code_verifier are required");
        }
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier)) {
          throw new OAuthError(400, "invalid_grant", "Invalid PKCE code_verifier format");
        }

        const codeHash = sha256Hex(code);
        const row = one<OAuthCodeRow>(db.prepare("SELECT * FROM oauth_codes WHERE code_hash = ?"), codeHash);
        if (!row) throw new OAuthError(400, "invalid_grant", "Invalid or expired authorization code");

        if (row.used_at !== null) {
          // Replay attempt on an already-redeemed code: revoke recent grants for this client+user as defense in depth.
          const families = all<{ family_id: string }>(
            db.prepare("SELECT DISTINCT family_id FROM oauth_refresh_tokens WHERE user_id = ? AND client_id = ? AND revoked_at IS NULL"),
            row.user_id,
            row.client_id,
          );
          for (const f of families) revokeOAuthFamily(row.user_id, f.family_id, deps);
          throw new OAuthError(400, "invalid_grant", "Authorization code has already been used");
        }
        if (row.expires_at <= now) {
          throw new OAuthError(400, "invalid_grant", "Authorization code has expired");
        }
        if (row.client_id !== clientId || row.redirect_uri !== redirectUri) {
          throw new OAuthError(400, "invalid_grant", "client_id or redirect_uri mismatch");
        }
        const computedChallenge = sha256Base64Url(codeVerifier);
        if (!safeEqual(computedChallenge, row.code_challenge)) {
          throw new OAuthError(400, "invalid_grant", "PKCE verification failed");
        }
        if (row.resource && requestedResource && row.resource !== requestedResource) {
          throw new OAuthError(400, "invalid_target", "resource does not match authorization request");
        }
        const effectiveResource = row.resource ?? requestedResource ?? `${origin}/mcp`;

        const client = one<OAuthClientRow>(db.prepare("SELECT * FROM oauth_clients WHERE client_id = ?"), clientId);
        if (!client) throw new OAuthError(400, "invalid_client", "Client no longer exists");

        const accessSecret = `a1o_${randomBytes(24).toString("base64url")}`;
        const refreshSecret = `a1r_${randomBytes(28).toString("base64url")}`;
        const familyId = randomBytes(16).toString("base64url");
        const accessExpiresAt = now + ACCESS_TOKEN_TTL_SEC * 1000;
        const refreshExpiresAt = now + REFRESH_TOKEN_TTL_MS;

        const consumed = tx(() => {
          const upd = db.prepare("UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL").run(now, codeHash);
          if (upd.changes === 0) return false;
          db.prepare(`
            INSERT INTO api_tokens (user_id, name, prefix, token_hash, scopes, allowed_project_ids, oauth_client_id, oauth_family_id, resource, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            row.user_id,
            client.client_name.slice(0, 64),
            accessSecret.slice(0, 12),
            sha256Hex(accessSecret),
            row.scopes,
            row.allowed_project_ids,
            client.client_id,
            familyId,
            effectiveResource,
            now,
            accessExpiresAt,
          );
          db.prepare(`
            INSERT INTO oauth_refresh_tokens (family_id, token_hash, client_id, client_name, user_id, scopes, allowed_project_ids, resource, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            familyId,
            sha256Hex(refreshSecret),
            client.client_id,
            client.client_name.slice(0, 64),
            row.user_id,
            row.scopes,
            row.allowed_project_ids,
            effectiveResource,
            now,
            refreshExpiresAt,
          );
          return true;
        });

        if (!consumed) throw new OAuthError(400, "invalid_grant", "Authorization code has already been used");

        sendOAuthJson(res, 200, {
          access_token: accessSecret,
          token_type: "Bearer",
          expires_in: ACCESS_TOKEN_TTL_SEC,
          refresh_token: refreshSecret,
          scope: row.scopes,
        });
        return true;
      }

      if (grantType === "refresh_token") {
        const refreshToken = typeof body["refresh_token"] === "string" ? body["refresh_token"].trim() : "";
        const clientId = typeof body["client_id"] === "string" ? body["client_id"].trim() : "";
        const requestedResource = typeof body["resource"] === "string" ? normalizeResource(body["resource"], origin) : null;
        if (!refreshToken) throw new OAuthError(400, "invalid_request", "refresh_token is required");

        const row = one<OAuthRefreshTokenRow>(
          db.prepare("SELECT * FROM oauth_refresh_tokens WHERE token_hash = ?"),
          sha256Hex(refreshToken),
        );
        if (!row) throw new OAuthError(400, "invalid_grant", "Invalid refresh token");
        if (clientId && row.client_id !== clientId) {
          throw new OAuthError(400, "invalid_grant", "client_id mismatch");
        }
        // Refresh token reuse detection: if a rotated/revoked token is replayed, revoke the whole family!
        if (row.revoked_at !== null || row.replaced_by_id !== null) {
          revokeOAuthFamily(row.user_id, row.family_id, deps);
          throw new OAuthError(400, "invalid_grant", "Refresh token has already been rotated or revoked");
        }
        if (row.expires_at <= now) {
          throw new OAuthError(400, "invalid_grant", "Refresh token has expired");
        }
        if (row.resource && requestedResource && row.resource !== requestedResource) {
          throw new OAuthError(400, "invalid_target", "resource does not match grant");
        }

        const nextAccess = `a1o_${randomBytes(24).toString("base64url")}`;
        const nextRefresh = `a1r_${randomBytes(28).toString("base64url")}`;
        const accessExpiresAt = now + ACCESS_TOKEN_TTL_SEC * 1000;
        const refreshExpiresAt = now + REFRESH_TOKEN_TTL_MS;

        const oldAccessIds = all<{ id: number }>(
          db.prepare("SELECT id FROM api_tokens WHERE user_id = ? AND oauth_family_id = ?"),
          row.user_id,
          row.family_id,
        ).map((r) => r.id);

        const rotated = tx(() => {
          const { lastInsertRowid } = db.prepare(`
            INSERT INTO oauth_refresh_tokens (family_id, token_hash, client_id, client_name, user_id, scopes, allowed_project_ids, resource, created_at, last_used_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            row.family_id,
            sha256Hex(nextRefresh),
            row.client_id,
            row.client_name,
            row.user_id,
            row.scopes,
            row.allowed_project_ids,
            row.resource,
            row.created_at,
            now,
            refreshExpiresAt,
          );
          const newId = Number(lastInsertRowid);
          const upd = db.prepare(
            "UPDATE oauth_refresh_tokens SET revoked_at = ?, last_used_at = ?, replaced_by_id = ? WHERE id = ? AND revoked_at IS NULL AND replaced_by_id IS NULL",
          ).run(now, now, newId, row.id);
          if (upd.changes === 0) {
            throw new OAuthError(400, "invalid_grant", "Refresh token has already been rotated");
          }
          db.prepare("DELETE FROM api_tokens WHERE user_id = ? AND oauth_family_id = ?").run(row.user_id, row.family_id);
          db.prepare(`
            INSERT INTO api_tokens (user_id, name, prefix, token_hash, scopes, allowed_project_ids, oauth_client_id, oauth_family_id, resource, created_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            row.user_id,
            row.client_name,
            nextAccess.slice(0, 12),
            sha256Hex(nextAccess),
            row.scopes,
            row.allowed_project_ids,
            row.client_id,
            row.family_id,
            row.resource,
            now,
            accessExpiresAt,
          );
          return true;
        });

        if (rotated && oldAccessIds.length > 0) deps.endTokenStreamsByIds(row.user_id, oldAccessIds);

        sendOAuthJson(res, 200, {
          access_token: nextAccess,
          token_type: "Bearer",
          expires_in: ACCESS_TOKEN_TTL_SEC,
          refresh_token: nextRefresh,
          scope: row.scopes,
        });
        return true;
      }

      throw new OAuthError(400, "unsupported_grant_type", `Unsupported grant_type: ${grantType || "(missing)"}`);
    } catch (err) {
      if (err instanceof OAuthError) {
        sendOAuthJson(res, err.status, { error: err.code, error_description: err.message });
      } else if (isRateLimitError(err)) {
        sendOAuthJson(res, 429, { error: "slow_down", error_description: err.message }, err.headers ?? {});
      } else {
        console.error("OAuth token error:", err);
        sendOAuthJson(res, 500, { error: "server_error", error_description: "Internal error" });
      }
    }
    return true;
  }

  // RFC 7009 Token Revocation
  if (pathname === "/oauth/revoke") {
    if (req.method === "OPTIONS") {
      sendOAuthJson(res, 204);
      return true;
    }
    if (req.method !== "POST") {
      sendOAuthJson(res, 405, { error: "invalid_request", error_description: "Use POST" }, { Allow: "POST, OPTIONS" });
      return true;
    }
    try {
      const body = await readFormOrJsonBody(req);
      const token = typeof body["token"] === "string" ? body["token"].trim() : "";
      if (token) {
        const hash = sha256Hex(token);
        const refRow = one<{ user_id: number; family_id: string }>(
          db.prepare("SELECT user_id, family_id FROM oauth_refresh_tokens WHERE token_hash = ?"),
          hash,
        );
        if (refRow) {
          revokeOAuthFamily(refRow.user_id, refRow.family_id, deps);
        } else {
          const accRow = one<{ id: number; user_id: number; oauth_family_id: string | null }>(
            db.prepare("SELECT id, user_id, oauth_family_id FROM api_tokens WHERE token_hash = ?"),
            hash,
          );
          if (accRow) {
            if (accRow.oauth_family_id) {
              revokeOAuthFamily(accRow.user_id, accRow.oauth_family_id, deps);
            } else {
              db.prepare("DELETE FROM api_tokens WHERE id = ?").run(accRow.id);
              deps.endTokenStreamsByIds(accRow.user_id, [accRow.id]);
            }
          }
        }
      }
      sendOAuthJson(res, 200, { ok: true });
    } catch (err) {
      if (err instanceof OAuthError) {
        sendOAuthJson(res, err.status, { error: err.code, error_description: err.message });
      } else {
        sendOAuthJson(res, 200, { ok: true });
      }
    }
    return true;
  }

  return false;
}

// ---------- Session-only helpers called from /api/oauth/* routes ----------

export async function previewOAuthAuthorization(
  req: IncomingMessage,
  query: URLSearchParams,
  deps: OAuthDeps,
): Promise<OAuthAuthorizePreview> {
  const origin = publicOrigin(req, deps.trustProxy);
  const responseType = query.get("response_type") ?? "";
  if (responseType !== "code") {
    throw new OAuthError(400, "unsupported_response_type", 'response_type must be "code"');
  }
  const clientId = (query.get("client_id") ?? "").trim();
  const redirectUri = (query.get("redirect_uri") ?? "").trim();
  const codeChallenge = (query.get("code_challenge") ?? "").trim();
  const codeChallengeMethod = (query.get("code_challenge_method") ?? "").trim();
  validateCodeChallenge(codeChallenge, codeChallengeMethod);

  const client = await resolveClient(clientId);
  const allowedUris = clientRedirectUris(client);
  if (!matchesRegisteredRedirectUri(redirectUri, allowedUris)) {
    throw new OAuthError(400, "invalid_redirect_uri", "redirect_uri is not registered for this client");
  }
  const requestedScopes = parseScopeParam(query.get("scope"));
  const resource = normalizeResource(query.get("resource"), origin);
  const state = query.get("state");

  return {
    clientId: client.client_id,
    clientName: client.client_name,
    clientUri: client.client_uri,
    redirectUri,
    redirectHost: new URL(redirectUri).host,
    requestedScopes,
    resource,
    state: state ?? null,
  };
}

export async function approveOAuthAuthorization(
  req: IncomingMessage,
  userId: number,
  body: Record<string, unknown>,
  deps: OAuthDeps,
): Promise<{ redirectTo: string }> {
  const origin = publicOrigin(req, deps.trustProxy);
  const input = body as Partial<OAuthApproveRequest>;
  const clientId = typeof input.clientId === "string" ? input.clientId.trim() : "";
  const redirectUri = typeof input.redirectUri === "string" ? input.redirectUri.trim() : "";
  const codeChallenge = typeof input.codeChallenge === "string" ? input.codeChallenge.trim() : "";
  const codeChallengeMethod = typeof input.codeChallengeMethod === "string" ? input.codeChallengeMethod.trim() : "";
  validateCodeChallenge(codeChallenge, codeChallengeMethod);

  const client = await resolveClient(clientId);
  const allowedUris = clientRedirectUris(client);
  if (!matchesRegisteredRedirectUri(redirectUri, allowedUris)) {
    throw new OAuthError(400, "invalid_redirect_uri", "redirect_uri is not registered for this client");
  }
  if (!Array.isArray(input.scopes)) {
    throw new OAuthError(400, "invalid_scope", "scopes must be an array");
  }
  const scopes = parseScopeParam(input.scopes.join(" "));
  const allowedProjectIds = deps.parseAllowedProjectIds(input.allowedProjectIds, userId);
  const resource = normalizeResource(input.resource ?? null, origin);

  const code = `a1code_${randomBytes(24).toString("base64url")}`;
  const now = Date.now();
  db.prepare(`
    INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, scopes, allowed_project_ids, resource, code_challenge, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    sha256Hex(code),
    client.client_id,
    userId,
    redirectUri,
    scopes.join(" "),
    allowedProjectIds ? JSON.stringify(allowedProjectIds) : null,
    resource,
    codeChallenge,
    now + AUTH_CODE_TTL_MS,
  );

  const dest = new URL(redirectUri);
  dest.searchParams.set("code", code);
  if (typeof input.state === "string" && input.state.length > 0) {
    dest.searchParams.set("state", input.state);
  }
  return { redirectTo: dest.toString() };
}

export function listOAuthApps(userId: number, deps: OAuthDeps): OAuthAppGrant[] {
  const now = Date.now();
  const rows = all<OAuthRefreshTokenRow & { client_uri: string | null; access_last_used: number | null }>(
    db.prepare(`
      SELECT r.*, c.client_uri,
        (SELECT MAX(t.last_used_at) FROM api_tokens t WHERE t.oauth_family_id = r.family_id) AS access_last_used
      FROM oauth_refresh_tokens r
      JOIN oauth_clients c ON c.client_id = r.client_id
      WHERE r.user_id = ? AND r.revoked_at IS NULL AND r.replaced_by_id IS NULL AND r.expires_at > ?
      ORDER BY r.created_at DESC
    `),
    userId,
    now,
  );
  return rows.map((r) => ({
    familyId: r.family_id,
    clientId: r.client_id,
    clientName: r.client_name,
    clientUri: r.client_uri,
    scopes: deps.parseStoredScopes(r.scopes),
    allowedProjectIds: deps.parseStoredAllowedProjectIds(r.allowed_project_ids),
    createdAt: r.created_at,
    lastUsedAt:
      r.access_last_used !== null && r.last_used_at !== null
        ? Math.max(r.access_last_used, r.last_used_at)
        : (r.access_last_used ?? r.last_used_at),
    expiresAt: r.expires_at,
  }));
}

export function revokeOAuthApp(userId: number, familyId: string, deps: OAuthDeps): boolean {
  const existing = one<{ id: number }>(
    db.prepare("SELECT id FROM oauth_refresh_tokens WHERE user_id = ? AND family_id = ? LIMIT 1"),
    userId,
    familyId,
  );
  if (!existing) return false;
  revokeOAuthFamily(userId, familyId, deps);
  return true;
}
