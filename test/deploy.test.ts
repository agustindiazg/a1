import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";

// Production settings as in deploy/docker-compose.yml (Caddy in front, TRUST_PROXY=1).
async function startProd(env: Record<string, string>) {
  const proc = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "server/index.ts"], {
    env: { ...process.env, PORT: "0", DATABASE_PATH: ":memory:", NODE_ENV: "production", ...env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const [first] = await once(proc.stdout!, "data");
  const port = /localhost:(\d+)/.exec(String(first))?.[1];
  if (!port) throw new Error(`Unexpected server output: ${String(first)}`);
  return { proc, base: `http://localhost:${port}` };
}

const guestCookie = async (base: string, proto: string) =>
  (await fetch(`${base}/api/guest`, { method: "POST", headers: { "x-forwarded-proto": proto } })).headers.get("set-cookie") ?? "";

test("behind the proxy, the session cookie is Secure only for HTTPS requests (so the app also works by IP over HTTP)", async () => {
  const { proc, base } = await startProd({ TRUST_PROXY: "1" });
  try {
    assert.match(await guestCookie(base, "https"), /; Secure/);
    const http = await guestCookie(base, "http");
    assert.match(http, /^sid=/);
    assert.doesNotMatch(http, /Secure/);
  } finally {
    proc.kill();
    await once(proc, "exit");
  }
});

test("without a proxy, production cookies are always Secure", async () => {
  const { proc, base } = await startProd({ TRUST_PROXY: "" });
  try {
    assert.match(await guestCookie(base, "http"), /; Secure/);
  } finally {
    proc.kill();
    await once(proc, "exit");
  }
});

test("health check, and SIGTERM ends live streams and exits cleanly", async () => {
  const { proc, base } = await startProd({ TRUST_PROXY: "1" });
  const health = await fetch(`${base}/api/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });

  const cookie = (await guestCookie(base, "http")).split(";")[0]!;
  const events = await fetch(`${base}/api/events`, { headers: { cookie } });
  assert.equal(events.status, 200);
  const drained = (async () => { for await (const _ of events.body!) { /* until the server ends it */ } })();

  const started = Date.now();
  proc.kill("SIGTERM");
  const [code] = await once(proc, "exit");
  await drained;
  assert.equal(code, 0);
  assert.ok(Date.now() - started < 3000, "shutdown should not wait for the 5 s fallback");
});
