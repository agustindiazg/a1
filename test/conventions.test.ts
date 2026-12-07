import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

// oxlint (npm run lint) and tsc are the linters, and neither may be switched off inline: no
// eslint-/oxlint-disable, @ts-ignore, @ts-nocheck or @ts-expect-error. The constraint behind such a
// comment belongs in the code (a type, a validated cast) or in a plain comment saying what is intentional.
const DIRECTIVE = /\b((?:eslint|oxlint)-disable(?:-next-line|-line)?|@ts-ignore|@ts-nocheck|@ts-expect-error)\b/;

test("no lint or type-check suppression directives in source", async () => {
  const offenders: string[] = [];
  for (const dir of ["server", "shared", "web/src", "test"]) {
    for (const entry of await readdir(dir, { recursive: true })) {
      if (!/\.(ts|tsx)$/.test(entry) || `${dir}/${entry}` === "test/conventions.test.ts") continue;
      const lines = (await readFile(`${dir}/${entry}`, "utf8")).split("\n");
      lines.forEach((line, i) => {
        const m = DIRECTIVE.exec(line);
        if (m) offenders.push(`${dir}/${entry}:${i + 1} ${m[1]}`);
      });
    }
  }
  assert.deepEqual(
    offenders,
    [],
    "Remove the suppression: fix the type (or add a precise cast), or replace it with a plain comment such as `// intentionally not on x` when the dependency list is deliberate. Lint rules are enforced by oxlint (npm run lint) with no inline opt-outs.",
  );
});
