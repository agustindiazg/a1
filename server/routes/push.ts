import { isRecord } from "../../shared/decode.ts";
import { db } from "../db.ts";
import { getVapidPublicKey } from "../push.ts";
import { isPublicHttpsUrl } from "../public-fetch.ts";
import { text } from "../validation.ts";
import { HttpError, json, readJson } from "../http.ts";
import { sessionRoute } from "../router.ts";

export function registerPushRoutes(): void {
  sessionRoute("GET", "/api/push/public-key", (_req, res) => {
    json(res, 200, { publicKey: getVapidPublicKey() });
  });

  sessionRoute("POST", "/api/push/subscribe", async (req, res, { user }) => {
    const body = await readJson(req);
    const endpoint = text(body["endpoint"], "Endpoint", 2048);
    // Push services are public HTTPS hosts; anything else would have this server POST into its own network.
    if (!isPublicHttpsUrl(endpoint)) throw new HttpError(400, "Invalid endpoint URL");
    // Arrays read as having no keys, so they fail just like a missing object.
    const keys: Record<string, unknown> = isRecord(body["keys"]) ? body["keys"] : {};
    const p256dh = text(keys["p256dh"], "p256dh", 256);
    const auth = text(keys["auth"], "auth", 128);
    db.prepare(
      `
        INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth
      `,
    ).run(endpoint, user.id, p256dh, auth, Date.now());
    json(res, 201, { ok: true });
  });

  sessionRoute("DELETE", "/api/push/subscribe", async (req, res, { user }) => {
    const body = await readJson(req);
    const endpoint = text(body["endpoint"], "Endpoint", 2048);
    db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").run(endpoint, user.id);
    json(res, 204);
  });
}
