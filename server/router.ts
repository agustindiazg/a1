import type { IncomingMessage, ServerResponse } from "node:http";
import type { TokenScope } from "../shared/types.ts";
import { HttpError } from "./http.ts";

/**
 * Authenticated principal.
 * - `via: "session"`: browser cookie session; allowed on all authenticated routes (including session-only account routes).
 * - `via: "token"`: personal API token; only allowed on routes declaring a `scope` included in `scopes`.
 */
export type SessionUser =
  | {
      id: number;
      username: string;
      guest: boolean;
      via: "session";
      token: string;
      scopes: null;
      allowedProjectIds: null;
      resource: null;
      tokenId: null;
      tokenName: null;
      tokenExpiresAt: null;
      renewed?: boolean;
    }
  | {
      id: number;
      username: string;
      guest: boolean;
      via: "token";
      scopes: ReadonlySet<TokenScope>;
      allowedProjectIds: ReadonlySet<number> | null;
      resource: string | null;
      tokenId: number;
      tokenName: string;
      tokenExpiresAt: number | null;
    };
/** A browser session. Its token-grant fields are null: a session acts with the user's full access. */
type SessionPrincipal = Extract<SessionUser, { via: "session" }>;
type PublicCtx = { params: Record<string, string>; query: URLSearchParams };
type Ctx = PublicCtx & { user: SessionUser };
type Handler = (req: IncomingMessage, res: ServerResponse, ctx: Ctx) => unknown;
type SessionHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  ctx: PublicCtx & { user: SessionPrincipal },
) => unknown;
type PublicHandler = (req: IncomingMessage, res: ServerResponse, ctx: PublicCtx) => unknown;

/** Who may call a route: anyone, browser sessions only, or sessions plus API tokens carrying that scope. */
export type Access = "public" | "session-only" | TokenScope;
export type Route = { method: string; pattern: string; regex: RegExp; maxBody?: number } & (
  | { access: "public"; handler: PublicHandler }
  | { access: "session-only"; handler: SessionHandler }
  | { access: TokenScope; handler: Handler }
);
export const routes: Route[] = [];

function routeRegex(pattern: string): RegExp {
  return new RegExp(
    `^${pattern.replace(/:(\w+)/g, (_, name: string) => `(?<${name}>${name === "token" || name === "familyId" ? "[a-zA-Z0-9_-]+" : "\\d+"})`)}$`,
  );
}

/** Runs an authenticated route after checking the principal may call it (session-only, or token scope). */
export function callRoute(
  r: Exclude<Route, { access: "public" }>,
  req: IncomingMessage,
  res: ServerResponse,
  ctx: Ctx,
): unknown {
  const { user } = ctx;
  if (r.access === "session-only") {
    if (user.via === "token") throw new HttpError(403, "This endpoint requires a browser session");
    return r.handler(req, res, { ...ctx, user });
  }
  requireScope(user, r.access);
  return r.handler(req, res, ctx);
}

/** Registers a route for browser sessions only (API tokens get 403); its handler gets a SessionPrincipal. */
export function sessionRoute(method: string, pattern: string, handler: SessionHandler): void {
  routes.push({ method, pattern, regex: routeRegex(pattern), handler, access: "session-only" });
}

/** Registers a route for sessions and for API tokens carrying `scope` (which is required, so no route is open by accident). */
export function route(
  method: string,
  pattern: string,
  handler: Handler,
  { scope, maxBody }: { scope: TokenScope; maxBody?: number },
): void {
  routes.push({ method, pattern, regex: routeRegex(pattern), handler, access: scope, ...(maxBody ? { maxBody } : {}) });
}

/** Registers a route anyone may call; its handler gets no user. */
export function publicRoute(method: string, pattern: string, handler: PublicHandler): void {
  routes.push({ method, pattern, regex: routeRegex(pattern), handler, access: "public" });
}

/** For a field that needs more than the route's own scope (the router checks that one). */
export function requireScope(user: SessionUser, scope: TokenScope): void {
  if (user.via === "token" && !user.scopes.has(scope)) {
    throw new HttpError(403, `Missing required scope: ${scope}`, {
      "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${scope}"`,
    });
  }
}
