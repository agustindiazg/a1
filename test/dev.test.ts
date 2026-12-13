import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { client } from "./helpers.ts";

// Small checkout fixtures exercise the actual launcher and Vite config without
// using the developer's database, Vite cache, Git refs or preferred ports.
async function startDev(t: TestContext) {
  const cwd = mkdtempSync(join(tmpdir(), "a1-dev-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, ".git"), "gitdir: fixture\n");
  mkdirSync(join(cwd, "web"));
  writeFileSync(join(cwd, "web/index.html"), "<title>fixture</title>");
  symlinkSync(resolve("vite.config.ts"), join(cwd, "vite.config.ts"));
  symlinkSync(resolve("node_modules"), join(cwd, "node_modules"), "dir");
  const env = { ...process.env };
  delete env["DATABASE_PATH"];
  delete env["PORT"];
  delete env["A1_WEB_PORT"];
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", resolve("scripts/dev.ts")], {
    cwd,
    env,
    stdio: ["ignore", "pipe", "inherit"],
    signal: t.signal,
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const done = once(child, "exit");
    child.kill();
    await done;
  });
  let api = "";
  for await (const line of createInterface({ input: child.stdout })) {
    if (line.startsWith("Todo server on ")) api = line.slice("Todo server on ".length);
    if (line.startsWith("A1 web on ")) {
      const url = new URL(line.slice("A1 web on ".length));
      return { api, host: url.hostname, web: `http://127.0.0.1:${url.port}` };
    }
  }
  throw new Error("Dev server exited before Vite started");
}

test("two worktrees proxy to their own APIs and keep separate sessions and data", { timeout: 30000 }, async (t) => {
  const a = await startDev(t);
  const b = await startDev(t);
  assert.notEqual(a.api, b.api);
  assert.notEqual(a.web, b.web);
  assert.notEqual(a.host, b.host);
  for (const instance of [a, b]) {
    const browser = client(instance.web);
    const signup = await browser("POST", "/api/signup", { username: "same_account", password: "password123" });
    assert.equal(signup.status, 200);
    const api = client(instance.api.replace("localhost", "127.0.0.1"));
    api.cookie = browser.cookie;
    assert.equal((await api("GET", "/api/state")).status, 200);
    const other = client(instance === a ? b.web : a.web);
    other.cookie = browser.cookie;
    assert.equal((await other("GET", "/api/state")).status, 401);
  }
});
