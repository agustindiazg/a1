import { test } from "node:test";
import assert from "node:assert/strict";
import { TOKEN_SCOPES, normalizeScopes } from "../shared/types.ts";

// Token creation, stored rows, the OAuth `scope` parameter and the consent screen all end in
// normalizeScopes(), so these rules hold for every way a token or grant gets its scopes.

test("normalizeScopes always includes read, drops unknown names and keeps TOKEN_SCOPES order", () => {
  assert.deepEqual(normalizeScopes([]), ["read"]);
  assert.deepEqual(normalizeScopes(["sharing", "tasks:write", "bogus", "tasks:write"]), ["read", "tasks:write", "sharing"]);
  assert.deepEqual(normalizeScopes(new Set(["notes:write"])), ["read", "notes:write"]);
  assert.deepEqual(normalizeScopes(TOKEN_SCOPES), [...TOKEN_SCOPES]);
});

test("nothing outside shared/types.ts rebuilds the scope list by hand", async () => {
  const { readFile, readdir } = await import("node:fs/promises");
  const offenders: string[] = [];
  for (const dir of ["server", "web/src/components", "web/src/lib"]) {
    for (const entry of await readdir(dir, { recursive: true })) {
      if (!/\.tsx?$/.test(entry)) continue;
      const file = `${dir}/${entry}`;
      const src = await readFile(file, "utf8");
      // "keep the ones picked, in canonical order" is normalizeScopes(); a hand-rolled copy forgets `read` or the order.
      src.split("\n").forEach((line, i) => {
        if (/TOKEN_SCOPES\s*\.filter\(.*\b(picked|selected\w*)\b/.test(line)) offenders.push(`${file}:${i + 1}`);
      });
    }
  }
  assert.deepEqual(offenders, [], "use normalizeScopes(picked) from shared/types.ts instead of filtering TOKEN_SCOPES by hand");
});
