// Architecture checks the codebase owns, instead of a reviewer remembering them:
// 1. Import boundaries: web and server never import each other, and shared imports neither.
//    web runs in browsers and server in Node; shared is the only code both may use.
// 2. Dead code (knip): no unused files, exports, types or dependencies beyond knip-baseline.json.
//    The baseline only shrinks: after removing dead code, A1_UPDATE_KNIP=1 npm test rewrites it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");
type Area = "web" | "server" | "shared";
const FORBIDDEN: Record<Area, Area[]> = { web: ["server"], server: ["web"], shared: ["web", "server"] };

/** Every module specifier a source imports or re-exports (static, side-effect and dynamic). */
function specifiers(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  const patterns = [/\b(?:import|export)\b[^;"'`]*?\bfrom\s*["']([^"']+)["']/g, /\bimport\s*["']([^"']+)["']/g, /\bimport\(\s*["']([^"']+)["']\s*\)/g];
  return patterns.flatMap((p) => [...code.matchAll(p)].map((m) => m[1] ?? ""));
}

/** The area a repo-relative path is in, or null for anything else (packages, scripts, tests). */
function areaOf(path: string): Area | null {
  const top = path.split("/")[0];
  return top === "web" || top === "server" || top === "shared" ? top : null;
}

/** Where `specifier`, imported from repo-relative `file`, points (null for a package). */
function target(file: string, specifier: string): string | null {
  if (specifier.startsWith("@/")) return join("web/src", specifier.slice(2));
  if (!specifier.startsWith(".")) return null;
  return normalize(join(dirname(file), specifier));
}

function violations(file: string, source: string): string[] {
  const from = areaOf(file);
  if (from === null) return [];
  return specifiers(source).flatMap((s) => {
    const to = target(file, s);
    const area = to === null ? null : areaOf(to);
    return area !== null && FORBIDDEN[from].includes(area) ? [`${file} imports ${s} (${from} → ${area})`] : [];
  });
}

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((f) => /\.(ts|tsx|js|mjs)$/.test(f) && !f.includes("node_modules"))
    .map((f) => join(dir, f));
}

test("import boundaries: web ↛ server, server ↛ web, shared ↛ either", () => {
  const files = ["web", "server", "shared"].flatMap(sources);
  assert.ok(files.length > 50, "found the sources");
  const found = files.flatMap((f) => violations(f, readFileSync(join(ROOT, f), "utf8")));
  assert.deepEqual(found, [], "Move what both sides need into shared/, or call the server over HTTP.");
});

test("import boundaries: the checker sees every import form", () => {
  const src = [
    'import { a } from "../../server/db.ts";',
    'import type {\n  B,\n} from "../../server/types.ts";',
    'export * from "../../server/x.ts";',
    'import "../../server/side-effect.ts";',
    'const m = await import("../../server/lazy.ts");',
    'import { ok } from "../../shared/types.ts";',
    'import { local } from "@/lib/api";',
    'import React from "react";',
    '// import { gone } from "../../server/comment.ts";',
  ].join("\n");
  assert.equal(violations("web/src/x.ts", src).length, 5);
  assert.deepEqual(violations("shared/x.ts", 'import { a } from "../web/src/lib/api.ts";\nimport { b } from "../server/db.ts";').length, 2);
  assert.deepEqual(violations("server/x.ts", 'import { s } from "../shared/types.ts";'), []);
  assert.deepEqual(violations("shared/x.ts", 'import { s } from "@/lib/api";'), ["shared/x.ts imports @/lib/api (shared → web)"]);
});

type KnipIssue = Record<string, unknown> & { file: string };

/** knip's JSON report as "kind file name" lines (one per unused export, type, dependency, file…). */
function knipFindings(): string[] {
  const run = spawnSync("npx", ["--no-install", "knip", "--reporter", "json", "--no-exit-code"], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });
  assert.equal(run.status, 0, run.stderr);
  const report: unknown = JSON.parse(run.stdout);
  assert.ok(typeof report === "object" && report !== null && "issues" in report && Array.isArray(report.issues), "knip --reporter json: { issues: [] }");
  const issues: KnipIssue[] = report.issues.filter((i): i is KnipIssue => typeof i === "object" && i !== null && "file" in i && typeof i.file === "string");
  return issues.flatMap((issue) => Object.entries(issue).flatMap(([kind, items]) => (Array.isArray(items) ? items.map((it) => `${kind} ${issue.file} ${nameOf(it)}`) : []))).sort();
}

function nameOf(item: unknown): string {
  if (typeof item === "object" && item !== null && "name" in item) return String(item.name);
  return String(item);
}

const KNIP_BASELINE = join(ROOT, "knip-baseline.json");

test("dead code: knip finds nothing beyond knip-baseline.json", { timeout: 60_000 }, () => {
  const found = knipFindings();
  if (process.env["A1_UPDATE_KNIP"] === "1") writeFileSync(KNIP_BASELINE, `${JSON.stringify(found, null, 2)}\n`);
  const parsed: unknown = JSON.parse(readFileSync(KNIP_BASELINE, "utf8"));
  const baseline = Array.isArray(parsed) ? parsed.map(String) : [];
  const added = found.filter((f) => !baseline.includes(f));
  assert.deepEqual(added, [], `New dead code (run \`npx knip\` for locations). Delete it, or use it; ${relative(ROOT, KNIP_BASELINE)} only shrinks.`);
  const gone = baseline.filter((b) => !found.includes(b));
  assert.deepEqual(gone, [], "Dead code was removed: lock it in with A1_UPDATE_KNIP=1 npm test.");
});
