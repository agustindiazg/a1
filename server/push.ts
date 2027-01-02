// Zero-dependency Web Push (VAPID + RFC 8291 aes128gcm) using only Node built-in `node:crypto`.

import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";
import { all, db, one, type PushSubscriptionRow } from "./db.ts";
import { avatarUrl } from "../shared/types.ts";
import { postPublic } from "./public-fetch.ts";

type VapidKeys = { publicKey: string; privateKeyPem: string; subject: string };

let cachedVapid: VapidKeys | null = null;

function getVapidKeys(): VapidKeys {
  if (cachedVapid) return cachedVapid;
  const subject = process.env["VAPID_SUBJECT"] ?? "mailto:admin@localhost";
  const envPub = process.env["VAPID_PUBLIC_KEY"];
  const envPriv = process.env["VAPID_PRIVATE_KEY"];
  if (envPub && envPriv) {
    cachedVapid = { publicKey: envPub, privateKeyPem: envPriv, subject };
    return cachedVapid;
  }
  const pubRow = one<{ value: string }>(db.prepare("SELECT value FROM server_config WHERE key = 'vapid_public_key'"));
  const privRow = one<{ value: string }>(db.prepare("SELECT value FROM server_config WHERE key = 'vapid_private_key'"));
  if (pubRow && privRow) {
    cachedVapid = { publicKey: pubRow.value, privateKeyPem: privRow.value, subject };
    return cachedVapid;
  }
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const rawPub = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ]).toString("base64url");
  const privPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  db.prepare("INSERT OR REPLACE INTO server_config (key, value) VALUES ('vapid_public_key', ?)").run(rawPub);
  db.prepare("INSERT OR REPLACE INTO server_config (key, value) VALUES ('vapid_private_key', ?)").run(privPem);
  cachedVapid = { publicKey: rawPub, privateKeyPem: privPem, subject };
  return cachedVapid;
}

export function getVapidPublicKey(): string {
  return getVapidKeys().publicKey;
}

function vapidAuthHeader(endpoint: string): string {
  const { publicKey, privateKeyPem, subject } = getVapidKeys();
  const aud = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const header = Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })).toString("base64url");
  const claims = Buffer.from(JSON.stringify({ aud, exp, sub: subject })).toString("base64url");
  const signingInput = `${header}.${claims}`;
  const sig = sign("sha256", Buffer.from(signingInput), {
    key: createPrivateKey(privateKeyPem),
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `vapid t=${signingInput}.${sig}, k=${publicKey}`;
}

function encryptAes128Gcm(plaintext: Buffer, clientPublicKeyB64: string, authSecretB64: string): Buffer {
  const uaPublic = Buffer.from(clientPublicKeyB64, "base64url");
  const authSecret = Buffer.from(authSecretB64, "base64url");
  const asEcdh = createECDH("prime256v1");
  asEcdh.generateKeys();
  const asPublic = asEcdh.getPublicKey();
  const sharedSecret = asEcdh.computeSecret(uaPublic);

  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", sharedSecret, authSecret, keyInfo, 32));

  const salt = randomBytes(16);
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));

  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  const header = Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic]);
  return Buffer.concat([header, encrypted]);
}

const qSubsForUsers = db.prepare(`
  SELECT s.* FROM push_subscriptions s
  JOIN project_prefs p ON p.user_id = s.user_id AND p.project_id = ?1
  WHERE p.push = 1 AND p.muted = 0 AND s.user_id != ?2
`);
const qSubsForSingleUser = db.prepare("SELECT * FROM push_subscriptions WHERE user_id = ?");
const qDeleteSub = db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?");
const qActor = db.prepare(`
  SELECT u.username, u.display_name, a.version AS avatar_version
  FROM users u LEFT JOIN avatars a ON a.user_id = u.id WHERE u.id = ?`);

/** What the service worker receives. `icon` is the actor's photo URL (same origin), when they have one. */
export type PushPayload = { title: string; body: string; projectId: number; icon?: string };
export type PushEvent = { action: "added to" | "completed in"; projectName: string; body: string };

/** Builds the notification for an action by `actorId`: "Ana (@ana) added to Groceries" (or "@ana ..." without a display name). */
export function buildPushPayload(projectId: number, actorId: number, event: PushEvent): PushPayload {
  const actor = one<{ username: string; display_name: string | null; avatar_version: number | null }>(qActor, actorId);
  // Always carry the @username: display names aren't unique, so the name alone could pass as someone else.
  const name = !actor ? "Someone" : actor.display_name ? `${actor.display_name} (@${actor.username})` : `@${actor.username}`;
  return {
    title: `${name} ${event.action} ${event.projectName}`,
    body: event.body,
    projectId,
    ...(actor?.avatar_version != null ? { icon: avatarUrl(actorId, actor.avatar_version) } : {}),
  };
}

function deliverPush(subs: PushSubscriptionRow[], payload: PushPayload): void {
  if (subs.length === 0) return;
  const raw = Buffer.from(JSON.stringify(payload), "utf8");
  for (const sub of subs) {
    void (async () => {
      try {
        const body = encryptAes128Gcm(raw, sub.p256dh, sub.auth);
        // The endpoint is whatever the subscriber sent: it may only reach the public internet (push services are there).
        const status = await postPublic(sub.endpoint, {
          headers: {
            TTL: "60",
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            Authorization: vapidAuthHeader(sub.endpoint),
          },
          body: new Uint8Array(body),
          signal: AbortSignal.timeout(8000),
        });
        if (status === 404 || status === 410) qDeleteSub.run(sub.endpoint);
      } catch {
        // best-effort delivery; ignore transient push service failures
      }
    })();
  }
}

/** Fire-and-forget Web Push delivery to subscribed project members (other than actor). */
export function notifyProjectPush(projectId: number, actorId: number, event: PushEvent): void {
  const subs = all<PushSubscriptionRow>(qSubsForUsers, projectId, actorId);
  if (subs.length === 0) return;
  deliverPush(subs, buildPushPayload(projectId, actorId, event));
}

/** Fire-and-forget Web Push delivery for a personal task reminder. */
export function notifyReminderPush(userId: number, payload: PushPayload): void {
  const subs = all<PushSubscriptionRow>(qSubsForSingleUser, userId);
  if (subs.length === 0) return;
  deliverPush(subs, payload);
}
