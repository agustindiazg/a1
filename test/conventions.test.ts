import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

// oxlint (npm run lint) and tsc are the linters, and neither may be switched off inline: no
// eslint-/oxlint-disable, @ts-ignore, @ts-nocheck or @ts-expect-error. The constraint behind such a
// comment belongs in the code (a type, a validated cast) or in a plain comment saying what is intentional.
const DIRECTIVE = /\b((?:eslint|oxlint)-disable(?:-next-line|-line)?|@ts-ignore|@ts-nocheck|@ts-expect-error)\b/;

test("no lint or type-check suppression directives in source", async () => {
  const offenders: string[] = [];
  for (const dir of ["server", "shared", "web/src", "test", "e2e"]) {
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

// Same-named top-level helpers in two modules drift apart (sha256Hex, pad2 and prefersReducedMotion
// each had two copies). Export one and import it. These pairs are a server function and its
// web-store counterpart with different inputs, so they're allowed.
const SERVER_CLIENT_PAIRS = new Set(["addDaysIso", "prefsOf", "profileOf", "toProfile"]);

test("no top-level helper is defined twice across server, shared and web/src/lib", async () => {
  const seen = new Map<string, string[]>();
  for (const dir of ["server", "shared", "web/src/lib"]) {
    for (const entry of await readdir(dir, { recursive: true })) {
      if (!/\.tsx?$/.test(entry)) continue;
      const src = await readFile(`${dir}/${entry}`, "utf8");
      for (const m of src.matchAll(/^(?:export )?(?:async )?function (\w+)/gm)) {
        const name = m[1] ?? "";
        seen.set(name, [...(seen.get(name) ?? []), `${dir}/${entry}`]);
      }
    }
  }
  const dupes = [...seen].filter(([name, files]) => files.length > 1 && !SERVER_CLIENT_PAIRS.has(name)).map(([name, files]) => `${name}: ${files.join(", ")}`);
  assert.deepEqual(dupes, [], "Export the helper from one module and import it instead of defining it again.");
});
