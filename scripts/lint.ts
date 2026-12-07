// Runs oxlint and fails on any lint debt beyond lint-baseline.json, per file and rule. The baseline
// only shrinks: `node scripts/lint.ts --update` rewrites it, and review sees every line it gains.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

type Diagnostic = { code: string; filename: string; message: string; help?: string; labels: { span: { line: number } }[] };
type Baseline = Record<string, Record<string, number>>;

const FIX: Record<string, string> = {
  "typescript(no-non-null-assertion)": "narrow with a check, or change the type so the value can't be missing (a discriminated union).",
  "typescript(no-unsafe-type-assertion)": "validate the value at the boundary (a parse function) instead of casting.",
  "typescript(no-floating-promises)": "await it, return it, or mark fire-and-forget with `void`.",
  "typescript(no-unnecessary-condition)": "delete the check: the type says it can't happen.",
  "typescript(switch-exhaustiveness-check)": "add the missing cases; with a union, let the type prove exhaustiveness.",
  "eslint(complexity)": "split the function, or replace flag checks with a discriminated union and a switch.",
  "eslint(max-depth)": "return early or extract the inner block.",
  "eslint(max-lines)": "split the file by responsibility.",
  "eslint(max-lines-per-function)": "extract named steps.",
  "eslint(max-params)": "pass one typed object.",
};

const BASELINE = "lint-baseline.json";
// oxlint exits non-zero when it finds anything; the baseline, not its exit code, decides here.
const out = spawnSync("npx", ["--no-install", "oxlint", "-f", "json"], { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "inherit"] }).stdout;
const diagnostics = (JSON.parse(out) as { diagnostics: Diagnostic[] }).diagnostics;

const current: Baseline = {};
for (const d of diagnostics) {
  const byRule = (current[d.filename] ??= {});
  byRule[d.code] = (byRule[d.code] ?? 0) + 1;
}

if (process.argv.includes("--update")) {
  const sorted = Object.fromEntries(Object.keys(current).sort().map((f) => [f, Object.fromEntries(Object.entries(current[f] ?? {}).sort())]));
  writeFileSync(BASELINE, JSON.stringify(sorted, null, 2) + "\n");
  console.log(`${BASELINE}: ${diagnostics.length} known findings`);
  process.exit(0);
}

const baseline = JSON.parse(readFileSync(BASELINE, "utf8")) as Baseline;
const over = diagnostics.filter((d) => (current[d.filename]?.[d.code] ?? 0) > (baseline[d.filename]?.[d.code] ?? 0));
for (const d of over) {
  const line = d.labels[0]?.span.line ?? 0;
  console.error(`${d.filename}:${line} ${d.code} ${d.message}\n  fix: ${FIX[d.code] ?? d.help ?? "see the rule docs"}`);
}
const known = Object.values(baseline).flatMap((r) => Object.values(r)).reduce((a, b) => a + b, 0);
if (over.length > 0) {
  console.error(`\n${over.length} new lint finding(s) in files/rules already at their baseline. Fix them; don't grow ${BASELINE}.`);
  process.exit(1);
}
console.log(`lint ok: ${diagnostics.length} findings, baseline ${known}${diagnostics.length < known ? " (run `node scripts/lint.ts --update` to lock in the drop)" : ""}`);
