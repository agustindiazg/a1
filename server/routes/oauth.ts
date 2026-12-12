import {
  approveOAuthAuthorization,
  listOAuthApps,
  previewOAuthAuthorization,
  revokeOAuthApp,
  type OAuthDeps,
} from "../oauth.ts";
import { HttpError, json, readJson } from "../http.ts";
import { sessionRoute } from "../router.ts";

export function registerOAuthRoutes(oauthDeps: OAuthDeps): void {
  sessionRoute("GET", "/api/oauth/authorize/preview", async (req, res, { query }) => {
    const preview = await previewOAuthAuthorization(req, query, oauthDeps);
    json(res, 200, preview);
  });

  sessionRoute("POST", "/api/oauth/authorize", async (req, res, { user }) => {
    const body = await readJson(req);
    const result = await approveOAuthAuthorization(req, user.id, body, oauthDeps);
    json(res, 200, result);
  });

  sessionRoute("GET", "/api/oauth/apps", (_req, res, { user }) => {
    json(res, 200, { apps: listOAuthApps(user.id, oauthDeps) });
  });

  sessionRoute("DELETE", "/api/oauth/apps/:familyId", (_req, res, { user, params }) => {
    const familyId = params["familyId"];
    if (!familyId || !revokeOAuthApp(user.id, familyId, oauthDeps)) {
      throw new HttpError(404, "Connected app not found");
    }
    json(res, 204);
  });
}
