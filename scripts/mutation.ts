// npm run mutation: StrykerJS over the web store/temp ids and key server modules (not part of npm
// test: it reruns their tests once per mutant, minutes not seconds). Then a short report: the mutation
// score per file and, per file, the surviving mutants, which point at behavior no test pins down.
// Read it as a map of weak tests, not a number to chase.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const GROUPS = ["web", "server"] as const;
const TOP = Number(process.env["A1_MUTATION_TOP"] ?? 8);

type Mutant = { mutatorName: string; replacement?: string; status: string; location: { start: { line: number } } };
type FileReport = { source: string; mutants: Mutant[] };
type Report = { files: Record<string, FileReport> };

function isReport(value: unknown): value is Report {
  return typeof value === "object" && value !== null && "files" in value && typeof value.files === "object" && value.files !== null;
}

const DETECTED = new Set(["Killed", "Timeout"]);
const VALID = new Set(["Killed", "Timeout", "Survived", "NoCoverage"]);
// Top-level `function name` / `const name = …`, and methods of an object literal at indent 2 (the
// store's `actions`). Inside an object literal a 2-space line is a method, never a call.
const TOP_LEVEL = /^(?:export )?(?:async )?function (\w+)|^(?:export )?const (\w+) = /;
const OBJECT_START = /^(?:export )?const \w+(?::[^=]+)? = \{$/;
const METHOD = /^ {2}(?:async )?(\w+)\(/;

/** The function each line is in (by the nearest declaration above it). */
function enclosing(source: string): (line: number) => string {
  const starts: [number, string][] = [];
  let inObject = false;
  source.split("\n").forEach((text, i) => {
    if (/^\};?$/.test(text)) inObject = false;
    const top = TOP_LEVEL.exec(text);
    const method = inObject ? METHOD.exec(text) : null;
    const name = top?.[1] ?? top?.[2] ?? method?.[1];
    if (name !== undefined) starts.push([i + 1, name]);
    if (OBJECT_START.test(text)) inObject = true;
  });
  return (line) => starts.findLast(([start]) => start <= line)?.[1] ?? "(module)";
}

type FnStats = { killed: number; survivors: Mutant[] };

function byFunction(file: FileReport): Map<string, FnStats> {
  const nameOf = enclosing(file.source);
  const stats = new Map<string, FnStats>();
  for (const m of file.mutants.filter((x) => VALID.has(x.status))) {
    const name = nameOf(m.location.start.line);
    const s = stats.get(name) ?? { killed: 0, survivors: [] };
    if (DETECTED.has(m.status)) s.killed += 1;
    else s.survivors.push(m);
    stats.set(name, s);
  }
  return stats;
}

function describe(m: Mutant): string {
  return `L${m.location.start.line} ${m.mutatorName} → ${(m.replacement ?? "").replace(/\s+/g, " ").slice(0, 80)}`;
}

/**
 * Score, then the weakest *tested* functions: ones the tests reach (some mutant killed) where
 * logic mutants still survive (string-literal swaps, mostly messages, aren't counted). Functions no
 * mutant was killed in are summed up as not reached by these tests.
 */
function summarize(path: string, file: FileReport): string[] {
  const valid = file.mutants.filter((m) => VALID.has(m.status));
  const killed = valid.filter((m) => DETECTED.has(m.status)).length;
  const score = valid.length === 0 ? 100 : (100 * killed) / valid.length;
  const stats = [...byFunction(file)];
  const logic = (s: FnStats) => s.survivors.filter((m) => m.mutatorName !== "StringLiteral");
  const weak = stats.filter(([, s]) => s.killed > 0 && logic(s).length > 0).sort(([, a], [, b]) => logic(b).length - logic(a).length);
  const unreached = stats.filter(([, s]) => s.killed === 0);
  const example = (s: FnStats): string => {
    const m = logic(s)[0] ?? s.survivors[0];
    return m === undefined ? "" : `e.g. ${describe(m)}`;
  };
  return [
    `${path}: ${score.toFixed(1)}% (${killed}/${valid.length} killed, ${valid.length - killed} survived)`,
    ...weak.slice(0, TOP).map(([name, s]) => `  ${name}: ${logic(s).length} logic mutants survive, ${s.killed} killed; ${example(s)}`),
    ...(unreached.length > 0 ? [`  not reached by these tests: ${unreached.length} functions, ${unreached.reduce((n, [, s]) => n + s.survivors.length, 0)} mutants`] : []),
  ];
}

const only = process.argv.slice(2);
for (const group of GROUPS) {
  if (only.length > 0 && !only.includes(group)) continue;
  if (!process.argv.includes("--report-only")) {
    const run = spawnSync("npx", ["--no-install", "stryker", "run", `stryker.${group}.config.json`], { stdio: "inherit" });
    if (run.status !== 0) process.exit(run.status ?? 1);
  }
  const report: unknown = JSON.parse(readFileSync(`reports/mutation/${group}.json`, "utf8"));
  if (!isReport(report)) throw new Error(`reports/mutation/${group}.json: not a mutation report`);
  console.log(`\n== ${group}`);
  for (const [path, file] of Object.entries(report.files).sort(([a], [b]) => (a < b ? -1 : 1))) console.log(summarize(path, file).join("\n"));
}
