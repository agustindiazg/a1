// A temporary id (a task or subtask the server hasn't confirmed) must never reach an API request.
// Two deterministic checks: the type checker rejects one in a task or subtask path, and store.ts can't
// sidestep that, because every task and subtask path in web/src is built by web/src/lib/api-paths.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "..");

/** Type-checks `source` as a web module; returns the errors as "line: TScode". */
async function typeErrors(source: string): Promise<string[]> {
  // Inside the repo, so the case resolves node_modules like the app does.
  const dir = await mkdtemp(join(ROOT, "test/.branded-ids-"));
  try {
    await writeFile(join(dir, "case.ts"), source);
    await writeFile(join(dir, "tsconfig.json"), JSON.stringify({ extends: join(ROOT, "tsconfig.web.json"), files: ["case.ts"], include: [] }));
    const result = await run(join(ROOT, "node_modules/.bin/tsc"), ["-p", join(dir, "tsconfig.json")]).catch((err: { stdout?: string }) => ({ stdout: err.stdout ?? "" }));
    // Every error, so a broken case (say, an import that doesn't resolve) can't pass unnoticed.
    return [...result.stdout.matchAll(/^(?:\S*case\.ts\((\d+),\d+\): )?error (TS\d+)/gm)].map((m) => `${m[1] ?? "?"}: ${m[2]}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const from = (file: string) => JSON.stringify(join(ROOT, "web/src/lib", file));

test("server ids type-check in API paths; a temporary id goes only into the outbox", async () => {
  const ok = [
    `import { queuedTaskPath, subtaskPath, taskPath } from ${from("api-paths.ts")};`,
    `import { createTempIds, toServerId } from ${from("temp-ids.ts")};`,
    "const ids = createTempIds();",
    `export const paths = [taskPath(toServerId(1)), subtaskPath(toServerId(2), "promote"), queuedTaskPath(ids.next()), queuedTaskPath(toServerId(3), "restore")];`,
  ];
  assert.deepEqual(await typeErrors(ok.join("\n")), []);
});

test("a temporary, unchecked or not-yet-confirmed id does not type-check in a task or subtask path", async () => {
  const bad = [
    `import { subtaskPath, taskPath } from ${from("api-paths.ts")};`,
    `import { createTempIds } from ${from("temp-ids.ts")};`,
    "const ids = createTempIds();",
    "export const temp = taskPath(ids.next());",
    "export const tempSub = subtaskPath(ids.next());",
    "export const plain = taskPath(5);",
    "export const unconfirmed = subtaskPath(ids.resolve(-1));",
  ];
  // One error per line from line 4: the argument isn't assignable to ServerId.
  assert.deepEqual(await typeErrors(bad.join("\n")), ["4: TS2345", "5: TS2345", "6: TS2345", "7: TS2345"]);
});

test("every task and subtask API path in web/src is built by api-paths.ts", async () => {
  const offenders: string[] = [];
  for (const entry of await readdir(join(ROOT, "web/src"), { recursive: true })) {
    if (!/\.tsx?$/.test(entry) || entry.endsWith("api-paths.ts")) continue;
    const lines = (await readFile(join(ROOT, "web/src", entry), "utf8")).split("\n");
    lines.forEach((line, i) => {
      if (/\/api\/(tasks|subtasks)\/\$\{/.test(line)) offenders.push(`web/src/${entry}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], "Build the path with taskPath/subtaskPath (or queuedTaskPath for the outbox) from web/src/lib/api-paths.ts.");
});
