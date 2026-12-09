// The web UI's type system: one family, three weights (400 / 500 / 600) and one size scale
// (--text-* in web/src/styles.css). Sizes and weights come from the theme tokens, never from one-off
// pixel values, so a new component can't quietly add a fifth size or a bold weight.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const SRC = join(import.meta.dirname, "..", "web", "src");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : [path];
  });
}

function offenders(files: string[], pattern: RegExp): string[] {
  const found: string[] = [];
  for (const file of files) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      if (pattern.test(line)) found.push(`${file.slice(SRC.length + 1)}:${i + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  return found;
}

const code = sources(SRC).filter((f) => /\.(tsx|ts)$/.test(f));
const css = sources(SRC).filter((f) => f.endsWith(".css"));

test("text sizes come from the scale, not from arbitrary values", () => {
  assert.deepEqual(offenders(code, /\btext-\[[0-9.]+(px|rem)\]/), []);
  assert.deepEqual(offenders(css, /font-size:\s*[0-9.]+(px|rem)\b/), []);
});

test("only the three weights 400, 500 and 600 are used", () => {
  assert.deepEqual(offenders(code, /\bfont-(thin|extralight|light|bold|extrabold|black)\b/), []);
  assert.deepEqual(offenders(code, /fontWeight:\s*"?(?!400\b|500\b|600\b)[0-9]+/), []);
  assert.deepEqual(offenders(css, /font-weight:\s*(?!400\b|500\b|600\b)[0-9]+/), []);
});

test("components don't hard-code colors that the theme already names", () => {
  assert.deepEqual(offenders(code, /\b(?:text|bg|border)-(?:amber|red|orange|yellow|green|blue|purple|pink|indigo|violet|slate|gray|zinc|neutral|stone)-[0-9]/), []);
  assert.deepEqual(offenders(code, /var\(--app-(?:bg|accent-foreground)\)/), []);
});
