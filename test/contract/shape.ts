// The shape of a JSON value, for contract snapshots: types instead of values, so ids, timestamps,
// tokens and names (all volatile) never show, while any added, removed, renamed or retyped field does.
//   null/boolean/number/string → that name; a union → "number | null"
//   object → { key: shape } with sorted keys; an object keyed by ids ({"12": …}) → { "<id>": shape }
//   array → [element shape] (all elements merged), or [] when empty

export type Shape = string | Shape[] | { [key: string]: Shape };

const ID_KEY = "<id>";
const ABSENT = "absent";

function isRecord(value: Shape): value is { [key: string]: Shape } {
  return typeof value === "object" && !Array.isArray(value);
}

function primitive(value: unknown): string {
  if (value === null) return "null";
  return typeof value;
}

export function shapeOf(value: unknown): Shape {
  if (Array.isArray(value)) return value.length === 0 ? [] : [value.map(shapeOf).reduce(merge)];
  if (typeof value !== "object" || value === null) return primitive(value);
  const entries = Object.entries(value);
  if (entries.length > 0 && entries.every(([k]) => /^\d+$/.test(k))) return { [ID_KEY]: entries.map(([, v]) => shapeOf(v)).reduce(merge) };
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, shapeOf(v)]));
}

/** One shape covering both (a field missing on one side becomes "… | absent"). */
export function merge(a: Shape, b: Shape): Shape {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  if (isUnion(a) || isUnion(b)) return mergeAlternatives(alternatives(a), alternatives(b));
  if (Array.isArray(a) && Array.isArray(b)) return mergeArrays(a, b);
  if (isRecord(a) && isRecord(b)) return mergeRecords(a, b);
  if (typeof a === "string" && typeof b === "string") return union(a, b);
  return mergeAlternatives(alternatives(a), alternatives(b));
}

/** Kinds that merge into one alternative: all primitives, all arrays, all objects. */
function kind(s: Shape): "primitive" | "array" | "object" {
  if (typeof s === "string") return "primitive";
  return Array.isArray(s) ? "array" : "object";
}

function isUnion(s: Shape): s is { anyOf: Shape[] } {
  return isRecord(s) && Object.keys(s).length === 1 && Array.isArray(s["anyOf"]);
}

function alternatives(s: Shape): Shape[] {
  return isUnion(s) ? s.anyOf : [s];
}

/** { anyOf: [...] } with at most one alternative per kind, in a stable order. */
function mergeAlternatives(a: Shape[], b: Shape[]): Shape {
  const byKind = new Map<string, Shape>();
  for (const s of [...a, ...b]) {
    const seen = byKind.get(kind(s));
    byKind.set(kind(s), seen === undefined ? s : merge(seen, s));
  }
  const all = [...byKind.values()].sort((x, y) => (JSON.stringify(x) < JSON.stringify(y) ? -1 : 1));
  const [only] = all;
  return all.length === 1 && only !== undefined ? only : { anyOf: all };
}

function mergeArrays(a: Shape[], b: Shape[]): Shape[] {
  const [x] = a;
  const [y] = b;
  if (x === undefined) return b;
  if (y === undefined) return a;
  return [merge(x, y)];
}

function mergeRecords(a: { [key: string]: Shape }, b: { [key: string]: Shape }): Shape {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return Object.fromEntries(keys.map((k) => [k, merge(a[k] ?? ABSENT, b[k] ?? ABSENT)]));
}

function union(a: string, b: string): string {
  return [...new Set([...a.split(" | "), ...b.split(" | ")])].sort().join(" | ");
}
