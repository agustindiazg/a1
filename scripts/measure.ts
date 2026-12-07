// Code size and branch count per area, so simplification is measured, not guessed. `npm run measure`
// LOC = non-blank lines after removing comments. Branches = if, else, case/default, catch, ternary,
// &&, ||, ??, ?. after removing comments, strings and template literals (code inside `${}` too).
// A lexical count: approximate, but identical rules before and after, which a comparison needs.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const AREAS = { server: "server", web: "web/src", shared: "shared", tests: "test" };
const BRANCH = /\bif\s*\(|\belse\b|\bcase\b[^:]*:|\bdefault\s*:|\bcatch\b|\s\?\s|&&|\|\||\?\?|\?\.(?!\d)/g;
const NOISE = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`/g;

function measureFile(src: string): { loc: number; branches: number } {
  const code = src.replace(NOISE, (m) => m.replace(/[^\n]/g, " "));
  return { loc: code.split("\n").filter((l) => l.trim() !== "").length, branches: code.match(BRANCH)?.length ?? 0 };
}

const rows = Object.entries(AREAS).map(([area, dir]) => {
  const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".d.ts"));
  const sizes = files.map((f) => measureFile(readFileSync(join(dir, f), "utf8")));
  return { area, files: files.length, loc: sizes.reduce((s, x) => s + x.loc, 0), branches: sizes.reduce((s, x) => s + x.branches, 0) };
});
rows.push(rows.reduce((t, r) => ({ area: "total", files: t.files + r.files, loc: t.loc + r.loc, branches: t.branches + r.branches })));

process.stdout.write(`${JSON.stringify(rows, null, 1)}\n`);
