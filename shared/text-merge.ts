// Line-based three-way merge (diff3) for note bodies: what you typed and what someone else (or an
// agent, or a task changed elsewhere) wrote since the version you both started from.

import { parseLinkLines, parseTaskLines } from "./note-lines.ts";

/** A task title as the server keeps it: trimmed, single spaces, no trailing @assignee, any case. */
function sameTitle(title: string): string {
  return title.replace(/\s+@[A-Za-z0-9_.-]+$/, "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** For each line of `a`, the matching line of `b` (longest common subsequence), or -1. */
function matchLines(a: readonly string[], b: readonly string[]): Int32Array {
  const match = new Int32Array(a.length).fill(-1);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    match[start] = start;
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
    match[endA] = endB;
  }
  const n = endA - start;
  const m = endB - start;
  // Big rewrites of big notes: treat the middle as replaced rather than spend seconds diffing it.
  if (n === 0 || m === 0 || n * m > 4_000_000) return match;
  const width = m + 1;
  const lcs = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * width + j] =
        a[start + i] === b[start + j] ? lcs[(i + 1) * width + j + 1]! + 1 : Math.max(lcs[(i + 1) * width + j]!, lcs[i * width + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[start + i] === b[start + j]) {
      match[start + i] = start + j;
      i++;
      j++;
    } else if (lcs[(i + 1) * width + j]! >= lcs[i * width + j + 1]!) {
      i++;
    } else {
      j++;
    }
  }
  return match;
}

function same(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((line, i) => line === b[i]);
}

/**
 * Merges `mine` and `theirs`, both edited from `base`. Changes to different lines combine; where
 * both changed the same lines differently, `mine` wins and it counts as a conflict (the other
 * version stays in the note's history). Task and link lines only `theirs` has (`^t123` / `^l45` new
 * since `base`) are kept even then, above mine: dropping one would trash that task or link on the next save.
 */
export function mergeText(base: string, mine: string, theirs: string): { text: string; conflicts: number } {
  if (mine === theirs || theirs === base) return { text: mine, conflicts: 0 };
  if (mine === base) return { text: theirs, conflicts: 0 };
  const o = base.split("\n");
  const a = mine.split("\n");
  const b = theirs.split("\n");
  const known = new Set([...parseTaskLines(base), ...parseTaskLines(mine)].map((l) => l.id));
  const knownLinks = new Set([...parseLinkLines(base), ...parseLinkLines(mine)].map((l) => l.id));
  /** Their new task and link lines in a conflicting region, unless the line is just one of ours given its id. */
  const theirNewLines = (part: string[], original: string[]) => {
    const was = original.join("\n");
    const now = part.join("\n");
    const stamped = new Set(parseTaskLines(was).filter((l) => l.id === null).map((l) => sameTitle(l.title)));
    const stampedUrls = new Set(parseLinkLines(was).filter((l) => l.id === null).map((l) => l.url));
    const keep = new Set([
      ...parseTaskLines(now).filter((l) => l.id !== null && !known.has(l.id) && !stamped.has(sameTitle(l.title))).map((l) => l.index),
      ...parseLinkLines(now).filter((l) => l.id !== null && !knownLinks.has(l.id) && !stampedUrls.has(l.url)).map((l) => l.index),
    ]);
    return part.filter((_, i) => keep.has(i));
  };
  const toA = matchLines(o, a);
  const toB = matchLines(o, b);
  const out: string[] = [];
  let conflicts = 0;
  let i = 0;
  let j = 0;
  let k = 0;
  for (;;) {
    // The next base line both sides kept: everything before it is one region to resolve.
    let x = i;
    while (x < o.length && (toA[x]! < j || toB[x]! < k)) x++;
    const stable = x < o.length;
    const ja = stable ? toA[x]! : a.length;
    const kb = stable ? toB[x]! : b.length;
    const ours = a.slice(j, ja);
    const theirsPart = b.slice(k, kb);
    const original = o.slice(i, x);
    if (same(ours, original)) out.push(...theirsPart);
    else if (same(theirsPart, original) || same(ours, theirsPart)) out.push(...ours);
    else {
      out.push(...theirNewLines(theirsPart, original), ...ours); // above ours: never inside a fence we opened
      conflicts++;
    }
    if (!stable) break;
    out.push(o[x]!);
    i = x + 1;
    j = ja + 1;
    k = kb + 1;
  }
  return { text: out.join("\n"), conflicts };
}
