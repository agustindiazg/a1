// Requests anyone can send: an odd request line, a body split mid-character, a push endpoint inside our network,
// a forged Host on a password reset. None may crash the server, corrupt data or point it somewhere it shouldn't.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isRecord } from "../shared/decode.ts";
import { postPublic, RefusedError } from "../server/public-fetch.ts";
import { newAccount, startServer, type TestServer } from "./helpers.ts";

const OUTBOX = join(mkdtempSync(join(tmpdir(), "a1-hardening-")), "outbox.jsonl");
let srv: TestServer;
let port = 0;
before(async () => {
  srv = await startServer(":memory:", { MAIL_OUTBOX: OUTBOX, A1_DOMAIN: "a1.example.com" });
  port = Number(new URL(srv.base).port);
});
after(async () => {
  await srv.stop();
  rmSync(dirname(OUTBOX), { recursive: true, force: true });
});

function textField(value: unknown, key: string): string | undefined {
  const field = isRecord(value) ? value[key] : undefined;
  return typeof field === "string" ? field : undefined;
}

/** Sends `head` as the raw start of a request and answers the response's status and content type. */
function rawRequest(head: string): Promise<{ status: number; type: string }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(head));
    let got = "";
    socket.setEncoding("utf8").on("data", (chunk: string) => (got += chunk));
    socket.on("end", () => {
      const [status = "0"] = /^HTTP\/1\.1 (\d{3}) /.exec(got)?.slice(1) ?? [];
      resolve({ status: Number(status), type: /\r\ncontent-type: ([^;\r]+)/i.exec(got)?.[1] ?? "" });
    });
    socket.on("error", reject);
  });
}

const get = (target: string, method = "GET") => rawRequest(`${method} ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);

test("odd request targets are answered for what they are, and the server keeps running", async () => {
  // "//" used to end the process. It's a path here, never a host.
  // The app's page, or 404 where the web app isn't built: either way an answer, not a crash.
  for (const target of ["//", "//x/../api/health"]) assert.ok([200, 404].includes((await get(target)).status), target);
  // The absolute form (RFC 9112 §3.2.2) keeps its path and query.
  assert.deepEqual(await get("http://elsewhere.example/api/health"), { status: 200, type: "application/json" });
  assert.deepEqual(await get("*", "OPTIONS"), { status: 400, type: "application/json" });
  assert.equal((await fetch(`${srv.base}/api/health`)).status, 200);
});

test("a JSON body split in the middle of a character arrives intact", async () => {
  const ana = await newAccount(srv.base, "split_ana");
  const body = "Canción ñandú pingüino — ".repeat(40);
  const bytes = Buffer.from(JSON.stringify({ projectId: ana.projectId, title: "Split", body }));
  // Cut inside the two bytes of the first "ó".
  const cut = bytes.indexOf(Buffer.from("ó")) + 1;
  const created = await new Promise<{ status: number; body: string | undefined }>((resolve, reject) => {
    const req = request(`${srv.base}/api/notes`, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: ana.c.cookie, "Content-Length": bytes.length },
    }, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (chunk: string) => (text += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: textField(JSON.parse(text), "body") }));
    });
    req.on("error", reject);
    req.write(bytes.subarray(0, cut));
    void sleep(50).then(() => req.end(bytes.subarray(cut)));
  });
  assert.equal(created.status, 201);
  assert.equal(created.body, body);
});

test("push subscriptions only take public HTTPS endpoints", async () => {
  const ben = await newAccount(srv.base, "push_ben");
  const keys = { p256dh: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U", auth: "tBHItJI5svbpez7KI4CCXg" };
  for (const endpoint of [
    "http://push.example.invalid/sub",
    "https://127.0.0.1/internal",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/x",
    "https://10.0.0.5/x",
    "https://push.example.invalid:8443/sub",
    "https://user:pw@push.example.invalid/sub",
  ]) {
    assert.equal((await ben.c("POST", "/api/push/subscribe", { endpoint, keys })).status, 400, endpoint);
  }
  assert.equal((await ben.c("POST", "/api/push/subscribe", { endpoint: "https://push.example.invalid/sub/1", keys })).status, 201);
});

test("a push is only ever posted to the public internet, whatever the endpoint's name resolves to", async () => {
  const send = (endpoint: string) =>
    postPublic(endpoint, { headers: {}, body: new Uint8Array([1]), signal: AbortSignal.timeout(2000) });
  // "localhost" passes the check at subscribe time (it's a name); the lookup when connecting refuses it.
  for (const endpoint of ["https://localhost/x", "https://127.0.0.1/x", "http://push.example.invalid/x"]) {
    await assert.rejects(send(endpoint), RefusedError, endpoint);
  }
});

test("a password-reset link points at A1_DOMAIN, whatever Host the request sent", async () => {
  const cleo = await newAccount(srv.base, "host_cleo");
  assert.equal((await cleo.c("PATCH", "/api/me", { email: "cleo@example.com" })).status, 200);
  const body = JSON.stringify({ identifier: "host_cleo" });
  const status = await new Promise<number>((resolve, reject) => {
    const req = request(`${srv.base}/api/password-reset`, {
      method: "POST",
      headers: { Host: "evil.example", "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
    }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end(body);
  });
  assert.equal(status, 200);
  assert.ok(existsSync(OUTBOX));
  const mail = readFileSync(OUTBOX, "utf8").trim().split("\n").map((line): unknown => JSON.parse(line))
    .filter((m) => textField(m, "to") === "cleo@example.com").at(-1);
  const text = textField(mail, "text");
  assert.ok(text !== undefined);
  assert.match(text, /https:\/\/a1\.example\.com\/reset-password\?token=/);
  assert.doesNotMatch(text, /evil\.example/);
});
