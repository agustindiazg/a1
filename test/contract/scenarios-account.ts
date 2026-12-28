// Contract scenarios: sign-in, the account and its sessions, tokens and connected apps — the
// requests the Swift apps make, with the bodies they send (ios/A1Kit/Sources/A1Kit/APIClient*.swift).
import { createHash, randomBytes } from "node:crypto";
import { client, PW } from "../helpers.ts";
import type { ApiToken, DeletionPreview, OAuthAppGrant, SessionInfo } from "../../shared/types.ts";
import { bodyOf, signup, type Account, type Ctx } from "./context.ts";

// A 1×1 PNG: the smallest photo the server takes.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==", "base64");

export async function authScenarios(ctx: Ctx): Promise<void> {
  const { rec } = ctx;
  const guest = client(ctx.base);
  await rec.call(guest, "GET /api/password-reset");
  await rec.call(guest, "POST /api/guest", {});
  bodyOf(await rec.call(guest, "POST /api/me/upgrade", { username: "contract_guest", password: PW, email: "guest@example.com" }), "upgrade");
  await rec.call(guest, "POST /api/logout", {});
  bodyOf(await rec.call(guest, "POST /api/login", { username: "contract_guest", password: PW }), "login");
}

export async function meScenarios(ctx: Ctx, a: Account): Promise<void> {
  const { rec } = ctx;
  await rec.call(a.c, "PATCH /api/me", { displayName: "Contract A", timezone: "America/Buenos_Aires" });
  await rec.call(a.c, "PATCH /api/me", { email: null, defaultCompleted: "hide", startView: "today" });
  bodyOf(await rec.upload(a.c, "PUT /api/me/avatar", PNG, "image/png"), "avatar");
  const photo = await rec.fetchRaw(a.c, `/api/users/${a.id}/avatar?v=1`);
  await photo.arrayBuffer();
  await rec.call(a.c, "DELETE /api/me/avatar");
  const exported = await rec.fetchRaw(a.c, "/api/me/export");
  await exported.arrayBuffer();
}

/** Sessions, password and account deletion, on an account of their own. */
export async function sessionScenarios(ctx: Ctx): Promise<void> {
  const { rec } = ctx;
  const c = await signup(ctx, "contract_c", "contract-phone");
  const other = client(ctx.base, "contract-laptop");
  const otherTablet = client(ctx.base, "contract-tablet");
  await other("POST", "/api/login", { username: c.username, password: PW });
  await otherTablet("POST", "/api/login", { username: c.username, password: PW });
  const { sessions } = bodyOf(await rec.call<{ sessions: SessionInfo[] }>(c.c, "GET /api/me/sessions"), "sessions");
  const laptop = sessions.find((s) => s.userAgent === "contract-laptop");
  if (!laptop) throw new Error("no laptop session");
  bodyOf(await rec.call(c.c, `DELETE /api/me/sessions/${laptop.id}`), "revoke session");
  bodyOf(await rec.call(c.c, "DELETE /api/me/sessions"), "revoke others");
  bodyOf(await rec.call(c.c, "POST /api/me/password", { currentPassword: PW, newPassword: "password456" }), "password");
  const preview = bodyOf(await rec.call<DeletionPreview>(c.c, "GET /api/me/deletion-preview"), "deletion preview");
  bodyOf(await rec.call(c.c, "DELETE /api/me", { password: "password456", planToken: preview.planToken }), "delete account");
}

export async function tokenScenarios(ctx: Ctx, a: Account): Promise<void> {
  const { rec } = ctx;
  const created = bodyOf(
    await rec.call<{ token: ApiToken }>(a.c, "POST /api/tokens", { name: "Contract", scopes: ["read", "tasks:write"], expiresInDays: 30, allowedProjectIds: [a.projectId] }),
    "token",
  );
  await rec.call(a.c, "POST /api/tokens", { name: "Contract forever", scopes: ["read"], expiresInDays: null, allowedProjectIds: null });
  await rec.call(a.c, "GET /api/tokens");
  bodyOf(await rec.call(a.c, `DELETE /api/tokens/${created.token.id}`), "revoke token");
  await connectOAuthApp(ctx, a);
  const { apps } = bodyOf(await rec.call<{ apps: OAuthAppGrant[] }>(a.c, "GET /api/oauth/apps"), "apps");
  const [app] = apps;
  if (!app) throw new Error("no connected app");
  bodyOf(await rec.call(a.c, `DELETE /api/oauth/apps/${app.familyId}`, undefined, "DELETE /api/oauth/apps/:id"), "disconnect app");
}

/** A connected app to list and disconnect (setup only: the OAuth flow itself isn't the apps' API). */
async function connectOAuthApp(ctx: Ctx, a: Account): Promise<void> {
  const redirectUri = "http://127.0.0.1:54399/cb";
  const reg = await fetch(`${ctx.base}/oauth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_name: "Contract Client", redirect_uris: [redirectUri] }),
  });
  const registered: unknown = bodyOf({ status: reg.status, body: await reg.json() }, "oauth register");
  const clientId = typeof registered === "object" && registered !== null && "client_id" in registered ? String(registered.client_id) : "";
  const verifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(verifier).digest("base64url");
  const approved = bodyOf(
    await a.c<{ redirectTo: string }>("POST", "/api/oauth/authorize", { clientId, redirectUri, codeChallenge, codeChallengeMethod: "S256", scopes: ["read"] }),
    "oauth authorize",
  );
  const code = new URL(approved.redirectTo).searchParams.get("code") ?? "";
  const tok = await fetch(`${ctx.base}/oauth/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "authorization_code", code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier }),
  });
  bodyOf({ status: tok.status, body: await tok.text() }, "oauth token");
}
