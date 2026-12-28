// Forgot password: GET /api/password-reset says whether email is set up (the apps hide the link until it is);
// POST /api/password-reset asks for a link by username or email; the link opens
// /reset-password?token=… in the web app, which posts the new password to /api/password-reset/confirm.
// The request answers the same whether or not an account matched, so it can't be used to find accounts.
import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { RESET_LINK_INVALID } from "../../shared/types.ts";
import { all, db, one, tx } from "../db.ts";
import { escapeHtml, HttpError, json, readJson } from "../http.ts";
import { mailConfigured, sendMail, type Mail } from "../mail.ts";
import { sha256Hex } from "../oauth.ts";
import { publicRoute } from "../router.ts";
import { parsePassword } from "../validation.ts";

const RESET_TTL_MS = 60 * 60_000;

export type PasswordResetDeps = {
  checkRateLimit: (key: string, max: number, windowMs: number) => void;
  clientIp: (req: IncomingMessage) => string;
  hashPassword: (password: string) => Promise<string>;
  endSessionStreams: (userId: number, tokens: Iterable<string>) => void;
  origin: (req: IncomingMessage) => string;
};

type ResetUser = { id: number; username: string; email: string };

const q = {
  // Saved, active accounts with an email, by username or email (both case-insensitive).
  match: db.prepare(`
    SELECT id, username, email FROM users
    WHERE is_guest = 0 AND suspended = 0 AND email IS NOT NULL
      AND (username = ?1 COLLATE NOCASE OR email = ?1 COLLATE NOCASE)`),
  save: db.prepare(`
    INSERT INTO password_resets (user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at,
      created_at = excluded.created_at`),
  byHash: db.prepare("SELECT user_id, expires_at FROM password_resets WHERE token_hash = ?"),
  consume: db.prepare("DELETE FROM password_resets WHERE user_id = ? AND token_hash = ? AND expires_at > ?"),
  purge: db.prepare("DELETE FROM password_resets WHERE expires_at < ?"),
  sessions: db.prepare("SELECT token FROM sessions WHERE user_id = ?"),
};

/** The token is unknown, expired, replaced or already used. The message is what people read; `code` is what the app checks. */
function invalidResetLink(): HttpError {
  return new HttpError(400, "This reset link has expired or was already used. Ask for a new one.", undefined, { code: RESET_LINK_INVALID });
}

function resetMail(user: ResetUser, link: string): Mail {
  const text = [
    `Someone asked to reset the password of your A1 Todo account, ${user.username}.`,
    `Choose a new password here (the link works once, for one hour):`,
    link,
    `If it wasn't you, ignore this email: your password stays as it is.`,
    ``,
    `Alguien pidió cambiar la contraseña de tu cuenta de A1 Todo, ${user.username}.`,
    `Elegí una nueva acá (el link sirve una vez, durante una hora):`,
    link,
    `Si no fuiste vos, ignorá este email: tu contraseña no cambia.`,
  ].join("\n");
  const name = escapeHtml(user.username);
  const href = escapeHtml(link);
  const html = `<p>Someone asked to reset the password of your A1 Todo account, <b>${name}</b>.</p>
<p><a href="${href}">Choose a new password</a>. The link works once, for one hour.</p>
<p>If it wasn't you, ignore this email: your password stays as it is.</p>
<hr>
<p>Alguien pidió cambiar la contraseña de tu cuenta de A1 Todo, <b>${name}</b>.</p>
<p><a href="${href}">Elegí una nueva contraseña</a>. El link sirve una vez, durante una hora.</p>
<p>Si no fuiste vos, ignorá este email: tu contraseña no cambia.</p>`;
  return { to: user.email, subject: "Reset your A1 Todo password · Cambiá tu contraseña", text, html };
}

export function registerPasswordResetRoutes(deps: PasswordResetDeps): void {
  // Whether this server can send reset links, so the apps only offer "Forgot your password?" when it works.
  publicRoute("GET", "/api/password-reset", (_req, res) => {
    json(res, 200, { enabled: mailConfigured() });
  });

  publicRoute("POST", "/api/password-reset", async (req, res) => {
    const ip = deps.clientIp(req);
    deps.checkRateLimit(`reset:ip:${ip}`, 10, 15 * 60_000);
    if (!mailConfigured()) throw new HttpError(503, "Password reset by email isn't set up on this server");
    const body = await readJson(req);
    const raw = body["identifier"];
    const identifier = typeof raw === "string" ? raw.trim().slice(0, 254) : "";
    if (!identifier) throw new HttpError(400, "Enter your username or email");
    deps.checkRateLimit(`reset:id:${identifier.toLowerCase()}`, 3, 60 * 60_000);
    const now = Date.now();
    q.purge.run(now);
    for (const user of all<ResetUser>(q.match, identifier)) {
      const token = randomBytes(32).toString("base64url");
      q.save.run(user.id, sha256Hex(token), now + RESET_TTL_MS, now);
      const link = `${deps.origin(req)}/reset-password?token=${token}`;
      // A failed send isn't reported: the answer must not reveal whether the account exists, and the
      // person can ask again.
      await sendMail(resetMail(user, link)).catch(() => undefined);
    }
    json(res, 200, { ok: true });
  });

  publicRoute("POST", "/api/password-reset/confirm", async (req, res) => {
    deps.checkRateLimit(`reset-confirm:ip:${deps.clientIp(req)}`, 20, 15 * 60_000);
    const body = await readJson(req);
    const token = typeof body["token"] === "string" ? body["token"] : "";
    const tokenHash = sha256Hex(token);
    const pending = token ? one<{ user_id: number; expires_at: number }>(q.byHash, tokenHash) : undefined;
    if (!pending || pending.expires_at <= Date.now()) {
      throw invalidResetLink();
    }
    const password = parsePassword(body["newPassword"], "New password");
    const hash = await deps.hashPassword(password);
    const ended = tx(() => {
      if (!q.consume.run(pending.user_id, tokenHash, Date.now()).changes) {
        throw invalidResetLink();
      }
      db.prepare("UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?").run(hash, Date.now(), pending.user_id);
      db.prepare("DELETE FROM temporary_passwords WHERE user_id = ?").run(pending.user_id);
      const tokens = all<{ token: string }>(q.sessions, pending.user_id).map((r) => r.token);
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(pending.user_id);
      return tokens;
    });
    deps.endSessionStreams(pending.user_id, ended);
    json(res, 200, { ok: true, signedOutSessions: ended.length });
  });
}
