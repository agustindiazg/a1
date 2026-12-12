import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// CI runs `npm test`, so the lint ratchet (scripts/lint.ts) is enforced from here too.
test("npm run lint: no lint findings beyond lint-baseline.json", () => {
  const run = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", "scripts/lint.ts"], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr || run.stdout);
});
