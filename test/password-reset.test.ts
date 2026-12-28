import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RESET_LINK_INVALID, type Snapshot } from "../shared/types.ts";
import { client, newAccount, PW, startServer, subscribe, type TestServer } from "./helpers.ts";

const OUTBOX = join(mkdtempSync(join(tmpdir(), "a1-mail-")), "outbox.jsonl");
let srv: TestServer;
let BASE = "";
before(async () => {
  srv = await startServer(":memory:", { MAIL_OUTBOX: OUTBOX });
  BASE = srv.base;
});
after(() => srv.stop());

type SentMail = { to: string; text: string };

function isSentMail(value: unknown): value is SentMail {
  return typeof value === "object" && value !== null && "to" in value && "text" in value
    && typeof value.to === "string" && typeof value.text === "string";
}

function mails(): SentMail[] {
  if (!existsSync(OUTBOX)) return [];
  return readFileSync(OUTBOX, "utf8").trim().split("\n").filter(Boolean).map((line): unknown => JSON.parse(line)).filter(isSentMail);
}

function linkTo(email: string): string {
  const mail = mails().filter((m) => m.to === email).at(-1);
  assert.ok(mail, `a mail went to ${email}`);
  const token = /\/reset-password\?token=([\w-]+)/.exec(mail.text)?.[1];
  assert.ok(token, "the mail has a reset link");
  return token;
}

async function withEmail(username: string, email: string) {
  const account = await newAccount(BASE, username);
  assert.equal((await account.c("PATCH", "/api/me", { email })).status, 200);
  return account;
}

test("a reset link from the email sets a new password once and signs out every session", async () => {
  const ana = await withEmail("reset_ana", "ana@example.com");
  const stream = await subscribe(BASE, ana.c.cookie);

  // By email, any case.
  assert.equal((await client(BASE)("POST", "/api/password-reset", { identifier: "ANA@example.com" })).status, 200);
  const token = linkTo("ana@example.com");

  const anon = client(BASE);
  const short = await anon("POST", "/api/password-reset/confirm", { token, newPassword: "x" });
  assert.equal(short.status, 400);

  const ok = await anon<{ ok: boolean; signedOutSessions: number }>("POST", "/api/password-reset/confirm", { token, newPassword: "new-password-456" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.signedOutSessions, 1);
  await stream.waitEnded();
  assert.equal((await ana.c("GET", "/api/state")).status, 401);

  // The link works once.
  const again = await anon("POST", "/api/password-reset/confirm", { token, newPassword: "another-password-789" });
  assert.equal(again.status, 400);

  assert.equal((await client(BASE)("POST", "/api/login", { username: "reset_ana", password: PW })).status, 401);
  const signedIn = client(BASE);
  assert.equal((await signedIn("POST", "/api/login", { username: "reset_ana", password: "new-password-456" })).status, 200);
  assert.equal((await signedIn<Snapshot>("GET", "/api/state")).body.user.username, "reset_ana");
});

test("asking for a link answers the same whether or not an account matches", async () => {
  await withEmail("reset_ben", "ben@example.com");
  await newAccount(BASE, "reset_noemail");
  const before = mails().length;

  const byName = await client(BASE)("POST", "/api/password-reset", { identifier: "reset_ben" });
  const unknown = await client(BASE)("POST", "/api/password-reset", { identifier: "nobody@example.com" });
  const noEmail = await client(BASE)("POST", "/api/password-reset", { identifier: "reset_noemail" });
  assert.deepEqual([byName.status, unknown.status, noEmail.status], [200, 200, 200]);
  assert.deepEqual(byName.body, unknown.body);
  assert.equal(mails().length, before + 1, "only the account with an email gets a mail");

  // A newer link replaces the older one.
  const first = linkTo("ben@example.com");
  await client(BASE)("POST", "/api/password-reset", { identifier: "ben@example.com" });
  const second = linkTo("ben@example.com");
  assert.notEqual(first, second);
  assert.equal((await client(BASE)("POST", "/api/password-reset/confirm", { token: first, newPassword: "new-password-456" })).status, 400);
  assert.equal((await client(BASE)("POST", "/api/password-reset/confirm", { token: second, newPassword: "new-password-456" })).status, 200);
});

test("a made-up or empty token is turned down", async () => {
  const anon = client(BASE);
  assert.equal((await anon("POST", "/api/password-reset/confirm", { token: "nope", newPassword: "new-password-456" })).status, 400);
  assert.equal((await anon("POST", "/api/password-reset/confirm", { newPassword: "new-password-456" })).status, 400);
  assert.equal((await anon("POST", "/api/password-reset", { identifier: "  " })).status, 400);
});

test("without email set up, the server says so instead of pretending to send", async () => {
  assert.deepEqual((await client(BASE)("GET", "/api/password-reset")).body, { enabled: true });
  const bare = await startServer();
  try {
    assert.deepEqual((await client(bare.base)("GET", "/api/password-reset")).body, { enabled: false });
    const res = await client(bare.base)<{ error: string }>("POST", "/api/password-reset", { identifier: "someone" });
    assert.equal(res.status, 503);
  } finally {
    await bare.stop();
  }
});

test("a turned-down reset link says so with a code, and other 400s don't", async () => {
  const anon = client(BASE);
  type Refusal = { error: string; code?: string };
  const madeUp = await anon<Refusal>("POST", "/api/password-reset/confirm", { token: "nope", newPassword: "new-password-456" });
  assert.equal(madeUp.status, 400);
  assert.equal(madeUp.body.code, RESET_LINK_INVALID);
  assert.equal(madeUp.body.error, "This reset link has expired or was already used. Ask for a new one.");

  await withEmail("reset_code", "code@example.com");
  await client(BASE)("POST", "/api/password-reset", { identifier: "code@example.com" });
  const token = linkTo("code@example.com");
  // A weak password on a good link is a 400 too, but not about the link.
  const weak = await anon<Refusal>("POST", "/api/password-reset/confirm", { token, newPassword: "x" });
  assert.equal(weak.status, 400);
  assert.equal(weak.body.code, undefined);

  assert.equal((await anon("POST", "/api/password-reset/confirm", { token, newPassword: "new-password-456" })).status, 200);
  const used = await anon<Refusal>("POST", "/api/password-reset/confirm", { token, newPassword: "another-password-789" });
  assert.equal(used.status, 400);
  assert.equal(used.body.code, RESET_LINK_INVALID);
});
